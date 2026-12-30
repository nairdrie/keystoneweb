import { NextRequest, NextResponse } from 'next/server';
import { DRAFT_COLUMNS } from '@/lib/ops/mail/drafts';
import { htmlToText, snippetOf } from '@/lib/ops/mail/html';
import { mailboxFilter, requireMailUser, type AdminDb, type MailboxView } from '@/lib/ops/mail/identity';
import { cleanSearch, containsFilter, searchFilter } from '@/lib/ops/mail/search';
import { THREAD_FOLDERS, findThreads, threadsIn, type ThreadFolder } from '@/lib/ops/mail/threads';
import type { DraftAttachment, MailAddress, MailIdentity, MailRow } from '@/lib/ops/mail/types';

const FOLDERS = [...THREAD_FOLDERS, 'sent', 'drafts'] as const;

const PAGE_SIZE = 50;

const LIST_COLUMNS =
  'id, thread_id, mailbox_user_id, direction, from_email, from_name, to_addrs, subject, last_snippet, status, priority, '
  + 'is_read, message_count, last_message_at, attachments, created_at';

type ListRow = Pick<
  MailRow,
  'id' | 'thread_id' | 'mailbox_user_id' | 'direction' | 'from_email' | 'from_name' | 'to_addrs' | 'subject' | 'last_snippet'
  | 'status' | 'priority' | 'is_read' | 'message_count' | 'last_message_at' | 'attachments' | 'created_at'
>;

/**
 * GET ?folder=inbox|sent|drafts|archive|spam|trash&mailbox=all|mine|team&q=&page=
 * One page of a folder, how many it holds in all, and the counts for the sidebar.
 */
export async function GET(request: NextRequest) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;

  const params = request.nextUrl.searchParams;
  const folder = FOLDERS.find((f) => f === params.get('folder')) ?? 'inbox';
  const mailbox = (['all', 'mine', 'team'] as const).find((m) => m === params.get('mailbox')) ?? 'all';
  const search = cleanSearch(params.get('q'));
  const page = Math.max(0, Math.min(200, parseInt(params.get('page') ?? '0', 10) || 0));

  const [list, unreadMine, unreadTeam, draftCount] = await Promise.all([
    folder === 'drafts' ? listDrafts(db, me, search, page) : listThreads(db, me, folder, mailbox, search, page),
    countUnread(db, me, 'mine'),
    countUnread(db, me, 'team'),
    db.from('ops_email_drafts').select('id', { count: 'exact', head: true }).eq('user_id', me.userId).then((r) => r.count ?? 0),
  ]);
  if ('error' in list) {
    console.error('[ops/mail/threads]', list.error);
    return NextResponse.json({ error: "Couldn't load your mail." }, { status: 500 });
  }

  return NextResponse.json({ ...list, counts: { unreadMine, unreadTeam, drafts: draftCount } });
}

async function countUnread(db: AdminDb, me: MailIdentity, view: MailboxView): Promise<number> {
  const { count } = await db
    .from('support_requests')
    .select('id', { count: 'exact', head: true })
    .is('thread_id', null)
    .is('trashed_at', null)
    .not('last_inbound_at', 'is', null)
    .in('status', ['open', 'in_progress'])
    .eq('is_read', false)
    .or(mailboxFilter(me, view));
  return count ?? 0;
}

async function listThreads(db: AdminDb, me: MailIdentity, folder: ThreadFolder | 'sent', mailbox: MailboxView, search: string | null, page: number) {
  const from = page * PAGE_SIZE;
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
      const found = await findThreads(db, me, { folder, mailbox, search });
      total = found.length;
      ids = found.slice(from, from + PAGE_SIZE + 1).map((t) => t.id);
    } catch (err) {
      return { error: (err as Error).message };
    }
    if (ids.length === 0) return { threads: [], hasMore: false, total };
    const { data, error } = await threadsIn(db, me, folder, mailbox, LIST_COLUMNS).in('id', ids);
    if (error) return { error: error.message };
    rows = ((data ?? []) as unknown as ListRow[]).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  } else {
    const [{ data, error }, { count }] = await Promise.all([
      threadsIn(db, me, folder, mailbox, LIST_COLUMNS).order('last_message_at', { ascending: false }).range(from, from + PAGE_SIZE),
      threadsIn(db, me, folder, mailbox, 'id', { count: 'exact', head: true }),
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

interface DraftRow {
  id: string;
  mode: string;
  parent_id: string | null;
  to_text: string;
  cc_text: string;
  bcc_text: string;
  subject: string;
  body_html: string;
  attachments: DraftAttachment[];
  updated_at: string;
}

async function listDrafts(db: AdminDb, me: MailIdentity, search: string | null, page: number) {
  const from = page * PAGE_SIZE;
  const drafts = (columns: string, options?: { count: 'exact'; head: true }) => {
    const query = db.from('ops_email_drafts').select(columns, options).eq('user_id', me.userId);
    return search ? query.or(containsFilter(['subject', 'to_text', 'cc_text', 'body_html'], search)) : query;
  };
  const [{ data, error }, { count }] = await Promise.all([
    drafts(DRAFT_COLUMNS).order('updated_at', { ascending: false }).range(from, from + PAGE_SIZE),
    drafts('id', { count: 'exact', head: true }),
  ]);
  if (error) return { error: error.message };
  const rows = (data ?? []) as unknown as DraftRow[];
  return {
    hasMore: rows.length > PAGE_SIZE,
    total: count ?? 0,
    threads: rows.slice(0, PAGE_SIZE).map((d) => ({
      key: d.id,
      id: d.id,
      kind: 'draft' as const,
      who: d.to_text ? `To: ${formatShort(d.to_text)}` : 'No recipient yet',
      email: d.to_text,
      subject: d.subject,
      snippet: htmlToText(d.body_html).replace(/\s+/g, ' ').slice(0, 180),
      status: 'draft',
      priority: 'normal',
      unread: false,
      count: 1,
      at: d.updated_at,
      team: false,
      hasFiles: (d.attachments ?? []).length > 0,
    })),
  };
}

function formatShort(list: string): string {
  return list.length > 80 ? `${list.slice(0, 80)}…` : list;
}
