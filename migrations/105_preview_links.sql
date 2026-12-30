-- Migration 105: Short preview links
--
--   /preview/mike-the-mechanic/x7k2m9pq
--
-- One link per site, for its current draft. Only the code matters; the name in
-- front is there for people. A link works until expires_at, which moves 30 days
-- ahead whenever somebody who works on the site asks for the link again
-- (lib/previews/links.ts).
--
-- Additive only. Until this runs, the app hands out the long signed links it
-- used before.

CREATE TABLE IF NOT EXISTS public.preview_links (
  code        text        PRIMARY KEY,
  site_id     uuid        NOT NULL UNIQUE REFERENCES public.sites(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- No policies: only the service role can read or make links.
ALTER TABLE public.preview_links ENABLE ROW LEVEL SECURITY;
