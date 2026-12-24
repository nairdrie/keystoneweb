import { NextRequest, NextResponse } from 'next/server';
import { removeFiles } from '@/lib/ops/mail/attachments';
import { displayBody, snippetOf } from '@/lib/ops/mail/html';
import { MAIL_COLUMNS, readMessage, requireMailUser, type AdminDb } from '@/lib/ops/mail/identity';
import { recoverMissingBody } from '@/lib/ops/mail/inbound';
import type { MailIdentity, MailRow } from '@/lib/ops/mail/types';

type Params = { params: Promise<{ id: string }> };

const STATUSES = ['open', 'in_progress', 'resolved', 'closed'];
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

/** The first message of the conversation `id` is in, if this person may read it. */
async function readRoot(db: AdminDb, me: MailIdentity, id: string): Promise<MailRow | null> {
  const row = await readMessage(db, me, id);
  if (!row?.thread_id) return row;
  return (await readMessage(db, me, row.thread_id)) ?? row;
}

function threadSummary(root: MailRow) {
  return {
    id: root.id,
    subject: root.subject,
    status: root.status,
    priority: root.priority,
    notes: root.notes,
    unread: !root.is_read,
    team: root.mailbox_user_id === null,
    answered: root.last_inbound_at !== null,
    trashed: root.trashed_at !== null,
  };
}

/** GET: a conversation, oldest message first. Opening it marks it read. */
export async function GET(_request: NextRequest, { params }: Params) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;
  const root = await readRoot(db, me, (await params).id);
  if (!root) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });

  const { data } = await db
    .from('support_requests')
    .select(MAIL_COLUMNS)
    .eq('thread_id', root.id)
    .order('created_at', { ascending: true });
  const messages = await Promise.all([root, ...((data ?? []) as unknown as MailRow[])].map((m) => recoverMissingBody(db, m)));

  if (!root.is_read) await db.from('support_requests').update({ is_read: true }).eq('id', root.id);

  return NextResponse.json({
    thread: { ...threadSummary(root), unread: false },
    messages: messages.map((m) => ({
      id: m.id,
      direction: m.direction,
      mine: m.sent_by_user_id === me.userId,
      from_email: m.from_email,
      from_name: m.from_name,
      to_addrs: m.to_addrs,
      cc_addrs: m.cc_addrs,
      // Only the person who sent it gets to see who was blind-copied.
      bcc_addrs: m.sent_by_user_id === me.userId ? m.bcc_addrs : [],
      reply_to_addrs: m.reply_to_addrs,
      subject: m.subject,
      created_at: m.created_at,
      message_id: m.message_id_header,
      // Pictures shown in the text aren't listed again as files.
      attachments: (m.attachments ?? [])
        .filter((a) => !(a.inline && a.content_id && m.body_html?.includes(`cid:${a.content_id}`)))
        .map(({ id, filename, content_type, size }) => ({ id, filename, content_type, size })),
      body: displayBody(m),
      snippet: m.last_snippet || snippetOf(m),
    })),
  });
}

/** PATCH { status?, priority?, notes?, unread?, trashed? } */
export async function PATCH(request: NextRequest, { params }: Params) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;
  const root = await readRoot(db, me, (await params).id);
  if (!root) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });

  const body = await request.json().catch(() => ({}));
  const patch: Partial<MailRow> = {};
  if (STATUSES.includes(body.status)) patch.status = body.status;
  if (PRIORITIES.includes(body.priority)) patch.priority = body.priority;
  if (typeof body.notes === 'string') patch.notes = body.notes.slice(0, 20_000);
  if (typeof body.unread === 'boolean') patch.is_read = !body.unread;
  if (typeof body.trashed === 'boolean') patch.trashed_at = body.trashed ? new Date().toISOString() : null;
  if (Object.keys(patch).length === 0) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 });

  const { error } = await db.from('support_requests').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', root.id);
  if (error) return NextResponse.json({ error: "Couldn't save that." }, { status: 500 });
  // Replies follow, so mail in a binned conversation leaves Sent as well.
  if ('trashed_at' in patch) await db.from('support_requests').update({ trashed_at: patch.trashed_at }).eq('thread_id', root.id);

  return NextResponse.json({ thread: threadSummary({ ...root, ...patch }) });
}

/** DELETE: remove a conversation for good. Only from Trash. */
export async function DELETE(_request: NextRequest, { params }: Params) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;
  const root = await readRoot(db, me, (await params).id);
  if (!root) return NextResponse.json({ ok: true });
  if (!root.trashed_at) return NextResponse.json({ error: 'Move it to Trash first.' }, { status: 409 });

  const { data } = await db.from('support_requests').select(MAIL_COLUMNS).eq('thread_id', root.id);
  const messages = [root, ...((data ?? []) as unknown as MailRow[])];

  // Replies first: if this stops halfway, what is left is still a conversation.
  const replies = await db.from('support_requests').delete().eq('thread_id', root.id);
  const first = replies.error ? replies : await db.from('support_requests').delete().eq('id', root.id);
  if (first.error) return NextResponse.json({ error: "Couldn't delete it." }, { status: 500 });

  // Someone else can hold a copy of the same received email, with the same files.
  const unused: Array<string | null> = [];
  for (const m of messages) {
    if (!m.attachments?.length) continue;
    if (m.direction === 'inbound' && m.resend_email_id) {
      const { data: copies } = await db.from('support_requests').select('id').eq('resend_email_id', m.resend_email_id).limit(1);
      if (copies?.length) continue;
    }
    unused.push(...m.attachments.map((a) => a.path));
  }
  await removeFiles(db, unused);
  return NextResponse.json({ ok: true });
}
