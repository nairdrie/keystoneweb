/**
 * Streams one file of a static site, exactly as uploaded. Internal: reached only
 * through the middleware's rewrite (lib/static/serve.ts). It doesn't trust that:
 * the host must be a static site's address or preview, and the version must be
 * the one that host serves now.
 */
import type { NextRequest } from 'next/server';
import { parseHost } from '@/lib/env/domain';
import { previewKeyFrom } from '@/lib/static/config';
import { cacheControl, decodePath, etagOf, fetchStored, parseRange, resolveStatic, siteHeaders } from '@/lib/static/serve';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Vercel's CDN doesn't keep function responses over 10 MB. */
const CDN_MAX_BYTES = 10 * 1024 * 1024;

type Context = { params: Promise<{ version: string; file: string }> };

const plain = (status: number, text: string, headers: Record<string, string> = {}) =>
  new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });

async function serve(request: NextRequest, { params }: Context, withBody: boolean): Promise<Response> {
  const { version, file: encoded } = await params;
  const path = decodePath(encoded);
  const host = parseHost(request.headers.get('host') || '');
  if (host.kind !== 'published' || !host.subdomain || !path) return plain(404, 'Not found');

  const previewKey = previewKeyFrom(host.subdomain);
  const preview = !!previewKey;
  const now = await resolveStatic(previewKey ? { preview: previewKey } : { address: host.subdomain }, path);
  if (!now) return plain(503, 'This site is temporarily unavailable. Please try again.', { 'Retry-After': '30' });
  const headers = siteHeaders({ noindex: !!now.unlisted, preview });
  // Published in the moment between the middleware and here: ask again, for the new version.
  if (now.version && now.version !== version) {
    return plain(307, '', { Location: `/${path.split('/').map(encodeURIComponent).join('/')}`, ...headers });
  }
  const file = now.file;
  if (!now.version || !file) return plain(404, 'Not found', headers);

  Object.assign(headers, { ETag: etagOf(file), 'Cache-Control': cacheControl(preview), 'Accept-Ranges': 'bytes', 'Content-Type': file.type });
  const ifRange = request.headers.get('if-range');
  const range = ifRange && ifRange !== etagOf(file) ? null : parseRange(request.headers.get('range'), file.size);
  if (range === 'invalid') return plain(416, '', { ...headers, 'Content-Type': 'text/plain', 'Content-Range': `bytes */${file.size}` });

  headers['Content-Length'] = String(range ? range.end - range.start + 1 : file.size);
  if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${file.size}`;
  // The CDN may keep whole files for good: this URL names the version, and a version never changes.
  else if (withBody && !preview && file.size <= CDN_MAX_BYTES) headers['Vercel-CDN-Cache-Control'] = 'public, max-age=31536000';

  const status = range ? 206 : 200;
  if (!withBody || !file.key) return new Response(null, { status, headers });
  const stored = await fetchStored(file.key, range).catch(() => null);
  if (!stored?.ok || !stored.body || stored.status !== status) {
    console.error('[static] could not read a stored file', { version, status: stored?.status });
    void stored?.body?.cancel();
    return plain(502, 'This file could not be loaded. Please try again.');
  }
  return new Response(stored.body, { status, headers });
}

export const GET = (request: NextRequest, context: Context) => serve(request, context, true);
export const HEAD = (request: NextRequest, context: Context) => serve(request, context, false);
