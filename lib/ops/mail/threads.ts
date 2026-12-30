/** Conversations by folder, and changing many of them at once. */
import { removeFiles } from './attachments';
import { mailboxFilter, type AdminDb, type MailboxView } from './identity';
import { searchFilter } from './search';
import type { MailIdentity, MailRow } from './types';

/** The folders that hold conversations. Sent lists single messages, and Drafts has its own table. */
export const THREAD_FOLDERS = ['inbox', 'archive', 'spam', 'trash'] as const;
export type ThreadFolder = (typeof THREAD_FOLDERS)[number];

export const BULK_ACTIONS = ['trash', 'untrash', 'spam', 'unspam', 'delete'] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];

/** Where each action can be used. Deleting for good is only possible from Trash. */
export const ACTION_FOLDERS: Record<BulkAction, readonly ThreadFolder[]> = {
  trash: ['inbox', 'archive', 'spam'],
  untrash: ['trash'],
  spam: ['inbox', 'archive'],
  unspam: ['spam'],
  delete: ['trash'],
};

const FOLDER_STATUS: Record<Exclude<ThreadFolder, 'trash'>, string[]> = {
  inbox: ['open', 'in_progress'],
  archive: ['resolved', 'closed'],
  spam: ['spam'],
};

type Reader = Pick<MailIdentity, 'userId'>;

/** The first message of every conversation in a folder that this person can read. */
export function threadsIn(
  db: AdminDb, me: Reader, folder: ThreadFolder, mailbox: MailboxView, columns: string, options?: { count: 'exact'; head: true },
) {
  const query = db.from('support_requests').select(columns, options).is('thread_id', null).or(mailboxFilter(me, mailbox));
  if (folder === 'trash') return query.not('trashed_at', 'is', null);
  return query.is('trashed_at', null).not('last_inbound_at', 'is', null).in('status', FOLDER_STATUS[folder]);
}

// Supabase returns at most 1000 rows per request, and ids travel in the URL.
const ROWS_PER_READ = 1000;
const IDS_PER_REQUEST = 100;
const REQUESTS_AT_ONCE = 4;

type Result = { data: unknown; error: { message: string } | null };

async function readAll<T>(read: (from: number, to: number) => PromiseLike<Result>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await read(rows.length, rows.length + ROWS_PER_READ - 1);
    if (error) throw new Error(error.message);
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < ROWS_PER_READ) return rows;
  }
}

async function inChunks<T>(ids: string[], run: (chunk: string[]) => Promise<T>): Promise<T[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) chunks.push(ids.slice(i, i + IDS_PER_REQUEST));
  const results: T[] = [];
  for (let i = 0; i < chunks.length; i += REQUESTS_AT_ONCE) {
    results.push(...await Promise.all(chunks.slice(i, i + REQUESTS_AT_ONCE).map(run)));
  }
  return results;
}

async function must(request: PromiseLike<{ error: { message: string } | null }>): Promise<void> {
  const { error } = await request;
  if (error) throw new Error(error.message);
}

export interface ThreadRef {
  id: string;
  last_message_at: string;
}

/**
 * Every conversation in a folder, newest first: all of them, the ones a search
 * finds, or those of `ids` that are really there. Not one page, the whole set.
 */
export async function findThreads(
  db: AdminDb, me: Reader, view: { folder: ThreadFolder; mailbox: MailboxView; search?: string | null; ids?: string[]; unreadOnly?: boolean },
): Promise<ThreadRef[]> {
  const { folder, mailbox, search, ids, unreadOnly } = view;
  const threads = () => {
    const query = threadsIn(db, me, folder, mailbox, 'id, last_message_at');
    return unreadOnly ? query.eq('is_read', false) : query;
  };
  const byId = async (wanted: string[]) => (await inChunks(wanted, (chunk) =>
    readAll<ThreadRef>((from, to) => threads().in('id', chunk).order('id').range(from, to)))).flat();

  let found: ThreadRef[];
  if (ids) {
    found = await byId([...new Set(ids)]);
  } else {
    // Oldest first, so mail arriving halfway through doesn't shift the pages.
    const [first, replies] = await Promise.all([
      readAll<ThreadRef>((from, to) => {
        const query = threads();
        return (search ? query.or(searchFilter(search)) : query).order('created_at').order('id').range(from, to);
      }),
      // A match anywhere in a conversation finds the conversation.
      search
        ? readAll<{ thread_id: string }>((from, to) => db
            .from('support_requests')
            .select('thread_id')
            .not('thread_id', 'is', null)
            .or(mailboxFilter(me, mailbox))
            .or(searchFilter(search))
            .order('created_at')
            .order('id')
            .range(from, to))
        : [],
    ]);
    const known = new Set(first.map((t) => t.id));
    found = [...first, ...await byId([...new Set(replies.map((r) => r.thread_id))].filter((id) => !known.has(id)))];
  }
  const newestFirst = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
  return found.sort((a, b) => newestFirst(a.last_message_at, b.last_message_at) || newestFirst(a.id, b.id));
}

/**
 * The conversations somebody ticked: `ids`, or with `all` everything in the view
 * except `ids`. Then `before` leaves out what arrived after the list was shown.
 */
export async function selectedThreads(
  db: AdminDb, me: Reader,
  view: { folder: ThreadFolder; mailbox: MailboxView; search: string | null },
  selection: { all: false; ids: string[] } | { all: true; ids: string[]; before: number },
): Promise<string[]> {
  if (!selection.all) return (await findThreads(db, me, { ...view, ids: selection.ids })).map((t) => t.id);
  const except = new Set(selection.ids);
  return (await findThreads(db, me, view))
    .filter((t) => !except.has(t.id) && Date.parse(t.last_message_at) <= selection.before)
    .map((t) => t.id);
}

/** Do one thing to many conversations. `ids` must come from `selectedThreads`, which checks who may read them. */
export async function changeThreads(db: AdminDb, ids: string[], action: BulkAction): Promise<void> {
  if (action === 'delete') return deleteThreads(db, ids);
  const now = new Date().toISOString();
  const patch = {
    trash: { trashed_at: now },
    untrash: { trashed_at: null },
    spam: { status: 'spam' },
    unspam: { status: 'open' },
  }[action];
  await inChunks(ids, async (chunk) => {
    await must(db.from('support_requests').update({ ...patch, updated_at: now }).in('id', chunk));
    // Replies follow, so mail in a binned conversation leaves Sent as well.
    if ('trashed_at' in patch) await must(db.from('support_requests').update(patch).in('thread_id', chunk));
  });
}

type FileOwner = Pick<MailRow, 'direction' | 'resend_email_id' | 'attachments'>;

/** Remove conversations and their files for good. */
export async function deleteThreads(db: AdminDb, ids: string[]): Promise<void> {
  await inChunks(ids, async (chunk) => {
    const withFiles = (column: 'id' | 'thread_id') => readAll<FileOwner>((from, to) => db
      .from('support_requests')
      .select('direction, resend_email_id, attachments')
      .in(column, chunk)
      .neq('attachments', '[]')
      .order('id')
      .range(from, to));
    const messages = [...await withFiles('id'), ...await withFiles('thread_id')];

    // Replies first: if this stops halfway, what is left is still a conversation.
    await must(db.from('support_requests').delete().in('thread_id', chunk));
    await must(db.from('support_requests').delete().in('id', chunk));

    // Someone else can hold a copy of the same received email, with the same files.
    const received = messages.flatMap((m) => (m.direction === 'inbound' && m.resend_email_id ? [m.resend_email_id] : []));
    const copies = await inChunks([...new Set(received)], (emails) => readAll<{ resend_email_id: string }>((from, to) => db
      .from('support_requests').select('resend_email_id').in('resend_email_id', emails).order('id').range(from, to)));
    const kept = new Set(copies.flat().map((c) => c.resend_email_id));
    const unused = messages
      .filter((m) => m.direction !== 'inbound' || !m.resend_email_id || !kept.has(m.resend_email_id))
      .flatMap((m) => m.attachments.flatMap((a) => (a.path ? [a.path] : [])));
    await inChunks(unused, (paths) => removeFiles(db, paths));
  });
}
