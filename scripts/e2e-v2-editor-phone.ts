/**
 * Browser end-to-end test for the v2 editor on a phone (emulated iPhone, touch),
 * on the scripts/dev-v2-archie.ts sandbox. Saved content is read back through the real API.
 *
 *   npm run test:v2:e2e:phone            (needs Chromium/Playwright; ~1–2 min)
 *   E2E_SCREENSHOTS=/some/dir npm run test:v2:e2e:phone
 *
 * Emulation has no on-screen keyboard: it's simulated by shrinking the visual
 * viewport the way iOS and Android do. Real keyboard behaviour needs a real phone.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, devices, type Page, type FrameLocator } from 'playwright';

const NEXT_PORT = Number(process.env.E2E_NEXT_PORT) || 3130;
const SUPA_PORT = Number(process.env.E2E_SUPABASE_PORT) || 54341;
const BASE = `http://localhost:${NEXT_PORT}`;
const SHOTS = process.env.E2E_SCREENSHOTS || '';

async function startSandbox() {
  const child = spawn('npx', ['tsx', path.resolve(__dirname, 'dev-v2-archie.ts')], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, NEXT_PORT: String(NEXT_PORT), SUPA_PORT: String(SUPA_PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
    shell: process.platform === 'win32',
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const stop = () => { try { process.kill(-child.pid!, 'SIGTERM'); } catch { child.kill('SIGTERM'); } };
  for (const started = Date.now(); Date.now() - started < 240_000; await new Promise((r) => setTimeout(r, 500))) {
    const m = /editor: (\S+)\s+cookie: ([^=\s]+)=(\S+)/.exec(log);
    if (m) return { url: m[1], cookie: { name: m[2], value: m[3] }, siteId: new URL(m[1]).searchParams.get('siteId')!, stop };
    if (child.exitCode !== null) break;
  }
  stop();
  throw new Error(`Sandbox didn't start:\n${log.slice(-3000)}`);
}

async function eventually(check: () => Promise<boolean> | boolean, label: string, timeoutMs = 10_000) {
  for (const started = Date.now(); Date.now() - started < timeoutMs; await new Promise((r) => setTimeout(r, 150))) {
    try { if (await check()) return; } catch { /* retry */ }
  }
  throw new Error(`Timed out: ${label}`);
}

async function main() {
  const sandbox = await startSandbox();
  const browser = await chromium.launch();
  let passed = 0;
  let page: Page | null = null;
  const step = async (label: string, fn: () => Promise<void>) => { await fn(); passed++; console.log(`  ✓ ${label}`); };
  const shot = async (name: string) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page!.waitForTimeout(350); await page!.screenshot({ path: path.join(SHOTS, `phone-${name}.png`) }); } };
  try {
    const { defaultBrowserType: _unused, ...iphone } = devices['iPhone 14'];
    void _unused;
    const context = await browser.newContext(iphone);
    context.setDefaultTimeout(10_000);
    await context.addCookies([{ ...sandbox.cookie, url: BASE }]);
    // A stand-in for the phone's keyboard: covers the bottom without resizing the page.
    // (A string, because tsx adds helpers to functions that don't exist in the page.)
    await context.addInitScript({ content: `
      if (window.top === window && window.visualViewport) {
        const vv = window.visualViewport;
        const real = Object.getOwnPropertyDescriptor(VisualViewport.prototype, 'height');
        let covered = 0;
        Object.defineProperty(vv, 'height', { get: () => real.get.call(vv) - covered });
        window.__keyboard = (px) => { covered = px; vv.dispatchEvent(new Event('resize')); };
      }
    ` });
    page = await context.newPage();
    const p = page;
    const errors: string[] = [];
    p.on('pageerror', (e) => errors.push(e.message));
    let onConfirm: 'accept' | 'dismiss' = 'accept';
    const asked: string[] = [];
    p.on('dialog', (d) => { asked.push(d.message()); void (onConfirm === 'accept' ? d.accept() : d.dismiss()); });
    const keyboard = async (px: number) => { await p.evaluate((h) => (window as unknown as { __keyboard: (px: number) => void }).__keyboard(h), px); await p.waitForTimeout(350); };

    type State = { content: Array<{ instance: string; values: Record<string, { value: Record<string, unknown> }> }>; pages: Array<{ slug: string; sections: Array<{ id: string; section: string }> }>; theme: { ownerOverrides: Record<string, string> }; site: { businessProfile: Record<string, unknown> } };
    const saved = async (): Promise<State> => (await context.request.get(`${BASE}/api/v2/editor?siteId=${sandbox.siteId}`)).json();
    const value = async (instance: string, field: string) => (await saved()).content.find((c) => c.instance === instance)?.values[field]?.value as { html?: string; hidden?: boolean; items?: unknown[]; href?: string; label?: string } | undefined;

    await p.goto(sandbox.url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    const canvas: FrameLocator = p.frameLocator('iframe[title="Your site"]');
    await canvas.locator('h1').waitFor({ timeout: 60_000 });
    await canvas.locator('html.ks-compact').waitFor();
    console.log('v2 phone e2e (editor up)');
    const frame = () => p.frames().find((f) => f.url().includes('/v2r/'))!;
    const bar = p.getByRole('toolbar');
    const dialog = (name: string) => p.getByRole('dialog', { name });

    await step('the site fills the screen and every header control is on it', async () => {
      const m = await p.evaluate(() => ({
        vw: innerWidth, page: document.documentElement.scrollWidth, tall: document.documentElement.scrollHeight - innerHeight,
        canvas: document.querySelector('iframe[title="Your site"]')!.getBoundingClientRect().width,
        off: [...document.querySelectorAll('header button, header a, nav button')].filter((e) => { const r = e.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth || r.height < 40; }).map((e) => e.textContent),
      }));
      assert.equal(m.vw, 390);
      assert.equal(m.page, 390);
      assert.ok(m.tall <= 0, `page scrolls by ${m.tall}px`);
      assert.equal(m.canvas, 390);
      assert.deepEqual(m.off, []);
      for (const name of ['Brand', 'Pages', 'Business', 'Ask Archie', 'Publish', 'More options']) await p.getByRole('button', { name, exact: true }).waitFor();
      await shot('1-home');
    });

    await step('taps never remove anything: corners of the image, the list and its items', async () => {
      const before = JSON.stringify((await saved()).content);
      for (const sel of ['img.photo', '.cards', '.cards > li:nth-child(2)', 'a[data-ks-f="cta"]', '.feat']) {
        const el = canvas.locator(sel);
        await el.scrollIntoViewIfNeeded();
        for (const [fx, fy] of [[0.97, 0.03], [0.75, 0.06], [0.05, 0.05]]) {
          const b = (await el.boundingBox())!;
          await p.touchscreen.tap(b.x + b.width * fx, Math.max(70, b.y + b.height * fy));
          await p.waitForTimeout(80);
        }
      }
      await p.waitForTimeout(600);
      assert.equal(JSON.stringify((await saved()).content), before);
      assert.equal(await canvas.locator('.ks-ui:visible, #ks-item-bar:visible').count(), 0, 'nothing floats over the page');
      const clear = p.getByRole('button', { name: 'Deselect' });
      if (await canvas.locator('[data-ks-editing]').count()) await canvas.getByRole('button', { name: 'Done' }).tap();
      if (await clear.count()) await clear.tap();
    });

    await step('tapping text edits it; the bar docks above the keyboard and the caret stays in view', async () => {
      const intro = canvas.locator('[data-ks-f="intro"]');
      await intro.scrollIntoViewIfNeeded();
      await intro.tap();
      await canvas.locator('#ks-text-bar.ks-dock').waitFor();
      await keyboard(336);
      const at = await frame().evaluate(() => {
        const b = document.querySelector('#ks-text-bar')!.getBoundingClientRect();
        const caret = getSelection()!.getRangeAt(0).getBoundingClientRect();
        const box = document.querySelector('[data-ks-editing]')!.getBoundingClientRect();
        return { barTop: b.top, barBottom: b.bottom, left: b.left, right: b.right, h: b.height, caret: caret.bottom || box.top, buttons: [...document.querySelectorAll('#ks-text-bar .ks-main button')].map((x) => Math.round(x.getBoundingClientRect().width)) };
      });
      const frameTop = (await p.locator('iframe[title="Your site"]').boundingBox())!.y;
      const visibleBottom = p.viewportSize()!.height - 336;
      assert.ok(Math.abs(frameTop + at.barBottom - visibleBottom) <= 1, `bar ends at ${frameTop + at.barBottom}, keyboard starts at ${visibleBottom}`);
      assert.ok(at.left >= 0 && at.right <= 390 && at.h < 60, 'one row, on screen');
      assert.ok(Math.min(...at.buttons) >= 38, `buttons ${at.buttons}`);
      assert.ok(at.caret <= at.barTop, `caret ${at.caret} is above the bar ${at.barTop}`);
      await shot('2-text');
      await canvas.getByRole('button', { name: 'More formatting' }).tap();
      await canvas.getByRole('button', { name: 'Bulleted list' }).waitFor();
      await shot('3-text-more');
      await canvas.getByRole('button', { name: 'More formatting' }).tap();
      await p.keyboard.press('ControlOrMeta+A');
      await p.keyboard.type('Typed on a phone.');
      await canvas.getByRole('button', { name: 'Done' }).tap();
      await keyboard(0);
      await eventually(async () => /Typed on a phone/.test(String((await value('home-hero', 'intro'))?.html)), 'text saved');
      assert.equal(await canvas.locator('#ks-text-bar').count(), 0);
      await bar.getByText('Typed on a phone.').waitFor();
      await shot('4-text-selected');
    });

    await step('a tap away from the text only ends the edit', async () => {
      await canvas.locator('h1').tap();
      await canvas.locator('[data-ks-editing]').waitFor();
      await canvas.locator('img.photo').tap();
      await canvas.locator('[data-ks-editing]').waitFor({ state: 'detached' });
      assert.equal(await p.getByRole('dialog').count(), 0);
    });

    await step('image: Replace opens the picker; Remove needs the menu, and Undo is on screen', async () => {
      await canvas.locator('img.photo').tap();
      await bar.getByRole('button', { name: 'Replace' }).tap();
      await dialog('Choose an image').getByText('Take a photo or choose one').waitFor();
      await shot('5-image');
      await dialog('Choose an image').getByRole('button', { name: 'Close' }).tap();
      await bar.getByRole('button', { name: 'More actions' }).tap();
      await p.getByRole('button', { name: 'Remove this image' }).tap();
      await eventually(async () => (await value('home-hero', 'photo'))?.hidden === true, 'image removed');
      await p.getByRole('button', { name: 'Undo' }).tap();
      await eventually(async () => (await value('home-hero', 'photo'))?.hidden === false, 'image back');
    });

    await step('button: Edit changes its text and link', async () => {
      await canvas.locator('a[data-ks-f="cta"]').tap();
      await bar.getByRole('button', { name: 'Edit', exact: true }).tap();
      const d = dialog('Edit link');
      assert.equal(await d.locator('input').first().evaluate((e) => getComputedStyle(e).fontSize), '16px');
      await d.locator('input').first().fill('Call us today');
      await d.getByRole('button', { name: 'Save link' }).tap();
      await eventually(async () => (await value('home-hero', 'cta'))?.label === 'Call us today', 'link saved');
    });

    await step('list item: move it, duplicate it, and edit it in the full form', async () => {
      const second = canvas.locator('.cards > li').nth(1);
      await second.scrollIntoViewIfNeeded();
      const b = (await second.boundingBox())!;
      await p.touchscreen.tap(b.x + b.width - 8, b.y + 8);
      await bar.getByRole('button', { name: 'Earlier' }).waitFor();
      await shot('6-item');
      await bar.getByRole('button', { name: 'Earlier' }).tap();
      await eventually(async () => /25-year/.test(JSON.stringify((await value('home-features', 'cards'))?.items?.[0])), 'moved');
      await eventually(async () => bar.getByRole('button', { name: 'Earlier' }).isDisabled(), 'the bar follows the item to first place');
      await bar.getByRole('button', { name: 'More actions' }).tap();
      await shot('7-item-menu');
      await p.getByRole('button', { name: 'Duplicate item' }).tap();
      await eventually(async () => (await value('home-features', 'cards'))?.items?.length === 4, 'duplicated');
      await bar.getByRole('button', { name: 'Edit', exact: true }).tap();
      await dialog('Why us — three cards').locator('textarea').nth(2).waitFor();
      await shot('8-form');
      await dialog('Why us — three cards').getByRole('button', { name: 'Close' }).tap();
      await p.getByRole('button', { name: 'Deselect' }).tap();
      await p.getByRole('navigation', { name: 'Site settings' }).waitFor();
    });

    await step('anything else: "What would you like to change?" opens Archie aimed at it', async () => {
      const b = (await canvas.locator('.feat').boundingBox())!;
      await p.touchscreen.tap(b.x + b.width - 6, Math.max(80, b.y + 20));
      await bar.getByRole('button', { name: 'What would you like to change?' }).tap();
      const archie = dialog('Ask Archie');
      await archie.locator('textarea').waitFor();
      assert.equal(await archie.locator('textarea').evaluate((e) => e === document.activeElement), true, 'ready to type');
      await keyboard(336);
      const box = (await archie.boundingBox())!;
      assert.ok(box.x >= 0 && box.x + box.width <= 390 && Math.abs(box.y + box.height - (p.viewportSize()!.height - 336)) <= 1, `sits on the keyboard: ${JSON.stringify(box)}`);
      const send = (await archie.getByRole('button', { name: 'Send' }).boundingBox())!;
      assert.ok(send.x + send.width <= 390);
      await archie.locator('textarea').fill('Make this area darker');
      await shot('9-archie');
      // Tapping another spot re-aims him and keeps the words.
      await keyboard(0);
      await canvas.locator('h1').scrollIntoViewIfNeeded();
      await canvas.locator('h1').tap();
      await archie.getByText(/Roofs done right/).waitFor();
      assert.equal(await archie.locator('textarea').inputValue(), 'Make this area darker');
      assert.equal(await canvas.locator('[data-ks-editing]').count(), 0);
      await archie.getByRole('button', { name: 'Close' }).tap();
      await p.getByRole('button', { name: 'Deselect' }).tap();
    });

    await step('sections: move, add and delete from the menu', async () => {
      const order = async () => (await saved()).pages.find((x) => x.slug === 'home')!.sections;
      const openMenu = async () => {
        const el = canvas.locator('.feat').first();
        await el.scrollIntoViewIfNeeded();
        const b = (await el.boundingBox())!;
        await p.touchscreen.tap(b.x + b.width - 6, Math.max(80, b.y + 20));
        await bar.getByRole('button', { name: 'More actions' }).tap();
      };
      await openMenu();
      await p.getByRole('button', { name: 'Move section up' }).tap();
      await eventually(async () => (await order())[0].id === 'home-features', 'section moved');
      await openMenu();
      await p.getByRole('button', { name: 'Add a section below' }).tap();
      await dialog('Add a section').getByRole('button', { name: /Why us/ }).tap();
      await eventually(async () => (await order()).length === 3 && (await order())[1].section === 'features', 'section added below');
      await canvas.locator('.feat').nth(1).waitFor();
      await openMenu();
      await p.getByRole('button', { name: 'Delete section' }).tap();
      await eventually(async () => (await order()).length === 2, 'section deleted');
      assert.match(asked.at(-1)!, /Delete the “Why us/);
    });

    await step('Brand: colours show on the site while picking, closing warns, Apply saves', async () => {
      await eventually(async () => (await p.locator('iframe').count()) === 1, 'canvas settled');
      const brandColour = () => frame().evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--brand').trim());
      const clear = p.getByRole('button', { name: 'Deselect' });
      if (await clear.count()) await clear.tap();
      await p.getByRole('button', { name: 'Brand', exact: true }).tap();
      const sheet = dialog('Brand');
      await sheet.getByLabel('Brand colour').fill('#1d4ed8');
      await eventually(async () => (await brandColour()) === '#1d4ed8', 'live preview');
      await shot('10-brand');
      const box = (await sheet.boundingBox())!;
      assert.ok(box.y > 250, `the site stays visible above the sheet (${box.y})`);
      onConfirm = 'dismiss';
      await sheet.getByRole('button', { name: 'Close' }).tap();
      assert.match(asked.at(-1)!, /haven’t saved/);
      assert.equal(await sheet.count(), 1, 'kept open');
      onConfirm = 'accept';
      await sheet.getByRole('button', { name: 'Close' }).tap();
      await eventually(async () => (await brandColour()) === '#c2410c', 'preview undone');
      await p.getByRole('button', { name: 'Brand', exact: true }).tap();
      await sheet.getByLabel('Brand colour').fill('#0f766e');
      await sheet.getByRole('button', { name: 'Apply brand changes' }).tap();
      await eventually(async () => (await saved()).theme.ownerOverrides.brand === '#0f766e', 'saved');
      await eventually(async () => (await p.locator('iframe').count()) === 1 && (await brandColour()) === '#0f766e'
        && !(await frame().evaluate(() => document.documentElement.style.getPropertyValue('--brand'))), 'page re-rendered with the saved colour');
      // A tap on the site closes the sheet and does nothing else.
      const n = asked.length;
      await p.touchscreen.tap(200, 160);
      await sheet.waitFor({ state: 'detached' });
      assert.equal(asked.length, n);
      assert.equal(await canvas.locator('[data-ks-editing]').count(), 0);
    });

    await step('tapping the phone number opens Business at that field', async () => {
      await canvas.locator('a.call').scrollIntoViewIfNeeded();
      await canvas.locator('a.call').tap();
      const phone = dialog('Business').locator('label', { hasText: 'Phone' });
      await phone.locator('input').waitFor();
      assert.match((await phone.getAttribute('class'))!, /ring-2/);
      await phone.locator('input').tap();
      await keyboard(336);
      await shot('11-business-typing');
      const box = (await phone.locator('input').boundingBox())!;
      assert.ok(box.y > 0 && box.y + box.height < p.viewportSize()!.height - 336, `field above the keyboard: ${JSON.stringify(box)}`);
      await phone.locator('input').fill('(905) 555-0123');
      await dialog('Business').getByRole('button', { name: 'Save business info' }).tap();
      await keyboard(0);
      await eventually(async () => (await saved()).site.businessProfile.telephone === '(905) 555-0123', 'saved');
      const n = asked.length;
      await dialog('Business').getByRole('button', { name: 'Close' }).tap();
      await dialog('Business').waitFor({ state: 'detached' });
      assert.equal(asked.length, n, 'nothing unsaved to warn about');
    });

    await step('Pages: add one, and switch between them from the top bar', async () => {
      await p.getByRole('button', { name: 'Pages', exact: true }).tap();
      await dialog('Pages').getByPlaceholder(/Page name/).fill('Gutters');
      await dialog('Pages').getByRole('button', { name: 'Add page' }).tap();
      await eventually(async () => (await saved()).pages.some((x) => x.slug === 'gutters'), 'page added');
      await p.getByRole('button', { name: /^Page: Gutters/ }).waitFor();
      await shot('12-pages');
      await dialog('Pages').getByRole('button', { name: 'Close' }).tap();
      await p.getByRole('button', { name: /^Page: Gutters/ }).tap();
      await dialog('Pages').getByRole('button', { name: /^Home/ }).tap();
      await canvas.locator('h1').waitFor();
    });

    await step('preview, share and history are in the menu', async () => {
      const more = p.getByRole('button', { name: 'More options' });
      await more.tap();
      await shot('13-menu');
      await p.getByRole('button', { name: 'Preview as a visitor' }).tap();
      await p.getByRole('button', { name: 'Back to editing' }).waitFor();
      await eventually(async () => (await canvas.locator('html.ks-mode-edit').count()) === 0, 'visitor view');
      await shot('14-preview');
      await p.getByRole('button', { name: 'Back to editing' }).tap();
      await canvas.locator('html.ks-compact').waitFor();
      await more.tap();
      await p.getByRole('button', { name: 'Share a preview link' }).tap();
      await dialog('Share a preview').getByRole('button', { name: 'Close' }).tap();
      await more.tap();
      await p.getByRole('button', { name: 'History' }).tap();
      await dialog('History').getByRole('button', { name: 'Restore' }).first().waitFor();
      await dialog('History').getByRole('button', { name: 'Close' }).tap();
    });

    await step('sideways, the phone layout stays', async () => {
      await p.setViewportSize({ width: 844, height: 390 });
      await p.getByRole('navigation', { name: 'Site settings' }).waitFor();
      await shot('15-landscape');
      await p.setViewportSize({ width: 390, height: 664 });
    });

    await step('tablets keep the desktop layout: controls come up after a tap, never under it', async () => {
      const tablet = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true });
      await tablet.addCookies([{ ...sandbox.cookie, url: BASE }]);
      const t = await tablet.newPage();
      await t.goto(sandbox.url);
      const c = t.frameLocator('iframe[title="Your site"]');
      const photo = c.locator('img.photo');
      await photo.waitFor({ timeout: 30_000 });
      await t.waitForTimeout(1500);
      await photo.scrollIntoViewIfNeeded();
      const b = (await photo.boundingBox())!;
      await t.touchscreen.tap(b.x + b.width - 40, b.y + 16);
      await t.getByRole('dialog', { name: 'Choose an image' }).waitFor();
      assert.notEqual((await value('home-hero', 'photo'))?.hidden, true);
      await t.keyboard.press('Escape');
      await c.locator('#ks-rm-chip').waitFor();
      await c.locator('#ks-section-bar').waitFor();
      await tablet.close();
    });

    assert.deepEqual(errors.filter((e) => !/ResizeObserver/.test(e)), [], 'no uncaught errors');
    console.log(`\n${passed} passed`);
  } catch (e) {
    console.error(e);
    if (SHOTS && page) await page.screenshot({ path: path.join(SHOTS, 'phone-failed.png') }).catch(() => {});
    process.exitCode = 1;
  } finally {
    await browser.close();
    sandbox.stop();
  }
}

void main().then(() => process.exit(process.exitCode || 0));
