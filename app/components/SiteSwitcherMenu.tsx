'use client';

/**
 * The "Switch site" menu: search, filter by status, sort, pick a site. Shared by
 * the admin, the classic designer (banner and mobile panel) and the v2 designer.
 *
 * The host owns the button and the open state. Mark the element around both with
 * `data-site-switcher`, so clicking the button counts as inside the menu.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { EyeOff, Loader2, Plus, Search, X } from 'lucide-react';
import {
  SITE_SORTS, SITE_SORT_LABELS, SITE_STATUSES, filterSites, searchSites, siteLabel, sortSites,
  type SiteListItem, type SiteSort, type SiteStatus,
} from '@/lib/sites/site-list';

const SORT_KEY = 'ks:site-switcher-sort';
const STATUS_LABELS: Record<SiteStatus, string> = { all: 'All', live: 'Live', draft: 'Draft' };

const ACCENTS = {
  red: { active: 'bg-red-50 text-red-900 font-bold', create: 'text-red-600 hover:bg-red-50', focus: 'focus-within:border-red-400' },
  blue: { active: 'bg-blue-50 text-blue-900 font-bold', create: 'text-blue-600 hover:bg-blue-50', focus: 'focus-within:border-blue-400' },
};

interface SiteSwitcherMenuProps {
  currentSiteId: string | null | undefined;
  /** Called for a site other than the current one. The host does the navigating. */
  onSelect: (siteId: string) => void;
  onClose: () => void;
  /** Leave for the new-site page. Defaults to going straight there. */
  onCreate?: () => void;
  /** Offer to take other live sites offline from here. */
  allowUnpublish?: boolean;
  accent?: keyof typeof ACCENTS;
  /** The current site's name as the host shows it, when that is newer than the saved one. */
  currentLabel?: string;
  /** Fill the host's own sheet (phones) instead of floating under a button. */
  inline?: boolean;
  /** Position and width. */
  className?: string;
}

function savedSort(): SiteSort {
  try {
    const saved = window.localStorage.getItem(SORT_KEY);
    return SITE_SORTS.find((s) => s === saved) ?? 'updated';
  } catch {
    return 'updated';
  }
}

export default function SiteSwitcherMenu({
  currentSiteId, onSelect, onClose, onCreate, allowUnpublish = false, accent = 'red', currentLabel, inline = false, className = 'left-0 top-full mt-1 w-80',
}: SiteSwitcherMenuProps) {
  const router = useRouter();
  const [sites, setSites] = useState<SiteListItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<SiteStatus>('all');
  const [sort, setSort] = useState<SiteSort>(savedSort);
  /** Row picked by Enter; -1 until someone types or uses the arrow keys. */
  const [highlighted, setHighlighted] = useState(-1);
  const [unpublishing, setUnpublishing] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const colours = ACCENTS[accent];

  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  // Read when the menu opens, so names and Live/Draft are current.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/user/sites', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { sites?: SiteListItem[] }) => { if (!cancelled) setSites(d.sites ?? []); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (inline) return; // the sheet closes itself
    const onDown = (e: MouseEvent) => {
      if (!(e.target as Element | null)?.closest?.('[data-site-switcher]')) closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeRef.current(); };
    // A click inside the design canvas (an iframe) never reaches this document.
    const onBlur = () => { if (document.activeElement?.tagName === 'IFRAME') closeRef.current(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
    };
  }, [inline]);

  const named = useMemo(
    () => (sites ?? []).map((s) => (currentLabel && s.id === currentSiteId ? { ...s, siteSlug: currentLabel } : s)),
    [sites, currentLabel, currentSiteId],
  );
  const found = useMemo(() => searchSites(named, query), [named, query]);
  const shown = useMemo(() => sortSites(filterSites(found, status), sort), [found, status, sort]);
  const showTools = (sites?.length ?? 0) > 1;

  // Not on touch screens, where it would throw the keyboard over the list.
  useEffect(() => {
    if (showTools && window.matchMedia('(pointer: fine)').matches) searchRef.current?.focus();
  }, [showTools]);

  function pick(id: string) {
    onClose();
    if (id !== currentSiteId) onSelect(id);
  }

  function onSearchKey(e: React.KeyboardEvent) {
    if (shown.length === 0) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const last = shown.length - 1;
      const next = e.key === 'ArrowDown' ? (highlighted >= last ? 0 : highlighted + 1) : (highlighted <= 0 ? last : highlighted - 1);
      setHighlighted(next);
      listRef.current?.children[next]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && shown[highlighted]) {
      e.preventDefault();
      pick(shown[highlighted].id);
    }
  }

  function changeSort(value: SiteSort) {
    setSort(value);
    setHighlighted(query.trim() ? 0 : -1);
    try { window.localStorage.setItem(SORT_KEY, value); } catch { /* private browsing */ }
  }

  async function unpublish(site: SiteListItem) {
    if (!confirm(`Unpublish ${siteLabel(site)}? It will go offline.`)) return;
    setUnpublishing(site.id);
    try {
      const res = await fetch('/api/sites/unpublish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ siteId: site.id }),
      });
      if (!res.ok) throw new Error();
      setSites((prev) => prev && prev.map((s) => (s.id === site.id ? { ...s, isPublished: false } : s)));
    } catch {
      alert("Couldn't unpublish that site. Please try again.");
    } finally {
      setUnpublishing(null);
    }
  }

  const message = failed ? "Couldn't load your sites" : !sites ? null : sites.length === 0 ? 'No sites yet' : shown.length === 0 ? 'No sites match' : null;

  return (
    <div className={inline ? 'text-left' : `absolute z-[2000] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white text-left shadow-2xl animate-in fade-in slide-in-from-top-2 ${className}`}>
      {showTools && (
        <div className="space-y-2 border-b border-slate-100 p-2">
          <div className={`flex items-center gap-2 rounded-lg border border-slate-200 px-2.5 ${colours.focus}`}>
            <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setHighlighted(e.target.value.trim() ? 0 : -1); }}
              onKeyDown={onSearchKey}
              placeholder="Search sites"
              aria-label="Search sites"
              autoComplete="off"
              className="min-w-0 flex-1 bg-transparent py-1.5 text-base font-normal text-slate-900 placeholder:text-slate-400 focus:outline-none sm:text-xs"
            />
            {query && (
              <button type="button" onClick={() => { setQuery(''); setHighlighted(-1); searchRef.current?.focus(); }} aria-label="Clear search" className="text-slate-400 hover:text-slate-700">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex rounded-lg bg-slate-100 p-0.5" role="group" aria-label="Filter by status">
              {SITE_STATUSES.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => { setStatus(s); setHighlighted(query.trim() ? 0 : -1); }}
                  aria-pressed={status === s}
                  className={`whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-semibold ${status === s ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                >
                  {STATUS_LABELS[s]} <span className="font-normal text-slate-400">{filterSites(found, s).length}</span>
                </button>
              ))}
            </div>
            <select
              value={sort}
              onChange={(e) => changeSort(e.target.value as SiteSort)}
              aria-label="Sort sites"
              className="min-w-0 rounded-md bg-transparent py-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900 focus:outline-none"
            >
              {SITE_SORTS.map((s) => <option key={s} value={s}>{SITE_SORT_LABELS[s]}</option>)}
            </select>
          </div>
        </div>
      )}

      {!sites && !failed && (
        <div className="flex justify-center py-6 text-slate-400"><Loader2 className="h-4 w-4 animate-spin" aria-label="Loading sites" /></div>
      )}
      {message && <div className="px-3 py-5 text-center text-xs text-slate-500" role="status">{message}</div>}

      {shown.length > 0 && (
        <div ref={listRef} className={`space-y-0.5 p-2 ${inline ? '' : 'max-h-64 overflow-y-auto'}`}>
          {shown.map((site, index) => {
            const isActive = site.id === currentSiteId;
            const detail = (site.isPublished && site.domain) || site.category;
            return (
              <div
                key={site.id}
                className={`flex items-center gap-2 rounded-lg px-3 transition-colors ${inline ? 'text-base' : 'text-xs'} ${
                  isActive ? colours.active : 'text-slate-700 hover:bg-slate-100'
                } ${index === highlighted ? 'ring-1 ring-inset ring-slate-300' : ''}`}
              >
                <button type="button" onClick={() => pick(site.id)} aria-current={isActive || undefined} className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${site.isPublished ? 'bg-green-500' : 'bg-slate-300'}`} title={site.isPublished ? 'Live' : 'Draft'} />
                  <span className="min-w-0">
                    <span className="block truncate">{siteLabel(site)}</span>
                    {detail && <span className={`block truncate font-normal text-slate-400 ${inline ? 'text-xs' : 'text-[10px]'}`}>{detail}</span>}
                  </span>
                </button>
                {allowUnpublish && site.isPublished && !isActive && (
                  <button
                    type="button"
                    onClick={() => void unpublish(site)}
                    disabled={unpublishing === site.id}
                    title="Unpublish"
                    aria-label={`Unpublish ${siteLabel(site)}`}
                    className="shrink-0 rounded p-1 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-500 disabled:opacity-50"
                  >
                    <EyeOff className="h-3 w-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="border-t border-slate-100 p-2">
        <button
          type="button"
          onClick={() => { onClose(); if (onCreate) onCreate(); else router.push('/onboarding'); }}
          className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left font-bold ${inline ? 'text-base' : 'text-xs'} ${colours.create}`}
        >
          <Plus className="h-3.5 w-3.5" />
          Create New Site
        </button>
      </div>
    </div>
  );
}
