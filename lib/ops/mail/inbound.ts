/** Mail arriving at @keystoneweb.ca: whose mailbox it is, which thread, and what to keep. */
import { extractRowIdFromMessageId, normalizeMessageId, normalizeSubject, parseReferencesHeader } from '@/lib/email/threading';
import { sendSupportRequestNotification } from '@/lib/email';
import { getOpsAdminEmailList } from '@/lib/ops/access';
import { dedupeAddresses, isSharedAddress, isWorkDomain, parseAddress, parseAddressList } from './addresses';
import { describeReceived, storeReceivedAttachments } from './attachments';
import { htmlToText, snippetOf } from './html';
import type { AdminDb } from './identity';
import { fetchReceivedEmail, fetchSentMessageId, type ReceivedEmail } from './resend-api';
import { escapeLike, leadIdsFor, participantsText, refreshThread } from './send';
import { spamCheck } from './spam-filters';
import type { MailAddress, MailRow } from './types';

/** The `data` of Resend's email.received webhook. It has no body and no headers. */
export interface InboundEvent {
  email_id?: string;
  from?: string;
  to?: string[] | null;
  cc?: string[] | null;
  bcc?: string[] | null;
  received_for?: string[] | null;
  subject?: string | null;
  message_id?: string | null;
}

/** Every address this copy was delivered for. Bcc only shows up in `received_for`. */
export function deliveredTo(event: InboundEvent): string[] {
  return parseAddressList([...(event.to ?? []), ...(event.cc ?? []), ...(event.bcc ?? []), ...(event.received_for ?? [])])
    .valid.map((a) => a.email);
}

interface IncomingMail {
  emailId: string | null;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  replyTo: MailAddress[];
  delivered: string[];
  subject: string;
  text: string;
  html: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  automatic: boolean;
}

function header(email: ReceivedEmail | null, name: string): string | null {
  for (const [key, value] of Object.entries(email?.headers ?? {})) {
    if (key.toLowerCase() === name) return typeof value === 'string' ? value : String(value ?? '') || null;
  }
  return null;
}

/** Resend lists bare addresses; the names are only in the raw header. */
function withNames(addresses: string[] | null | undefined, rawHeader: string | null): MailAddress[] {
  const named = new Map(parseAddressList(rawHeader).valid.map((a) => [a.email, a.name]));
  const listed = parseAddressList(addresses ?? []).valid;
  if (listed.length === 0) return parseAddressList(rawHeader).valid;
  return dedupeAddresses(listed.map((a) => ({ email: a.email, name: a.name ?? named.get(a.email) ?? null })));
}

function readMail(event: InboundEvent, email: ReceivedEmail | null, error: string | null): IncomingMail | null {
  const from = parseAddress(header(email, 'from') ?? '') ?? parseAddress(email?.from ?? '') ?? parseAddress(event.from ?? '');
  if (!from) return null;

  const to = withNames(email?.to ?? event.to, header(email, 'to'));
  const cc = withNames(email?.cc ?? event.cc, header(email, 'cc'));
  const delivered = [
    ...deliveredTo(event),
    ...parseAddressList([...(email?.received_for ?? []), ...(email?.bcc ?? [])]).valid.map((a) => a.email),
    ...to.map((a) => a.email),
    ...cc.map((a) => a.email),
  ];
  const html = email?.html?.trim() ? email.html : null;
  const text = email?.text?.trim() ? email.text : htmlToText(html);
  const failed = !email || (!html && !text && Boolean(error));

  return {
    emailId: event.email_id || null,
    from,
    to,
    cc,
    replyTo: dedupeAddresses(parseAddressList(email?.reply_to?.length ? email.reply_to : header(email, 'reply-to')).valid)
      .filter((a, _i, all) => all.length > 1 || a.email !== from.email),
    delivered: [...new Set(delivered)],
    subject: (email?.subject ?? event.subject)?.trim() || '(no subject)',
    text: failed ? `${MISSING_BODY} from Resend (${error ?? 'no content'}). Email id: ${event.email_id ?? 'unknown'}]` : text,
    html,
    messageId: normalizeMessageId(email?.message_id ?? event.message_id),
    inReplyTo: normalizeMessageId(header(email, 'in-reply-to')),
    references: parseReferencesHeader(header(email, 'references')),
    automatic: isAutomatic(email),
  };
}

function isAutomatic(email: ReceivedEmail | null): boolean {
  const auto = header(email, 'auto-submitted');
  return Boolean(
    (auto && auto.toLowerCase().trim() !== 'no')
    || header(email, 'x-autoreply')
    || header(email, 'x-autorespond')
    || /^(auto_reply|bulk|junk)$/i.test(header(email, 'precedence')?.trim() ?? ''),
  );
}

interface Mailbox {
  /** Null is the team inbox. */
  userId: string | null;
  workEmail: string | null;
  loginEmail: string | null;
}

const TEAM: Mailbox = { userId: null, workEmail: null, loginEmail: null };

/** Each person addressed gets a copy. Anything for a shared or unknown address goes to the team. */
async function mailboxesFor(db: AdminDb, delivered: string[]): Promise<Mailbox[]> {
  const ours = delivered.filter(isWorkDomain);
  if (ours.length === 0) return [TEAM];
  const { data } = await db.from('users').select('id, email, work_email, is_admin').in('work_email', ours);
  // Someone who has lost ops access can't read their mailbox any more, so their mail goes to the team.
  const owners = (data ?? []).filter((u) => u.is_admin && !isSharedAddress(u.work_email));
  const claimed = new Set(owners.map((u) => String(u.work_email).toLowerCase()));
  const boxes: Mailbox[] = owners.map((u) => ({
    userId: u.id, workEmail: u.work_email, loginEmail: u.email?.toLowerCase() ?? null,
  }));
  if (ours.some((address) => !claimed.has(address))) boxes.push(TEAM);
  return boxes;
}

type ThreadRow = Pick<MailRow, 'id' | 'thread_id' | 'mailbox_user_id' | 'direction' | 'message_id_header' | 'resend_email_id' | 'subject' | 'created_at'>;
const THREAD_COLUMNS = 'id, thread_id, mailbox_user_id, direction, message_id_header, resend_email_id, subject, created_at';

const REF_TOKEN = /ref:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const DAY = 24 * 60 * 60 * 1000;

/** Messages this one answers, best match first. */
async function findParents(db: AdminDb, mail: IncomingMail): Promise<ThreadRow[]> {
  const select = () => db.from('support_requests').select(THREAD_COLUMNS);
  const ids = [...new Set([mail.inReplyTo, ...[...mail.references].reverse()])]
    .filter((id): id is string => Boolean(id) && !/["\\]/.test(id!))
    .slice(0, 20);
  const parents: ThreadRow[] = [];

  if (ids.length > 0) {
    const { data } = await select().in('message_id_header', ids);
    const rows = (data ?? []) as ThreadRow[];
    parents.push(...rows.sort((a, b) => ids.indexOf(a.message_id_header!) - ids.indexOf(b.message_id_header!)));

    const rowIds = ids.map(extractRowIdFromMessageId).filter((id): id is string => Boolean(id));
    if (parents.length === 0 && rowIds.length > 0) {
      parents.push(...(((await select().in('id', rowIds)).data ?? []) as ThreadRow[]));
    }
  }

  // Replies to mail sent from the old panel carry its reference line in the quoted text.
  const token = (mail.text.match(REF_TOKEN) ?? mail.html?.match(REF_TOKEN))?.[1];
  if (parents.length === 0 && token) parents.push(...(((await select().eq('id', token)).data ?? []) as ThreadRow[]));

  if (parents.length === 0 && ids.length > 0) {
    // It answers something, but not a Message-ID we know. The real one may not have been
    // read back yet, so check what we recently sent this person.
    const { data } = await select()
      .eq('direction', 'outbound')
      .ilike('participants', `%${escapeLike(mail.from.email)}%`)
      .gt('created_at', new Date(Date.now() - 90 * DAY).toISOString())
      .order('created_at', { ascending: false })
      .limit(20);
    const recent = (data ?? []) as ThreadRow[];
    const topic = normalizeSubject(mail.subject);
    const sameTopic = recent.filter((r) => topic && normalizeSubject(r.subject) === topic);
    for (const row of sameTopic.slice(0, 5)) {
      if (!row.resend_email_id) continue;
      const real = normalizeMessageId(await fetchSentMessageId(row.resend_email_id));
      if (!real) continue;
      if (real !== row.message_id_header) await db.from('support_requests').update({ message_id_header: real }).eq('id', row.id);
      if (ids.includes(real)) return [row];
    }
    parents.push(...sameTopic.slice(0, 1));
  }
  return parents;
}

/**
 * The thread this belongs to in one mailbox. Answers to a team conversation go
 * out from someone's own address, so what comes back to that address continues
 * the team thread.
 */
function threadFor(box: Mailbox, parents: ThreadRow[]): { rootId: string; mailboxUserId: string | null } | null {
  const match = parents.find((p) => p.mailbox_user_id === box.userId)
    ?? parents.find((p) => p.mailbox_user_id === null);
  return match ? { rootId: match.thread_id ?? match.id, mailboxUserId: match.mailbox_user_id } : null;
}

const MISSING_BODY = "[Keystone couldn't download this message";

/** Fetch text that wasn't there yet when the message arrived. Resend keeps received mail for 30 days. */
export async function recoverMissingBody(db: AdminDb, row: MailRow): Promise<MailRow> {
  const missing = !row.body_html && (!row.body_text?.trim() || row.body_text.startsWith(MISSING_BODY));
  if (row.direction !== 'inbound' || !row.resend_email_id || !missing) return row;
  if (Date.now() - new Date(row.created_at).getTime() > 30 * DAY) return row;
  const { email } = await fetchReceivedEmail(row.resend_email_id, [0]);
  const html = email?.html?.trim() ? email.html : null;
  const text = email?.text?.trim() ? email.text : htmlToText(html);
  if (!html && !text) return row;
  const patch = {
    body_html: html,
    body_text: text,
    last_snippet: snippetOf({ body_html: html, body_text: text }),
    ...(row.attachments?.length ? {} : { attachments: describeReceived(email?.attachments) }),
  };
  await db.from('support_requests').update(patch).eq('id', row.id);
  return { ...row, ...patch };
}

export type InboundResult =
  | { status: 'stored'; ids: string[]; finish: () => Promise<void> }
  | { status: 'duplicate' }
  | { status: 'invalid' }
  | { status: 'failed' };

export async function receiveOpsMail(db: AdminDb, event: InboundEvent): Promise<InboundResult> {
  const emailId = event.email_id || null;
  if (emailId) {
    const { data } = await db.from('support_requests').select('id').eq('resend_email_id', emailId).eq('direction', 'inbound').limit(1);
    if (data?.length) return { status: 'duplicate' };
  }

  const { email, error } = emailId ? await fetchReceivedEmail(emailId) : { email: null, error: 'no email id' };
  const mail = readMail(event, email, error);
  if (!mail) return { status: 'invalid' };

  const attachments = describeReceived(email?.attachments);
  const text = {
    from_email: mail.from.email,
    from_name: mail.from.name,
    participants: participantsText([mail.from, ...mail.to, ...mail.cc]),
    subject: mail.subject,
    body_text: mail.text,
  };
  const [boxes, parents, caught] = await Promise.all([mailboxesFor(db, mail.delivered), findParents(db, mail), spamCheck(db, text)]);
  const now = new Date().toISOString();
  const stored: Array<{ id: string; box: Mailbox; spam: boolean }> = [];
  const usedThreads = new Set<string>();

  for (const box of boxes) {
    const thread = threadFor(box, parents);
    if (thread) {
      // support@ and nick@ on the same reply can lead to one thread. Add it once.
      if (usedThreads.has(thread.rootId)) continue;
      usedThreads.add(thread.rootId);
    }
    // Filters are for new conversations. One that is going on stays where it is, in Spam or out of it.
    const spam = thread ? await isSpamThread(db, thread.rootId) : caught(box.userId);
    const { data, error: insertError } = await db
      .from('support_requests')
      .insert({
        thread_id: thread?.rootId ?? null,
        mailbox_user_id: thread ? thread.mailboxUserId : box.userId,
        direction: 'inbound',
        ...text,
        to_addrs: mail.to,
        cc_addrs: mail.cc,
        reply_to_addrs: mail.replyTo,
        body_html: mail.html,
        attachments,
        message_id_header: mail.messageId,
        in_reply_to: mail.inReplyTo,
        references_header: mail.references.join(' ') || null,
        resend_email_id: emailId,
        status: spam && !thread ? 'spam' : 'open',
        priority: 'normal',
        is_read: false,
        last_snippet: snippetOf({ body_html: mail.html, body_text: mail.text }),
        last_message_at: now,
        last_inbound_at: now,
        created_at: now,
      })
      .select('id')
      .single();

    if (insertError?.code === '23505') continue; // the same webhook, delivered twice at once
    if (insertError || !data) {
      console.error('[ops/mail] could not store a received email:', insertError?.message);
      // Let Resend retry, unless a copy is already in: a retry would be dropped as a duplicate anyway.
      if (stored.length === 0) return { status: 'failed' };
      continue;
    }
    stored.push({ id: data.id, box: thread?.mailboxUserId === null ? TEAM : box, spam });

    if (thread) {
      // An answer brings the conversation back to the inbox, even from Archive or Trash. Spam goes back to Spam.
      await refreshThread(db, thread.rootId, { is_read: false, status: spam ? 'spam' : 'open', trashed_at: null });
      await db.from('support_requests').update({ trashed_at: null }).eq('thread_id', thread.rootId);
    }
  }
  if (stored.length === 0) return { status: 'duplicate' };

  if (!mail.automatic) await logLeadReply(db, mail, now);

  return {
    status: 'stored',
    ids: stored.map((s) => s.id),
    finish: async () => {
      await notify(mail, stored.filter((s) => !s.spam).map((s) => s.box));
      if (emailId && attachments.length > 0) await storeReceivedAttachments(db, emailId, attachments);
    },
  };
}

async function isSpamThread(db: AdminDb, rootId: string): Promise<boolean> {
  const { data } = await db.from('support_requests').select('status').eq('id', rootId).maybeSingle();
  return data?.status === 'spam';
}

/** Lead autopilot stops writing to someone once this event is on their timeline. */
async function logLeadReply(db: AdminDb, mail: IncomingMail, at: string): Promise<void> {
  try {
    const leads = await leadIdsFor(db, [mail.from.email]);
    if (leads.length === 0) return;
    await db.from('lead_contact_events').insert(leads.map((lead) => ({
      lead_id: lead.id, kind: 'email_received', occurred_at: at, notes: mail.subject,
    })));
  } catch (err) {
    console.error('[ops/mail] could not log the reply on the lead:', err);
  }
}

/** Tell people at their login address. Never at @keystoneweb.ca: that would land here again. */
async function notify(mail: IncomingMail, boxes: Mailbox[]): Promise<void> {
  const internal = isWorkDomain(mail.from.email);
  for (const box of boxes) {
    if (internal && (box.userId === null || isSharedAddress(mail.from.email) || mail.from.email === box.workEmail)) continue;
    const recipients = (box.userId === null ? await getOpsAdminEmailList() : [box.loginEmail])
      .filter((e): e is string => Boolean(e) && !isWorkDomain(e!));
    if (recipients.length === 0) continue;
    await sendSupportRequestNotification(
      {
        fromName: mail.from.name,
        fromEmail: mail.from.email,
        subject: mail.subject,
        bodyPreview: mail.text ? mail.text.slice(0, 300) : null,
        mailbox: box.workEmail ?? mail.delivered.find(isWorkDomain) ?? null,
      },
      recipients,
    );
  }
}
