'use client';

/**
 * The v2 editor's phone layout: a slim top bar, the site at full width, and a
 * bottom bar that shows the site-wide settings or, once something on the page
 * is tapped, what can be done with it. The canvas side is "compact" mode in
 * public/ks/editor.js.
 */
import { useState } from 'react';
import {
  ArrowDown, ArrowUp, Building2, ChevronDown, ChevronLeft, Copy, Eye, FileText, Globe, History, ImageIcon, LayoutDashboard, Link2, List, Loader2, MoreHorizontal,
  Palette, PenLine, Plus, Settings, Share2, Trash2, X,
} from 'lucide-react';
import ArchieAIIcon from '@/app/components/ArchieAIIcon';
import type { PageInfo } from './api';
import type { ArchieTarget } from './archie';
import type { RemoveKind } from './panels';
import { Sheet } from './mobile-ui';
import { SiteList } from './site-switcher';

/** What's selected on the page (sent by the canvas). */
export interface CanvasTarget {
  kind: 'text' | 'image' | 'link' | 'bg' | 'item' | 'other';
  instance: string | null;
  path: string | null;
  current: Record<string, unknown> | null;
  item: { path: string; index: number; count: number } | null;
  section: { key: string; global: boolean; index: number; count: number } | null;
  ask: ArchieTarget;
}

export type PanelTab = 'brand' | 'pages' | 'business';

// ── Menus ────────────────────────────────────────────────────────────────────

export interface MenuItem { label: string; hint?: string; icon?: React.ReactNode; onSelect: () => void; disabled?: boolean; danger?: boolean; active?: boolean }
export interface MenuGroup { heading?: string; items: MenuItem[] }

export function MenuSheet({ title, groups, onClose }: { title: string; groups: MenuGroup[]; onClose: () => void }) {
  return (
    <Sheet title={title} onClose={onClose}>
      <div className="-mx-2 -my-2 space-y-3">
        {groups.filter((g) => g.items.length).map((g, i) => (
          <div key={g.heading || i} role="group" aria-label={g.heading}>
            {g.heading && <p className="truncate px-3 pb-1 pt-1 text-xs font-semibold text-slate-400">{g.heading}</p>}
            {g.items.map((it) => (
              <button
                key={it.label}
                disabled={it.disabled}
                aria-current={it.active || undefined}
                onClick={() => { onClose(); it.onSelect(); }}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-base disabled:opacity-35 [&>svg]:h-5 [&>svg]:w-5 [&>svg]:shrink-0 ${it.danger ? 'text-red-700 active:bg-red-50' : it.active ? 'bg-blue-50 font-semibold text-blue-900' : 'text-slate-800 active:bg-slate-100 [&>svg]:text-slate-500'}`}
              >
                {it.icon}
                <span className="min-w-0 flex-1 truncate">{it.label}</span>
                {it.hint && <span className="shrink-0 text-sm font-normal text-slate-400">{it.hint}</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
    </Sheet>
  );
}

// ── Top bar ──────────────────────────────────────────────────────────────────

export function PhoneHeader({
  siteId, siteTitle, pages, page, adminHref, settingsHref, saving, preview, publishButton,
  onOpenPage, onPageSettings, onPreview, onShare, onHistory, onLeave,
}: {
  siteId: string;
  siteTitle: string;
  pages: PageInfo[];
  page: PageInfo;
  adminHref: string;
  settingsHref: string;
  saving: boolean;
  preview: boolean;
  publishButton: React.ReactNode;
  onOpenPage: (id: string) => void;
  onPageSettings: () => void;
  onPreview: (on: boolean) => void;
  onShare: () => void;
  onHistory: () => void;
  /** Leave the editor (or switch site) once pending saves have finished. */
  onLeave: (href: string) => void;
}) {
  const [menu, setMenu] = useState<'pages' | 'more' | 'sites' | null>(null);
  const close = () => setMenu(null);
  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-slate-200 bg-white pl-1 pr-2">
        <a href={adminHref} onClick={(e) => { e.preventDefault(); onLeave(adminHref); }} className="flex h-11 w-10 shrink-0 items-center justify-center rounded-full text-slate-600 active:bg-slate-100" aria-label="Back to admin">
          <ChevronLeft className="h-6 w-6" />
        </a>
        <button onClick={() => setMenu('pages')} className="flex min-w-0 flex-1 items-center gap-1 rounded-lg px-1.5 py-1 text-left active:bg-slate-100" aria-haspopup="dialog" aria-label={`Page: ${page.navLabel || page.title}. Change page`}>
          <span className="min-w-0">
            <span className="flex items-center gap-1 text-base font-semibold leading-tight text-slate-900">
              <span className="truncate">{page.navLabel || page.title}</span>
              <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
            </span>
            <span className="flex items-center gap-1 text-xs leading-tight text-slate-500" role="status" aria-live="polite">
              {saving && <Loader2 className="h-3 w-3 shrink-0 animate-spin" />}
              <span className="truncate">{saving ? 'Saving…' : siteTitle}</span>
            </span>
          </span>
        </button>
        <button onClick={() => setMenu('more')} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-600 active:bg-slate-100" aria-haspopup="dialog" aria-label="More options">
          <MoreHorizontal className="h-5 w-5" />
        </button>
        {publishButton}
      </header>

      {menu === 'pages' && (
        <MenuSheet
          title="Pages"
          onClose={close}
          groups={[
            { items: pages.map((p) => ({ label: p.navLabel || p.title, hint: p.template === 'post' ? 'every blog post' : `/${p.slug === 'home' ? '' : p.slug}`, active: p.id === page.id, onSelect: () => onOpenPage(p.id) })) },
            { items: [{ label: 'Page settings, add a page', icon: <Settings />, onSelect: onPageSettings }] },
          ]}
        />
      )}
      {menu === 'more' && (
        <MenuSheet
          title={siteTitle}
          onClose={close}
          groups={[
            {
              items: [
                { label: preview ? 'Back to editing' : 'Preview as a visitor', icon: preview ? <PenLine /> : <Eye />, onSelect: () => onPreview(!preview) },
                { label: 'Share a preview link', icon: <Share2 />, onSelect: onShare },
                { label: 'History', icon: <History />, onSelect: onHistory },
              ],
            },
            {
              items: [
                { label: 'Admin', icon: <LayoutDashboard />, onSelect: () => onLeave(adminHref) },
                { label: 'Site settings', icon: <Settings />, onSelect: () => onLeave(settingsHref) },
                { label: 'Switch site', icon: <Globe />, onSelect: () => setMenu('sites') },
              ],
            },
          ]}
        />
      )}
      {menu === 'sites' && (
        <Sheet title="Your sites" onClose={close}>
          <SiteList siteId={siteId} title={siteTitle} onPick={(href) => { close(); onLeave(href); }} onClose={close} large />
        </Sheet>
      )}
    </>
  );
}

// ── Bottom bar ───────────────────────────────────────────────────────────────

const BAR = 'shrink-0 border-t border-slate-200 bg-white';
const barStyle = { paddingBottom: 'env(safe-area-inset-bottom, 0px)' };

function BarButton({ icon, label, onClick, disabled, tone, ...rest }: { icon: React.ReactNode; label: string; onClick: () => void; disabled?: boolean; tone?: 'archie' } & Record<`data-${string}`, unknown>) {
  return (
    <button
      {...rest}
      onClick={onClick}
      disabled={disabled}
      className={`flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg text-xs font-semibold disabled:opacity-30 [&>svg]:h-5 [&>svg]:w-5 ${tone === 'archie' ? 'text-violet-700 active:bg-violet-50' : 'text-slate-600 active:bg-slate-100'}`}
    >
      {icon}
      <span className="max-w-full truncate">{label}</span>
    </button>
  );
}

const Spinner = () => <Loader2 className="animate-spin text-violet-500" />;

export function SiteBar({ archieBusy, onTab, onAsk }: { archieBusy: boolean; onTab: (tab: PanelTab) => void; onAsk: () => void }) {
  return (
    <nav className={BAR} style={barStyle} aria-label="Site settings">
      <div className="flex items-center gap-1 px-1.5 py-0.5">
        <BarButton icon={<Palette />} label="Brand" onClick={() => onTab('brand')} />
        <BarButton icon={<FileText />} label="Pages" onClick={() => onTab('pages')} />
        <BarButton icon={<Building2 />} label="Business" onClick={() => onTab('business')} />
        <BarButton data-archie-trigger="" tone="archie" icon={archieBusy ? <Spinner /> : <ArchieAIIcon />} label={archieBusy ? 'Working…' : 'Ask Archie'} onClick={onAsk} />
      </div>
    </nav>
  );
}

export function PreviewBar({ onExit }: { onExit: () => void }) {
  return (
    <div className={BAR} style={barStyle}>
      <div className="px-3 py-1.5">
        <button onClick={onExit} className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-base font-semibold text-white"><PenLine className="h-4 w-4" /> Back to editing</button>
      </div>
    </div>
  );
}

export interface TargetActions {
  ask: (target: ArchieTarget) => void;
  editImage: (t: CanvasTarget) => void;
  editLink: (t: CanvasTarget) => void;
  /** Every field of the section, opened at a list item when one is selected. */
  editContent: (instance: string, item?: { path: string; index: number }) => void;
  remove: (instance: string, path: string, kind: RemoveKind) => void;
  list: (instance: string, path: string, op: 'add' | 'duplicate' | 'remove' | 'move', index: number, to?: number) => void;
  section: (action: 'move' | 'duplicate' | 'remove' | 'show', instance: string, extra?: { to: number }) => void;
  addSection: (index: number) => void;
}

const NOUN: Record<CanvasTarget['kind'], string> = { text: 'This text', image: 'This image', link: 'This button or link', bg: 'This background', item: 'This item', other: 'This spot' };

export function TargetBar({ target, sectionName, sectionHidden, archieBusy, actions, onClear }: {
  target: CanvasTarget;
  sectionName?: string;
  sectionHidden?: boolean;
  archieBusy: boolean;
  actions: TargetActions;
  onClear: () => void;
}) {
  const [more, setMore] = useState(false);
  const { kind, instance, path, item, section } = target;
  const ask = () => actions.ask(target.ask);
  const last = section ? section.count - 1 : 0;
  const name = sectionName || 'This section';

  const removeLabel = kind === 'bg' ? 'Remove background image' : `Remove ${NOUN[kind].toLowerCase()}`;
  const groups: MenuGroup[] = !instance ? [] : [
    { heading: NOUN[kind], items: path && kind !== 'item' ? [{ label: removeLabel, icon: <Trash2 />, danger: true, onSelect: () => actions.remove(instance, path, kind === 'bg' ? 'bg' : 'field') }] : [] },
    {
      heading: `Item ${(item?.index ?? 0) + 1} of ${item?.count ?? 0}`,
      items: item ? [
        { label: 'Edit item', icon: <PenLine />, onSelect: () => actions.editContent(instance, item) },
        { label: 'Move item earlier', icon: <ArrowUp />, disabled: item.index === 0, onSelect: () => actions.list(instance, item.path, 'move', item.index, item.index - 1) },
        { label: 'Move item later', icon: <ArrowDown />, disabled: item.index >= item.count - 1, onSelect: () => actions.list(instance, item.path, 'move', item.index, item.index + 1) },
        { label: 'Duplicate item', icon: <Copy />, onSelect: () => actions.list(instance, item.path, 'duplicate', item.index) },
        { label: 'Add an item after', icon: <Plus />, onSelect: () => actions.list(instance, item.path, 'add', item.index + 1) },
        { label: 'Remove item', icon: <Trash2 />, danger: true, onSelect: () => actions.list(instance, item.path, 'remove', item.index) },
        { label: 'Remove the whole list', icon: <Trash2 />, danger: true, onSelect: () => actions.remove(instance, item.path, 'list') },
      ] : [],
    },
    {
      heading: section ? `${name}${section.global ? ' · on every page' : ''}` : undefined,
      items: !section ? [] : [
        { label: 'Edit all content', icon: <List />, onSelect: () => actions.editContent(instance) },
        {
          label: 'Ask Archie to change this section',
          icon: <ArchieAIIcon />,
          onSelect: () => actions.ask({ instance, section: section.key, tag: 'section', selector: null, text: '', html: null, hints: ['The owner picked the whole section from its menu, not one element in it.'] }),
        },
        ...(section.global || section.index < 0 ? [] : [
          ...(sectionHidden ? [{ label: 'Show section', icon: <Eye />, onSelect: () => actions.section('show', instance) }] : []),
          { label: 'Move section up', icon: <ArrowUp />, disabled: section.index === 0, onSelect: () => actions.section('move', instance, { to: section.index - 1 }) },
          { label: 'Move section down', icon: <ArrowDown />, disabled: section.index >= last, onSelect: () => actions.section('move', instance, { to: section.index + 1 }) },
          { label: 'Duplicate section', icon: <Copy />, onSelect: () => actions.section('duplicate', instance) },
          { label: 'Add a section above', icon: <Plus />, onSelect: () => actions.addSection(section.index) },
          { label: 'Add a section below', icon: <Plus />, onSelect: () => actions.addSection(section.index + 1) },
          { label: 'Delete section', icon: <Trash2 />, danger: true, onSelect: () => actions.section('remove', instance) },
        ]),
        ...(section.global && instance === 'header' ? [{ label: 'Add a section below', icon: <Plus />, onSelect: () => actions.addSection(0) }] : []),
        ...(section.global && instance === 'footer' ? [{ label: 'Add a section above', icon: <Plus />, onSelect: () => actions.addSection(section.count) }] : []),
      ],
    },
  ];

  return (
    <>
      <div className={BAR} style={barStyle} role="toolbar" aria-label={`${NOUN[kind]}: actions`}>
        <div className="flex h-[60px] items-center gap-1 px-1.5">
          <button onClick={onClear} className="flex h-11 w-9 shrink-0 items-center justify-center rounded-full text-slate-400 active:bg-slate-100" aria-label="Deselect"><X className="h-5 w-5" /></button>
          {kind === 'other' ? (
            <button data-archie-trigger="" onClick={ask} className="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-violet-200 bg-violet-50 px-3.5 text-left text-[15px] text-violet-700 active:bg-violet-100">
              {archieBusy ? <Loader2 className="h-5 w-5 shrink-0 animate-spin" /> : <ArchieAIIcon className="h-5 w-5 shrink-0" />}
              <span className="truncate">What would you like to change?</span>
            </button>
          ) : (
            <>
              {kind === 'text' && <span className="min-w-0 flex-1 truncate px-1 text-sm text-slate-500">{target.ask.text ? `“${target.ask.text}”` : 'Text'}</span>}
              {(kind === 'image' || kind === 'bg') && <BarButton icon={<ImageIcon />} label={kind === 'bg' ? 'Background' : 'Replace'} onClick={() => actions.editImage(target)} />}
              {kind === 'link' && <BarButton icon={<Link2 />} label="Edit" onClick={() => actions.editLink(target)} />}
              {kind === 'item' && item && instance && (
                <>
                  <BarButton icon={<PenLine />} label="Edit" onClick={() => actions.editContent(instance, item)} />
                  <BarButton icon={<ArrowUp />} label="Earlier" disabled={item.index === 0} onClick={() => actions.list(instance, item.path, 'move', item.index, item.index - 1)} />
                  <BarButton icon={<ArrowDown />} label="Later" disabled={item.index >= item.count - 1} onClick={() => actions.list(instance, item.path, 'move', item.index, item.index + 1)} />
                </>
              )}
              <BarButton data-archie-trigger="" tone="archie" icon={archieBusy ? <Spinner /> : <ArchieAIIcon />} label="Ask Archie" onClick={ask} />
            </>
          )}
          {groups.some((g) => g.items.length > 0) && (
            <button onClick={() => setMore(true)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-600 active:bg-slate-100" aria-haspopup="dialog" aria-label="More actions"><MoreHorizontal className="h-5 w-5" /></button>
          )}
        </div>
      </div>
      {more && <MenuSheet title="What would you like to do?" groups={groups} onClose={() => setMore(false)} />}
    </>
  );
}
