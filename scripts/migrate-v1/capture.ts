/**
 * Step 1: record what a v1 site renders (markup, CSS, open menu, titles) from the local harness.
 *
 *   npx tsx scripts/migrate-v1/capture.ts <siteId> [port]   → v1-export/capture/<siteId>.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { cacheOutside, launch, settle, VIEWPORTS } from './browser';

export interface Capture {
  /** Stylesheets linked by v1 (Next + Tailwind). */
  siteCss: string;
  /** Google Fonts stylesheet links found on the pages. */
  fontLinks: string[];
  /** The header with the mobile menu open, on the home page. */
  openHeader: string;
  /** --ks-header-height as v1 measured it. */
  headerHeight: { desktop: string; mobile: string };
  pages: Record<string, { html: string; styles: string[]; title: string; description: string }>;
}

const ROOT = path.resolve(__dirname, '../..');

// Strings, not functions: the bundler's helpers don't exist in the page.
const READ_PAGE = `(() => {
  const styles = [...document.querySelectorAll('body style')].map((s) => s.textContent);
  const root = document.querySelector('.template-wrapper').cloneNode(true);
  root.querySelectorAll('script,style,link').forEach((e) => e.remove());
  const d = document.querySelector('meta[name="description"]');
  return { html: root.outerHTML, styles, title: document.title, description: d ? d.content : '' };
})()`;
const HEADER_HEIGHT = `getComputedStyle(document.documentElement).getPropertyValue('--ks-header-height').trim()`;

async function main() {
  const id = process.argv[2];
  const port = Number(process.argv[3]) || 3300;
  const { site, pages } = JSON.parse(fs.readFileSync(`${ROOT}/v1-export/sites/${id}.json`, 'utf8'));
  const domain = site.published_domain as string;
  const base = `http://${domain}.kswd.ca`;
  const browser = await launch(domain, port);
  const out: Capture = { siteCss: '', fontLinks: [], openHeader: '', headerHeight: { desktop: '', mobile: '' }, pages: {} };
  try {
    // Reduced motion leaves v1's reveal elements visible but still marked (transform: translateY), which convert.ts looks for.
    const desktop = await browser.newContext({ viewport: VIEWPORTS.desktop, reducedMotion: 'reduce' });
    await cacheOutside(desktop, domain);
    await Promise.all(pages.map(async (p: { slug: string }) => {
      const page = await desktop.newPage();
      const res = await page.goto(`${base}/${p.slug === 'home' ? '' : p.slug}`, { waitUntil: 'load', timeout: 60_000 });
      if (res?.status() !== 200) throw new Error(`${p.slug}: HTTP ${res?.status()}`);
      await page.waitForTimeout(2000);
      await settle(page);
      out.pages[p.slug] = await page.evaluate(READ_PAGE);
      const links = await page.evaluate(`[...document.querySelectorAll('link[rel=stylesheet]')].map((l) => l.href)`) as string[];
      for (const l of links) if (l.includes('fonts.googleapis.com') && !out.fontLinks.includes(l)) out.fontLinks.push(l);
      if (p.slug === 'home') {
        out.headerHeight.desktop = await page.evaluate(HEADER_HEIGHT);
        out.siteCss = await page.evaluate(`Promise.all([...document.querySelectorAll('link[rel=stylesheet]')].filter((l) => l.href.startsWith(location.origin)).map((l) => fetch(l.href).then((r) => r.text()))).then((t) => t.join('\\n'))`);
      }
    }));
    const mobile = await browser.newContext({ viewport: VIEWPORTS.mobile });
    await cacheOutside(mobile, domain);
    const page = await mobile.newPage();
    await page.goto(base, { waitUntil: 'load' });
    await page.waitForTimeout(2000);
    out.headerHeight.mobile = await page.evaluate(HEADER_HEIGHT);
    const burger = page.locator('.ks-h-mobile-cluster button').last();
    if (await burger.count()) {
      await burger.click();
      await page.waitForTimeout(700);
    }
    out.openHeader = await page.evaluate(`(() => { const h = document.querySelector('header').cloneNode(true); h.querySelectorAll('style,link,script').forEach((e) => e.remove()); return h.outerHTML; })()`);
  } finally {
    await browser.close();
  }
  fs.mkdirSync(`${ROOT}/v1-export/capture`, { recursive: true });
  fs.writeFileSync(`${ROOT}/v1-export/capture/${id}.json`, JSON.stringify(out));
  console.log(`captured ${Object.keys(out.pages).length} pages, ${Math.round(out.siteCss.length / 1000)}KB CSS, header ${out.headerHeight.desktop}/${out.headerHeight.mobile}, fonts ${out.fontLinks.length}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
