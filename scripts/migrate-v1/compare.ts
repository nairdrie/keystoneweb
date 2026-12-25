/**
 * Pixel-compare two domains served by the harness, every page at three widths.
 *
 *   npx tsx scripts/migrate-v1/compare.ts <domainA> <domainB> <outDir> <slug,slug,…> [port]
 */
import fs from 'node:fs';
import sharp from 'sharp';
import { cacheOutside, launch, settle, VIEWPORTS } from './browser';

const [a, b, out, slugs, port] = process.argv.slice(2);

async function shoot(domain: string) {
  const browser = await launch(domain, Number(port) || 3300);
  const shots = new Map<string, Buffer>();
  const jobs = Object.entries(VIEWPORTS).flatMap(([name, viewport]) => slugs.split(',').map((slug) => ({ name, viewport, slug })));
  const run = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const ctx = await browser.newContext({ viewport: job.viewport });
      await cacheOutside(ctx, domain);
      const page = await ctx.newPage();
      const res = await page.goto(`http://${domain}.kswd.ca/${job.slug === 'home' ? '' : job.slug}`, { waitUntil: 'load', timeout: 60_000 });
      if (res?.status() !== 200) throw new Error(`${domain}/${job.slug}: HTTP ${res?.status()}`);
      await page.waitForTimeout(1500);
      await settle(page);
      await page.waitForTimeout(2200); // reveal animations
      shots.set(`${job.slug}-${job.name}`, await page.screenshot({ fullPage: true }));
      await ctx.close();
    }
  };
  await Promise.all([run(), run(), run()]);
  await browser.close();
  return shots;
}

/** v1 card grids make phone pages wider than the screen, and the screenshot with them. Compare the screen. */
const crop = async (png: Buffer) => { const m = await sharp(png).metadata(); return sharp(png).removeAlpha().extract({ left: 0, top: 0, width: width(m.width!), height: m.height! }); };
const width = (w: number) => Math.max(...Object.values(VIEWPORTS).map((v) => v.width as number).filter((v) => v <= w)) || w;

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const [one, two] = await Promise.all([shoot(a), shoot(b)]);
  let worst = 0;
  for (const [key, bufA] of [...one].sort()) {
    const bufB = two.get(key)!;
    const [A, B] = await Promise.all([bufA, bufB].map(async (x) => (await crop(x)).raw().toBuffer({ resolveWithObject: true })));
    const [w, h] = [A.info.width, Math.min(A.info.height, B.info.height)];
    const diff = Buffer.alloc(w * h * 3, 255);
    let n = 0; let top = h; let bottom = 0;
    for (let i = 0; i < w * h * 3; i += 3) {
      const d = Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2]));
      if (d > 24) { n++; const y = Math.floor(i / 3 / w); top = Math.min(top, y); bottom = Math.max(bottom, y); diff[i] = 255; diff[i + 1] = diff[i + 2] = 0; }
      else { const g = 200 + A.data[i + 1] * 0.2; diff[i] = diff[i + 1] = diff[i + 2] = g; }
    }
    const pct = (100 * n) / (w * h);
    worst = Math.max(worst, pct);
    fs.writeFileSync(`${out}/${key}-a.png`, bufA);
    fs.writeFileSync(`${out}/${key}-b.png`, bufB);
    await sharp(diff, { raw: { width: w, height: h, channels: 3 } }).png().toFile(`${out}/${key}-diff.png`);
    console.log(`${key.padEnd(18)} height ${A.info.height}/${B.info.height}${A.info.height === B.info.height ? '' : '  <-- HEIGHT'}  diff ${pct.toFixed(3)}%${n ? `  rows ${top}-${bottom}` : ''}`);
  }
  console.log(`worst ${worst.toFixed(3)}%`);
}
main().catch((e) => { console.error(e); process.exit(1); });
