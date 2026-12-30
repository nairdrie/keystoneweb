/** Search, filter and sort for the "Switch site" menu. No server imports: it runs in the browser. */

/** A site as returned by GET /api/user/sites. */
export interface SiteListItem {
  id: string;
  siteSlug?: string;
  /** The full address people visit, when the site has one. */
  domain?: string;
  businessType?: string | null;
  category?: string | null;
  createdAt?: string;
  updatedAt?: string;
  isPublished?: boolean;
}

export const SITE_STATUSES = ['all', 'live', 'draft'] as const;
export type SiteStatus = (typeof SITE_STATUSES)[number];

export const SITE_SORTS = ['updated', 'created', 'name_asc', 'name_desc'] as const;
export type SiteSort = (typeof SITE_SORTS)[number];

export const SITE_SORT_LABELS: Record<SiteSort, string> = {
  updated: 'Recently updated',
  created: 'Newest first',
  name_asc: 'Name A–Z',
  name_desc: 'Name Z–A',
};

export function siteLabel(site: SiteListItem): string {
  return site.siteSlug || `Site ${site.id.slice(0, 8)}`;
}

/** Lowercase, without accents, so "cafe" finds "Café". */
function fold(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** Every word has to appear somewhere in the name, address, category or type. */
export function searchSites<T extends SiteListItem>(sites: T[], query: string): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return sites;
  return sites.filter((site) => {
    const text = fold([siteLabel(site), site.domain, site.category, site.businessType].filter(Boolean).join(' '));
    return words.every((word) => text.includes(word));
  });
}

export function filterSites<T extends SiteListItem>(sites: T[], status: SiteStatus): T[] {
  return status === 'all' ? sites : sites.filter((site) => Boolean(site.isPublished) === (status === 'live'));
}

const time = (iso: string | undefined) => (iso && Date.parse(iso)) || 0;
const byName = (a: SiteListItem, b: SiteListItem) =>
  siteLabel(a).localeCompare(siteLabel(b), undefined, { numeric: true, sensitivity: 'base' });

export function sortSites<T extends SiteListItem>(sites: T[], sort: SiteSort): T[] {
  return [...sites].sort((a, b) => {
    switch (sort) {
      case 'name_asc': return byName(a, b);
      case 'name_desc': return byName(b, a);
      case 'created': return time(b.createdAt) - time(a.createdAt) || byName(a, b);
      default: return time(b.updatedAt) - time(a.updatedAt) || byName(a, b);
    }
  });
}
