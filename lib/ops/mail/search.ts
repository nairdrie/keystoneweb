/**
 * What a search matches in ops mail. The mail list asks the database, and a
 * remembered spam filter checks mail as it arrives, so both sides live here and
 * have to agree. No server imports: the browser explains a refused filter too.
 */
import { SHARED_LOCAL_PARTS, WORK_DOMAIN } from './addresses';
import type { MailRow } from './types';

const SEARCH_COLUMNS = ['subject', 'participants', 'from_email', 'from_name', 'body_text'] as const;

type Searchable = Pick<MailRow, (typeof SEARCH_COLUMNS)[number]>;

export const MAX_SEARCH = 200;

/** Tidy what was typed. Null when there is nothing to search for. */
export function cleanSearch(raw: unknown): string | null {
  return typeof raw === 'string' ? raw.trim().slice(0, MAX_SEARCH).trim() || null : null;
}

/** "Any of these columns contains this text", for PostgREST's `.or()`. */
export function containsFilter(columns: readonly string[], search: string): string {
  const like = search
    .replace(/[\\%_]/g, '\\$&')
    // PostgREST reads * as %, with no way to escape it. One unknown character is the closest match.
    .replace(/\*/g, '_');
  // Quoted, so commas and brackets in the text can't change the query.
  const quoted = `"%${like.replace(/["\\]/g, '\\$&')}%"`;
  return columns.map((column) => `${column}.ilike.${quoted}`).join(',');
}

export function searchFilter(search: string): string {
  return containsFilter(SEARCH_COLUMNS, search);
}

/** The same test as `searchFilter`, for a message that isn't stored yet. */
export function matchesSearch(message: Searchable, search: string): boolean {
  const pattern = new RegExp(search.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.'), 'isu');
  return SEARCH_COLUMNS.some((column) => pattern.test(message[column] ?? ''));
}

export const MIN_SPAM_FILTER = 3;

/** Why a search can't be kept as a spam filter, or null when it can. */
export function spamFilterProblem(search: string, workEmail: string | null): string | null {
  if (search.length < MIN_SPAM_FILTER) return `“${search}” is too short to use as a filter.`;
  // Every message has the address it was sent to on it, so these would catch all new mail.
  const ours = [...SHARED_LOCAL_PARTS.map((local) => `${local}@${WORK_DOMAIN}`), ...(workEmail ? [workEmail] : [])];
  const address = ours.find((email) => matchesSearch(
    { subject: null, participants: email, from_email: '', from_name: null, body_text: null },
    search,
  ));
  return address ? `“${search}” is part of ${address}, so it would catch real mail too.` : null;
}
