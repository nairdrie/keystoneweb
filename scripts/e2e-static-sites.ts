/**
 * Static sites end to end: the real Next.js server, a real browser and the
 * command-line upload, with 400 files / 80 MB. In-memory Supabase.
 * Run: npm run test:static:e2e   (KS_E2E_START=1 uses `next start` on an existing build)
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { startFakeSupabase } from './fixtures/fake-supabase-server';
import { makeZip, type ZipFile } from './fixtures/zip';
import { hashToken } from '../lib/v2/api-tokens';

const PORT = Number(process.env.NEXT_PORT) || 3400;
const SUPA_PORT = Number(process.env.SUPA_PORT) || 54341;
const BASE = `http://localhost:${PORT}`;
const HOST = 'airtest.kswd.ca';
const TLS_PORT = PORT + 1;
const SITE = `http://${HOST}:${PORT}`;
/** What the browser opens: https, as in production (Web Crypto and service workers need it). */
const SECURE = `https://${HOST}`;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** 400 files, about 80 MB, like the first site this was built for. */
async function buildSite(): Promise<ZipFile[]> {
  const photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#c2410c' } }).jpeg().toBuffer();
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([iv, cipher.update(photo), cipher.final(), cipher.getAuthTag()]);
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Air test</title><link rel="icon" href="data:,">
<style>img{width:320px}</style><link rel="stylesheet" href="assets/style.css"></head>
<body style="margin:2rem"><h1>Decrypted in the browser</h1><img id="photo" alt=""><img src="photos/plain.jpg" alt=""><p id="out"></p>
<script src="js/big.js"></script>
<script>
(async () => {
  const key = await crypto.subtle.importKey('raw', Uint8Array.from('${key.toString('hex')}'.match(/../g), (h) => parseInt(h, 16)), 'AES-GCM', false, ['decrypt']);
  const data = new Uint8Array(await (await fetch('data/secret.jpg.bin')).arrayBuffer());
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, key, data.slice(12));
  const img = document.getElementById('photo');
  img.src = URL.createObjectURL(new Blob([plain], { type: 'image/jpeg' }));
  await img.decode();
  const script = document.createElement('script');
  script.src = URL.createObjectURL(new Blob(['window.fromBlob = window.big'], { type: 'text/javascript' }));
  script.onload = () => { document.getElementById('out').textContent = 'ok ' + img.naturalWidth + ' ' + window.fromBlob; };
  document.body.append(script);
})();
</script></body></html>`;
  const files: ZipFile[] = [
    { name: 'index.html', data: page, deflate: true },
    { name: 'assets/style.css', data: 'body{font-family:sans-serif}', deflate: true },
    { name: 'js/big.js', data: `window.big = ${JSON.stringify('x'.repeat(1024 * 1024)).length};\n/*${randomBytes(520_000).toString('hex')}*/`, deflate: true },
    { name: 'photos/plain.jpg', data: photo },
    { name: 'data/secret.jpg.bin', data: encrypted },
    { name: 'favicon.ico', data: randomBytes(1200) },
    { name: 'photos/été 2024/a+b & c#1%.jpg', data: photo },
  ];
  for (let i = 0; files.length < 400; i++) {
    files.push({ name: `data/${String(i % 20).padStart(2, '0')}/${randomBytes(6).toString('hex')}.${i % 4 ? 'bin' : 'jpg'}`, data: randomBytes(i === 0 ? 12 * 1024 * 1024 : 60_000 + (i % 40) * 6_000) });
  }
  return files.map((f) => ({ ...f, name: `my-app/${f.name}` }));
}

function get(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: Buffer; headers: http.IncomingHttpHeaders }> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: u.pathname + u.search, headers: { host: u.host, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks), headers: res.headers }));
      res.on('error', reject);
    }).on('error', reject);
  });
}
const pathOf = (name: string) => `/${name.replace(/^my-app\//, '').split('/').map(encodeURIComponent).join('/')}`;

async function main() {
  const fake = await startFakeSupabase(SUPA_PORT);
  const { db } = fake;
  const users = ['owner', 'plain'].map((name, n) => {
    const id = `${String(n + 1).repeat(8)}-1111-4111-8111-111111111111`;
    const token = `ks_pat_${name}${'x'.repeat(30)}`;
    db.table('users').push({ id, email: `${name}@example.com`, is_admin: false, is_banned: false });
    db.table('api_tokens').push({ id: `tok-${name}`, name, user_id: id, token_hash: hashToken(token), scopes: ['sites:read', 'sites:write', 'sites:publish'], revoked_at: null, expires_at: null, last_used_at: null });
    return { id, token };
  });
  db.table('static_hosting_accounts').push({ user_id: users[0].id });

  const next = spawn(process.execPath, [require.resolve('next/dist/bin/next'), process.env.KS_E2E_START ? 'start' : 'dev', '-p', String(PORT)], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${SUPA_PORT}`, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service',
      NEXT_PUBLIC_APP_URL: BASE, KS_V2_PREVIEW_SECRET: 'e2e-secret', RESEND_API_KEY: 're_test_dummy', NEXT_TELEMETRY_DISABLED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output: string[] = [];
  next.stdout.on('data', (d) => output.push(String(d)));
  next.stderr.on('data', (d) => output.push(String(d)));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-static-'));
  // Behind a proxy the browser would open the real kswd.ca instead of this server.
  for (const name of Object.keys(process.env)) if (/^(https?|all)_proxy$/i.test(name)) delete process.env[name];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=*.kswd.ca', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
  const tls = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
    req.pipe(http.request({ host: '127.0.0.1', port: PORT, method: req.method, path: req.url, headers: req.headers }, (up) => { res.writeHead(up.statusCode!, up.headers); up.pipe(res); }));
  }).listen(TLS_PORT, '127.0.0.1');
  const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP *.kswd.ca:443 127.0.0.1:${TLS_PORT}`, '--ignore-certificate-errors', '--no-proxy-server'] });

  async function tool(name: string, args: object, who = users[0]) {
    const res = await fetch(`${BASE}/api/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${who.token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const { result } = await res.json();
    const data = JSON.parse(result.content[0].text);
    if (result.isError) throw new Error(`${name}: ${data.error}`);
    return data;
  }
  let passed = 0;
  const step = async (label: string, fn: () => Promise<void>) => { const t = Date.now(); await fn(); passed++; console.log(`  ✓ ${label} (${((Date.now() - t) / 1000).toFixed(1)}s)`); };

  try {
    for (let i = 0; ; i++) {
      if (await get(`${BASE}/api/v2/engine`).then((r) => r.status < 500, () => false)) break;
      if (i > 120) throw new Error('Next did not start');
      await new Promise((r) => setTimeout(r, 500));
    }
    console.log('static sites e2e');
    const v1 = await buildSite();
    const total = v1.reduce((n, f) => n + f.data!.length, 0);
    fs.writeFileSync(path.join(dir, 'v1.zip'), makeZip(v1));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- free-form tool JSON
    let site: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- free-form tool JSON
    let first: any;

    await step('an account without the feature cannot create a static site', async () => {
      await assert.rejects(() => tool('create_static_site', { name: 'X', address: 'nope-site' }, users[1]), /not turned on/);
    });

    await step(`upload ${v1.length} files, ${Math.round(total / 1024 / 1024)} MB, by dropping the zip on the page`, async () => {
      site = await tool('create_static_site', { name: 'Air test', address: 'airtest', unlisted: true });
      first = await tool('create_static_upload', { site_id: site.site_id });
      const page = await browser.newPage();
      await page.goto(first.upload_url);
      if (process.env.KS_E2E_SHOTS) await page.screenshot({ path: path.join(process.env.KS_E2E_SHOTS, 'upload.png') });
      await page.locator('#file').setInputFiles(path.join(dir, 'v1.zip'));
      await page.locator('#msg').waitFor({ timeout: 120_000 });
      assert.match((await page.locator('#msg').textContent())!, new RegExp(`Uploaded: ${v1.length} files`));
      if (process.env.KS_E2E_SHOTS) await page.screenshot({ path: path.join(process.env.KS_E2E_SHOTS, 'uploaded.png') });
      await page.close();
    });

    await step('publish, then download every file: all SHA-256 match', async () => {
      const listed = new Map(((await tool('list_static_files', { site_id: site.site_id, limit: 2000 })).files as Array<{ path: string; sha256: string }>).map((f) => [f.path, f.sha256]));
      assert.equal((await get(`${SITE}/`)).status, 404, 'a draft is not public');
      await tool('publish_static_version', { site_id: site.site_id });
      const queue = [...v1];
      await Promise.all(Array.from({ length: 8 }, async () => {
        for (let f = queue.pop(); f; f = queue.pop()) {
          const res = await get(`${SITE}${pathOf(f.name)}`);
          assert.equal(res.status, 200, f.name);
          assert.equal(sha(res.body), sha(Buffer.from(f.data!)), f.name);
          assert.equal(listed.get(f.name.slice(7)), sha(res.body), f.name);
        }
      }));
      assert.equal(sha((await get(`${SITE}/`)).body), sha(Buffer.from(v1[0].data!)));
    });

    await step('a browser decrypts a .bin with Web Crypto and shows it from a blob: URL, with no console errors', async () => {
      const context = await browser.newContext();
      const page = await context.newPage();
      const problems: string[] = [];
      page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('requestfailed', (r) => problems.push(`${r.url()} ${r.failure()?.errorText}`));
      await page.goto(`${SECURE}/`);
      await page.locator('#out', { hasText: 'ok 640' }).waitFor({ timeout: 10_000 }).catch(() => assert.fail(`not shown: ${problems.join(' | ')}`));
      assert.match((await page.locator('#photo').getAttribute('src'))!, /^blob:/);
      assert.deepEqual(problems, []);
      if (process.env.KS_E2E_SHOTS) await page.screenshot({ path: path.join(process.env.KS_E2E_SHOTS, 'site.png') });
      const worker = await page.evaluate(() => navigator.serviceWorker.register('/js/big.js').then(() => 'registered', () => 'refused'));
      assert.equal(worker, 'refused');
      await context.close();
    });

    const v2: ZipFile[] = [{ name: 'index.html', data: '<!doctype html><title>Two</title><h1>Version two</h1>' }, ...v1.slice(1, 40), { name: 'my-app/new.bin', data: randomBytes(20_000) }]
      .map((f) => ({ ...f, name: f.name.replace(/^(?!my-app\/)/, 'my-app/') }));

    await step('second version by the command line; removed files are 404, new ones show without a hard refresh', async () => {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${SECURE}/`);
      fs.writeFileSync(path.join(dir, 'v2 site.zip'), makeZip(v2));
      const up = await tool('create_static_upload', { site_id: site.site_id });
      const command = up.upload_command.replace('site.zip', `'${path.join(dir, 'v2 site.zip')}'`);
      const { stdout } = await promisify(execFile)('bash', ['-o', 'pipefail', '-c', command]);
      assert.match(stdout, /"status":"draft"/);
      await tool('publish_static_version', { site_id: site.site_id });
      await page.reload();
      await page.getByText('Version two').waitFor({ timeout: 5000 });
      await context.close();
      assert.equal((await get(`${SITE}${pathOf(v1[300].name)}`)).status, 404);
      assert.equal(sha((await get(`${SITE}/new.bin`)).body), sha(v2.at(-1)!.data as Buffer));
    });

    await step('roll back', async () => {
      await tool('publish_static_version', { site_id: site.site_id, version_id: first.version_id });
      assert.equal(sha((await get(`${SITE}/`)).body), sha(Buffer.from(v1[0].data!)));
      assert.equal((await get(`${SITE}/new.bin`)).status, 404);
      assert.equal((await get(`${SITE}${pathOf(v1[300].name)}`)).status, 200);
    });

    await step('a refused zip says why on the command line', async () => {
      fs.writeFileSync(path.join(dir, 'bad.zip'), makeZip([{ name: 'index.html', data: 'x' }, { name: '../../evil.js', data: 'x' }]));
      const up = await tool('create_static_upload', { site_id: site.site_id });
      await assert.rejects(() => promisify(execFile)('bash', ['-o', 'pipefail', '-c', up.upload_command.replace('site.zip', path.join(dir, 'bad.zip'))]), /evil\.js.*points outside/);
    });

    await step('headers, folders, images and /api on the address; other addresses are untouched', async () => {
      const home = await get(`${SITE}/`);
      assert.match(String(home.headers['x-robots-tag']), /noindex/);
      assert.equal(home.headers['set-cookie'], undefined);
      assert.equal((await get(`${SITE}/`, { 'if-none-match': String(home.headers.etag) })).status, 304);
      assert.equal((await get(`${SITE}/data/`)).status === 200, false, 'no listing');
      for (const p of ['/api/v2/engine', '/api/mcp', '/vercel.svg', '/ks/runtime.js', '/assets/logo', '/data', '/robots.txt', '/sitemap.xml']) assert.equal((await get(`${SITE}${p}`)).status, 404, p);
      const part = await get(`${SITE}${pathOf(v1[7].name)}`, { range: 'bytes=100-199' });
      assert.equal(part.status, 206);
      assert.deepEqual(part.body, (v1[7].data as Buffer).subarray(100, 200));
      assert.equal((await get(`http://bakery.kswd.ca:${PORT}/vercel.svg`)).status, 200, "Keystone's own images still load on normal addresses");
      assert.equal((await get(`http://bakery.kswd.ca:${PORT}/api/v2/engine`)).status, 200);
      const sitemap = await get(`${BASE}/sitemap.xml`);
      assert.equal(sitemap.body.includes('airtest'), false);
    });
    console.log(`static sites e2e: ${passed} passed`);
  } catch (e) {
    console.error(output.join('').split('\n').filter((l) => !/^\[Middleware\]/.test(l)).slice(-30).join('\n'));
    throw e;
  } finally {
    await browser.close();
    tls.close();
    next.kill();
    fs.rmSync(dir, { recursive: true, force: true });
    await fake.close();
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
