/** Chromium for the migration tools: maps the site's host to the local server and serves outside assets from a disk cache. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';

const ROOT = path.resolve(__dirname, '../..');
const CACHE = `${ROOT}/v1-export/assets`;
export const VIEWPORTS = { desktop: { width: 1440, height: 900 }, tablet: { width: 820, height: 1180 }, mobile: { width: 390, height: 844 } } as const;

export async function launch(domain: string, port: number): Promise<Browser> {
  // require, not import: Playwright may only be reachable through NODE_PATH.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { chromium } = require('playwright') as typeof import('playwright');
  return chromium.launch({ args: [`--host-resolver-rules=MAP ${domain}.kswd.ca 127.0.0.1:${port}`, `--unsafely-treat-insecure-origin-as-secure=http://${domain}.kswd.ca`] });
}

const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' };

/** Images, fonts and font CSS come from the cache (fetched once with curl); maps and anything else outside is a grey box. */
export async function cacheOutside(ctx: BrowserContext, domain: string) {
  fs.mkdirSync(CACHE, { recursive: true });
  // The local origin is plain http, where crypto.randomUUID is missing (production is https).
  await ctx.addInitScript('if(!crypto.randomUUID)crypto.randomUUID=()=>"10000000-1000-4000-8000-100000000000".replace(/[018]/g,c=>(c^(crypto.getRandomValues(new Uint8Array(1))[0]&(15>>(c/4)))).toString(16))');
  await ctx.route((url) => !url.host.startsWith(`${domain}.kswd.ca`) && url.protocol.startsWith('http') && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost', async (route) => {
    const url = route.request().url();
    const host = new URL(url).hostname;
    if (!/(supabase\.co|fonts\.googleapis\.com|fonts\.gstatic\.com|images\.unsplash\.com)$/.test(host)) {
      if (route.request().resourceType() === 'document') return route.fulfill({ status: 200, contentType: 'text/html', body: '<body style="background:#ddd">' });
      return route.abort();
    }
    const file = `${CACHE}/${createHash('sha1').update(url).digest('hex')}`;
    if (!fs.existsSync(file)) {
      try { execFileSync('curl', ['-sSfL', '-m', '25', '-A', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36', '-o', file, url]); } catch { return route.abort(); }
    }
    const ext = new URL(url).pathname.split('.').pop()!.toLowerCase();
    const contentType = host === 'fonts.googleapis.com' ? 'text/css' : host === 'fonts.gstatic.com' ? 'font/woff2' : TYPES[ext] || 'application/octet-stream';
    return route.fulfill({ status: 200, contentType, headers: { 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) });
  });
}

/** Scroll through once so lazy content and reveal animations settle, then go back up. */
export async function settle(page: Page) {
  await page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += 400) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 80)); }
    window.scrollTo(0, 0);
    await document.fonts.ready;
  });
  await page.waitForTimeout(700);
}
