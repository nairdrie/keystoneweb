/** What the mail API returns, and small helpers shared by the mail screens. */
import type { BulkAction, ThreadFolder } from '@/lib/ops/mail/threads';
import type { ComposeMode, DraftAttachment, MailAddress, MailIdentity } from '@/lib/ops/mail/types';

export type Folder = ThreadFolder | 'sent' | 'drafts';
export type MailboxChoice = 'all' | 'mine' | 'team';

export interface ListItem {
  key: string;
  id: string;
  kind: 'thread' | 'draft';
  who: string;
  email: string;
  subject: string | null;
  snippet: string;
  status: string;
  priority: string;
  unread: boolean;
  count: number;
  at: string;
  team: boolean;
  hasFiles: boolean;
}

export interface Counts {
  unreadMine: number;
  unreadTeam: number;
  drafts: number;
}

export interface Message {
  id: string;
  direction: 'inbound' | 'outbound';
  mine: boolean;
  from_email: string;
  from_name: string | null;
  to_addrs: MailAddress[];
  cc_addrs: MailAddress[];
  bcc_addrs: MailAddress[];
  reply_to_addrs: MailAddress[];
  subject: string | null;
  created_at: string;
  message_id: string | null;
  attachments: Array<{ id: string; filename: string; content_type: string; size: number | null }>;
  body: { html: string; shortHtml: string | null };
  snippet: string;
}

export interface Thread {
  id: string;
  subject: string | null;
  status: string;
  priority: string;
  notes: string | null;
  unread: boolean;
  team: boolean;
  answered: boolean;
  trashed: boolean;
}

export interface SavedDraft {
  id: string;
  mode: ComposeMode;
  parent_id: string | null;
  to_text: string;
  cc_text: string;
  bcc_text: string;
  subject: string;
  body_html: string;
  attachments: DraftAttachment[];
}

/** What a composer opens with. */
export interface ComposeStart {
  mode: ComposeMode;
  parentId?: string | null;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  html?: string;
  attachments?: DraftAttachment[];
  draftId?: string;
  /** The message being answered or forwarded, shown under the text. */
  original?: Message | null;
}

export interface SpamFilter {
  id: string;
  query: string;
  team: boolean;
}

export type { BulkAction, ComposeMode, DraftAttachment, MailAddress, MailIdentity };

/** Call the mail API. Errors come back as text ready to show. */
export async function mailApi<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ data: T; error: null } | { data: null; error: string; offline: boolean }> {
  let res: Response;
  try {
    res = await fetch(`/api/ops/mail/${path}`, {
      method: init.method ?? 'GET',
      credentials: 'include',
      headers: init.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    return { data: null, error: 'No connection. Check your internet and try again.', offline: true };
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || json === null) {
    const fallback = res.status === 401 || res.status === 403 ? 'You are signed out. Reload the page.' : 'Something went wrong. Please try again.';
    return { data: null, error: (json as { error?: string } | null)?.error ?? fallback, offline: false };
  }
  return { data: json as T, error: null };
}

export function conversations(count: number): string {
  return `${count} conversation${count === 1 ? '' : 's'}`;
}

export function shortDate(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
  return date.toLocaleDateString('en-CA', {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

export function longDate(iso: string): string {
  return new Date(iso).toLocaleString('en-CA', {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}
