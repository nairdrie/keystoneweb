'use client';

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { mailApi, type SpamFilter } from './mail-client';

/** The remembered searches, shown in the Spam folder. A search kept for both mailboxes is one line. */
export default function SpamFilters({ onNotice }: { onNotice: (text: string) => void }) {
  const [filters, setFilters] = useState<SpamFilter[]>([]);

  useEffect(() => {
    let gone = false;
    void mailApi<{ filters: SpamFilter[] }>('filters').then((res) => {
      if (gone) return;
      if (res.error !== null) onNotice(res.error);
      else setFilters(res.data.filters);
    });
    return () => { gone = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the folder opens
  }, []);

  async function remove(group: SpamFilter[]) {
    if (!window.confirm(`Stop sending new mail matching “${group[0].query}” to Spam?`)) return;
    const ids = group.map((f) => f.id);
    const res = await mailApi('filters', { method: 'DELETE', body: { ids } });
    if (res.error !== null) return onNotice(res.error);
    setFilters((prev) => prev.filter((f) => !ids.includes(f.id)));
    onNotice('Filter removed. Mail already in Spam stays here.');
  }

  if (filters.length === 0) return null;
  const groups = new Map<string, SpamFilter[]>();
  for (const f of filters) groups.set(f.query.toLowerCase(), [...(groups.get(f.query.toLowerCase()) ?? []), f]);

  return (
    <div className="max-h-40 flex-none overflow-y-auto border-b border-gray-800 px-4 py-2">
      <p className="text-[11px] text-gray-500">New mail matching these goes straight to Spam:</p>
      <ul className="mt-1.5 flex flex-wrap gap-1.5">
        {[...groups.values()].map((group) => (
          <li key={group[0].id} className="flex max-w-full items-center gap-1.5 rounded-full bg-gray-800 py-0.5 pl-2.5 pr-1 text-[11px] text-gray-200">
            <span className="truncate" title={group[0].query}>{group[0].query}</span>
            <span className="shrink-0 text-gray-500">{group.length > 1 ? 'Mine and Team' : group[0].team ? 'Team' : 'Mine'}</span>
            <button
              type="button"
              onClick={() => void remove(group)}
              className="shrink-0 rounded-full p-0.5 text-gray-500 hover:bg-gray-700 hover:text-white"
              aria-label={`Remove the filter ${group[0].query}`}
            >
              <X className="h-3 w-3" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
