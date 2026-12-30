/** The one way ops mail leaves: composer, replies, forwards and lead autopilot. */
import { randomUUID } from 'node:crypto';
import { resend } from '@/lib/email/resend';
import { buildMessageId, buildReferencesHeader, normalizeMessageId } from '@/lib/email/threading';
import { MAX_RECIPIENTS, dedupeAddresses, formatAddress, isSharedAddress } from './addresses';
import { loadOutgoingFiles, type OutgoingFile } from './attachments';
import { buildOutgoingBody, htmlToText, referencedInlineFiles, snippetOf } from './html';
import { isUuid, type AdminDb } from './identity';
import { fetchReceivedEmail, fetchSentMessageId } from './resend-api';
import type { ComposeMode, DraftAttachment, MailAddress, MailRow } from './types';

export interface SendMailInput {
  /** Chosen by the composer, so pressing Send again after a dropped connection can't send twice. */
  id?: string;
  /** userId is null for mail sent from a shared address by automation. */
  sender: { userId: string | null; email: string; name: string };
  mode: ComposeMode;
  /** The message being answered or forwarded. The caller has checked access to it. */
  parent?: MailRow | null;
  to: MailAddress[];
  cc?: MailAddress[];
  bcc?: MailAddress[];
  subject: string;
  html: string;
  attachments?: DraftAttachment[];
  includeQuote?: boolean;
  timeZone?: string | null;
  /** Shown on the lead's timeline instead of the subject. */
  leadNote?: string;
}

export type SendMailResult =
  | { ok: true; id: string; threadId: string; resendId: string | null; saved: boolean; alreadySent?: boolean; finish: () => Promise<void> }
  | { ok: false; status: number; error: string };

const nothing = async () => {};

/** Old messages were stored without their Message-ID. Resend still has it for 30 days, and replies need it. */
async function ensureMessageId(db: AdminDb, row: MailRow): Promise<MailRow> {
  if (row.message_id_header || !row.resend_email_id) return row;
  if (row.direction === 'outbound') {
    const id = normalizeMessageId(await fetchSentMessageId(row.resend_email_id));
    if (!id) return row;
    await db.from('support_requests').update({ message_id_header: id }).eq('id', row.id);
    return { ...row, message_id_header: id };
  }
  const { email } = await fetchReceivedEmail(row.resend_email_id, [0]);
  const id = normalizeMessageId(email?.message_id);
  if (!id) return row;
  const references = email?.headers?.references ?? null;
  // Fails harmlessly if the same email was stored twice back then.
  await db.from('support_requests').update({ message_id_header: id, references_header: references }).eq('id', row.id);
  return { ...row, message_id_header: id, references_header: references };
}

export async function sendOpsMail(db: AdminDb, input: SendMailInput): Promise<SendMailResult> {
  const { sender, mode } = input;
  const to = dedupeAddresses(input.to);
  const cc = dedupeAddresses(input.cc ?? [], to.map((a) => a.email));
  const bcc = dedupeAddresses(input.bcc ?? [], [...to, ...cc].map((a) => a.email));
  const subject = input.subject.replace(/[\r\n]+/g, ' ').trim();

  const everyone = [...to, ...cc, ...bcc];
  if (everyone.length === 0) return { ok: false, status: 400, error: 'Add at least one recipient.' };
  if (to.length === 0) return { ok: false, status: 400, error: 'Add someone to the To line.' };
  if (everyone.length > MAX_RECIPIENTS) {
    return { ok: false, status: 400, error: `One message can go to ${MAX_RECIPIENTS} people at most. This one has ${everyone.length}.` };
  }
  if (mode !== 'new' && !input.parent) return { ok: false, status: 404, error: 'The original message is no longer there.' };

  const id = isUuid(input.id) ? input.id : randomUUID();
  const { data: earlier } = await db.from('support_requests').select('id, thread_id, sent_by_user_id, resend_email_id').eq('id', id).maybeSingle();
  if (earlier) {
    if (earlier.sent_by_user_id !== sender.userId) return { ok: false, status: 409, error: 'Please try sending again.' };
    return {
      ok: true, id, threadId: earlier.thread_id ?? id, resendId: earlier.resend_email_id, saved: true, alreadySent: true, finish: nothing,
    };
  }

  const parent = mode !== 'new' && input.parent ? await ensureMessageId(db, input.parent) : null;
  const body = buildOutgoingBody({
    html: input.html,
    sender: { name: sender.name, email: sender.email },
    mode,
    parent,
    includeQuote: input.includeQuote,
    timeZone: input.timeZone,
  });

  let files: OutgoingFile[] = [];
  const inlineFiles = parent ? referencedInlineFiles(body.html, parent.attachments ?? []) : [];
  if ((input.attachments?.length ?? 0) > 0 || inlineFiles.length > 0) {
    const loaded = await loadOutgoingFiles(
      db,
      { userId: sender.userId ?? '' },
      id,
      input.attachments ?? [],
      parent && inlineFiles.length > 0 ? { message: parent, files: inlineFiles } : null,
    );
    if ('error' in loaded) return { ok: false, status: 400, error: loaded.error };
    files = loaded.files;
  }

  const messageId = buildMessageId(id);
  const inReplyTo = normalizeMessageId(parent?.message_id_header);
  const references = buildReferencesHeader(parent?.references_header ?? parent?.in_reply_to, inReplyTo);
  const headers: Record<string, string> = { 'Message-ID': messageId };
  if (inReplyTo) headers['In-Reply-To'] = inReplyTo;
  if (references) headers.References = references;

  const from: MailAddress = { email: sender.email, name: sender.name };
  let resendId: string | null = null;
  try {
    const { data, error } = await resend.emails.send(
      {
        from: formatAddress(from),
        to: to.map(formatAddress),
        cc: cc.length ? cc.map(formatAddress) : undefined,
        bcc: bcc.length ? bcc.map(formatAddress) : undefined,
        subject,
        html: body.html,
        text: body.text,
        headers,
        attachments: files.length
          ? files.map(({ record, content }) => ({
              filename: record.filename,
              content,
              contentType: record.content_type,
              ...(record.inline && record.content_id ? { contentId: record.content_id } : {}),
            }))
          : undefined,
      },
      { idempotencyKey: `ops-mail/${id}` },
    );
    if (error) {
      console.error('[ops/mail] send refused:', error);
      return { ok: false, status: 502, error: `The email wasn't sent: ${error.message}` };
    }
    resendId = data?.id ?? null;
  } catch (err) {
    console.error('[ops/mail] send failed:', err);
    return { ok: false, status: 502, error: "The email wasn't sent. Please try again." };
  }

  // ── It has gone out. From here on, nothing may report it as unsent. ──
  const now = new Date().toISOString();
  const rootId = parent ? parent.thread_id ?? parent.id : id;
  const { data: root } = parent
    ? await db.from('support_requests').select('id, mailbox_user_id, status').eq('id', rootId).maybeSingle()
    : { data: null };

  const { error: saveError } = await db.from('support_requests').insert({
    id,
    thread_id: root ? rootId : null,
    // Answers to a shared address go to the team inbox, so what they answer has to be there too.
    mailbox_user_id: root ? root.mailbox_user_id : isSharedAddress(sender.email) ? null : sender.userId,
    sent_by_user_id: sender.userId,
    direction: 'outbound',
    from_email: from.email,
    from_name: from.name,
    to_addrs: to,
    cc_addrs: cc,
    bcc_addrs: bcc,
    participants: participantsText([from, ...everyone]),
    subject,
    body_text: body.text,
    body_html: body.html,
    attachments: files.map((f) => f.record),
    message_id_header: messageId,
    in_reply_to: inReplyTo,
    references_header: references,
    resend_email_id: resendId,
    status: root ? 'in_progress' : 'closed',
    is_read: true,
    last_snippet: snippetOf({ body_html: null, body_text: htmlToText(input.html) }),
    last_message_at: now,
    last_inbound_at: null,
    created_at: now,
  });
  if (saveError) console.error(`[ops/mail] ${id} was sent but not saved to Sent:`, saveError.message);

  if (root) {
    await refreshThread(db, rootId, {
      is_read: true,
      // Writing back to spam means it wasn't: the answer has to reach the inbox.
      ...(['open', 'spam'].includes(root.status) && mode !== 'forward' ? { status: 'in_progress' } : {}),
    });
  }

  await logForLeads(db, input, everyone.map((a) => a.email), subject, resendId, now);

  return {
    ok: true,
    id,
    threadId: root ? rootId : id,
    resendId,
    saved: !saveError,
    finish: async () => {
      if (!resendId || saveError) return;
      const real = normalizeMessageId(await fetchSentMessageId(resendId, [1000, 3000, 8000]));
      if (real && real !== messageId) await db.from('support_requests').update({ message_id_header: real }).eq('id', id);
    },
  };
}

export function participantsText(list: MailAddress[]): string {
  return dedupeAddresses(list).map((a) => (a.name ? `${a.name} ${a.email}` : a.email)).join(' ').toLowerCase();
}

/** Bring a thread's first message up to date after one was added to it. */
export async function refreshThread(db: AdminDb, rootId: string, patch: Record<string, unknown> = {}): Promise<void> {
  const { data } = await db
    .from('support_requests')
    .select('id, created_at, direction, last_snippet, body_text, body_html')
    .eq('thread_id', rootId)
    .order('created_at', { ascending: false });
  const replies = (data ?? []) as Array<Pick<MailRow, 'id' | 'created_at' | 'direction' | 'last_snippet' | 'body_text' | 'body_html'>>;
  const last = replies[0];
  const lastInbound = replies.find((r) => r.direction === 'inbound');
  const { error } = await db
    .from('support_requests')
    .update({
      message_count: replies.length + 1,
      ...(last ? { last_message_at: last.created_at, last_snippet: last.last_snippet || snippetOf(last) } : {}),
      ...(lastInbound ? { last_inbound_at: lastInbound.created_at } : {}),
      updated_at: new Date().toISOString(),
      ...patch,
    })
    .eq('id', rootId);
  if (error) console.error(`[ops/mail] could not update thread ${rootId}:`, error.message);
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

export async function leadIdsFor(db: AdminDb, emails: string[]): Promise<Array<{ id: string; email: string }>> {
  const found: Array<{ id: string; email: string }> = [];
  for (const email of emails) {
    const { data } = await db.from('leads').select('id').ilike('email', escapeLike(email));
    found.push(...(data ?? []).map((lead) => ({ id: lead.id as string, email })));
  }
  return found;
}

/** The sent log, and the timeline of any lead this went to. */
async function logForLeads(
  db: AdminDb, input: SendMailInput, emails: string[], subject: string, resendId: string | null, at: string,
): Promise<void> {
  try {
    const { data: logged } = await db
      .from('ops_sent_emails')
      .insert(emails.map((email) => ({
        sent_by_user_id: input.sender.userId,
        from_email: input.sender.email,
        to_email: email,
        subject,
        resend_id: resendId,
      })))
      .select('id, to_email');
    const leads = await leadIdsFor(db, emails);
    if (leads.length === 0) return;
    await db.from('lead_contact_events').insert(leads.map((lead) => ({
      lead_id: lead.id,
      kind: 'email_sent',
      occurred_at: at,
      notes: input.leadNote ?? subject,
      created_by_user_id: input.sender.userId,
      ops_sent_email_id: (logged ?? []).find((row) => row.to_email === lead.email)?.id ?? null,
    })));
  } catch (err) {
    console.error('[ops/mail] could not log the sent email:', err);
  }
}
