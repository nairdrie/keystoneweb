/** Static sites: limits and names shared by the middleware, routes and tools. Edge-safe (no Node imports). */
import { PUBLISHED_ROOT } from '@/lib/env/domain';

const MB = 1024 * 1024;

export const STATIC_BUCKET = 'static-sites';
export const STATIC_LIMITS = {
  files: 2000,
  fileBytes: 25 * MB,
  siteBytes: 250 * MB,
  /** The zip itself; a little over siteBytes, for files that don't compress. */
  zipBytes: 260 * MB,
  /** Zips go straight to storage in parts: our own server can't take a body this big. */
  partBytes: 16 * MB,
  /** Largest zip the upload link takes in one plain POST. */
  directBytes: 4 * MB,
  pathBytes: 600,
  /** Kept versions per site (ready ones). */
  versions: 10,
} as const;

/** Bytes a site may send visitors per calendar month. Past it that one site pauses, not all of Keystone. */
export function monthlyBytes(): number {
  const gb = Number(process.env.STATIC_MONTHLY_GB);
  return (Number.isFinite(gb) && gb > 0 ? gb : 5) * 1024 * MB;
}

/** Previews get an origin of their own: ksp-<key>.kswd.ca. */
const PREVIEW_HOST = /^ksp-([a-z2-7]{26})$/;
export const previewKeyFrom = (subdomain: string): string | null => PREVIEW_HOST.exec(subdomain)?.[1] ?? null;
export const previewUrl = (key: string) => `https://ksp-${key}.${PUBLISHED_ROOT}/`;
export const publicUrl = (address: string) => `https://${address}.${PUBLISHED_ROOT}/`;

const RESERVED = new Set(
  ('www app api admin ops sites mail smtp imap email webmail staging dev cdn static assets media auth oauth login signin signup ' +
    'account accounts billing pay payment payments checkout secure security support help status docs ns1 ns2 mx keystone keystoneweb').split(' '),
);

/** "airtree" or "airtree.kswd.ca" → "airtree"; null if it can't be used. */
export function normalizeAddress(raw: string): string | null {
  let address = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (address.endsWith(`.${PUBLISHED_ROOT}`)) address = address.slice(0, -PUBLISHED_ROOT.length - 1);
  if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(address)) return null;
  // xn-- would allow look-alike names; ksp- is for previews.
  if (RESERVED.has(address) || address.startsWith('ksp-') || address.startsWith('xn--')) return null;
  return address;
}
