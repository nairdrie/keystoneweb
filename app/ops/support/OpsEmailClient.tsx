'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Archive, ArrowLeft, FileEdit, FolderOpen, Forward, Inbox, Loader2, Mail, MailOpen, Paperclip, Plus, RefreshCw,
  Reply, ReplyAll, RotateCcw, Search, Send, Settings, ShieldAlert, StickyNote, Trash2, X,
} from 'lucide-react';
import { formatAddressList, hasOtherRecipients, replyRecipients, subjectFor } from '@/lib/ops/mail/addresses';
import MailComposer from '@/app/ops/email/MailComposer';
import MailComposerDialog from '@/app/ops/email/MailComposerDialog';
import MailMessage, { initialOf } from '@/app/ops/email/MailMessage';
import MailSettings from '@/app/ops/email/MailSettings';
import MarkSpamDialog from '@/app/ops/email/MarkSpamDialog';
import SpamFilters from '@/app/ops/email/SpamFilters';
import {
  conversations, mailApi, shortDate,
  type BulkAction, type ComposeMode, type ComposeStart, type Counts, type Folder, type ListItem, type MailIdentity, type MailboxChoice, type Message,
  type SavedDraft, type Thread,
} from '@/app/ops/email/mail-client';

const FOLDERS: { id: Folder; label: string; icon: React.ComponentType<{ className?: string }>; empty: string }[] = [
  { id: 'inbox', label: 'Inbox', icon: Inbox, empty: 'Your inbox is empty.' },
  { id: 'drafts', label: 'Drafts', icon: FileEdit, empty: 'No drafts.' },
  { id: 'sent', label: 'Sent', icon: Send, empty: "You haven't sent anything yet." },
  { id: 'archive', label: 'Archive', icon: Archive, empty: 'Nothing archived.' },
  { id: 'spam', label: 'Spam', icon: ShieldAlert, empty: 'No spam.' },
  { id: 'trash', label: 'Trash', icon: Trash2, empty: 'Trash is empty.' },
];

const MAILBOXES: { id: MailboxChoice; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'mine', label: 'Mine' },
  { id: 'team', label: 'Team' },
];

const STATUS_LABEL: Record<string, string> = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved', closed: 'Closed' };
const PRIORITY_COLOR: Record<string, string> = { urgent: 'text-red-400', high: 'text-orange-400', low: 'text-gray-600' };
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const CHECK_MAIL_MS = 2 * 60 * 1000;

const COMPOSE_TITLE: Record<ComposeMode, string> = { new: 'New message', reply: 'Reply', reply_all: 'Reply all', forward: 'Forward' };

/** What the list on screen is showing. Changing many at once goes by this, so it can only touch what was shown. */
interface Listed {
  folder: Folder;
  mailbox: MailboxChoice;
  search: string;
  /** On every page, not just the ones loaded. */
  total: number;
  /** When the newest one last got mail. */
  newest?: string;
}

/** Ticked conversations: `ids`, or with `all` everything in the list except `ids`. */
interface Selection {
  all: boolean;
  ids: ReadonlySet<string>;
}

const NOTHING: Selection = { all: false, ids: new Set() };

const BULK_BUTTONS: Partial<Record<Folder, { action: BulkAction; label: string; icon: React.ComponentType<{ className?: string }> }[]>> = {
  inbox: [{ action: 'trash', label: 'Delete', icon: Trash2 }, { action: 'spam', label: 'Mark as spam', icon: ShieldAlert }],
  archive: [{ action: 'trash', label: 'Delete', icon: Trash2 }, { action: 'spam', label: 'Mark as spam', icon: ShieldAlert }],
  spam: [{ action: 'trash', label: 'Delete', icon: Trash2 }, { action: 'unspam', label: 'Not spam', icon: Inbox }],
  trash: [{ action: 'delete', label: 'Delete for good', icon: Trash2 }, { action: 'untrash', label: 'Put back', icon: RotateCcw }],
};

const BULK_DONE: Record<BulkAction, string> = {
  trash: 'moved to Trash', untrash: 'taken out of Trash', spam: 'moved to Spam', unspam: 'moved to the Inbox', delete: 'deleted for good',
};

/** Links from the overview and older bookmarks use ?status=. */
function folderFrom(params: URLSearchParams): Folder {
  const folder = FOLDERS.find((f) => f.id === params.get('folder'));
  if (folder) return folder.id;
  return ['resolved', 'closed'].includes(params.get('status') ?? '') ? 'archive' : 'inbox';
}

function draftStart(draft: SavedDraft, original: Message | null): ComposeStart {
  return {
    mode: draft.parent_id ? draft.mode : 'new',
    parentId: draft.parent_id,
    to: draft.to_text,
    cc: draft.cc_text,
    bcc: draft.bcc_text,
    subject: draft.subject,
    html: draft.body_html,
    attachments: draft.attachments,
    draftId: draft.id,
    original,
  };
}

export default function OpsEmailClient({ identity: initialIdentity, loginEmail }: { identity: MailIdentity; loginEmail: string | null }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [identity, setIdentity] = useState(initialIdentity);
  const [showSettings, setShowSettings] = useState(false);

  const [folder, setFolder] = useState<Folder>(() => folderFrom(searchParams));
  const [mailbox, setMailbox] = useState<MailboxChoice>('all');
  const [search, setSearch] = useState(searchParams.get('q') ?? '');
  const [searchInput, setSearchInput] = useState(searchParams.get('q') ?? '');
  const [items, setItems] = useState<ListItem[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [counts, setCounts] = useState<Counts>({ unreadMine: 0, unreadTeam: 0, drafts: 0 });
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [showFolders, setShowFolders] = useState(false);

  const [listed, setListed] = useState<Listed | null>(null);
  const [selection, setSelection] = useState<Selection>(NOTHING);
  const [working, setWorking] = useState<BulkAction | null>(null);
  const [askSpam, setAskSpam] = useState(false);

  const [activeId, setActiveId] = useState<string | null>(searchParams.get('id'));
  const [thread, setThread] = useState<Thread | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [threadLoading, setThreadLoading] = useState(Boolean(activeId));
  const [threadError, setThreadError] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [showNotes, setShowNotes] = useState(false);

  // An answer sits in its conversation; a new message has its own window.
  const [answer, setAnswer] = useState<{ key: number; start: ComposeStart } | null>(null);
  const [compose, setCompose] = useState<{ key: number; start: ComposeStart } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const nextKey = useRef(1);
  const bottomRef = useRef<HTMLDivElement>(null);

  // ── The list ──────────────────────────────────────────────────────────────

  const listRequest = useRef(0);
  const loadList = useCallback(async (upTo = 0, quiet = false) => {
    const request = ++listRequest.current;
    const params = new URLSearchParams({ folder, mailbox, page: String(upTo) });
    if (search) params.set('q', search);
    const res = await mailApi<{ threads: ListItem[]; hasMore: boolean; total: number; counts: Counts }>(`threads?${params}`);
    if (request !== listRequest.current) return; // a newer folder or search has taken over
    setLoading(false);
    if (res.error !== null) {
      if (!quiet) setListError(res.error);
      return;
    }
    setListError(null);
    setPage(upTo);
    setHasMore(res.data.hasMore);
    setCounts(res.data.counts);
    if (upTo === 0) {
      setListed({ folder, mailbox, search, total: res.data.total, newest: res.data.threads[0]?.at });
      setSelection(NOTHING);
    }
    setItems((prev) => {
      if (upTo === 0) return res.data.threads;
      const known = new Set(prev.map((i) => i.key));
      return [...prev, ...res.data.threads.filter((i) => !known.has(i.key))];
    });
  }, [folder, mailbox, search]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- it only sets state once the server has answered
  useEffect(() => { void loadList(); }, [loadList]);
  const refreshList = useCallback(() => void loadList(0, true), [loadList]);

  // For work that finishes later: by then another folder or search can be open.
  const latestLoad = useRef(loadList);
  useEffect(() => { latestLoad.current = loadList; }, [loadList]);

  function reload(upTo = 0) {
    setLoading(true);
    void loadList(upTo);
  }

  // ── Ticking conversations ─────────────────────────────────────────────────

  const total = listed?.total ?? 0;
  const selected = selection.all ? total - selection.ids.size : selection.ids.size;
  // Between choosing another folder or search and its answer, the old list is still on screen.
  const settled = listed?.folder === folder && listed.mailbox === mailbox && listed.search === search;
  const bulkButtons = BULK_BUTTONS[folder];
  const isSelected = (id: string) => selection.ids.has(id) !== selection.all;

  function toggle(id: string) {
    setSelection(({ all, ids }) => {
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      return { all, ids: next };
    });
  }

  async function changeSelected(action: BulkAction, remember = false) {
    if (!listed) return;
    setWorking(action);
    if (activeId && isSelected(thread?.id ?? activeId)) closeThread();
    const res = await mailApi<{ changed: number }>('threads/bulk', {
      method: 'POST',
      body: {
        action, folder: listed.folder, mailbox: listed.mailbox, q: listed.search, before: listed.newest,
        all: selection.all, ids: [...selection.ids], remember,
      },
    });
    setAskSpam(false);
    if (res.error !== null) {
      setWorking(null);
      setNotice(res.error);
      return;
    }
    setNotice(`${conversations(res.data.changed)} ${BULK_DONE[action]}.${remember ? ` New mail matching “${listed.search}” will go there too.` : ''}`);
    await latestLoad.current();
    setWorking(null);
  }

  function startBulk(action: BulkAction) {
    if (action === 'spam' && listed?.search) return setAskSpam(true);
    const what = conversations(selected);
    // Deleting for good can't be undone, and "all" reaches past what is on screen.
    if (action === 'delete' && !window.confirm(`Delete ${what} for good? This cannot be undone.`)) return;
    if (action === 'trash' && selection.all && !window.confirm(`Move ${what} to Trash?`)) return;
    if (action === 'spam' && selection.all && !window.confirm(`Mark ${what} as spam?`)) return;
    void changeSelected(action);
  }

  // Check for new mail while the page is in view, and when coming back to it. Not while
  // something is ticked: the list would start over and lose it.
  useEffect(() => {
    const check = () => { if (document.visibilityState === 'visible' && page === 0 && selected === 0) refreshList(); };
    const timer = setInterval(check, CHECK_MAIL_MS);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refreshList, page, selected]);

  // The navigation shows this number too, and only the server can redraw it.
  const unread = counts.unreadMine + counts.unreadTeam;
  const shownUnread = useRef<number | null>(null);
  useEffect(() => {
    if (loading) return;
    if (shownUnread.current !== null && shownUnread.current !== unread) router.refresh();
    shownUnread.current = unread;
  }, [loading, unread, router]);

  // Keep the address bar in step, without asking the server for the page again.
  useEffect(() => {
    const params = new URLSearchParams();
    if (folder !== 'inbox') params.set('folder', folder);
    if (activeId) params.set('id', activeId);
    if (search) params.set('q', search);
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
  }, [folder, activeId, search]);

  // ── The open conversation ─────────────────────────────────────────────────

  const threadRequest = useRef(0);
  const loadThread = useCallback(async (id: string, quiet = false): Promise<Message[] | null> => {
    const request = ++threadRequest.current;
    const res = await mailApi<{ thread: Thread; messages: Message[] }>(`threads/${id}`);
    if (request !== threadRequest.current) return null;
    setThreadLoading(false);
    if (res.error !== null) {
      setThreadError(res.error);
      return null;
    }
    setThreadError(null);
    setThread(res.data.thread);
    setMessages(res.data.messages);
    if (!quiet) {
      setNotes(res.data.thread.notes ?? '');
      setShowNotes(Boolean(res.data.thread.notes));
    }
    // Opening it marked it read.
    setItems((prev) => {
      const item = prev.find((i) => i.kind === 'thread' && i.id === res.data.thread.id && i.unread);
      if (item) setCounts((c) => (item.team ? { ...c, unreadTeam: Math.max(0, c.unreadTeam - 1) } : { ...c, unreadMine: Math.max(0, c.unreadMine - 1) }));
      return item ? prev.map((i) => (i === item ? { ...i, unread: false } : i)) : prev;
    });
    return res.data.messages;
  }, []);

  // Opened from a link, such as the overview's.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const id = searchParams.get('id');
    // eslint-disable-next-line react-hooks/set-state-in-effect -- it only sets state once the server has answered
    if (id) void loadThread(id);
  }, [loadThread, searchParams]);

  /** Switch to another conversation. */
  function showThread(id: string) {
    setAnswer(null);
    setActiveId(id);
    setThread(null);
    setMessages([]);
    setThreadError(null);
    setThreadLoading(true);
    return loadThread(id);
  }

  function closeThread() {
    threadRequest.current++;
    setActiveId(null);
    setThread(null);
    setMessages([]);
    setAnswer(null);
    setThreadError(null);
  }

  async function openItem(item: ListItem) {
    if (item.kind === 'thread') {
      if (item.id === activeId && thread) return;
      await showThread(item.id);
      return;
    }
    const res = await mailApi<{ draft: SavedDraft }>(`drafts/${item.id}`);
    if (res.error !== null) {
      setNotice(res.error);
      refreshList();
      return;
    }
    const { draft } = res.data;
    if (!draft.parent_id) {
      setCompose({ key: nextKey.current++, start: draftStart(draft, null) });
      return;
    }
    const loaded = await showThread(draft.parent_id);
    const original = loaded?.find((m) => m.id === draft.parent_id) ?? null;
    if (loaded) setAnswer({ key: nextKey.current++, start: draftStart(draft, original) });
  }

  function switchFolder(next: Folder) {
    closeThread();
    setSelection(NOTHING);
    setShowFolders(false);
    if (next === folder) return reload();
    setItems([]);
    setLoading(true);
    setFolder(next);
  }

  function runSearch(next: string) {
    closeThread();
    setSelection(NOTHING);
    setSearchInput(next);
    if (next === search) return reload();
    setLoading(true);
    setSearch(next);
  }

  async function change(patch: { status?: string; priority?: string; notes?: string; unread?: boolean; trashed?: boolean }, leave = false) {
    if (!thread) return;
    const res = await mailApi<{ thread: Thread }>(`threads/${thread.id}`, { method: 'PATCH', body: patch });
    if (res.error !== null) {
      setNotice(res.error);
      return;
    }
    if (leave) closeThread();
    else setThread(res.data.thread);
    refreshList();
  }

  async function deleteForever() {
    if (!thread || !window.confirm('Delete this conversation for good? This cannot be undone.')) return;
    const res = await mailApi(`threads/${thread.id}`, { method: 'DELETE' });
    if (res.error !== null) {
      setNotice(res.error);
      return;
    }
    closeThread();
    refreshList();
  }

  // ── Writing ───────────────────────────────────────────────────────────────

  function startAnswer(mode: ComposeMode, message: Message) {
    const { to, cc } = replyRecipients(message, mode, identity.workEmail);
    setAnswer({
      key: nextKey.current++,
      start: {
        mode,
        parentId: message.id,
        to: formatAddressList(to),
        cc: formatAddressList(cc),
        subject: subjectFor(mode, message.subject ?? thread?.subject),
        original: message,
        attachments: mode === 'forward'
          ? message.attachments.map((a) => ({
              filename: a.filename, contentType: a.content_type, size: a.size ?? 0, fromMessageId: message.id, fromAttachmentId: a.id,
            }))
          : [],
      },
    });
  }

  useEffect(() => {
    if (answer) bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [answer]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  function sentNotice(sent: { saved: boolean }) {
    setNotice(sent.saved ? 'Email sent.' : "Email sent, but it couldn't be saved to Sent.");
  }

  const folderInfo = FOLDERS.find((f) => f.id === folder)!;
  const last = [...messages].reverse().find((m) => m.direction === 'inbound') ?? messages[messages.length - 1];
  const showMailboxes = folder !== 'sent' && folder !== 'drafts';
  const archived = thread?.status === 'resolved' || thread?.status === 'closed';
  const spam = thread?.status === 'spam';

  const folderButtons = FOLDERS.map((f) => {
    const Icon = f.icon;
    const active = folder === f.id;
    const count = f.id === 'inbox' ? unread : f.id === 'drafts' ? counts.drafts : 0;
    return (
      <button
        key={f.id}
        type="button"
        onClick={() => switchFolder(f.id)}
        aria-current={active ? 'page' : undefined}
        className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition-colors ${
          active ? 'bg-emerald-500/10 text-emerald-400' : 'text-gray-400 hover:bg-gray-800 hover:text-white'
        }`}
      >
        <Icon className="h-4 w-4" />
        <span className="flex-1 text-left">{f.label}</span>
        {count > 0 && (
          <span className={`text-[11px] font-bold ${f.id === 'inbox' ? 'rounded-full bg-emerald-600 px-1.5 text-white' : 'text-gray-500'}`}>{count}</span>
        )}
      </button>
    );
  });

  const iconButton = 'shrink-0 rounded-lg p-1.5 text-gray-500 transition-colors hover:bg-gray-800 hover:text-white';

  return (
    <div className="-mx-4 -my-8 flex h-[calc(100dvh-65px)] flex-col bg-gray-950 sm:-mx-6 lg:-mx-8">
      {/* Top bar */}
      <div className="flex flex-none items-center gap-2 border-b border-gray-800 bg-gray-900 px-3 py-2 sm:px-4">
        <button type="button" onClick={() => setShowFolders(true)} className={`${iconButton} md:hidden`} aria-label="Open folders">
          <FolderOpen className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setCompose({ key: nextKey.current++, start: { mode: 'new' } })}
          className="flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-emerald-500"
        >
          <Plus className="h-3.5 w-3.5" /> Compose
        </button>
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            runSearch(searchInput.trim());
          }}
          className="relative min-w-0 flex-1"
        >
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-gray-600" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={`Search ${folderInfo.label.toLowerCase()}…`}
            aria-label="Search mail"
            className="w-full rounded-md border border-gray-800 bg-gray-950 py-1.5 pl-8 pr-8 text-xs text-white placeholder-gray-600 focus:border-gray-600 focus:outline-none"
          />
          {(search || searchInput) && (
            <button
              type="button"
              onClick={() => runSearch('')}
              className="absolute right-2 top-1.5 rounded p-0.5 text-gray-500 hover:text-white"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </form>
        <span className="hidden max-w-[16rem] shrink-0 truncate text-[11px] text-gray-500 lg:inline">{identity.workEmail}</span>
        <button type="button" onClick={() => reload()} className={iconButton} title="Check for new mail" aria-label="Check for new mail">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
        <button
          type="button"
          onClick={() => setShowSettings(true)}
          className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold text-gray-400 transition-colors hover:bg-gray-800 hover:text-white"
        >
          <Settings className="h-4 w-4" /> <span className="hidden sm:inline">Settings</span>
        </button>
      </div>

      {!identity.workEmail && (
        <div className="flex flex-none flex-wrap items-center gap-2 bg-amber-500/10 px-4 py-2 text-xs text-amber-300">
          Choose your work email to send mail and get your own inbox.
          <button type="button" onClick={() => setShowSettings(true)} className="font-bold underline hover:text-amber-200">Open settings</button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Folders */}
        <nav aria-label="Folders" className="hidden w-44 flex-none space-y-0.5 border-r border-gray-800 bg-gray-900 p-2 md:block">{folderButtons}</nav>
        {showFolders && (
          <div className="fixed inset-0 z-40 md:hidden">
            <div className="absolute inset-0 bg-black/60" onClick={() => setShowFolders(false)} />
            <nav aria-label="Folders" className="absolute inset-y-0 left-0 w-64 max-w-[80%] space-y-0.5 border-r border-gray-800 bg-gray-950 p-2 shadow-xl">
              <div className="flex items-center justify-between px-2 py-2">
                <span className="text-sm font-bold text-white">Folders</span>
                <button type="button" onClick={() => setShowFolders(false)} className={iconButton} aria-label="Close folders"><X className="h-4 w-4" /></button>
              </div>
              {folderButtons}
            </nav>
          </div>
        )}

        {/* List */}
        <section className={`min-w-0 flex-col border-r border-gray-800 ${activeId ? 'hidden flex-none md:flex md:w-[340px] xl:w-[380px]' : 'flex flex-1'}`}>
          <div className="flex flex-none items-center gap-2 border-b border-gray-800 px-4 py-2">
            <h1 className="flex-1 truncate text-xs font-bold text-gray-300">{search ? `“${search}” in ${folderInfo.label}` : folderInfo.label}</h1>
            {showMailboxes && (
              <div className="flex rounded-md bg-gray-900 p-0.5" role="group" aria-label="Which mailbox">
                {MAILBOXES.map((m) => {
                  const count = m.id === 'mine' ? counts.unreadMine : m.id === 'team' ? counts.unreadTeam : 0;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={mailbox === m.id}
                      onClick={() => {
                        if (m.id === mailbox) return;
                        closeThread();
                        setSelection(NOTHING);
                        setLoading(true);
                        setMailbox(m.id);
                      }}
                      title={m.id === 'team' ? 'Mail to support@ and other shared addresses' : m.id === 'mine' ? identity.workEmail ?? undefined : undefined}
                      className={`rounded px-2 py-0.5 text-[11px] font-semibold ${mailbox === m.id ? 'bg-gray-700 text-white' : 'text-gray-500 hover:text-white'}`}
                    >
                      {m.label}{count > 0 ? ` ${count}` : ''}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {settled && total > 0 && (bulkButtons || search) && (
            <div className="flex min-h-9 flex-none flex-wrap items-center gap-x-1 gap-y-1 border-b border-gray-800 py-1 pl-3.5 pr-3 text-xs text-gray-400">
              {bulkButtons ? (
                <label className="flex flex-1 cursor-pointer items-center gap-3 whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={selected === total}
                    ref={(el) => { if (el) el.indeterminate = selected > 0 && selected < total; }}
                    onChange={() => setSelection(selected === total ? NOTHING : { all: true, ids: new Set() })}
                    disabled={working !== null}
                    aria-label={`Select all ${total}`}
                    className="h-4 w-4 shrink-0 cursor-pointer accent-emerald-600 [color-scheme:dark]"
                  />
                  {selected === 0
                    ? search ? `${total} match${total === 1 ? '' : 'es'}` : conversations(total)
                    : selected === total ? `All ${total} selected` : `${selected} of ${total} selected`}
                </label>
              ) : (
                <span>{total} match{total === 1 ? '' : 'es'}</span>
              )}
              {selected > 0 && bulkButtons?.map(({ action, label, icon: Icon }) => (
                <button
                  key={action}
                  type="button"
                  disabled={working !== null}
                  onClick={() => startBulk(action)}
                  className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 font-semibold transition-colors disabled:opacity-50 ${
                    action === 'delete' ? 'text-red-400 hover:bg-red-500/10' : 'text-gray-200 hover:bg-gray-800 hover:text-white'
                  }`}
                >
                  {working === action ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />} {label}
                </button>
              ))}
            </div>
          )}
          {folder === 'spam' && <SpamFilters onNotice={setNotice} />}

          {listError ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-gray-400">
              {listError}
              <button type="button" onClick={() => reload()} className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-bold text-white hover:bg-gray-700">Try again</button>
            </div>
          ) : loading && items.length === 0 ? (
            <div className="flex flex-1 items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-gray-500" /></div>
          ) : items.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <Mail className="mb-3 h-9 w-9 text-gray-700" />
              <p className="text-sm text-gray-500">{search ? `Nothing matches “${search}”.` : folderInfo.empty}</p>
            </div>
          ) : (
            <ul className="flex-1 divide-y divide-gray-800/70 overflow-y-auto">
              {items.map((item) => {
                const active = item.kind === 'thread' && thread?.id === item.id;
                return (
                  <li
                    key={item.key}
                    className={`flex border-l-2 transition-colors ${active ? 'border-l-emerald-400 bg-gray-900' : 'border-l-transparent hover:bg-gray-900/60'}`}
                  >
                    {bulkButtons && (
                      <label className="flex shrink-0 cursor-pointer items-start py-3 pl-3 pr-1 pt-[1.1rem]">
                        <input
                          type="checkbox"
                          checked={settled && isSelected(item.id)}
                          onChange={() => toggle(item.id)}
                          disabled={!settled || working !== null}
                          aria-label={`Select ${item.who}: ${item.subject || '(no subject)'}`}
                          className="h-4 w-4 cursor-pointer accent-emerald-600 [color-scheme:dark]"
                        />
                      </label>
                    )}
                    <button
                      type="button"
                      onClick={() => void openItem(item)}
                      aria-current={active ? 'true' : undefined}
                      className={`flex min-w-0 flex-1 items-start gap-3 py-3 pr-4 text-left ${bulkButtons ? 'pl-2' : 'pl-3'}`}
                    >
                      <span className="flex w-2 shrink-0 justify-center pt-1.5">
                        {item.unread && <span className="h-2 w-2 rounded-full bg-emerald-400" aria-label="Unread" />}
                      </span>
                      <span className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-800 text-xs font-bold text-gray-300 sm:flex">
                        {initialOf(item.who.replace(/^To: /, ''), item.email || '?')}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                          <span className={`truncate text-sm ${item.unread ? 'font-bold text-white' : 'font-medium text-gray-300'}`}>{item.who}</span>
                          {item.count > 1 && <span className="text-[11px] text-gray-500">{item.count}</span>}
                          <time className={`ml-auto shrink-0 text-[11px] ${item.unread ? 'font-semibold text-emerald-400' : 'text-gray-500'}`}>{shortDate(item.at)}</time>
                        </span>
                        <span className="flex items-center gap-1.5">
                          <span className={`truncate text-xs ${item.unread ? 'font-semibold text-gray-100' : 'text-gray-400'}`}>{item.subject || '(no subject)'}</span>
                          <span className="ml-auto flex shrink-0 items-center gap-1.5">
                            {PRIORITY_COLOR[item.priority] && <span className={`text-[10px] font-semibold ${PRIORITY_COLOR[item.priority]}`}>{item.priority}</span>}
                            {item.hasFiles && <Paperclip className="h-3 w-3 text-gray-500" aria-label="Has attachments" />}
                            {showMailboxes && mailbox === 'all' && item.team && (
                              <span className="rounded bg-sky-400/10 px-1.5 text-[10px] font-semibold text-sky-300">Team</span>
                            )}
                          </span>
                        </span>
                        <span className="block truncate text-xs text-gray-600">{item.snippet}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
              {hasMore && (
                <li className="p-3 text-center">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => reload(page + 1)}
                    className="rounded-lg bg-gray-800 px-4 py-1.5 text-xs font-bold text-white hover:bg-gray-700 disabled:opacity-50"
                  >
                    {loading ? 'Loading…' : 'Load more'}
                  </button>
                </li>
              )}
            </ul>
          )}
        </section>

        {/* Conversation */}
        {!activeId ? (
          <section className="hidden flex-1 items-center justify-center text-sm text-gray-600 xl:flex">
            <span className="flex flex-col items-center gap-2"><Mail className="h-8 w-8 text-gray-800" /> Pick a conversation to read it.</span>
          </section>
        ) : (
          <section className="flex min-w-0 flex-1 flex-col">
            {threadLoading ? (
              <div className="flex flex-1 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-gray-500" /></div>
            ) : !thread ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-gray-500">
                {threadError ?? 'Conversation not found.'}
                <button type="button" onClick={closeThread} className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-bold text-white hover:bg-gray-700">Back to {folderInfo.label}</button>
              </div>
            ) : (
              <>
                <header className="flex flex-none flex-wrap items-center gap-x-1 gap-y-2 border-b border-gray-800 bg-gray-900 px-3 py-2 sm:px-4">
                  <button type="button" onClick={closeThread} className={`${iconButton} md:hidden`} aria-label="Back to the list"><ArrowLeft className="h-4 w-4" /></button>
                  <div className="mr-2 min-w-0 flex-1 basis-40">
                    <h2 className="truncate text-sm font-bold text-white sm:text-base">{thread.subject || '(no subject)'}</h2>
                    <p className="text-[11px] text-gray-500">
                      {messages.length} message{messages.length === 1 ? '' : 's'}{thread.team ? ' · Team inbox' : ''}
                    </p>
                  </div>

                  {thread.answered && !thread.trashed && !spam && (
                    <>
                      <select
                        value={thread.status}
                        onChange={(e) => void change({ status: e.target.value })}
                        className="rounded border border-gray-700 bg-gray-800 px-1.5 py-1 text-[11px] text-white focus:border-gray-500 focus:outline-none"
                        aria-label="Status"
                      >
                        {Object.entries(STATUS_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                      <select
                        value={thread.priority}
                        onChange={(e) => void change({ priority: e.target.value })}
                        className="mr-1 rounded border border-gray-700 bg-gray-800 px-1.5 py-1 text-[11px] text-white focus:border-gray-500 focus:outline-none"
                        aria-label="Priority"
                      >
                        {PRIORITIES.map((p) => <option key={p} value={p}>{p === 'normal' ? 'Normal priority' : p[0].toUpperCase() + p.slice(1)}</option>)}
                      </select>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowNotes((v) => !v)}
                    className={`${iconButton} ${thread.notes ? 'text-amber-400' : ''}`}
                    title="Internal notes"
                    aria-label="Internal notes"
                    aria-expanded={showNotes}
                  >
                    <StickyNote className="h-4 w-4" />
                  </button>
                  {thread.trashed ? (
                    <>
                      <button type="button" className={iconButton} onClick={() => void change({ trashed: false }, true)} title="Take out of Trash" aria-label="Take out of Trash"><RotateCcw className="h-4 w-4" /></button>
                      <button
                        type="button"
                        onClick={() => void deleteForever()}
                        className="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-red-400 hover:bg-red-500/10"
                      >
                        Delete for good
                      </button>
                    </>
                  ) : (
                    <>
                      {spam && (
                        <button
                          type="button"
                          onClick={() => void change({ status: 'open' }, true)}
                          className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-gray-200 hover:bg-gray-800 hover:text-white"
                        >
                          <Inbox className="h-3.5 w-3.5" /> Not spam
                        </button>
                      )}
                      {thread.answered && !spam && (
                        <>
                          <button type="button" className={iconButton} onClick={() => void change({ unread: true }, true)} title="Mark as unread" aria-label="Mark as unread"><MailOpen className="h-4 w-4" /></button>
                          {archived ? (
                            <button type="button" className={iconButton} onClick={() => void change({ status: 'open' }, true)} title="Move to Inbox" aria-label="Move to Inbox"><Inbox className="h-4 w-4" /></button>
                          ) : (
                            <button type="button" className={iconButton} onClick={() => void change({ status: 'closed' }, true)} title="Archive" aria-label="Archive"><Archive className="h-4 w-4" /></button>
                          )}
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => void change({ trashed: true }, true)}
                        className={`${iconButton} hover:bg-red-500/10 hover:text-red-400`}
                        title="Move to Trash"
                        aria-label="Move to Trash"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </>
                  )}
                </header>

                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-4 sm:px-6">
                  {showNotes && (
                    <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-3">
                      <label htmlFor="mail-notes" className="text-[11px] font-bold text-amber-400">Internal notes (never sent)</label>
                      <textarea
                        id="mail-notes"
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        rows={3}
                        placeholder="Notes for yourself or the team…"
                        className="mt-1 w-full resize-y rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-600 focus:border-gray-600 focus:outline-none"
                      />
                      <div className="mt-1 flex justify-end">
                        <button
                          type="button"
                          onClick={() => void change({ notes })}
                          disabled={notes === (thread.notes ?? '')}
                          className="rounded-md bg-gray-800 px-3 py-1 text-[11px] font-semibold text-white hover:bg-gray-700 disabled:opacity-40"
                        >
                          Save notes
                        </button>
                      </div>
                    </div>
                  )}

                  {messages.map((m, i) => (
                    <MailMessage key={m.id} message={m} ownEmail={identity.workEmail} startOpen={i >= messages.length - 2} onCompose={startAnswer} />
                  ))}

                  {answer ? (
                    <div className="overflow-hidden rounded-xl border border-emerald-900/60">
                      <div className="bg-emerald-950/40 px-3 py-1.5 text-xs font-bold text-emerald-300">{COMPOSE_TITLE[answer.start.mode]}</div>
                      <MailComposer
                        key={answer.key}
                        start={answer.start}
                        identity={identity}
                        loginEmail={loginEmail}
                        onClose={() => setAnswer(null)}
                        onDraftChange={refreshList}
                        onSent={(sent) => {
                          setAnswer(null);
                          sentNotice(sent);
                          setActiveId(sent.threadId);
                          void loadThread(sent.threadId, true);
                          refreshList();
                        }}
                      />
                    </div>
                  ) : last && (
                    <div className="flex flex-wrap gap-2 pb-2">
                      {([
                        ['reply', 'Reply', Reply],
                        ...(hasOtherRecipients(last, identity.workEmail) ? [['reply_all', 'Reply all', ReplyAll] as const] : []),
                        ['forward', 'Forward', Forward],
                      ] as const).map(([mode, label, Icon]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => startAnswer(mode, last)}
                          className="flex items-center gap-1.5 rounded-full border border-gray-700 px-4 py-1.5 text-xs font-bold text-gray-200 transition-colors hover:border-gray-500 hover:bg-gray-900"
                        >
                          <Icon className="h-3.5 w-3.5" /> {label}
                        </button>
                      ))}
                    </div>
                  )}
                  <div ref={bottomRef} />
                </div>
              </>
            )}
          </section>
        )}
      </div>

      {compose && (
        <MailComposerDialog
          key={compose.key}
          start={compose.start}
          identity={identity}
          loginEmail={loginEmail}
          onClose={() => setCompose(null)}
          onDraftChange={refreshList}
          onSent={(sent) => {
            setCompose(null);
            sentNotice(sent);
            refreshList();
          }}
        />
      )}

      {askSpam && listed && (
        <MarkSpamDialog
          count={selected}
          everything={selected === total}
          search={listed.search}
          mailbox={listed.mailbox}
          workEmail={identity.workEmail}
          working={working !== null}
          onClose={() => setAskSpam(false)}
          onConfirm={(remember) => void changeSelected('spam', remember)}
        />
      )}

      {showSettings && (
        <MailSettings
          identity={identity}
          loginEmail={loginEmail}
          onClose={() => setShowSettings(false)}
          onSaved={(next) => {
            setIdentity(next);
            setShowSettings(false);
            setNotice('Settings saved.');
          }}
        />
      )}

      {notice && (
        <p role="status" className="fixed bottom-6 left-1/2 z-[95] -translate-x-1/2 rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-xs font-semibold text-white shadow-xl">
          {notice}
        </p>
      )}
    </div>
  );
}
