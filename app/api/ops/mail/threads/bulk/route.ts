import { NextRequest, NextResponse } from 'next/server';
import { isUuid, requireMailUser, type MailboxView } from '@/lib/ops/mail/identity';
import { cleanSearch, spamFilterProblem } from '@/lib/ops/mail/search';
import { saveSpamFilter } from '@/lib/ops/mail/spam-filters';
import { ACTION_FOLDERS, BULK_ACTIONS, THREAD_FOLDERS, changeThreads, selectedThreads } from '@/lib/ops/mail/threads';

export const maxDuration = 120;

const MAILBOXES: readonly MailboxView[] = ['all', 'mine', 'team'];

/**
 * POST { action, folder, mailbox, q?, all, ids, before?, remember? }: change many conversations.
 *
 * `all: false` changes `ids`. `all: true` changes everything the list holds
 * across all its pages, except `ids`, and leaves alone anything that arrived
 * after `before`, because nobody has seen it yet.
 *
 * `remember` keeps the search as a filter that sends new matches to Spam.
 */
export async function POST(request: NextRequest) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;

  const body = await request.json().catch(() => ({}));
  const action = BULK_ACTIONS.find((a) => a === body.action);
  const folder = THREAD_FOLDERS.find((f) => f === body.folder);
  const mailbox = MAILBOXES.find((m) => m === body.mailbox);
  const before = Date.parse(body.before);
  // This can reach the whole mailbox, so nothing here falls back to a default.
  if (
    !action || !folder || !mailbox || !ACTION_FOLDERS[action].includes(folder)
    || typeof body.all !== 'boolean' || !Array.isArray(body.ids) || !body.ids.every(isUuid)
    || (body.q !== undefined && typeof body.q !== 'string')
    || (body.all && Number.isNaN(before))
  ) {
    return NextResponse.json({ error: "That didn't work. Reload the page and try again." }, { status: 400 });
  }
  const ids = body.ids as string[];
  const search = cleanSearch(body.q);

  const remember = action === 'spam' && body.remember === true;
  if (remember) {
    const problem = search ? spamFilterProblem(search, me.workEmail) : 'Search for something first to use it as a filter.';
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  }

  let changed: string[];
  try {
    changed = await selectedThreads(db, me, { folder, mailbox, search }, body.all ? { all: true, ids, before } : { all: false, ids });
    // First, so a filter that can't be saved leaves the mail where it is.
    if (remember) await saveSpamFilter(db, me, mailbox, search!);
  } catch (err) {
    console.error('[ops/mail/bulk]', err);
    return NextResponse.json({ error: "That didn't work, and nothing was changed. Please try again." }, { status: 500 });
  }

  try {
    await changeThreads(db, changed, action);
  } catch (err) {
    console.error('[ops/mail/bulk]', err);
    return NextResponse.json({ error: 'That stopped partway. Try again to finish the rest.' }, { status: 500 });
  }
  return NextResponse.json({ changed: changed.length });
}
