/**
 * Use both versions of a site like a visitor would and compare what happens.
 *
 *   npx tsx scripts/migrate-v1/behaviour.ts <v1Domain> <v2Domain> <outDir> <slug,slug,…> [port]
 */
import fs from 'node:fs';
import sharp from 'sharp';
import { cacheOutside, launch, settle, VIEWPORTS } from './browser';

const [v1, v2, out, slugs, portArg] = process.argv.slice(2);
const port = Number(portArg) || 3300;
let failed = 0;
const check = (name: string, ok: boolean, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? `\n      ${detail}` : ''}`); };

// Left out on purpose: v1's invisible second copy of the hero, its spam-trap label, the hidden thank-you
// panel, and numbers that v2 counts in CSS. Closed FAQ answers are read either way.
const firstDiff = (x: string, y: string) => { let i = 0; while (x[i] === y[i] && i < x.length) i++; return `v1 …${x.slice(Math.max(0, i - 40), i + 80)}\n      v2 …${y.slice(Math.max(0, i - 40), i + 80)}`; };

const FACTS = `(() => {
  document.querySelectorAll('.invisible[aria-hidden="true"], main [hidden]').forEach((e) => e.remove());
  document.querySelectorAll('input[name=_hp]').forEach((e) => { const d = e.closest('div[aria-hidden]'); if (d) d.remove(); });
  const text = (e) => { const c = e.cloneNode(true); c.querySelectorAll('style,script,.sr-only').forEach((x) => x.remove()); const w = document.createTreeWalker(c, 4); const o = []; while (w.nextNode()) { const t = w.currentNode.data.trim(); if (t && !/^\\d{1,2}$/.test(t)) o.push(t); } return o.join(' ').replace(/\\s+/g, ' ').replace('0/2000', '/2000').trim(); };
  const links = [...document.querySelectorAll('a[href]')].filter((a) => a.offsetParent || a.closest('header')).map((a) => a.getAttribute('href').replace(/\\/$/, '') + ' | ' + text(a) + ' | ' + (a.target || ''));
  const m = (s) => (document.querySelector(s) || {}).content || '';
  return JSON.stringify({
    title: document.title, description: m('meta[name=description]'), robots: /noindex/.test(m('meta[name=robots]')), lang: document.documentElement.lang,
    canonical: ((document.querySelector('link[rel=canonical]') || {}).href || '').replace(/^https?:\\/\\/[^/]+/, '').replace(/\\/$/, ''),
    links: links.sort(), text: text(document.querySelector('main')), headings: [...document.querySelectorAll('h1,h2,h3')].map((h) => h.tagName + ' ' + text(h)),
    anchors: [...document.querySelectorAll('main [id]')].map((e) => e.id).filter((i) => !/^_|:/.test(i) && /^[a-z][a-z-]*$/.test(i)), v2: !!document.querySelector('#main'),
  });
})()`;

// Styles a visitor sees only while pointing at something. Wrappers that add nothing visible don't count.
const STATE = `(e) => { const read = (n) => { const c = getComputedStyle(n); return [c.color, c.backgroundColor, c.borderColor, c.boxShadow, c.opacity, c.transform, c.translate, c.scale, c.textDecorationLine, c.outlineStyle].join('|').replace(/rgba?\\(([^)]+)\\)/g, (m, v) => { const p = v.split(',').map(Number); return 'C(' + p.slice(0, 3).join(' ') + ' ' + (p[3] === undefined ? 1 : p[3]).toFixed(2) + ')'; }).replace(/color\\(srgb ([\\d.]+) ([\\d.]+) ([\\d.]+)(?: \\/ ([\\d.]+))?\\)/g, (m, r, g, b, a) => 'C(' + [r, g, b].map((n) => Math.round(n * 255)).join(' ') + ' ' + Number(a || 1).toFixed(2) + ')'); }; const own = read(e); const plain = own.split('|')[0]; return [own, ...new Set([...e.querySelectorAll('*')].filter((n) => n.tagName !== 'SPAN' || n.attributes.length).map(read))].filter((l, i) => !i || l !== [plain, 'C(0 0 0 0.00)', plain, 'none', '1', 'none', 'none', 'none', 'none', 'none'].join('|')).join('\\n'); }`;

async function visit(domain: string) {
  const browser = await launch(domain, port);
  const url = (slug: string) => `http://${domain}.kswd.ca/${slug === 'home' ? '' : slug}`;
  const errors: string[] = [];
  const open = async (slug: string, opts: Record<string, unknown> = {}, viewport: { width: number; height: number } = VIEWPORTS.desktop) => {
    const ctx = await browser.newContext({ viewport, ...opts });
    await cacheOutside(ctx, domain);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(`${slug}: ${e.message}`));
    page.on('console', (m: { type(): string; text(): string }) => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED|_next|hydrat/i.test(m.text())) errors.push(`${slug}: ${m.text().slice(0, 200)}`); });
    await page.goto(url(slug), { waitUntil: 'load', timeout: 60_000 });
    await page.waitForTimeout(1500);
    return page;
  };
  const r: Record<string, unknown> = {};
  const shots: Record<string, Buffer> = {};

  await Promise.all([
    ...slugs.split(',').map(async (slug) => {
      const page = await open(slug);
      await settle(page);
      await page.waitForTimeout(1500);
      const states: string[] = [];
      const targets = page.locator('main a, main button, header .ks-h-desktop-nav a, header .ks-h-desktop-utils a, footer a, main .ks-layout-grid > *');
      for (let i = 0; i < Math.min(await targets.count(), 24); i++) {
        const el = targets.nth(i);
        if (!(await el.isVisible())) continue;
        await el.hover({ force: true, timeout: 5000 });
        await page.waitForTimeout(380);
        const read = () => el.evaluate(new Function('e', `return (${STATE})(e)`) as (e: Element) => string);
        let state = await read();
        for (let n = 0, prev = ''; n < 8 && prev !== state; n++) { prev = state; await page.waitForTimeout(150); state = await read(); } // until animations stop
        states.push(state);
      }
      r[`hover:${slug}`] = states;
      r[`facts:${slug}`] = JSON.parse(await page.evaluate(FACTS)); // last: it edits the page
      await page.close();
    }),
    (async () => {
      const page = await open('contact', {}, VIEWPORTS.mobile);
      const btn = page.locator('.ks-h-mobile-cluster button').last();
      await btn.click(); await page.waitForTimeout(600);
      r.menuLabelOpen = await btn.getAttribute('aria-label');
      shots.menu = await page.screenshot();
      await btn.click(); await page.waitForTimeout(600);
      r.menuLabelClosed = await btn.getAttribute('aria-label');
      shots.menuClosed = await page.screenshot();
      await btn.click(); await page.waitForTimeout(500);
      await page.locator('.ks-h-drawer-host a', { hasText: 'FAQ' }).click();
      await page.waitForURL('**/faq'); r.menuNavigates = true;
    })(),
    (async () => {
      const page = await open('home', {}, { width: 768, height: 1024 });
      await page.locator('.ks-h-desktop-hamburger button').click(); await page.waitForTimeout(600);
      shots.menu768 = await page.screenshot();
      await page.evaluate('window.scrollTo(0, 900)'); await page.waitForTimeout(1500);
      shots.sticky = await page.screenshot({ clip: { x: 0, y: 0, width: 768, height: 60 } });
    })(),
    (async () => {
      if (!slugs.includes('faq')) return;
      const page = await open('faq');
      await settle(page); await page.waitForTimeout(1500);
      const q = page.locator('main .space-y-4 button, main .ks-faq-btn, main button');
      await q.nth(2).click(); await page.waitForTimeout(500);
      shots.faqThird = await page.screenshot({ fullPage: true });
      await q.nth(2).click(); await page.waitForTimeout(500);
      shots.faqNone = await page.screenshot({ fullPage: true });
    })(),
    (async () => {
      const page = await open('contact');
      let posted: Record<string, unknown> | null = null; let fail = true;
      await page.route('**/api/contact', async (route: { request(): { postDataJSON(): Record<string, unknown>; headers(): Record<string, string> }; fulfill(o: object): Promise<void>; continue(o: object): Promise<void> }) => {
        posted = route.request().postDataJSON();
        if (fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Failed to send message"}' });
        // A new visitor each run, or the API's rate limit answers instead.
        return route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}` } });
      });
      const submit = page.locator('form button[type=submit]');
      await submit.scrollIntoViewIfNeeded(); await page.waitForTimeout(1200);
      await submit.click(); await page.waitForTimeout(300);
      r.emptyBlocked = posted === null;
      await page.fill('input[type=text]:not([name=_hp])', 'Test Person'); await page.locator('input[type=email]').click(); await page.waitForTimeout(400);
      shots.focus = await page.locator('form').screenshot();
      await page.fill('input[type=email]', 'test@example.com'); await page.fill('input[type=tel]', '555-0100'); await page.fill('textarea', 'Hello there');
      r.counter = await page.locator('form').getByText('11/2000').count();
      await submit.click(); await page.waitForTimeout(900);
      r.errorShown = await page.locator('form .bg-red-50').isVisible();
      r.keptAfterError = await page.locator('textarea').inputValue();
      fail = false;
      const [res] = await Promise.all([page.waitForResponse('**/api/contact'), submit.click()]);
      r.formStatus = res.status();
      r.posted = Object.fromEntries(['name', 'email', 'phone', 'message'].map((k) => [k, posted![k]]));
      await page.waitForTimeout(900);
      shots.thanks = await page.locator('section', { hasText: 'Message Sent!' }).last().screenshot();
      await page.getByText('Send Another Message').click(); await page.waitForTimeout(500);
      r.formBackEmpty = (await page.locator('textarea').isVisible()) && (await page.locator('textarea').inputValue()) === '';
      shots.formAgain = await page.locator('section', { hasText: 'Send Message' }).last().screenshot();
    })(),
    (async () => {
      const page = await open('home', { reducedMotion: 'reduce' });
      r.reducedMotionShowsText = await page.locator('main h1').last().evaluate((e) => getComputedStyle(e.closest('.ks-reveal') || e).opacity === '1');
      const nojs = await open('faq', { javaScriptEnabled: false });
      r.nojsText = (await nojs.locator('main').innerText()).length > 500;
    })(),
  ]);
  r.errors = errors;
  await browser.close();
  return { r, shots };
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const [A, B] = await Promise.all([visit(v1), visit(v2)]);
  for (const slug of slugs.split(',')) {
    const a = A.r[`facts:${slug}`] as Record<string, unknown>; const b = B.r[`facts:${slug}`] as Record<string, unknown>;
    if (!b.v2 || a.v2) check(`${slug}: v2Domain serves v2, v1Domain serves v1`, false);
    for (const k of ['title', 'description', 'canonical', 'lang', 'links', 'text', 'headings', 'anchors']) {
      const [x, y] = [a[k], b[k]].map((v) => (Array.isArray(v) ? [...new Set(v)] : v));
      check(`${slug}: ${k}`, JSON.stringify(x) === JSON.stringify(y), Array.isArray(x) ? `only v1: ${JSON.stringify(x.filter((i) => !(y as unknown[]).includes(i)))}\n      only v2: ${JSON.stringify((y as unknown[]).filter((i) => !x.includes(i)))}` : firstDiff(String(x), String(y)));
    }
    const [x, y] = [A.r[`hover:${slug}`], B.r[`hover:${slug}`]] as string[][];
    const odd = x.findIndex((s, i) => s !== y[i]);
    check(`${slug}: hover styles (${x.length} elements)`, x.length === y.length && odd < 0, `v1 ${x.length}, v2 ${y.length}, first difference #${odd}\n${x[odd]}\n--\n${y[odd]}`);
    if (b.robots) console.log(`      (${slug} is noindex on v2)`);
  }
  for (const k of ['menuLabelOpen', 'menuLabelClosed', 'menuNavigates', 'emptyBlocked', 'counter', 'errorShown', 'keptAfterError', 'formStatus', 'posted', 'formBackEmpty', 'nojsText', 'reducedMotionShowsText']) {
    check(`${k}: ${JSON.stringify(B.r[k])}`, JSON.stringify(A.r[k]) === JSON.stringify(B.r[k]), `v1 ${JSON.stringify(A.r[k])}`);
  }
  check('no script errors on v2', !(B.r.errors as string[]).length, (B.r.errors as string[]).join('\n      '));
  for (const [name, a] of Object.entries(A.shots)) {
    const b = B.shots[name];
    fs.writeFileSync(`${out}/${name}-a.png`, a); fs.writeFileSync(`${out}/${name}-b.png`, b);
    const [x, y] = await Promise.all([a, b].map((s) => sharp(s).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
    let n = 0; const same = x.info.width === y.info.width && x.info.height === y.info.height;
    if (same) for (let i = 0; i < x.data.length; i++) if (Math.abs(x.data[i] - y.data[i]) > 8) n++;
    check(`screenshot ${name}`, same && n / x.data.length < 0.0005, same ? `${((100 * n) / x.data.length).toFixed(3)}% differs` : `${x.info.width}x${x.info.height} vs ${y.info.width}x${y.info.height}`);
  }
  console.log(failed ? `${failed} FAILED` : 'all passed');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
