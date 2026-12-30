import { NextRequest, NextResponse } from 'next/server';
import { DRAFT_COLUMNS } from '@/lib/ops/mail/drafts';
import { htmlToText } from '@/lib/ops/mail/html';
import { mailboxFilter, requireMailUser, type AdminDb, type MailboxView } from '@/lib/ops/mail/identity';
import { PAGE_SIZE, listThreads } from '@/lib/ops/mail/list';
import { cleanSearch, containsFilter } from '@/lib/ops/mail/search';
import { THREAD_FOLDERS } from '@/lib/ops/mail/threads';
import type { DraftAttachment, MailIdentity } from '@/lib/ops/mail/types';

const FOLDERS = [...THREAD_FOLDERS, 'sent', 'drafts'] as const;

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
