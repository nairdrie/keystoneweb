/**
 * /preview/<name>/<code>/<path>: the link for showing somebody a draft
 * (lib/previews/links.ts). The draft is served at this address, not redirected,
 * so the short link is also what visitors see and copy.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/db/supabase-admin';
import { PREVIEW_LINK_DAYS, findPreviewLink, renewPreviewLink } from '@/lib/previews/links';
import { draftResponse, expiredPage, expiredViewer, htmlResponse, isSameOriginPost, notFound } from '@/lib/v2/draft-response';
import { loadSiteRow, siteMetaFromRow } from '@/lib/v2/store';
import { ENGINE_V2 } from '@/lib/v2/types';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ slug: string; code: string; path?: string[] }> };

const period = `another ${PREVIEW_LINK_DAYS} days`;

async function open(code: string) {
  const db = createAdminClient();
  const link = await findPreviewLink(db, code);
  const site = link && (await loadSiteRow(db, link.siteId));
  return link && site && !site.deleted_at ? { db, link, site } : null;
}

const selfUrlOf = (request: NextRequest) => `${request.nextUrl.pathname}${request.nextUrl.search}`;

export async function GET(request: NextRequest, { params }: Context) {
  const { slug, code, path } = await params;
  const found = await open(code);
  if (!found) return notFound('This preview link is not valid.');
  const { db, link, site } = found;

  if (link.expired) {
    const { viewer } = await expiredViewer(request, site.id);
    return expiredPage({ siteTitle: siteMetaFromRow(site).title, viewer, selfUrl: selfUrlOf(request), period });
  }
  // Classic sites have their own preview page.
  if (site.engine !== ENGINE_V2) {
    return new NextResponse(null, { status: 307, headers: { Location: `/preview?siteId=${site.id}`, 'Cache-Control': 'no-store' } });
  }
  return draftResponse(request, db, {
    siteId: site.id,
    mode: 'preview',
    pathname: `/${(path || []).map(encodeURIComponent).join('/')}`,
    linkBase: `/preview/${encodeURIComponent(slug)}/${link.code}`,
  });
}

/** The owner keeps an expired link working for another 30 days. */
export async function POST(request: NextRequest, { params }: Context) {
  if (!isSameOriginPost(request)) return htmlResponse('Forbidden', 403, { 'Cache-Control': 'no-store' });
  const found = await open((await params).code);
  if (!found) return notFound('This preview link is not valid.');
  const { db, link, site } = found;

  const page = { siteTitle: siteMetaFromRow(site).title, selfUrl: selfUrlOf(request), period };
  const { viewer } = await expiredViewer(request, site.id);
  if (viewer !== 'owner') return expiredPage({ ...page, viewer });
  try {
    await renewPreviewLink(db, link.code);
  } catch (e) {
    console.error('[preview links] could not extend:', e);
    return expiredPage({ ...page, viewer, error: "Couldn't extend the link. Please try again." });
  }
  return new Response(null, { status: 303, headers: { Location: page.selfUrl, 'Cache-Control': 'no-store' } });
}
