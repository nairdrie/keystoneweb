'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { spamFilterProblem } from '@/lib/ops/mail/search';
import { conversations, type MailboxChoice } from './mail-client';

const WHERE: Record<MailboxChoice, string> = { all: 'your inbox and the team inbox', mine: 'your inbox', team: 'the team inbox' };

/** Marking search results as spam: also keep the search as a filter for new mail? */
export default function MarkSpamDialog({
  count,
  everything,
  search,
  mailbox,
  workEmail,
  working,
  onClose,
  onConfirm,
}: {
  count: number;
  /** Whether every match is selected. Leaving some out means the search catches wanted mail as well. */
  everything: boolean;
  search: string;
  mailbox: MailboxChoice;
  workEmail: string | null;
  working: boolean;
  onClose: () => void;
  onConfirm: (remember: boolean) => void;
}) {
  const problem = spamFilterProblem(search, workEmail);
  const [remember, setRemember] = useState(everything && !problem);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[90] flex items-start justify-center overflow-y-auto bg-black/70 p-4" onMouseDown={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(remember);
        }}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Mark as spam"
        className="my-24 w-full max-w-md rounded-xl border border-gray-800 bg-gray-900 p-5 shadow-2xl"
      >
        <h2 className="text-sm font-bold text-white">Mark {conversations(count)} as spam?</h2>
        <label className={`mt-4 flex items-start gap-3 text-sm ${problem ? 'text-gray-500' : 'cursor-pointer text-gray-200'}`}>
          <input
            type="checkbox"
            checked={remember}
            disabled={Boolean(problem)}
            onChange={(e) => setRemember(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-600 [color-scheme:dark]"
          />
          <span className="min-w-0 break-words">
            Send new mail matching “{search}” to Spam too
            <span className="mt-1 block text-xs text-gray-500">
              {problem ?? `Applies to ${WHERE[mailbox]}. You won't get an alert for it. You can remove the filter in the Spam folder.`}
            </span>
          </span>
        </label>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-xs font-semibold text-gray-400 hover:text-white">Cancel</button>
          <button
            type="submit"
            autoFocus
            disabled={working}
            className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {working && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Mark as spam
          </button>
        </div>
      </form>
    </div>
  );
}
