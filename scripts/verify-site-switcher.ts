/** Search, filter and sort in the "Switch site" menu.  npm run test:site-switcher */
import assert from 'node:assert/strict';
import { filterSites, searchSites, sortSites, type SiteListItem } from '../lib/sites/site-list';

const sites: SiteListItem[] = [
  { id: 'aaaaaaaa-0000', siteSlug: 'Site 10', category: 'roofing', createdAt: '2026-01-03T00:00:00Z', updatedAt: '2026-02-01T00:00:00Z', isPublished: true, domain: 'northline.example' },
  { id: 'bbbbbbbb-0000', siteSlug: 'site 2', category: 'salon', createdAt: '2026-01-02T00:00:00Z', updatedAt: '2026-02-03T00:00:00Z' },
  { id: 'cccccccc-0000', siteSlug: 'Café Olé', category: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-02-02T00:00:00Z', isPublished: false },
  { id: 'dddddddd-0000' }, // unnamed, no dates
];
const ids = (list: SiteListItem[]) => list.map((s) => s.id[0]).join('');

assert.equal(ids(searchSites(sites, '  ')), 'abcd');
assert.equal(ids(searchSites(sites, 'cafe ole')), 'c', 'accents are ignored');
assert.equal(ids(searchSites(sites, 'ROOF northline')), 'a', 'words match across fields, in any order');
assert.equal(ids(searchSites(sites, 'site dddd')), 'd', 'an unnamed site is found by the label shown');
assert.equal(ids(searchSites(sites, 'roofing salon')), '', 'every word has to match');

assert.equal(ids(filterSites(sites, 'live')), 'a');
assert.equal(ids(filterSites(sites, 'draft')), 'bcd', 'a missing isPublished counts as draft');

assert.equal(ids(sortSites(sites, 'updated')), 'bcad', 'undated sites go last');
assert.equal(ids(sortSites(sites, 'created')), 'abcd');
assert.equal(ids(sortSites(sites, 'name_asc')), 'cbad', 'numbers sort as numbers: 2 before 10');
assert.equal(ids(sortSites(sites, 'name_desc')), 'dabc');
assert.equal(ids(sites), 'abcd', 'the original list is untouched');

console.log('site switcher: ok');
