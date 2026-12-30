'use client';

/**
 * Site title in the v2 editor's top bar, doubling as a switcher between the
 * owner's sites (same list as the admin dashboard's "Switch site").
 */
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import SiteSwitcherMenu from '@/app/components/SiteSwitcherMenu';

const designHref = (id: string) => `/design?siteId=${encodeURIComponent(id)}`;

/** The owner's sites plus "Create New Site", filling a sheet on phones. */
export function SiteList({ siteId, title, onPick, onClose }: { siteId: string; title: string; onPick: (href: string) => void; onClose: () => void }) {
  return (
    <SiteSwitcherMenu
      inline
      accent="blue"
      currentSiteId={siteId}
      currentLabel={title}
      onSelect={(id) => onPick(designHref(id))}
      onCreate={() => onPick('/onboarding')}
      onClose={onClose}
    />
  );
}

export default function SiteSwitcher({
  siteId,
  title,
  subtitle,
  onSwitch,
}: {
  siteId: string;
  title: string;
  subtitle: string;
  /** Navigate to another site's editor (or any href), after pending saves finish. */
  onSwitch: (href: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div data-site-switcher className="relative min-w-0">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex min-w-0 max-w-[260px] items-center gap-1.5 rounded-lg px-2 py-1 text-left hover:bg-slate-100"
        title="Switch site"
        aria-expanded={open}
      >
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold text-slate-900">{title}</span>
          <span className="block truncate text-[11px] text-slate-500">{subtitle}</span>
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <SiteSwitcherMenu
          accent="blue"
          currentSiteId={siteId}
          currentLabel={title}
          onSelect={(id) => onSwitch(designHref(id))}
          onCreate={() => onSwitch('/onboarding')}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
