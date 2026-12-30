/** What visitors of a v2 draft link get: the draft itself, or why they can't see it. */
import type { NextRequest } from 'next/server';
import { requireSiteAccess, SiteAccessDeniedError } from '@/lib/auth/site-access';
import { APP_URL } from '@/lib/env/domain';
import { renderSitePath } from './articles';
import type { DraftMode } from './preview-token';
import { escapeHtml } from './sanitize';
import { loadDraftBundle, type Db } from './store';

export const SANDBOX_CSP = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";

export function htmlResponse(body: string, status: number, headers: Record<string, string>) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
}

export function notFound(message = 'Not found') {
  return htmlResponse(`<!doctype html><title>${message}</title><p style="font:16px system-ui;padding:3rem;text-align:center">${message}</p>`, 404, { 'Cache-Control': 'no-store' });
}

type ExpiredViewer = 'owner' | 'signed-out' | 'other';

/** Who is looking at an expired link: only the site's owner (or staff managing it) may extend it. */
export async function expiredViewer(request: NextRequest, siteId: string): Promise<{ viewer: ExpiredViewer; userId?: string }> {
  try {
    const access = await requireSiteAccess(siteId, request);
    return { viewer: 'owner', userId: access.user.id };
  } catch (e) {
    if (e instanceof SiteAccessDeniedError && e.status === 401) return { viewer: 'signed-out' };
    return { viewer: 'other' };
  }
}

export function expiredPage(opts: { siteTitle: string; viewer: ExpiredViewer; selfUrl: string; period: string; error?: string }) {
  const { siteTitle, viewer, selfUrl, period, error } = opts;
  const url = escapeHtml(selfUrl);
  let action: string;
  if (viewer === 'owner') {
    action = `<p>You own this site, so you can keep this link working for ${period}. Anyone you've already sent it to can use the same link again.</p>
      ${error ? `<p class="err">${escapeHtml(error)}</p>` : ''}
      <form method="post" action="${url}"><button type="submit">Extend for ${period}</button></form>`;
  } else if (viewer === 'signed-out') {
    action = `<p>Ask the site owner for a new link.</p>
      <p class="muted">Own this site? <a href="/signin?returnTo=${escapeHtml(encodeURIComponent(selfUrl))}">Sign in</a> to extend this link for ${period}.</p>`;
  } else {
    action = `<p>Ask the site owner for a new link.</p>`;
  }
  const body = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Preview link expired</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;color:#0f172a;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:1.5rem;box-sizing:border-box}
  main{max-width:28rem;width:100%;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:2rem;text-align:center;box-shadow:0 1px 3px rgba(15,23,42,.06)}
  h1{font-size:1.25rem;margin:0 0 .25rem}
  .site{color:#64748b;margin:0 0 1.25rem;font-size:.95rem}
  p{margin:0 0 1rem}
  .muted{color:#64748b;font-size:.9rem}
  .err{color:#b91c1c;font-size:.9rem}
  a{color:#2563eb}
  button{appearance:none;border:0;border-radius:8px;background:#0f172a;color:#fff;font:600 1rem system-ui,sans-serif;padding:.75rem 1.25rem;cursor:pointer;width:100%}
  button:hover{background:#1e293b}
</style></head>
<body><main>
  <h1>This preview link has expired</h1>
  <p class="site">${escapeHtml(siteTitle)}</p>
  ${action}
</main></body></html>`;
  return htmlResponse(body, 410, { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
}

/** The current draft, sandboxed. `linkBase` is what this site's own links start with. */
export async function draftResponse(
  request: NextRequest, db: Db, draft: { siteId: string; mode: DraftMode; pathname: string; linkBase: string },
): Promise<Response> {
  const bundle = await loadDraftBundle(db, draft.siteId);
  if (!bundle) return notFound();
  const appOrigin = new URL(APP_URL).origin;
  const view = request.nextUrl.searchParams.get('ks_view');
  const rendered = await renderSitePath(db, bundle, draft.siteId, draft.pathname, {
    mode: draft.mode,
    // Preview what members (or signed-out visitors) see on members-only pages.
    viewAs: draft.mode === 'preview' && (view === 'member' || view === 'guest') ? view : undefined,
    linkBase: draft.linkBase,
    editorOrigin: draft.mode === 'edit' ? request.nextUrl.origin || appOrigin : undefined,
    version: 'draft',
  });
  return htmlResponse(rendered.html, rendered.status, {
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy': `${SANDBOX_CSP}; frame-ancestors 'self' ${appOrigin}`,
  });
}

/** Same-origin form posts only (the session cookie is SameSite=Lax as well). */
export function isSameOriginPost(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  return origin
    ? origin === request.nextUrl.origin || origin === new URL(APP_URL).origin
    : request.headers.get('sec-fetch-site') === 'same-origin';
}
