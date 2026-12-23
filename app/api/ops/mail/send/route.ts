import { NextRequest, NextResponse, after } from 'next/server';
import { parseAddressList } from '@/lib/ops/mail/addresses';
import { readDraftAttachments } from '@/lib/ops/mail/attachments';
import { htmlToText } from '@/lib/ops/mail/html';
import { isUuid, readMessage, requireMailUser } from '@/lib/ops/mail/identity';
import { sendOpsMail } from '@/lib/ops/mail/send';
import { COMPOSE_MODES, type ComposeMode } from '@/lib/ops/mail/types';

export const maxDuration = 60;

/**
 * POST: send a new message, reply, reply-all or forward.
 * { id, draftId?, mode, parentId?, to, cc, bcc, subject, html, attachments, includeQuote?, timeZone? }
 *
 * There is no "from": mail always goes out from the sender's own work email,
 * with the standard signature added here.
 */
export async function POST(request: NextRequest) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;
  if (!me.workEmail) {
    return NextResponse.json({ error: 'Set your work email in Settings before sending.' }, { status: 400 });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request' }, { status: 400 });

  const mode: ComposeMode = COMPOSE_MODES.includes(body.mode) ? body.mode : 'new';
  const lists = { to: parseAddressList(body.to), cc: parseAddressList(body.cc), bcc: parseAddressList(body.bcc) };
  const invalid = [...lists.to.invalid, ...lists.cc.invalid, ...lists.bcc.invalid];
  if (invalid.length > 0) {
    return NextResponse.json({ error: `Not a valid email address: ${invalid.slice(0, 3).join(', ')}` }, { status: 400 });
  }

  const html = typeof body.html === 'string' ? body.html : '';
  const attachments = readDraftAttachments(body.attachments);
  if (mode !== 'forward' && attachments.length === 0 && !htmlToText(html)) {
    return NextResponse.json({ error: 'Write a message first.' }, { status: 400 });
  }

  const parent = mode === 'new' ? null : await readMessage(db, me, body.parentId);
  const result = await sendOpsMail(db, {
    id: isUuid(body.id) ? body.id : undefined,
    sender: { userId: me.userId, email: me.workEmail, name: me.displayName },
    mode,
    parent,
    to: lists.to.valid,
    cc: lists.cc.valid,
    bcc: lists.bcc.valid,
    subject: typeof body.subject === 'string' ? body.subject : '',
    html,
    attachments,
    includeQuote: body.includeQuote !== false,
    timeZone: typeof body.timeZone === 'string' ? body.timeZone : null,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

  after(result.finish);
  // The sent message owns the uploaded files now, so only the draft itself goes.
  if (isUuid(body.draftId)) await db.from('ops_email_drafts').delete().eq('id', body.draftId).eq('user_id', me.userId);

  return NextResponse.json({ id: result.id, threadId: result.threadId, saved: result.saved });
}
