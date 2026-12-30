/** One page of a mail folder, as the ops panel and the MCP email tools show it. */
import { snippetOf } from './html';
import type { AdminDb, MailboxView } from './identity';
import { searchFilter } from './search';
import { findThreads, threadsIn, type ThreadFolder } from './threads';
import type { MailAddress, MailIdentity, MailRow } from './types';

export const PAGE_SIZE = 50;

const LIST_COLUMNS =
  'id, thread_id, mailbox_user_id, direction, from_email, from_name, to_addrs, subject, last_snippet, status, priority, '
  + 'is_read, message_count, last_message_at, attachments, created_at';

type ListRow = Pick<
  MailRow,
  'id' | 'thread_id' | 'mailbox_user_id' | 'direction' | 'from_email' | 'from_name' | 'to_addrs' | 'subject' | 'last_snippet'
  | 'status' | 'priority' | 'is_read' | 'message_count' | 'last_message_at' | 'attachments' | 'created_at'
>;

/** One page of a folder. Pages start at 0. `unreadOnly` doesn't apply to Sent. */
export async function listThreads(
  db: AdminDb, me: MailIdentity, folder: ThreadFolder | 'sent', mailbox: MailboxView, search: string | null, page: number, unreadOnly = false,
) {
  const from = page * PAGE_SIZE;
  const inFolder = (columns: string, options?: { count: 'exact'; head: true }) => {
    const query = threadsIn(db, me, folder as ThreadFolder, mailbox, columns, options);
    return unreadOnly ? query.eq('is_read', false) : query;
  };
  let rows: ListRow[];
  let total: number;

  if (folder === 'sent') {
    // Mine, plus team mail nobody signed: lead autopilot, and replies from before Sent existed.
    const sent = (columns: string, options?: { count: 'exact'; head: true }) => {
      const query = db
        .from('support_requests')
        .select(columns, options)
        .eq('direction', 'outbound')
        .is('trashed_at', null)
        .or(`sent_by_user_id.eq.${me.userId},and(sent_by_user_id.is.null,mailbox_user_id.is.null)`);
      return search ? query.or(searchFilter(search)) : query;
    };
    const [{ data, error }, { count }] = await Promise.all([
      sent(LIST_COLUMNS).order('created_at', { ascending: false }).range(from, from + PAGE_SIZE),
      sent('id', { count: 'exact', head: true }),
    ]);
    if (error) return { error: error.message };
    rows = (data ?? []) as unknown as ListRow[];
    total = count ?? 0;
  } else if (search) {
    let ids: string[];
    try {
      const found = await findThreads(db, me, { folder, mailbox, search, unreadOnly });
      total = found.length;
      ids = found.slice(from, from + PAGE_SIZE + 1).map((t) => t.id);
    } catch (err) {
      return { error: (err as Error).message };
    }
    if (ids.length === 0) return { threads: [], hasMore: false, total };
    const { data, error } = await inFolder(LIST_COLUMNS).in('id', ids);
    if (error) return { error: error.message };
    rows = ((data ?? []) as unknown as ListRow[]).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  } else {
    const [{ data, error }, { count }] = await Promise.all([
      inFolder(LIST_COLUMNS).order('last_message_at', { ascending: false }).range(from, from + PAGE_SIZE),
      inFolder('id', { count: 'exact', head: true }),
    ]);
    if (error) return { error: error.message };
    rows = (data ?? []) as unknown as ListRow[];
    total = count ?? 0;
  }

  const hasMore = rows.length > PAGE_SIZE;
  rows = rows.slice(0, PAGE_SIZE);

  const rootIds = rows.filter((r) => !r.thread_id && r.message_count > 1).map((r) => r.id);
  const noSnippet = rows.filter((r) => r.last_snippet === null).map((r) => r.id);
  const [withFiles, bodies] = await Promise.all([
    rootIds.length && folder !== 'sent'
      ? db.from('support_requests').select('thread_id').in('thread_id', rootIds).neq('attachments', '[]')
      : Promise.resolve({ data: [] as Array<{ thread_id: string }> }),
    // Change requests from the site editor are written without a snippet.
    noSnippet.length
      ? db.from('support_requests').select('id, body_text, body_html').in('id', noSnippet)
      : Promise.resolve({ data: [] as Array<Pick<MailRow, 'id' | 'body_text' | 'body_html'>> }),
  ]);
  const fileThreads = new Set((withFiles.data ?? []).map((r) => r.thread_id as string));
  const snippets = new Map((bodies.data ?? []).map((r) => [r.id as string, snippetOf(r)]));

  return {
    hasMore,
    total,
    threads: rows.map((r) => ({
      key: r.id,
      id: r.thread_id ?? r.id,
      kind: 'thread' as const,
      // Something we sent is listed by who it went to.
      who: r.direction === 'outbound' ? `To: ${names(r.to_addrs)}` : r.from_name || r.from_email,
      email: r.direction === 'outbound' ? r.to_addrs?.[0]?.email ?? '' : r.from_email,
      subject: r.subject,
      snippet: r.last_snippet ?? snippets.get(r.id) ?? '',
      status: r.status,
      priority: r.priority,
      unread: folder !== 'sent' && !r.is_read,
      count: folder === 'sent' ? 1 : r.message_count,
      at: folder === 'sent' ? r.created_at : r.last_message_at,
      team: r.mailbox_user_id === null,
      hasFiles: (r.attachments ?? []).some((a) => !a.inline) || fileThreads.has(r.id),
    })),
  };
}

function names(list: MailAddress[] | null): string {
  return (list ?? []).map((a) => a.name || a.email).join(', ') || '(nobody)';
}
