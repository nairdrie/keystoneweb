-- 104: Static sites: folders of files hosted as uploaded at <address>.kswd.ca.
--
-- Kept apart from public.sites on purpose: a static site never shows up in the
-- editor, admin, sitemap, custom domains or normal publishing. Every table is
-- service-role only (RLS on, no policies), so nobody can switch the feature on
-- for themselves or point a site at files that weren't checked.
--
-- Turn it on for an account in Ops -> Users, or:
--   INSERT INTO public.static_hosting_accounts (user_id) VALUES ('<user id>');
-- Removing the row takes that account's static sites offline at once.

CREATE TABLE IF NOT EXISTS public.static_hosting_accounts (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.static_sites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- SET NULL: the row outlives its owner, so the address is never handed to someone else
  -- (visitors' browsers may still hold data stored by the old site).
  user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  name text NOT NULL,
  address text NOT NULL UNIQUE CHECK (address ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$'),
  is_published boolean NOT NULL DEFAULT false,
  live_version_id uuid,
  unlisted boolean NOT NULL DEFAULT false,
  usage_month text,                                 -- 'YYYY-MM' (UTC) that usage_bytes counts
  usage_bytes bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS static_sites_user_idx ON public.static_sites (user_id);

CREATE TABLE IF NOT EXISTS public.static_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.static_sites(id) ON DELETE CASCADE,
  number integer NOT NULL,
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'processing', 'ready', 'failed', 'deleted')),
  label text,
  error text,                                       -- why the last upload was refused
  notes jsonb NOT NULL DEFAULT '[]'::jsonb,         -- things the uploader should know
  upload jsonb,                                     -- the upload in progress: { id, parts, size }
  processing_started_at timestamptz,
  file_count integer,
  total_bytes bigint,
  preview_key text UNIQUE,
  preview_expires_at timestamptz,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  UNIQUE (site_id, number)
);

CREATE TABLE IF NOT EXISTS public.static_files (
  version_id uuid NOT NULL REFERENCES public.static_versions(id) ON DELETE CASCADE,
  path text NOT NULL,
  sha256 text NOT NULL,
  size bigint NOT NULL,
  content_type text NOT NULL,
  object_key text,                                  -- in the static-sites bucket; NULL for an empty file
  PRIMARY KEY (version_id, path)
);

ALTER TABLE public.static_hosting_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.static_sites            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.static_versions         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.static_files            ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.static_hosting_accounts, public.static_sites, public.static_versions, public.static_files
  FROM anon, authenticated;

-- ── Addresses are shared with normal sites: neither kind can take the other's ──

CREATE OR REPLACE FUNCTION public.static_address_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_TABLE_NAME = 'sites' THEN
    IF NEW.published_domain IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.static_sites WHERE address = lower(NEW.published_domain)) THEN
      RAISE EXCEPTION 'The address % is already taken', NEW.published_domain USING ERRCODE = '23505';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.sites WHERE published_domain = NEW.address) THEN
    RAISE EXCEPTION 'The address % is already taken', NEW.address USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS static_address_guard ON public.sites;
CREATE TRIGGER static_address_guard BEFORE INSERT OR UPDATE OF published_domain ON public.sites
  FOR EACH ROW EXECUTE FUNCTION public.static_address_guard();

DROP TRIGGER IF EXISTS static_address_guard ON public.static_sites;
CREATE TRIGGER static_address_guard BEFORE INSERT OR UPDATE OF address ON public.static_sites
  FOR EACH ROW EXECUTE FUNCTION public.static_address_guard();

-- ── What the middleware asks for every request ──────────────────────────────

-- { static, site, version, unlisted, used, file: { sha256, size, type, key } | null }
-- "static" says the address belongs to a static site; "version" is set only if it may be served now.
CREATE OR REPLACE FUNCTION public.static_resolve(p_address text, p_preview text, p_path text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT jsonb_build_object('static', p_preview IS NOT NULL OR EXISTS (SELECT 1 FROM static_sites WHERE address = p_address))
    || coalesce((
      SELECT jsonb_build_object(
        'site', s.id,
        'version', v.id,
        'unlisted', s.unlisted,
        'used', CASE WHEN s.usage_month = to_char(now() AT TIME ZONE 'utc', 'YYYY-MM') THEN s.usage_bytes ELSE 0 END,
        'file', (SELECT jsonb_build_object('sha256', f.sha256, 'size', f.size, 'type', f.content_type, 'key', f.object_key)
                 FROM static_files f WHERE f.version_id = v.id AND f.path = p_path))
      FROM static_versions v
      JOIN static_sites s ON s.id = v.site_id
      JOIN static_hosting_accounts a ON a.user_id = s.user_id
      JOIN users u ON u.id = s.user_id
      WHERE v.status = 'ready' AND u.is_banned IS NOT TRUE
        AND CASE WHEN p_preview IS NOT NULL
              THEN v.preview_key = p_preview AND v.preview_expires_at > now()
              ELSE s.address = p_address AND s.is_published AND s.live_version_id = v.id
            END
      LIMIT 1
    ), '{}'::jsonb)
$$;

CREATE OR REPLACE FUNCTION public.static_count_bytes(p_site uuid, p_bytes bigint) RETURNS void
LANGUAGE sql SET search_path = public AS $$
  UPDATE static_sites SET
    usage_bytes = CASE WHEN usage_month = to_char(now() AT TIME ZONE 'utc', 'YYYY-MM') THEN usage_bytes ELSE 0 END + greatest(p_bytes, 0),
    usage_month = to_char(now() AT TIME ZONE 'utc', 'YYYY-MM')
  WHERE id = p_site
$$;

REVOKE ALL ON FUNCTION public.static_address_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.static_resolve(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.static_count_bytes(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.static_resolve(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.static_count_bytes(uuid, bigint) TO service_role;

-- ── Files ───────────────────────────────────────────────────────────────────
-- Private bucket with no storage policies: only the service role can read or write it.

INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('static-sites', 'static-sites', false, 26214400) -- 25 MB, the largest file a site may have
ON CONFLICT (id) DO NOTHING;
