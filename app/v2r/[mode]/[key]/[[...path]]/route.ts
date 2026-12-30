/**
 * Renderer for agent-built (engine v2) sites.
 *
 *   /v2r/pub/<siteId>/<path>    published release — reached via the middleware
 *                               rewrite for *.kswd.ca and custom domains
 *   /v2r/draft/<token>/<path>   signed draft link (editor canvas, screenshots, and previews
 *                               shared before /preview/<name>/<code> existed)
 *
 * An expired preview link shows the site owner an "Extend for another week"
 * button (POST to the same URL); other visitors just see that it has expired.
 *
 * Drafts are served with a CSP sandbox so agent JS runs in an opaque origin
 * and can never read keystoneweb.ca cookies or storage, even though the draft
 * is served from the app host.
 */
import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/db/supabase-admin';
import { parseHost } from '@/lib/env/domain';
import { ALLOWED_SCRIPT_HOSTS_FOR_CSP } from '@/lib/v2/render';
import { loadRelease, loadSiteRow, siteMetaFromRow } from '@/lib/v2/store';
import { ENGINE_V2 } from '@/lib/v2/types';
import { inspectDraftToken, type DraftTokenCheck } from '@/lib/v2/preview-token';
import { draftLinkExtendedUntil, extendDraftLink } from '@/lib/v2/draft-link-extensions';
import { SANDBOX_CSP, draftResponse, expiredPage, expiredViewer, htmlResponse, isSameOriginPost, notFound } from '@/lib/v2/draft-response';
import { renderSitePath } from '@/lib/v2/articles';
import { readMemberToken } from '@/lib/membership/auth';
import { resolveMemberVisitor } from '@/lib/membership/access';

export const dynamic = 'force-dynamic';

/** A correctly signed preview token whose own expiry passed, but which the owner extended. */
async function isExtended(db: ReturnType<typeof createAdminClient>, key: string, check: DraftTokenCheck): Promise<boolean> {
  if (check.status !== 'expired' || check.mode !== 'preview') return false;
  const until = await draftLinkExtendedUntil(db, key, check.siteId);
  return !!until && until.getTime() > Date.now();
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ mode: string; key: string; path?: string[] }> }) {
  const { mode, key, path } = await params;
  const pathname = `/${(path || []).map(encodeURIComponent).join('/')}`;
  const db = createAdminClient();

  if (mode === 'pub') {
    const site = await loadSiteRow(db, key);
    if (!site || site.deleted_at || !site.is_published || site.engine !== ENGINE_V2 || !site.v2_release_id) return notFound();
    const bundle = await loadRelease(db, site.v2_release_id);
    if (!bundle) return notFound();

    const host = (request.headers.get('host') || '').split(':')[0];
    const hostKind = parseHost(host).kind;
    const siteUrl = site.custom_domain ? `https://${site.custom_domain}` : bundle.site.domain ? `https://${bundle.site.domain}` : `https://${host}`;
    // The member cookie is host-only on the site's own domain; on the app host there is none.
    const memberToken = readMemberToken(request.cookies);
    const rendered = await renderSitePath(db, bundle, site.id, pathname, {
      mode: 'published',
      siteUrl,
      version: site.v2_release_id,
      resolveVisitor: (access) => resolveMemberVisitor(db, site.id, memberToken, access?.packages),
    });

    const csp = [
      `script-src 'self' blob: ${ALLOWED_SCRIPT_HOSTS_FOR_CSP} https://www.googletagmanager.com`,
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'self'",
    ];
    // Reached directly on the app host (not through the site's own domain):
    // isolate it so site scripts can't touch app cookies.
    if (hostKind === 'app' || hostKind === 'ops') csp.push(SANDBOX_CSP);

    return htmlResponse(rendered.html, rendered.status, {
      // Members-only pages/sections differ per visitor: never cache them publicly.
      'Cache-Control': rendered.personalized ? 'private, no-store' : 'public, s-maxage=60, stale-while-revalidate=300',
      ...(rendered.personalized ? { Vary: 'Cookie' } : {}),
      'Content-Security-Policy': csp.join('; '),
    });
  }

  if (mode === 'draft') {
    const check = await inspectDraftToken(key);
    if (!check) return notFound('This preview link is not valid.');
    if (check.status === 'expired' && !(await isExtended(db, key, check))) {
      // Editor canvas links are short-lived and renewed by reloading the editor.
      if (check.mode !== 'preview') return notFound('This preview link has expired.');
      const site = await loadSiteRow(db, check.siteId);
      if (!site || site.deleted_at) return notFound();
      const { viewer } = await expiredViewer(request, check.siteId);
      return expiredPage({
        siteTitle: siteMetaFromRow(site).title,
        viewer,
        period: 'another week',
        selfUrl: `${request.nextUrl.pathname}${request.nextUrl.search}`,
      });
    }
    return draftResponse(request, db, { siteId: check.siteId, mode: check.mode, pathname, linkBase: `/v2r/draft/${key}` });
  }

  return notFound();
}

/** POST /v2r/draft/<token>/<path>: the owner extends an expired preview link by a week. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ mode: string; key: string; path?: string[] }> }) {
  const { mode, key } = await params;
  if (mode !== 'draft') return notFound();

  if (!isSameOriginPost(request)) return htmlResponse('Forbidden', 403, { 'Cache-Control': 'no-store' });

  const check = await inspectDraftToken(key);
  if (!check || check.mode !== 'preview') return notFound('This preview link is not valid.');

  const db = createAdminClient();
  const site = await loadSiteRow(db, check.siteId);
  if (!site || site.deleted_at) return notFound();

  const selfUrl = `${request.nextUrl.pathname}${request.nextUrl.search}`;
  const { viewer, userId } = await expiredViewer(request, check.siteId);
  if (viewer !== 'owner' || !userId) {
    return expiredPage({ siteTitle: siteMetaFromRow(site).title, viewer, selfUrl, period: 'another week' });
  }

  try {
    await extendDraftLink(db, key, check.siteId, userId);
  } catch (e) {
    console.error('[v2r] extending draft link failed:', e);
    return expiredPage({
      siteTitle: siteMetaFromRow(site).title,
      viewer,
      selfUrl,
      period: 'another week',
      error: "Couldn't extend the link. Please try again.",
    });
  }
  // Back to the same link, which now works again.
  return new Response(null, { status: 303, headers: { Location: selfUrl, 'Cache-Control': 'no-store' } });
}
