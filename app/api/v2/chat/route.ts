/**
 * The chatbot on published v2 sites (public/ks/chat.js calls it on the site's
 * own domain; lib/v2/chat has the rest).
 *
 * POST /api/v2/chat { siteId, message, conversationId?, path? } → NDJSON lines:
 *   { type: "text", text }                          a piece of the answer
 *   { type: "done", conversationId }                the answer is complete
 *   { type: "notice", conversationId, text, retry } not answered (limits, an error); text is for the visitor
 */
import { after, NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/db/supabase-admin';
import { loadRelease, loadSiteRow } from '@/lib/v2/store';
import { ENGINE_V2 } from '@/lib/v2/types';
import { liveChatbotContext, MESSAGE_MAX } from '@/lib/v2/chat/answer';
import { sendChatMessage, visitorHash } from '@/lib/v2/chat/conversations';
import { chatbotApiKey } from '@/lib/v2/chat/ops';
import { siteUsesChat } from '@/lib/v2/chat/markup';
import { loadChatbot } from '@/lib/v2/chat/settings';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function clientIp(request: NextRequest): string {
  return request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  }
  const siteId = typeof body?.siteId === 'string' ? body.siteId : '';
  const message = typeof body?.message === 'string' ? body.message.trim() : '';
  if (!/^[0-9a-f-]{36}$/i.test(siteId) || !message) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  if (message.length > MESSAGE_MAX) return NextResponse.json({ error: `Please keep it under ${MESSAGE_MAX} characters.` }, { status: 400 });
  const path = typeof body.path === 'string' && /^\/[^\s<>"]{0,200}$/.test(body.path) ? body.path : null;

  const apiKey = chatbotApiKey();
  if (!apiKey) {
    console.error('[chatbot] AI_BUILDER_API_KEY is not set');
    return NextResponse.json({ error: 'The chat is not available right now.' }, { status: 503 });
  }

  const db = createAdminClient();
  const unavailable = () => NextResponse.json({ error: 'The chat is not available on this site.' }, { status: 404 });
  const site = await loadSiteRow(db, siteId);
  if (!site || site.deleted_at || !site.is_published || site.engine !== ENGINE_V2 || !site.v2_release_id) return unavailable();
  const releaseId = site.v2_release_id;

  let context;
  try {
    // Off means off right away, even while cached pages still show the chat.
    const [row, loaded] = await Promise.all([
      loadChatbot(db, siteId),
      liveChatbotContext(db, siteId, releaseId, async () => {
        const bundle = await loadRelease(db, releaseId);
        if (!bundle) throw new Error('Release not found');
        return bundle;
      }),
    ]);
    if (row?.enabled === false || !siteUsesChat(loaded.bundle)) return unavailable();
    context = loaded;
  } catch (e) {
    console.error('[chatbot]', e);
    return NextResponse.json({ error: 'The chat is not available right now.' }, { status: 503 });
  }

  const encoder = new TextEncoder();
  const out: { c: ReadableStreamDefaultController<Uint8Array> | null } = { c: null };
  const stream = new ReadableStream<Uint8Array>({
    start(c) { out.c = c; },
    cancel() { out.c = null; },
  });
  const send = (event: Record<string, unknown>) => {
    try { out.c?.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); } catch { out.c = null; }
  };

  const work = (async () => {
    try {
      const result = await sendChatMessage({
        db, siteId, ownerId: site.user_id, apiKey, channel: 'site', visitor: visitorHash(clientIp(request), siteId),
        message, conversationId: body.conversationId, path, context,
        onText: (text) => send({ type: 'text', text }),
      });
      if (result.ok) send({ type: 'done', conversationId: result.conversationId });
      else send({ type: 'notice', conversationId: result.conversationId, text: result.text, retry: result.reason === 'error' });
    } catch (e) {
      console.error('[chatbot]', e);
      send({ type: 'notice', text: "Sorry, I couldn't answer just now. Please try again.", retry: true });
    } finally {
      try { out.c?.close(); } catch { /* the visitor left */ }
    }
  })();
  // Finish and save the answer even if the visitor moves to another page.
  after(work);

  return new Response(stream, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' },
  });
}
