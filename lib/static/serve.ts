/**
 * Serving static sites. The middleware calls serveStatic() for requests to a
 * static site's address (or a preview's); it decides everything — which version,
 * 404, 304, over the monthly limit — and rewrites real files to
 * /static-site/<version>/<file>, which only streams bytes.
 *
 * The version is part of that internal URL, so publishing and rolling back is
 * one row changing: the next request goes to other URLs, and what a CDN cached
 * for the old version is never asked for again.
 *
 * Runs in the middleware: no Node imports.
 */
import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { monthlyBytes, STATIC_BUCKET } from './config';

/** Who is asked for: a published address or a preview. Exactly one is set. */
export type StaticHost = { address: string } | { preview: string };

export interface ResolvedFile { sha256: string; size: number; type: string; key: string | null }
export interface Resolved {
  static: boolean;
  site?: string;
  version?: string;
  unlisted?: boolean;
  used?: number;
  file?: ResolvedFile | null;
}

function supabase(path: string, init: RequestInit = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  return fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}${path}`, {
    ...init,
    cache: 'no-store',
    headers: { apikey: key, Authorization: `Bearer ${key}`, ...(init.headers || {}) },
  });
}

const rpc = (name: string, args: object) =>
  supabase(`/rest/v1/rpc/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });

/** What this host serves at `path` right now. Null if the database couldn't say (or migration 104 isn't applied). */
export async function resolveStatic(host: StaticHost, path: string): Promise<Resolved | null> {
  try {
    const res = await rpc('static_resolve', {
      p_address: 'address' in host ? host.address : null,
      p_preview: 'preview' in host ? host.preview : null,
      p_path: path,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Resolved | null;
    if (data?.static && 'address' in host) remember(host.address, true);
    return data;
  } catch {
    return null;
  }
}

// Whether an address belongs to a static site hardly ever changes, so it is remembered for a minute.
// Which version is live is never remembered.
const known = new Map<string, { isStatic: boolean; until: number }>();
function remember(address: string, isStatic: boolean) {
  if (known.size > 5000) known.clear();
  known.set(address, { isStatic, until: Date.now() + 60_000 });
}
export function rememberedStatic(address: string): boolean | undefined {
  const hit = known.get(address);
  return hit && hit.until > Date.now() ? hit.isStatic : undefined;
}

/** For paths that normal sites answer without a site lookup (/api, images). Any failure means "a normal site". */
export async function isStaticAddress(address: string): Promise<boolean> {
  const hit = rememberedStatic(address);
  if (hit !== undefined) return hit;
  try {
    const res = await supabase(`/rest/v1/static_sites?select=id&address=eq.${encodeURIComponent(address)}`);
    const isStatic = res.ok && ((await res.json()) as unknown[]).length > 0;
    remember(address, isStatic);
    return isStatic;
  } catch {
    return false;
  }
}

export const encodePath = (path: string) => {
  let binary = '';
  for (const byte of new TextEncoder().encode(path)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const decodePath = (encoded: string): string | null => {
  try {
    const binary = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
};

/** Headers every answer of this site carries, whatever it is. */
export function siteHeaders(opts: { noindex: boolean; preview: boolean }): Record<string, string> {
  return {
    'X-Content-Type-Options': 'nosniff',
    // The site's own code may do anything on its own origin; other sites can't frame it or embed its files.
    'Content-Security-Policy': "frame-ancestors 'self'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Origin-Agent-Cluster': '?1',
    ...(opts.noindex || opts.preview ? { 'X-Robots-Tag': 'noindex, nofollow, noarchive' } : {}),
    // A preview's address is its secret: don't tell other sites.
    ...(opts.preview ? { 'Referrer-Policy': 'same-origin' } : {}),
  };
}

export const etagOf = (file: ResolvedFile) => `"${file.sha256}"`;

/** Browsers check back every time, so an update shows without a hard refresh; unchanged files cost no download (304). */
export const cacheControl = (preview: boolean) => `${preview ? 'private' : 'public'}, max-age=0, must-revalidate`;

const plain = (status: number, text: string, headers: Record<string, string>) =>
  new NextResponse(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });

/** A single `bytes=` range within the file, 'invalid' if it's outside it, or null for the whole file. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | 'invalid' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() || '');
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end || start >= size ? 'invalid' : { start, end };
}

/** The file a URL path asks for: "" when the path can't be decoded (never a file). */
export function staticPath(pathname: string): string {
  try {
    return decodeURIComponent(pathname.slice(1)) || 'index.html';
  } catch {
    return '';
  }
}

export async function serveStatic(request: NextRequest, event: NextFetchEvent, host: StaticHost, resolved?: Resolved | null): Promise<NextResponse> {
  const preview = 'preview' in host;
  const path = staticPath(request.nextUrl.pathname);
  const answer = resolved ?? (await resolveStatic(host, path));
  if (!answer) return plain(503, 'This site is temporarily unavailable. Please try again.', { 'Retry-After': '30', ...siteHeaders({ noindex: true, preview }) });

  const headers = siteHeaders({ noindex: !!answer.unlisted, preview });
  if (!answer.version || !answer.site) return plain(404, preview ? 'This preview link has expired or was replaced.' : 'Not found', { 'X-Robots-Tag': 'noindex', ...headers });
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, 'Method not allowed', { Allow: 'GET, HEAD', ...headers });
  // A service worker would keep answering with old files after a rollback, unpublish or deletion.
  if (request.headers.get('service-worker') === 'script') return plain(403, 'Service workers are not available on static sites.', headers);
  const file = answer.file;
  if (!path || !file) return plain(404, 'Not found', headers);

  const etag = etagOf(file);
  const matches = (request.headers.get('if-none-match') || '').split(',').some((t) => t.trim().replace(/^W\//, '') === etag || t.trim() === '*');
  if (matches) return new NextResponse(null, { status: 304, headers: { ETag: etag, 'Cache-Control': cacheControl(preview), ...headers } });

  if ((answer.used || 0) >= monthlyBytes()) {
    return plain(503, 'This site has reached its traffic limit for the month.', { 'Retry-After': '86400', ...headers });
  }
  if (request.method === 'GET') {
    const range = parseRange(request.headers.get('range'), file.size);
    const bytes = range === 'invalid' ? 0 : range ? range.end - range.start + 1 : file.size;
    if (bytes) event.waitUntil(rpc('static_count_bytes', { p_site: answer.site, p_bytes: bytes }).catch(() => {}));
  }

  const url = request.nextUrl.clone();
  url.pathname = `/static-site/${answer.version}/${encodePath(path)}`;
  url.search = ''; // the same file whatever the query, so it's cached once
  return NextResponse.rewrite(url);
}

/** The stored bytes of a file (or part of it), straight from the private bucket. */
export function fetchStored(key: string, range?: { start: number; end: number } | null): Promise<Response> {
  return supabase(`/storage/v1/object/${STATIC_BUCKET}/${key}`, {
    headers: { 'Accept-Encoding': 'identity', ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}) },
  });
}
