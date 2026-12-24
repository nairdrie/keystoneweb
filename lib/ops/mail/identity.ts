import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/db/supabase-admin';
import { nameFromEmail } from '@/lib/email/signature';
import { requireOpsAccess, type OpsAccessContext } from '@/lib/ops/access';
import type { MailIdentity, MailRow } from './types';

export type AdminDb = ReturnType<typeof createAdminClient>;

export async function getMailIdentity(db: AdminDb, access: OpsAccessContext): Promise<MailIdentity> {
  const { data, error } = await db
    .from('users')
    .select('work_email, work_name')
    .eq('id', access.userId)
    .maybeSingle();
  if (error) console.error('[ops/mail] could not read the work email:', error.message);

  const workEmail = (data?.work_email as string | null)?.toLowerCase().trim() || null;
  return {
    userId: access.userId,
    workEmail,
    displayName: (data?.work_name as string | null)?.trim() || nameFromEmail(workEmail ?? access.userEmail ?? ''),
  };
}

/** For API routes: the signed-in admin, or the response to send back. */
export async function requireMailUser(): Promise<
  { db: AdminDb; me: MailIdentity; response?: undefined } | { response: NextResponse; db?: undefined; me?: undefined }
> {
  const access = await requireOpsAccess();
  if (!access) return { response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
  const db = createAdminClient();
  return { db, me: await getMailIdentity(db, access) };
}

type Scope = Pick<MailIdentity, 'userId'>;

/** Everyone sees their own mailbox and the shared team inbox, never each other's mail. */
export function canReadMail(who: Scope, row: Pick<MailRow, 'mailbox_user_id'>): boolean {
  return row.mailbox_user_id === who.userId || row.mailbox_user_id === null;
}

export type MailboxView = 'all' | 'mine' | 'team';

/** The same rule as `canReadMail`, as a PostgREST filter for `.or()`. */
export function mailboxFilter(who: Scope, view: MailboxView = 'all'): string {
  const mine = `mailbox_user_id.eq.${who.userId}`;
  if (view === 'mine') return mine;
  return view === 'team' ? 'mailbox_user_id.is.null' : `${mine},mailbox_user_id.is.null`;
}

export const MAIL_COLUMNS =
  'id, thread_id, mailbox_user_id, sent_by_user_id, direction, from_email, from_name, to_addrs, cc_addrs, bcc_addrs, '
  + 'reply_to_addrs, participants, subject, body_text, body_html, attachments, message_id_header, in_reply_to, references_header, '
  + 'resend_email_id, status, priority, notes, is_read, message_count, last_snippet, last_message_at, last_inbound_at, trashed_at, '
  + 'created_at, updated_at';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** One message, or null when it doesn't exist or isn't this person's to read. */
export async function readMessage(db: AdminDb, who: Scope, id: unknown): Promise<MailRow | null> {
  if (!isUuid(id)) return null;
  const { data } = await db.from('support_requests').select(MAIL_COLUMNS).eq('id', id).maybeSingle();
  const row = data as unknown as MailRow | null;
  return row && canReadMail(who, row) ? row : null;
}
