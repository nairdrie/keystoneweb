/** Searches somebody marked as spam. New mail they would find skips the inbox. */
import type { AdminDb, MailboxView } from './identity';
import { matchesSearch } from './search';
import type { MailIdentity } from './types';

/** Remember a search, for the mailboxes it was run in. */
export async function saveSpamFilter(db: AdminDb, me: Pick<MailIdentity, 'userId'>, mailbox: MailboxView, search: string): Promise<void> {
  const mailboxes = mailbox === 'mine' ? [me.userId] : mailbox === 'team' ? [null] : [me.userId, null];
  for (const mailbox_user_id of mailboxes) {
    const { error } = await db.from('ops_mail_filters').insert({ mailbox_user_id, query: search, created_by: me.userId });
    // 23505: it is remembered already.
    if (error && error.code !== '23505') throw new Error(error.message);
  }
}

/** For one new message: whether a filter of this mailbox catches it. */
export async function spamCheck(
  db: AdminDb, message: Parameters<typeof matchesSearch>[0],
): Promise<(mailboxUserId: string | null) => boolean> {
  const { data, error } = await db.from('ops_mail_filters').select('mailbox_user_id, query');
  // Without the filters, mail goes to the inbox. Losing it would be worse.
  if (error) console.error('[ops/mail] could not read the spam filters:', error.message);
  const caught = new Set((data ?? []).filter((f) => matchesSearch(message, f.query)).map((f) => f.mailbox_user_id as string | null));
  return (mailboxUserId) => caught.has(mailboxUserId);
}
