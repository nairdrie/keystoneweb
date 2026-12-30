import { NextRequest, NextResponse } from 'next/server';
import { requireSiteAccess, siteAccessErrorResponse } from '@/lib/auth/site-access';
import { createAdminClient } from '@/lib/db/supabase-admin';
import { previewUrl } from '@/lib/previews/links';

/** POST { siteId, path? } → { url }: the site's preview link, good for another 30 days. */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const access = await requireSiteAccess(body.siteId, request);
    const path = typeof body.path === 'string' && /^\/[a-z0-9/_-]*$/i.test(body.path) ? body.path : '/';
    return NextResponse.json({ url: await previewUrl(createAdminClient(), access.siteId, path) });
  } catch (e) {
    return siteAccessErrorResponse(e);
  }
}
