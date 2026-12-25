-- Migration 102: Spam folder and remembered spam filters for ops mail
--
-- A conversation is spam when the status of its first message is 'spam'. The
-- status column is free text, and every inbox, archive and unread query already
-- asks for the statuses it wants, so spam drops out of all of them.
--
-- A filter is a search somebody marked as spam. New mail that the same search
-- would find goes straight to Spam, without an alert (lib/ops/mail/inbound.ts).
--
-- Additive only: the code already deployed keeps working while this runs.

CREATE TABLE IF NOT EXISTS public.ops_mail_filters (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Whose mailbox it guards, as on support_requests. NULL = the shared team inbox.
  mailbox_user_id uuid        REFERENCES public.users(id) ON DELETE CASCADE,
  query           text        NOT NULL,
  created_by      uuid        REFERENCES public.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- The same search is remembered once per mailbox.
CREATE UNIQUE INDEX IF NOT EXISTS ops_mail_filters_once
  ON public.ops_mail_filters (
    COALESCE(mailbox_user_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(query)
  );

-- No policies: only the service role (ops API routes and the inbound webhook) can use this.
ALTER TABLE public.ops_mail_filters ENABLE ROW LEVEL SECURITY;
