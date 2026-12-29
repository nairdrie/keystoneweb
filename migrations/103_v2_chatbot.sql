-- ============================================================
-- Migration 103: AI chatbot for agent-built (v2) sites
-- ============================================================
-- Agents add a chatbot to any page with data-ks-chat markup (get_guide topic
-- "chatbot"). Keystone answers visitors from the site's own content plus what
-- the owner or the agent writes here. Owners manage it in Admin → Chat.
--
-- All reads and writes go through the server (service role). Owners may read
-- their own rows. Visitors never read these tables.

-- One row per site: how the bot introduces itself and behaves.
CREATE TABLE IF NOT EXISTS public.v2_chatbots (
  site_id uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  name text,                                        -- NULL = "<Site name> assistant"
  welcome text,                                     -- NULL = a default greeting
  suggestions jsonb NOT NULL DEFAULT '[]'::jsonb,   -- starter questions shown as buttons
  instructions text,                                -- tone and behaviour, never shown to visitors
  owner_edited jsonb NOT NULL DEFAULT '[]'::jsonb,  -- fields the owner set (agents don't overwrite them)
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Extra facts the site doesn't say (policies, service area, answers to real questions).
CREATE TABLE IF NOT EXISTS public.v2_chatbot_knowledge (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  title text NOT NULL,
  content text NOT NULL,
  source text NOT NULL DEFAULT 'agent' CHECK (source IN ('owner', 'agent')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS v2_chatbot_knowledge_site_idx ON public.v2_chatbot_knowledge (site_id, created_at);

-- Every message, for conversation history, limits, and the owner's inbox of chats.
CREATE TABLE IF NOT EXISTS public.v2_chatbot_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  visitor_hash text NOT NULL,                       -- keyed hash of the IP address, never the address
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  page_path text,
  channel text NOT NULL DEFAULT 'site' CHECK (channel IN ('site', 'test')),
  unanswered boolean NOT NULL DEFAULT false,        -- the bot couldn't answer from what it knows
  resolved_at timestamptz,                          -- the owner dealt with an unanswered question
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS v2_chatbot_messages_conversation_idx ON public.v2_chatbot_messages (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS v2_chatbot_messages_site_idx ON public.v2_chatbot_messages (site_id, created_at DESC);
CREATE INDEX IF NOT EXISTS v2_chatbot_messages_visitor_idx ON public.v2_chatbot_messages (site_id, visitor_hash, created_at);

ALTER TABLE public.v2_chatbots           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.v2_chatbot_knowledge  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.v2_chatbot_messages   ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Owners read v2_chatbots" ON public.v2_chatbots;
CREATE POLICY "Owners read v2_chatbots" ON public.v2_chatbots FOR SELECT
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "Owners read v2_chatbot_knowledge" ON public.v2_chatbot_knowledge;
CREATE POLICY "Owners read v2_chatbot_knowledge" ON public.v2_chatbot_knowledge FOR SELECT
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "Owners read v2_chatbot_messages" ON public.v2_chatbot_messages;
CREATE POLICY "Owners read v2_chatbot_messages" ON public.v2_chatbot_messages FOR SELECT
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
