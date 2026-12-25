/**
 * Opens every /admin and /ops screen on an emulated phone, on a fake Supabase, and fails when
 * one renders wider than the screen (which shows as a white strip down the side) or errors.
 *
 *   npm run test:phone-pages                       (needs Chromium/Playwright; ~2 min)
 *   E2E_SCREENSHOTS=/some/dir npm run test:phone-pages
 *   E2E_SERVE=1 npx tsx scripts/e2e-phone-pages.ts   (just run the sandbox; pass the line it prints as E2E_REUSE to check against it)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { startFakeSupabase } from './fixtures/fake-supabase-server';
import { CAMPAIGN, LAUNCH, LEAD, V1_SITE, seedDashboards } from './fixtures/dashboard-seed';
import { hashToken } from '../lib/v2/api-tokens';

const NEXT_PORT = Number(process.env.E2E_NEXT_PORT) || 3140;
const SUPA_PORT = Number(process.env.E2E_SUPABASE_PORT) || 54351;
const BASE = `http://localhost:${NEXT_PORT}`;
const SHOTS = process.env.E2E_SCREENSHOTS || '';
const OWNER = '11111111-1111-4111-8111-111111111111';
const TOKEN = `ks_pat_dev${'x'.repeat(36)}`;

const OPS = ['', '/kanban', '/users', `/users/${OWNER}/addons`, '/support', '/leads', '/leads/discover', `/leads/${LEAD}`, '/autopilot', '/launch', `/launch/${LAUNCH}`,
  '/moderation', '/accounting', '/marketing', '/marketing/campaigns', `/marketing/campaigns/${CAMPAIGN}`, '/marketing/create', '/marketing/settings', '/scraper'];
const ADMIN = ['', '/analytics', '/seo', '/domains', '/inbox', '/booking', '/ecommerce', '/media', '/health', '/settings', '/marketing', '/marketing/campaigns/new', '/shop', '/shop/desk', '/shop/customers',
  '/shop/parts', '/shop/money', '/shop/settings', '/events', '/blog', '/menu', '/membership', '/chat-support'];

async function tool(name: string, args: Record<string, unknown>) {
  const res = await fetch(`${BASE}/api/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  return JSON.parse((await res.json()).result.content[0].text);
}

async function startSandbox() {
  const fake = await startFakeSupabase(SUPA_PORT);
  const { db } = fake;
  db.table('users').push({ id: OWNER, email: 'owner@example.com', business_name: 'Keystone', is_admin: true, is_banned: false, created_at: new Date().toISOString() });
  db.table('user_subscriptions').push({ user_id: OWNER, subscription_status: 'active', subscription_plan: 'pro' });
  db.table('api_tokens').push({ id: 'tok', name: 'Agent', user_id: OWNER, token_hash: hashToken(TOKEN), scopes: ['sites:read', 'sites:write'], revoked_at: null, expires_at: null, last_used_at: null });
  const auth = fake.addSession({ id: OWNER, email: 'owner@example.com' });
  const log: string[] = [];
  const next = spawn('npx', ['next', 'dev', '-p', String(NEXT_PORT)], {
    cwd: path.resolve(__dirname, '..'), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${SUPA_PORT}`, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', KS_V2_PREVIEW_SECRET: 'dev', NEXT_PUBLIC_APP_URL: BASE,
      RESEND_API_KEY: 're_dummy', STRIPE_SECRET_KEY: 'sk_test_dummy', NEXT_TELEMETRY_DISABLED: '1',
    },
  });
  next.stdout.on('data', (d) => log.push(String(d)));
  next.stderr.on('data', (d) => log.push(String(d)));
  const stop = () => { try { process.kill(-next.pid!, 'SIGTERM'); } catch { next.kill(); } };
  process.on('exit', stop);
  for (const t of ['SIGINT', 'SIGTERM'] as const) process.on(t, () => process.exit(1));
  for (let tries = 0; ; tries++) {
    try { await fetch(`${BASE}/api/v2/engine`); break; } catch { if (tries > 120) throw new Error(log.join('')); await new Promise((r) => setTimeout(r, 500)); }
  }
  const { site_id: siteId } = await tool('create_site', { name: 'Northline Roofing & Exteriors of Greater Oakville', business: { phone: '+1 905-555-0199', city: 'Oakville' } });
  await tool('put_section', { site_id: siteId, key: 'hero', name: 'Hero', html: '<section><h1 data-ks="title">Roofs</h1></section>' });
  await tool('put_page', { site_id: siteId, slug: 'home', title: 'Home', sections: [{ section: 'hero', id: 'home-hero' }] });
  seedDashboards(db, OWNER, siteId);
  return { db, auth, siteId, log, stop };
}

/** What sticks out past the right edge of the screen, ignoring anything inside its own scroller. */
const FIND_WIDE = `(() => {
  const vw = document.documentElement.clientWidth, wide = [];
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    if (r.right <= vw + 1 || r.left < 0 || !r.width || !r.height || s.visibility === 'hidden') continue;
    let clipped = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      // overflow-y alone also computes overflow-x to auto: the page body then slides sideways, which nobody meant.
      if (o === 'auto' && !/overflow-(x-)?(auto|scroll)|subnav/.test(String(p.className))) continue;
      if (o !== 'visible' && p.getBoundingClientRect().right <= vw + 1) {
        // Text cut with an ellipsis and deliberate sideways scrollers are fine; a control cut in half is not.
        clipped = o !== 'hidden' || !el.matches('button,a,input,select,textarea'); break;
      }
    }
    if (!clipped && !wide.some((w) => w.el.contains(el))) wide.push({ el, over: Math.round(r.right - vw) });
  }
  // A control that runs past a box with overflow: hidden is cut in half even though it is inside the screen.
  for (const el of document.body.querySelectorAll('button,a,select')) {
    const r = el.getBoundingClientRect();
    if (!r.width || wide.some((w) => w.el === el)) continue;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o === 'auto' || o === 'scroll') break;
      const over = Math.round(r.right - p.getBoundingClientRect().right);
      if (o === 'hidden' && over > 2 && over < r.width) { wide.push({ el, over }); break; }
    }
  }
  return { vw, page: document.documentElement.scrollWidth, wide: wide.slice(0, 5).map(({ el, over }) => '+' + over + 'px <' + el.tagName.toLowerCase() + ' class="' + String(el.className.baseVal ?? el.className).slice(0, 90) + '"> ' + (el.textContent || el.placeholder || '').trim().slice(0, 50)) };
})()`;

/** The admin home on a phone: greeting first, AI-built sites count as edited, and nothing in the drawer's header overlaps. */
async function checkAdminHome(page: Page): Promise<string[]> {
  const problems: string[] = [];
  const top = async (text: RegExp) => (await page.getByText(text).first().boundingBox())?.y ?? NaN;
  if (!((await top(/^Good (Morning|Afternoon|Evening)/)) < (await top(/^Current plan$/)))) problems.push('greeting is not above the status cards');
  const row = await page.getByRole('link', { name: /Edit your site/ }).innerText();
  if (!/Built with AI/.test(row)) problems.push(`"Edit your site" is not done for an AI-built site: ${row.replace(/\s+/g, ' ')}`);
  await page.getByRole('button', { name: 'Open navigation menu' }).tap();
  await page.waitForTimeout(400);
  problems.push(...await page.evaluate(`(() => {
    const drawer = document.querySelector('[role=dialog][aria-label="Admin navigation"]'), edge = drawer.getBoundingClientRect();
    const items = [...drawer.querySelectorAll('a,button,[aria-current]')].map((el) => ({ name: (el.getAttribute('aria-label') || el.textContent || el.title).trim(), r: el.getBoundingClientRect() })).filter(({ r }) => r.width && r.bottom <= drawer.querySelector('nav').getBoundingClientRect().top);
    const bad = items.filter(({ r }) => r.right > edge.right + 1 || r.left < edge.left).map(({ name }) => 'drawer cuts off ' + name);
    items.forEach((a, i) => items.slice(i + 1).forEach((b) => {
      if (a.r.left < b.r.right - 1 && b.r.left < a.r.right - 1 && a.r.top < b.r.bottom - 1 && b.r.top < a.r.bottom - 1) bad.push('drawer: ' + a.name + ' overlaps ' + b.name);
    }));
    return bad;
  })()`) as string[]);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'admin-drawer.png') });
  return problems;
}

async function main() {
  const reuse = process.env.E2E_REUSE ? /site=(\S+) \S+ cookie=([^=]+)=(\S+)/.exec(process.env.E2E_REUSE) : null;
  const sandbox = reuse ? { siteId: reuse[1], auth: { cookieName: reuse[2], cookieValue: reuse[3] } } : await startSandbox();
  if (process.env.E2E_SERVE) {
    console.log(`ready ${BASE} site=${sandbox.siteId} classic=${V1_SITE} cookie=${sandbox.auth.cookieName}=${sandbox.auth.cookieValue}`);
    await new Promise(() => {});
  }
  const browser = await chromium.launch();
  const only = process.env.E2E_ONLY ? new RegExp(process.env.E2E_ONLY) : null;
  const jobs = [
    ...OPS.map((p) => ({ name: `ops${p || '/home'}`, url: `/ops${p}` })),
    ...ADMIN.map((p) => ({ name: `admin${p || '/home'}`, url: `/admin${p}?siteId=${V1_SITE}` })),
    { name: 'admin/agent-site-home', url: `/admin?siteId=${sandbox.siteId}` },
  ].filter((j) => !only || only.test(j.name));
  const failed: string[] = [];
  const total = jobs.length;
  // `next dev` compiling several routes at once now and then serves a broken chunk; that is not the page's fault, so look again.
  const DEV_FLAKE = /HTTP 500|Failed to load chunk|Invalid or unexpected token|ChunkLoadError/;
  const look = async (context: BrowserContext, job: { name: string; url: string }) => {
      const page = await context.newPage();
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(`error: ${e.message.slice(0, 160)}`));
      try {
        const res = await page.goto(BASE + job.url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
        if (!res || res.status() >= 400) problems.push(`HTTP ${res?.status()}`);
        await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
        await page.waitForFunction(`!document.querySelector('[class*="animate-pulse"], [class*="animate-spin"]') && document.body.innerText.trim()`, null, { timeout: 6_000 }).catch(() => {});
        await page.waitForTimeout(400);
        if (!new URL(page.url()).pathname.startsWith(job.url.split('?')[0])) problems.push(`went to ${new URL(page.url()).pathname}`);
        const m = await page.evaluate(FIND_WIDE) as { vw: number; page: number; wide: string[] };
        if (m.page > m.vw + 1) problems.push(`page is ${m.page}px wide on a ${m.vw}px screen`);
        problems.push(...m.wide);
        if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${job.name.replace(/\W+/g, '-')}.png`), fullPage: true }); }
        if (/^admin.*home$/.test(job.name)) problems.push(...await checkAdminHome(page));
      } catch (e) { problems.push(String((e as Error).message).split('\n')[0]); }
      await page.close();
      return problems;
  };
  const worker = async (context: BrowserContext) => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      let problems = await look(context, job);
      for (let again = 0; again < 2 && problems.some((p) => DEV_FLAKE.test(p)); again++) problems = await look(context, job);
      console.log(`  ${problems.length ? '✗' : '✓'} ${job.name}${problems.map((x) => `\n      ${x}`).join('')}`);
      if (problems.length) failed.push(job.name);
    }
  };
  await Promise.all(Array.from({ length: 4 }, async () => {
    const context = await browser.newContext({ viewport: { width: Number(process.env.E2E_WIDTH) || 390, height: 760 }, isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 2 : 1 });
    await context.addInitScript({ content: "localStorage.setItem('ks_seen_admin_walkthrough','1')" });
    await context.addCookies([{ name: sandbox.auth.cookieName, value: sandbox.auth.cookieValue, url: BASE }]);
    await worker(context);
  }));
  await browser.close();
  console.log(`\n${total - failed.length} of ${total} screens fit`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
