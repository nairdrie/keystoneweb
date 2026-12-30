/**
 * Admin → Chat for agent-built (v2) sites: the owner's side of the chatbot.
 *
 * GET  /api/v2/chatbot?siteId=…  → settings, knowledge, what it knows, usage, unanswered questions, conversations
 * POST /api/v2/chatbot { siteId, op, … }
 *   op "save"     { enabled?, name?, welcome?, suggestions?, instructions?, knowledge?, remove_knowledge? }
 *   op "ask"      { question, conversation_id? }   try it (doesn't count towards the allowance)
 *   op "resolve"  { id }                            an unanswered question is dealt with
 *   op "add"      {}                                put the ready-made bubble on every page (draft)
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireSiteAccess, siteAccessErrorResponse, type SiteAccess } from '@/lib/auth/site-access';
import { createAdminClient } from '@/lib/db/supabase-admin';
import { getSiteEngine } from '@/lib/v2/store';
import { OpError, type OpsContext } from '@/lib/v2/ops';
import { ENGINE_V2 } from '@/lib/v2/types';
import { opAddChatbot, opAskChatbot, opGetChatbot } from '@/lib/v2/chat/ops';
import { opConfigureChatbot, type ChatbotInput } from '@/lib/v2/chat/settings';
import { recentConversations, resolveUnanswered } from '@/lib/v2/chat/conversations';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function context(request: NextRequest, siteId: string | null): Promise<OpsContext | NextResponse> {
  let access: SiteAccess;
  try {
    access = await requireSiteAccess(siteId, request);
  } catch (e) {
    return siteAccessErrorResponse(e);
  }
  const db = createAdminClient();
  if ((await getSiteEngine(db, access.siteId)) !== ENGINE_V2) return NextResponse.json({ error: 'This site uses the classic editor.' }, { status: 409 });
  return { db, siteId: access.siteId, actor: { type: access.isAdminMode ? 'staff' : 'owner', label: access.user.email || access.user.id } };
}

function failure(e: unknown): NextResponse {
  if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error('[chatbot admin]', e);
  return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
}

export async function GET(request: NextRequest) {
  const ctx = await context(request, request.nextUrl.searchParams.get('siteId'));
  if (ctx instanceof NextResponse) return ctx;
  try {
    const [chatbot, conversations] = await Promise.all([opGetChatbot(ctx), recentConversations(ctx.db, ctx.siteId)]);
    return NextResponse.json({ ...chatbot, conversations }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return failure(e);
  }
}

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as (ChatbotInput & Record<string, unknown>) | null;
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  const ctx = await context(request, typeof body.siteId === 'string' ? body.siteId : null);
  if (ctx instanceof NextResponse) return ctx;
  try {
    switch (body.op) {
      case 'save':
        return NextResponse.json(await opConfigureChatbot(ctx, body, { asOwner: true }));
      case 'ask':
        return NextResponse.json(await opAskChatbot(ctx, { question: String(body.question || ''), conversation_id: typeof body.conversation_id === 'string' ? body.conversation_id : undefined }));
      case 'resolve':
        await resolveUnanswered(ctx.db, ctx.siteId, String(body.id || ''));
        return NextResponse.json({ ok: true });
      case 'add':
        return NextResponse.json(await opAddChatbot(ctx));
      default:
        return NextResponse.json({ error: 'Unknown op' }, { status: 400 });
    }
  } catch (e) {
    return failure(e);
  }
}
