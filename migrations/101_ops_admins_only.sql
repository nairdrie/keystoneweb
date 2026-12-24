-- Migration 101: The ops panel is for admins only
--
-- The agent role is gone from the app: users.is_admin alone decides who gets in.
-- This moves the one database rule that still named agents over to admins.
--
-- users.is_agent, users.agent_contact_email and agent_invites are left in place,
-- unused. The version deployed before this one still reads them, so dropping them
-- here would lock everyone out of ops until the new version is live. They can be
-- dropped in a later migration.

DROP POLICY IF EXISTS "ops_agents_only" ON public.moderation_events;
DROP POLICY IF EXISTS "ops_admins_only" ON public.moderation_events;

CREATE POLICY "ops_admins_only" ON public.moderation_events
  USING (
    auth.uid() IN (
      SELECT id FROM public.users WHERE is_admin
    )
  );

COMMENT ON COLUMN public.users.is_agent            IS 'Unused since migration 101. Ops access is is_admin only.';
COMMENT ON COLUMN public.users.agent_contact_email IS 'Unused since migration 100. See work_email.';
COMMENT ON TABLE  public.agent_invites             IS 'Unused since migration 101. The agent role no longer exists.';
