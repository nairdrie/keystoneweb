-- Migration 100: Real email for the ops panel
--
-- support_requests started as a support-ticket table: it kept the sender, the
-- subject and the body, and nothing else. That is not enough to be an email
-- client: no To/Cc, no Message-ID (so replies never threaded in Gmail or
-- Outlook), no attachments, no Sent, Drafts or Trash, no unread state.
--
-- This adds those, plus one work address per person (users.work_email), which is
-- the only address that person sends from and receives at in the ops panel.
--
-- Additive only: the code already deployed keeps working while this runs.
-- Rows written without the new columns get defaults that mean "a new, unread,
-- inbound message in the team inbox", which is what those writers intend.

-- ── People: one work address each ───────────────────────────────────────────

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS work_email text,   -- their @keystoneweb.ca address, lowercase
  ADD COLUMN IF NOT EXISTS work_name  text;   -- name on the From line and in the signature

-- Carry over agent_contact_email for admins, the only people who use ops (see
-- migration 101). Shared addresses (support@ and friends) are skipped: those
-- belong to the team inbox, not to one person. If two admins hold the same
-- address, the oldest account wins.
WITH candidates AS (
  SELECT
    id,
    lower(trim(agent_contact_email)) AS address,
    ROW_NUMBER() OVER (
      PARTITION BY lower(trim(agent_contact_email))
      ORDER BY created_at ASC NULLS LAST, id
    ) AS rank
  FROM public.users
  WHERE is_admin
    AND lower(trim(agent_contact_email)) LIKE '%_@keystoneweb.ca'
    AND split_part(lower(trim(agent_contact_email)), '@', 1) NOT IN (
      'support', 'ops', 'hello', 'contact', 'sales', 'info', 'admin', 'billing', 'team', 'help',
      'noreply', 'no-reply', 'postmaster', 'abuse', 'hostmaster', 'webmaster', 'security', 'privacy', 'legal'
    )
)
UPDATE public.users u
SET work_email = c.address
FROM candidates c
WHERE u.id = c.id
  AND c.rank = 1
  AND u.work_email IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS users_work_email_key
  ON public.users (lower(work_email))
  WHERE work_email IS NOT NULL;

-- ── Messages ────────────────────────────────────────────────────────────────

ALTER TABLE public.support_requests
  -- Whose mailbox this copy is in. NULL = the shared team inbox.
  ADD COLUMN IF NOT EXISTS mailbox_user_id   uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sent_by_user_id   uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS direction         text NOT NULL DEFAULT 'inbound',
  -- Address lists: [{ "email": "a@b.com", "name": "Ann" | null }]
  ADD COLUMN IF NOT EXISTS to_addrs          jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS cc_addrs          jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS bcc_addrs         jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS reply_to_addrs    jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS participants      text,   -- every address and name, for search
  ADD COLUMN IF NOT EXISTS message_id_header text,   -- RFC 5322 Message-ID, with angle brackets
  ADD COLUMN IF NOT EXISTS in_reply_to       text,
  ADD COLUMN IF NOT EXISTS references_header text,
  -- [{ id, filename, content_type, size, path, content_id, inline }]
  ADD COLUMN IF NOT EXISTS attachments       jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS trashed_at        timestamptz,
  -- Kept on the first message of a thread only:
  ADD COLUMN IF NOT EXISTS is_read           boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS message_count     integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS last_snippet      text,
  ADD COLUMN IF NOT EXISTS last_message_at   timestamptz NOT NULL DEFAULT now(),
  -- NULL while nobody has written back: the thread is then in Sent, not the Inbox.
  ADD COLUMN IF NOT EXISTS last_inbound_at   timestamptz DEFAULT now();

-- Existing mail counts as read; anything new starts unread.
ALTER TABLE public.support_requests ALTER COLUMN is_read SET DEFAULT false;

ALTER TABLE public.support_requests DROP CONSTRAINT IF EXISTS support_requests_direction_check;
ALTER TABLE public.support_requests
  ADD CONSTRAINT support_requests_direction_check CHECK (direction IN ('inbound', 'outbound'));

-- Replies sent from the old panel were stored in the thread under a Keystone
-- address, and always went to whoever started it.
UPDATE public.support_requests reply
SET direction = 'outbound',
    to_addrs  = jsonb_build_array(jsonb_build_object('email', lower(root.from_email), 'name', root.from_name))
FROM public.support_requests root
WHERE reply.thread_id = root.id
  AND lower(reply.from_email) LIKE '%@keystoneweb.ca'
  AND reply.resend_email_id IS NULL
  AND reply.direction = 'inbound';

UPDATE public.support_requests r
SET message_count   = t.message_count,
    last_message_at = t.last_message_at,
    last_inbound_at = t.last_inbound_at,
    last_snippet    = t.last_snippet
FROM (
  SELECT
    COALESCE(thread_id, id)                                    AS root_id,
    count(*)                                                   AS message_count,
    max(created_at)                                            AS last_message_at,
    max(created_at) FILTER (WHERE direction = 'inbound')       AS last_inbound_at,
    (array_agg(left(regexp_replace(COALESCE(body_text, ''), '\s+', ' ', 'g'), 180) ORDER BY created_at DESC))[1] AS last_snippet
  FROM public.support_requests
  GROUP BY COALESCE(thread_id, id)
) t
WHERE r.id = t.root_id
  AND r.thread_id IS NULL;

UPDATE public.support_requests
SET participants = lower(concat_ws(' ', from_name, from_email))
WHERE participants IS NULL;

CREATE INDEX IF NOT EXISTS support_requests_mailbox_threads
  ON public.support_requests (mailbox_user_id, last_message_at DESC)
  WHERE thread_id IS NULL;

CREATE INDEX IF NOT EXISTS support_requests_sent
  ON public.support_requests (sent_by_user_id, created_at DESC)
  WHERE direction = 'outbound';

CREATE INDEX IF NOT EXISTS support_requests_message_id
  ON public.support_requests (message_id_header)
  WHERE message_id_header IS NOT NULL;

-- One copy of a received email per mailbox, even if the webhook is delivered
-- twice at once. Old rows have no message_id_header, so they are not covered.
CREATE UNIQUE INDEX IF NOT EXISTS support_requests_received_once
  ON public.support_requests (
    resend_email_id,
    COALESCE(mailbox_user_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  WHERE direction = 'inbound'
    AND resend_email_id IS NOT NULL
    AND message_id_header IS NOT NULL;

-- ── Drafts ──────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.ops_email_drafts (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  mode        text        NOT NULL DEFAULT 'new'
                          CHECK (mode IN ('new', 'reply', 'reply_all', 'forward')),
  parent_id   uuid        REFERENCES public.support_requests(id) ON DELETE SET NULL,
  to_text     text        NOT NULL DEFAULT '',   -- as typed, so half-written addresses survive
  cc_text     text        NOT NULL DEFAULT '',
  bcc_text    text        NOT NULL DEFAULT '',
  subject     text        NOT NULL DEFAULT '',
  body_html   text        NOT NULL DEFAULT '',
  attachments jsonb       NOT NULL DEFAULT '[]',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ops_email_drafts_user
  ON public.ops_email_drafts (user_id, updated_at DESC);

-- No policies: only the service role (ops API routes) can read or write drafts.
ALTER TABLE public.ops_email_drafts ENABLE ROW LEVEL SECURITY;

-- ── Attachments ─────────────────────────────────────────────────────────────

INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('ops-mail', 'ops-mail', false, 41943040) -- 40 MB: the largest email Resend accepts
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Service role full access on ops-mail" ON storage.objects;

CREATE POLICY "Service role full access on ops-mail"
    ON storage.objects FOR ALL
    USING (bucket_id = 'ops-mail' AND auth.role() = 'service_role')
    WITH CHECK (bucket_id = 'ops-mail' AND auth.role() = 'service_role');
