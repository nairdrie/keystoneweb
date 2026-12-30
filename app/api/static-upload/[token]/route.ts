/**
 * Upload link for one version of a static site (from the create_static_upload MCP tool).
 *
 * GET              → a page to drop the zip on
 * GET ?status=1    → how the upload went, as JSON
 * GET ?script=1    → a bash script that uploads a zip of any size
 * POST {action:'start', size}        → links for sending the zip's parts straight to storage
 * POST {action:'finish', upload_id}  → checks and unpacks it
 * POST with a small zip as the body, or as a form's `file` → does it all in one request
 *
 * An upload only ever makes a draft; publishing needs the owner's agent.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/db/supabase-admin';
import { APP_URL, PUBLISHED_ROOT } from '@/lib/env/domain';
import { STATIC_LIMITS } from '@/lib/static/config';
import { describeVersion, finishUpload, loadStaticSite, loadVersion, processZip, startUpload, staticHostingEnabled, type StaticSite, type StaticVersion } from '@/lib/static/store';
import { messagePage, uploadPage, uploadScript } from '@/lib/static/upload-page';
import { verifyStaticUploadToken } from '@/lib/static/upload-token';
import { OpError } from '@/lib/v2/ops';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

type Context = { params: Promise<{ token: string }> };

const HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' };
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: HEADERS });
const page = (html: string, status = 200) =>
  new NextResponse(html, { status, headers: { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "frame-ancestors 'none'" } });

async function open(token: string) {
  const grant = await verifyStaticUploadToken(token);
  if (!grant) throw new OpError('This upload link is invalid or has expired. Ask your AI assistant for a new one.', 401);
  const db = createAdminClient();
  if (!(await staticHostingEnabled(db, grant.userId))) throw new OpError('Static hosting is turned off for this account.', 403);
  const site = await loadStaticSite(db, grant.userId, grant.siteId);
  const version = await loadVersion(db, site.id, grant.versionId);
  if (version.status === 'deleted') throw new OpError('This version was deleted. Ask your AI assistant for a new upload link.', 410);
  return { db, grant, site, version };
}

const status = (site: StaticSite, version: StaticVersion) => {
  const v = describeVersion(site, version);
  return { ...v, status: version.status === 'ready' ? 'draft' : v.status };
};

export async function GET(request: NextRequest, { params }: Context) {
  const { token } = await params;
  const query = request.nextUrl.searchParams;
  try {
    const { site, version, grant } = await open(token);
    if (query.has('status')) return json(status(site, version));
    if (query.has('script')) {
      return new NextResponse(uploadScript(`${APP_URL.replace(/\/$/, '')}/api/static-upload/${token}`), { headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    if (version.status === 'ready') return page(messagePage('Already uploaded', `This link was for version ${version.number} of ${site.name}, and its files have arrived. For an update, ask your AI assistant for a new link.`));
    return page(uploadPage({ siteName: site.name, address: `${site.address}.${PUBLISHED_ROOT}`, versionNumber: version.number, expiresAt: grant.expiresAt }));
  } catch (e) {
    if (!(e instanceof OpError)) throw e;
    if (query.has('status')) return json({ error: e.message }, e.status);
    if (query.has('script')) return new NextResponse(`echo ${JSON.stringify(e.message)} >&2; exit 1\n`, { headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });
    return page(messagePage('Upload link unavailable', e.message), e.status);
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  const { token } = await params;
  try {
    const { db, site, version } = await open(token);
    if (version.status === 'ready') throw new OpError('This version was uploaded already. Get a new link for an update.', 409);

    const type = request.headers.get('content-type') || '';
    if (type.startsWith('application/json')) {
      const body = (await request.json().catch(() => ({}))) as { action?: string; size?: number; upload_id?: string };
      if (body.action === 'start') {
        const upload = await startUpload(db, version, Number(body.size));
        if (request.nextUrl.searchParams.get('format') === 'text') {
          return new NextResponse([upload.id, upload.partBytes, ...upload.urls].join('\n'), { headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });
        }
        return json({ upload_id: upload.id, part_bytes: upload.partBytes, urls: upload.urls });
      }
      if (body.action === 'finish') return json(status(site, await finishUpload(db, version, String(body.upload_id || ''))));
      throw new OpError('Send action "start" with the zip\'s size, then "finish" with the upload_id.');
    }

    const tooBig = `Zips over ${STATIC_LIMITS.directBytes / 1024 / 1024} MB can't be sent in one request. Use: curl -fsSL "<this link>?script=1" | bash -s -- site.zip`;
    if (Number(request.headers.get('content-length')) > STATIC_LIMITS.directBytes + 4096) throw new OpError(tooBig, 413);
    let zip: Buffer;
    if (type.startsWith('multipart/form-data')) {
      const file = (await request.formData().catch(() => null))?.get('file');
      if (!file || typeof file === 'string') throw new OpError('Send the zip in a form field called "file".');
      zip = Buffer.from(await file.arrayBuffer());
    } else {
      zip = Buffer.from(await request.arrayBuffer());
    }
    if (zip.length > STATIC_LIMITS.directBytes) throw new OpError(tooBig, 413);
    if (!zip.length) throw new OpError('No zip was sent.');
    return json(status(site, await processZip(db, version, async () => zip)));
  } catch (e) {
    if (e instanceof OpError) return json({ error: e.message }, e.status);
    console.error('[static upload]', e);
    return json({ error: 'Something went wrong. Try the upload again.' }, 500);
  }
}
