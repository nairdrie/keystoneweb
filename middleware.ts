import { NextRequest, NextResponse, type NextFetchEvent } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import {
  APP_URL,
  COOKIE_DOMAIN,
  parseHost,
} from '@/lib/env/domain';
import { previewKeyFrom } from '@/lib/static/config';
import { isStaticAddress, rememberedStatic, resolveStatic, serveStatic, staticPath } from '@/lib/static/serve';

/**
 * Middleware for handling:
 * 1. Supabase Auth token validation and refresh (via cookies)
 * 2. Subdomain routing (published sites at *.kswd.ca / *.staging.kswd.ca)
 * 3. Custom domain routing (user-owned domains pointed via DNS)
 * 4. Ops dashboard routing (ops.keystoneweb.ca / ops.staging.keystoneweb.ca → /ops/*)
 * 5. Per-site URL redirects (site_redirects table, e.g. /contact-us → /contact)
 * 6. Static sites (uploaded folders of files, see lib/static): every path is one of their files
 *
 * Environment-specific domains live in lib/env/domain.ts.
 */

/**
 * Check site_redirects for a published site. If a matching entry exists,
 * returns a NextResponse.redirect for the middleware to short-circuit on.
 * The lookup is keyed by site (published_domain OR custom_domain) + from_path.
 */
async function lookupSiteRedirect(
  request: NextRequest,
  match: { published_domain: string } | { custom_domain: string },
  pathname: string,
  /** Filled with the site row this lookup already fetches (used for v2 routing). */
  found?: FoundSite,
): Promise<NextResponse | null> {
  // Normalize: strip trailing slash except for root, never blank.
  let from = pathname || '/';
  if (from.length > 1 && from.endsWith('/')) from = from.slice(0, -1);

  try {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() { return request.cookies.getAll(); },
          setAll() {},
        },
      },
    );

    // Same single site query as before; it also reads `engine` (agent-built
    // sites). If that column doesn't exist yet, fall back to the original query.
    const findSite = (columns: string) => {
      const sitesQuery = supabase.from('sites').select(columns).eq('is_published', true).limit(1);
      return 'published_domain' in match
        ? sitesQuery.eq('published_domain', match.published_domain).maybeSingle()
        : sitesQuery.eq('custom_domain', match.custom_domain).maybeSingle();
    };
    let siteResult = await findSite('id, engine');
    if (siteResult.error) siteResult = await findSite('id');
    const site = siteResult.data as { id: string; engine?: string | null } | null;
    if (!site) return null;
    if (found) found.site = { id: site.id, engine: site.engine ?? null };

    const { data: redirect } = await supabase
      .from('site_redirects')
      .select('to_path, status_code, id')
      .eq('site_id', site.id)
      .eq('from_path', from)
      .maybeSingle();

    if (!redirect?.to_path) return null;

    // Fire-and-forget hit counter — don't await.
    supabase.rpc('bump_site_redirect_hit', { redirect_id: redirect.id }).then(() => {});

    const to = redirect.to_path as string;
    const isAbsolute = /^https?:\/\//i.test(to);
    const destination: string | URL = isAbsolute
      ? to
      : (() => { const u = request.nextUrl.clone(); u.pathname = to; return u; })();

    const response = NextResponse.redirect(destination, { status: redirect.status_code || 301 });
    // Don't let the CDN/browser cache the redirect itself — otherwise editing
    // or deleting it in the admin won't take effect until the cache TTL
    // expires.
    response.headers.set('Cache-Control', 'no-store, must-revalidate');
    return response;
  } catch (err) {
    console.error('[Middleware] Redirect lookup failed:', err);
    return null;
  }
}

/** The published site a request's host belongs to, as found by lookupSiteRedirect. */
interface FoundSite {
  site?: { id: string; engine: string | null };
}

/** Engine v2 (agent-built) sites are served by /v2r and /v2flow instead of the block renderer. */
function isV2Site(found: FoundSite): boolean {
  return found.site?.engine === 'sections_v2';
}

/** Paths a v2 site leaves to the shared (engine-independent) routes. */
function isSharedSitePath(pathname: string): boolean {
  return (
    pathname === '/sitemap.xml' ||
    pathname === '/robots.txt' ||
    pathname === '/llms.txt' ||
    pathname.startsWith('/.well-known/') ||
    pathname.startsWith('/shop-doc/')
  );
}

/** Keystone-hosted flows on v2 sites (cart, booking, product pages, order confirmation, membership). */
function isV2FlowPath(pathname: string): boolean {
  return (
    pathname === '/cart' ||
    pathname === '/book' ||
    pathname === '/order-confirmation' ||
    /^\/product\/[^/]+$/.test(pathname) ||
    // Membership: sign in, join, account, password reset (same paths as classic sites, so emails link here).
    pathname === '/signin' ||
    pathname === '/signup' ||
    pathname === '/member' ||
    pathname === '/forgot-password'
  );
}

function rewriteToV2(request: NextRequest, siteId: string, pathname: string): NextResponse {
  const url = request.nextUrl.clone();
  const flow = isV2FlowPath(pathname);
  url.pathname = flow ? `/v2flow/${siteId}${pathname}` : `/v2r/pub/${siteId}${pathname === '/' ? '' : pathname}`;
  const response = NextResponse.rewrite(url);
  // Pages (/v2r) set their own Cache-Control: members-only pages must not be cached publicly.
  if (flow) {
    response.headers.set('Cache-Control', pathname.startsWith('/product/') ? 'public, s-maxage=60, stale-while-revalidate=300' : 'private, no-store');
  }
  return response;
}

/** Paths the middleware used to skip. It now sees them on *.kswd.ca (see config.matcher), for static sites only. */
const SKIPPED_PATH = /^\/(?:assets|favicon\.ico|auth\/callback)|\.(?:svg|png|jpg|jpeg|gif|webp|ico)/;

export async function middleware(request: NextRequest, event: NextFetchEvent) {
  const hostname = request.headers.get('host') || '';
  const pathname = request.nextUrl.pathname;

  console.log(`[Middleware] Incoming: ${hostname}${pathname}`);

  const parsed = parseHost(hostname);

  // ============================================================
  // STATIC SITES: previews have hosts of their own, and /api and images aren't Keystone's there.
  // Normal sites answer those paths exactly as if this wasn't here.
  // ============================================================
  if (parsed.kind === 'published' && parsed.subdomain) {
    const previewKey = previewKeyFrom(parsed.subdomain);
    if (previewKey) return serveStatic(request, event, { preview: previewKey });
    const skipped = SKIPPED_PATH.test(pathname);
    if (rememberedStatic(parsed.subdomain) || ((skipped || pathname.startsWith('/api/')) && (await isStaticAddress(parsed.subdomain)))) {
      return serveStatic(request, event, { address: parsed.subdomain });
    }
    if (skipped) return NextResponse.next();
  }
  // Only reachable through the rewrite above.
  if (parsed.kind === 'app' && pathname.startsWith('/static-site/')) return new NextResponse('Not found', { status: 404 });

  // ============================================================
  // STEP 0: /favicon.ico — serve a distinct icon for the ops domain
  // The matcher includes this path explicitly; for non-ops hosts we let
  // Next.js serve the default favicon without touching auth.
  // ============================================================
  if (pathname === '/favicon.ico') {
    if (parsed.kind === 'ops') {
      const opsFaviconUrl = request.nextUrl.clone();
      opsFaviconUrl.pathname = '/favicon-ops.ico';
      return NextResponse.rewrite(opsFaviconUrl);
    }
    return NextResponse.next();
  }

  // ============================================================
  // STEP 1a: Ops dashboard — ops.{BASE_DOMAIN}
  // Only users with is_admin=true in the users table are allowed in.
  // Everyone else is hard-redirected to the app root.
  // ============================================================
  if (parsed.kind === 'ops') {
    // API routes pass through without redirect so the ops pages can call them
    if (pathname.startsWith('/api/')) {
      return NextResponse.next();
    }

    // We need to validate the session to check the email
    let userEmail: string | null = null;
    let userId: string | null = null;
    let isAdmin = false;
    const opsCheckResponse = NextResponse.next();

    try {
      const supabase = createServerClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
          cookies: {
            getAll() {
              return request.cookies.getAll();
            },
            setAll(cookiesToSet) {
              cookiesToSet.forEach(({ name, value, options }) => {
                opsCheckResponse.cookies.set(name, value, { ...options, domain: COOKIE_DOMAIN });
              });
            },
          },
        }
      );
      const { data: { user } } = await supabase.auth.getUser();
      userEmail = user?.email?.toLowerCase() ?? null;
      userId = user?.id ?? null;

      if (userId) {
        const { data: profile } = await supabase
          .from('users')
          .select('is_admin')
          .eq('id', userId)
          .single();
        isAdmin = profile?.is_admin ?? false;
      }
    } catch {
      // Auth error → treat as not authenticated
    }

    if (!userEmail || !isAdmin) {
      console.log(`[Middleware] Ops access denied for: ${userEmail ?? 'unauthenticated'}`);
      return NextResponse.redirect(new URL(APP_URL));
    }

    // Admin confirmed — rewrite ops.{BASE_DOMAIN}/* → /ops/*
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = `/ops${pathname === '/' ? '' : pathname}`;
    if (!rewriteUrl.pathname.startsWith('/ops')) {
      rewriteUrl.pathname = '/ops';
    }

    console.log(`[Middleware] Ops rewrite → ${rewriteUrl.pathname}${rewriteUrl.search}`);
    const rewriteResponse = NextResponse.rewrite(rewriteUrl);
    // Forward any refreshed auth cookies
    opsCheckResponse.cookies.getAll().forEach(({ name, value, ...options }) => {
      rewriteResponse.cookies.set(name, value, options);
    });
    return rewriteResponse;
  }

  // ============================================================
  // STEP 1b: Published site subdomain — *.{PUBLISHED_ROOT}
  // ============================================================
  if (parsed.kind === 'published' && parsed.subdomain) {
    const subdomain = parsed.subdomain;

    console.log(`[Middleware] Detected published subdomain: '${subdomain}'`);

    // Do not rewrite API routes so they can be handled by app/api/
    if (pathname.startsWith('/api/')) {
      return NextResponse.next();
    }

    // Per-site URL redirects (e.g. /contact-us → /contact). Looked up before
    // any rewrite so the user sees the canonical URL in the address bar.
    const foundSite: FoundSite = {};
    const redirect = await lookupSiteRedirect(request, { published_domain: subdomain }, pathname, foundSite);
    // No normal site here: it may be a static one.
    if (!foundSite.site && !redirect) {
      const file = await resolveStatic({ address: subdomain }, staticPath(pathname));
      if (file?.static) return serveStatic(request, event, { address: subdomain }, file);
    }
    // Agent-built sites load their runtime from /ks/ (classic sites keep /ks/… as page paths).
    if (isV2Site(foundSite) && pathname.startsWith('/ks/')) return NextResponse.next();
    if (redirect) return redirect;

    // ── /admin and /design shortcuts ──────────────────────────────────────────
    // Visiting mysite.kswd.ca/admin or /design redirects to the app with siteId=...
    const isAdminPath = pathname === '/admin' || pathname.startsWith('/admin/');
    const isDesignPath = pathname === '/design';
    if (isAdminPath || isDesignPath) {
      const appRoot = APP_URL;

      // Look up the siteId from the published_domain
      let siteId: string | null = null;
      try {
        const supabase = createServerClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
          {
            cookies: {
              getAll() { return request.cookies.getAll(); },
              setAll() {},
            },
          }
        );
        const { data } = await supabase
          .from('sites')
          .select('id')
          .eq('published_domain', subdomain)
          .single();
        siteId = data?.id ?? null;
      } catch {
        // Non-blocking — redirect without siteId if lookup fails
      }

      const destination = isDesignPath ? '/design' : pathname;
      const destUrl = new URL(`${appRoot}${destination}`);
      if (siteId) destUrl.searchParams.set('siteId', siteId);

      console.log(`[Middleware] Subdomain admin/design redirect → ${destUrl.toString()}`);
      return NextResponse.redirect(destUrl);
    }

    if (isV2Site(foundSite) && !isSharedSitePath(pathname)) {
      return rewriteToV2(request, foundSite.site!.id, pathname);
    }

    // Rewrite internally to the public route
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = `/public/${subdomain}${pathname}`;
    console.log(`[Middleware] Rewriting to: ${rewriteUrl.pathname}${rewriteUrl.search}`);
    const subdomainResponse = NextResponse.rewrite(rewriteUrl);
    // Cache published site pages at Vercel's edge CDN to reduce serverless
    // invocations and DB queries from repeated/abusive requests.
    // Shop estimate/invoice pages are private and change when the customer acts.
    subdomainResponse.headers.set(
      'Cache-Control',
      pathname.startsWith('/shop-doc/') ? 'private, no-store' : 'public, s-maxage=60, stale-while-revalidate=300'
    );
    return subdomainResponse;
  }

  // ============================================================
  // STEP 1c: Custom domain routing
  // ============================================================
  if (parsed.kind === 'custom' && parsed.cleanDomain) {
    const cleanDomain = parsed.cleanDomain;

    console.log(`[Middleware] Detected possible custom domain: '${cleanDomain}'`);

    if (pathname.startsWith('/api/')) {
      return NextResponse.next();
    }

    // Per-site URL redirects (e.g. /contact-us → /contact).
    const foundSite: FoundSite = {};
    const redirect = await lookupSiteRedirect(request, { custom_domain: cleanDomain }, pathname, foundSite);
    // Agent-built sites load their runtime from /ks/ (classic sites keep /ks/… as page paths).
    if (isV2Site(foundSite) && pathname.startsWith('/ks/')) return NextResponse.next();
    if (redirect) return redirect;

    // ── /admin and /design shortcuts ──────────────────────────────────────────
    // Visiting customdomain.com/admin or /design redirects to the app with siteId=...
    const isAdminPath = pathname === '/admin' || pathname.startsWith('/admin/');
    const isDesignPath = pathname === '/design';
    if (isAdminPath || isDesignPath) {
      const appRoot = APP_URL;

      // Look up the siteId from the custom_domain
      let siteId: string | null = null;
      try {
        const supabase = createServerClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
          {
            cookies: {
              getAll() { return request.cookies.getAll(); },
              setAll() {},
            },
          }
        );
        const { data } = await supabase
          .from('sites')
          .select('id')
          .eq('custom_domain', cleanDomain)
          .single();
        siteId = data?.id ?? null;
      } catch {
        // Non-blocking — redirect without siteId if lookup fails
      }

      const destination = isDesignPath ? '/design' : pathname;
      const destUrl = new URL(`${appRoot}${destination}`);
      if (siteId) destUrl.searchParams.set('siteId', siteId);

      console.log(`[Middleware] Custom domain admin/design redirect → ${destUrl.toString()}`);
      return NextResponse.redirect(destUrl);
    }

    if (isV2Site(foundSite) && !isSharedSitePath(pathname)) {
      return rewriteToV2(request, foundSite.site!.id, pathname);
    }

    // Rewrite to the (site)/[domain] route for custom domain resolution
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = `/${cleanDomain}${pathname}`;
    console.log(`[Middleware] Rewriting custom domain to: ${rewriteUrl.pathname}${rewriteUrl.search}`);
    const customDomainResponse = NextResponse.rewrite(rewriteUrl);
    customDomainResponse.headers.set(
      'Cache-Control',
      pathname.startsWith('/shop-doc/') ? 'private, no-store' : 'public, s-maxage=60, stale-while-revalidate=300'
    );
    return customDomainResponse;
  }

  // ============================================================
  // STEP 2: Main app domain — auth session refresh
  // ============================================================
  const response = NextResponse.next();

  // Referral capture: `?ref=<slug>` → `ks_ref` cookie (90 days).
  // Read at checkout to attribute partner referrals (e.g. compuwarez storefront QR).
  const rawRef = request.nextUrl.searchParams.get('ref');
  if (rawRef) {
    const refSlug = rawRef.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
    if (refSlug) {
      response.cookies.set('ks_ref', refSlug, {
        maxAge: 60 * 60 * 24 * 90,
        path: '/',
        domain: COOKIE_DOMAIN,
        sameSite: 'lax',
        httpOnly: true,
      });
    }
  }

  try {
    // Create server client with cookies from middleware
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value, options }) => {
              response.cookies.set(name, value, { ...options, domain: COOKIE_DOMAIN });
            });
          },
        },
      }
    );

    // Validate the session and auto-refresh expired tokens
    const { data: { user }, error } = await supabase.auth.getUser();

    if (error) {
      console.log('[Middleware] Auth error or session expired:', error.message);

      // If the session is invalid (e.g. user was deleted, token revoked),
      // clear all Supabase auth cookies so the browser stops spamming
      // refresh_token requests on every subsequent request.
      const supabaseProjectId = process.env.NEXT_PUBLIC_SUPABASE_URL?.match(
        /https:\/\/([^.]+)\./
      )?.[1];
      if (supabaseProjectId) {
        const authCookiePrefix = `sb-${supabaseProjectId}-auth-token`;
        request.cookies.getAll().forEach(({ name }) => {
          if (name.startsWith(authCookiePrefix)) {
            response.cookies.set(name, '', {
              maxAge: 0,
              path: '/',
              domain: COOKIE_DOMAIN,
            });
          }
        });
      }
    }

    if (user) {
      response.headers.set('x-user-id', user.id);
      response.headers.set('x-user-email', user.email || '');

      // Check if user is banned (and capture is_admin for the impersonation check below)
      const { data: profile } = await supabase
        .from('users')
        .select('is_banned, is_admin')
        .eq('id', user.id)
        .single();

      if (profile?.is_banned) {
        console.log(`[Middleware] Banned user attempted access: ${user.email}`);
        return NextResponse.redirect(new URL(`${APP_URL}?error=account_blocked`));
      }

      // ============================================================
      // STEP 3: Impersonation / Admin manage-site check
      // ============================================================
      // Mutually exclusive: the POST endpoints for each clear the other's
      // cookie. If both somehow exist, impersonation wins (broader scope).
      const impersonateId = request.cookies.get('ksw_impersonate')?.value;
      const adminSiteId = request.cookies.get('ksw_admin_site')?.value;

      if (impersonateId && profile?.is_admin) {
        console.log(`[Middleware] Admin ${user.email} is impersonating: ${impersonateId}`);
        // Must forward as a request header (not response header) so that
        // headers() in server components / route handlers can read it.
        const requestHeaders = new Headers(request.headers);
        requestHeaders.set('x-impersonated-user-id', impersonateId);
        const impersonateResponse = NextResponse.next({ request: { headers: requestHeaders } });
        // Copy any refreshed auth cookies onto the new response
        response.cookies.getAll().forEach(({ name, value, ...options }) => {
          impersonateResponse.cookies.set(name, value, options);
        });
        return impersonateResponse;
      }

      if (adminSiteId && profile?.is_admin) {
        // Forward as a request header so server components can render the
        // "Admin Mode" banner without re-reading the cookie + re-checking
        // admin status. API endpoints don't rely on the header — they call
        // requireSiteAccess() which reads the cookie directly.
        const requestHeaders = new Headers(request.headers);
        requestHeaders.set('x-admin-managed-site-id', adminSiteId);
        const manageResponse = NextResponse.next({ request: { headers: requestHeaders } });
        response.cookies.getAll().forEach(({ name, value, ...options }) => {
          manageResponse.cookies.set(name, value, options);
        });
        return manageResponse;
      }
    }
  } catch (err) {
    console.error('[Middleware] Auth validation error:', err);
  }

  return response;
}

export const config = {
  matcher: [
    // Match all routes except static files, assets, icons, and the auth callback.
    // The auth/callback route sets its own session cookies and must not be
    // interrupted by middleware attempting to refresh stale tokens — a
    // refresh_token_not_found error there causes Supabase to emit Set-Cookie
    // headers that clear the cookies, which races with (and can overwrite) the
    // new session cookies the callback just set.
    '/((?!_next/static|_next/image|assets|favicon.ico|auth/callback|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)).*)',
    // The same paths on published addresses (all but _next), where a static site has files of its own there.
    {
      source: '/((?!_next/).*\\.(?:svg|png|jpg|jpeg|gif|webp|ico).*)',
      has: [{ type: 'host', value: '(?:[a-z0-9-]+)\\.(?:staging\\.)?kswd\\.ca' }],
    },
    {
      source: '/((?:assets|auth/callback).*)',
      has: [{ type: 'host', value: '(?:[a-z0-9-]+)\\.(?:staging\\.)?kswd\\.ca' }],
    },
  ],
};
