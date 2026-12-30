/**
 * Static sites: the MCP tools, zip checks, uploads, serving and versions, through
 * the real middleware and routes against an in-memory Supabase over HTTP.
 * Run: npx tsx scripts/verify-static-sites.ts (part of npm run test:v2)
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { NextRequest, type NextFetchEvent } from 'next/server';
import { startFakeSupabase } from './fixtures/fake-supabase-server';
import { makeZip, type ZipFile } from './fixtures/zip';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

async function main() {
  const fake = await startFakeSupabase(0);
  const { db } = fake;
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
  process.env.NEXT_PUBLIC_APP_URL = 'https://keystoneweb.ca';
  process.env.KS_V2_PREVIEW_SECRET = 'test-secret';
  process.env.RESEND_API_KEY ||= 're_test_dummy';
  const log = console.log;
  console.log = (...args) => { if (!String(args[0]).startsWith('[Middleware]')) log(...args); };

  const { middleware } = await import('../middleware');
  const fileRoute = await import('../app/static-site/[version]/[file]/route');
  const uploadRoute = await import('../app/api/static-upload/[token]/route');
  const { handleMcpHttp } = await import('../lib/v2/mcp-server');
  const { hashToken } = await import('../lib/v2/api-tokens');
  const { createAdminClient } = await import('../lib/db/supabase-admin');
  const { resolveSubdomain } = await import('../lib/v2/publish');
  const { openSiteZip, ZipError } = await import('../lib/static/zip');
  const { STATIC_LIMITS, monthlyBytes, normalizeAddress } = await import('../lib/static/config');
  const { contentTypeFor } = await import('../lib/static/mime');

  const people = ['owner', 'plain', 'rival'].map((name, n) => {
    const id = `${String(n + 1).repeat(8)}-0000-4000-8000-000000000000`;
    const token = `ks_pat_${name}${'x'.repeat(30)}`;
    db.table('users').push({ id, email: `${name}@example.com`, is_admin: false, is_banned: false });
    db.table('user_subscriptions').push({ user_id: id, subscription_status: 'active', subscription_plan: 'pro' });
    db.table('api_tokens').push({ id: `tok-${name}`, name, user_id: id, token_hash: hashToken(token), scopes: ['sites:read', 'sites:write', 'sites:publish'], revoked_at: null, expires_at: null, last_used_at: null });
    return { id, token };
  });
  const [owner, plain, rival] = people;
  db.table('static_hosting_accounts').push({ user_id: owner.id }, { user_id: rival.id });

  async function rpc(who: { token: string }, method: string, params: object) {
    const res = await handleMcpHttp(createAdminClient(), `Bearer ${who.token}`, { jsonrpc: '2.0', id: 1, method, params });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- free-form JSON
    return (res.body as any).result;
  }
  async function tool(name: string, args: object, who = owner) {
    const result = await rpc(who, 'tools/call', { name, arguments: args });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- free-form tool JSON
    return { isError: !!result.isError, data: JSON.parse(result.content[0].text) as Record<string, any> };
  }
  async function ok(name: string, args: object, who = owner) {
    const r = await tool(name, args, who);
    assert.equal(r.isError, false, `${name} failed: ${JSON.stringify(r.data)}`);
    return r.data;
  }

  /** A visitor's request, through the middleware and (if it says so) the file route. */
  async function visit(url: string, init: { method?: string; headers?: Record<string, string> } = {}): Promise<Response & { rewrite?: string | null }> {
    const { hostname } = new URL(url);
    const headers = { host: hostname, ...init.headers };
    const waits: Promise<unknown>[] = [];
    const res = await middleware(new NextRequest(url, { method: init.method, headers }), { waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as NextFetchEvent);
    await Promise.all(waits);
    const rewrite = res.headers.get('x-middleware-rewrite');
    const internal = rewrite && /^\/static-site\/([^/]+)\/([^/]+)$/.exec(new URL(rewrite).pathname);
    if (!internal) return Object.assign(res, { rewrite: rewrite ?? (res.headers.get('x-middleware-next') ? 'next' : null) });
    assert.equal(new URL(rewrite).search, '', 'the query is dropped, so files are cached once');
    const context = { params: Promise.resolve({ version: internal[1], file: internal[2] }) };
    return Object.assign(await (init.method === 'HEAD' ? fileRoute.HEAD : fileRoute.GET)(new NextRequest(rewrite, { method: init.method, headers }), context), { rewrite });
  }
  const link = async (method: string, url: string, body?: BodyInit, headers: Record<string, string> = {}) => {
    const u = new URL(url);
    const context = { params: Promise.resolve({ token: u.pathname.split('/').pop()! }) };
    return (method === 'GET' ? uploadRoute.GET : uploadRoute.POST)(new NextRequest(u, { method, body, headers }), context);
  };
  const postJson = (url: string, body: object) => link('POST', url, JSON.stringify(body), { 'content-type': 'application/json' });
  /** Upload the way the page does: start, send the parts to storage, finish. */
  async function upload(siteId: string, zip: Buffer) {
    const up = await ok('create_static_upload', { site_id: siteId });
    const start = await (await postJson(up.upload_url, { action: 'start', size: zip.length })).json();
    for (const [i, url] of (start.urls as string[]).entries()) {
      const res = await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(zip.subarray(i * start.part_bytes, (i + 1) * start.part_bytes)) });
      assert.equal(res.status, 200);
    }
    const done = await postJson(up.upload_url, { action: 'finish', upload_id: start.upload_id });
    return { up, status: done.status, body: await done.json() };
  }

  let passed = 0;
  const step = async (label: string, fn: () => Promise<void> | void) => { await fn(); passed++; log(`  ✓ ${label}`); };
  log('static sites');

  const page = '<!doctype html><meta charset="utf-8"><title>App</title><script>1</script>\r\n';
  const v1: ZipFile[] = [
    { name: 'app/', mode: 0o040755 },
    { name: 'app/index.html', data: page, deflate: true },
    { name: 'app/js/app.js', data: 'console.log("é")', deflate: true },
    { name: 'app/photos/2024/a b+c%20é.JPG', data: randomBytes(3000) },
    { name: 'app/assets/logo.png', data: randomBytes(500) },
    { name: 'app/favicon.ico', data: randomBytes(90) },
    { name: 'app/api/data.json', data: '{"a":1}' },
    { name: 'app/album.jpg.bin', data: randomBytes(4096), deflate: true },
    { name: 'app/empty.txt', data: '' },
    { name: '__MACOSX/app/._index.html', data: 'junk' },
    { name: 'app/.DS_Store', data: 'junk' },
  ];
  const original = (path: string, files = v1) => Buffer.from(files.find((f) => f.name === `app/${path}`)!.data!);
  let site = '';
  const SITE = 'https://testapp.kswd.ca';
  let first = '';
  let second = '';

  await step('only accounts with the feature see or use the tools; normal tools are the same for everyone', async () => {
    const names = async (who: { token: string }) => ((await rpc(who, 'tools/list', {})).tools as Array<{ name: string }>).map((t) => t.name);
    const withFeature = await names(owner);
    const without = await names(plain);
    assert.equal(without.some((n) => n.includes('static')), false);
    assert.deepEqual(withFeature.filter((n) => !without.includes(n)), [
      'create_static_site', 'get_static_site', 'create_static_upload', 'list_static_files', 'preview_static_version',
      'publish_static_version', 'unpublish_static_site', 'delete_static_versions', 'configure_static_site',
    ]);
    const refused = await tool('create_static_site', { name: 'X', address: 'sneaky' }, plain);
    assert.equal(refused.isError, true);
    assert.match(refused.data.error, /not turned on/);
    assert.equal(db.table('static_sites').length, 0);
    assert.match((await ok('get_guide', { topic: 'static' })).guide, /byte for byte/);
  });

  await step('addresses: chosen once, checked, and shared with normal sites', async () => {
    assert.equal(normalizeAddress('AirTest.kswd.ca'), 'airtest');
    for (const bad of ['', 'a', '-ab', 'a_b', 'a.b', 'www', 'sites', 'ops', 'ksp-abc', 'xn--abc', 'x'.repeat(41)]) assert.equal(normalizeAddress(bad), null, bad);
    db.table('sites').push({ id: 'aaaaaaaa-0000-4000-8000-000000000001', user_id: rival.id, published_domain: 'bakery', is_published: false, engine: 'sections_v2', deleted_at: null });
    assert.match((await tool('create_static_site', { name: 'B', address: 'bakery' })).data.error, /taken/);
    const made = await ok('create_static_site', { name: 'Test app', address: 'testapp.kswd.ca', unlisted: true });
    assert.equal(made.url, `${SITE}/`);
    assert.equal(made.published, false);
    site = made.site_id;
    assert.match((await tool('create_static_site', { name: 'C', address: 'testapp' }, rival)).data.error, /taken/);
    await assert.rejects(() => resolveSubdomain(createAdminClient(), 'aaaaaaaa-0000-4000-8000-000000000001', 'testapp'), /taken/);
    assert.match((await tool('get_static_site', { site_id: site }, rival)).data.error, /not found/i, "someone else's site");
    assert.equal((await visit(`${SITE}/`)).status, 404, 'nothing is published yet');
  });

  await step('zip checks: every refusal names the file and why', async () => {
    const index: ZipFile = { name: 'index.html', data: 'x' };
    const refused = async (files: ZipFile[] | Buffer, pattern: RegExp) => {
      await assert.rejects(async () => {
        const zip = await openSiteZip(Buffer.isBuffer(files) ? files : makeZip(files));
        for (const e of zip.entries) await e.read();
      }, (e: Error) => { assert.ok(e instanceof ZipError, String(e)); assert.match(e.message, pattern); return true; });
    };
    await refused([index, { name: '../evil.js' }], /"\.\.\/evil\.js" points outside/);
    await refused([index, { name: 'a/../../evil.js' }], /points outside/);
    await refused([index, { name: 'a\\..\\..\\evil.js' }], /points outside/);
    await refused([index, { name: '../' }], /points outside/);
    await refused([index, { name: '/etc/passwd' }], /absolute path/);
    await refused([index, { name: 'C:\\x.txt' }], /absolute path/);
    await refused([index, { name: 'a//b' }], /not a valid path/);
    await refused([index, { name: 'a\u0000.js' }], /can't be used/);
    await refused([index, { name: 'link', data: '/etc/passwd', mode: 0o120777 }], /"link" is a link/);
    await refused([index, { name: 'pipe', mode: 0o010644 }], /"pipe" is not a normal file/);
    await refused([index, { name: 'big.bin', deflate: true, claimSize: STATIC_LIMITS.fileBytes + 1 }], /"big\.bin" is 25\.1 MB\. The limit is 25 MB per file/);
    await refused([index, ...Array.from({ length: 11 }, (_, i) => ({ name: `${i}.bin`, deflate: true, claimSize: STATIC_LIMITS.fileBytes }))], /more than 250 MB/);
    await refused([index, ...Array.from({ length: STATIC_LIMITS.files }, (_, i) => ({ name: `${i}` }))], /more than 2000 files/);
    await refused([index, ...Array.from({ length: STATIC_LIMITS.files * 5 }, (_, i) => ({ name: `d${i}/` }))], /10001 entries/);
    await refused([index, { name: 'bomb', data: Buffer.alloc(5_000_000), deflate: true, claimSize: 10 }], /"bomb" is damaged/);
    await refused([index, { name: 'flipped', data: 'abc', claimCrc: 1 }], /"flipped" is damaged/);
    await refused([index, index], /in the zip twice/);
    await refused([index, { name: 'secret', encrypted: true }], /password-protected/);
    await refused([index, { name: 'odd', method: 12 }], /compression type/);
    await refused([index, { name: '_next/static/a.js' }], /_next.*used by the server/);
    await refused([{ name: 'a/x.html' }, { name: 'b/index.html' }], /no index\.html at the top.*found "b\/index\.html"/);
    await refused([], /no files/);
    await refused(randomBytes(500), /isn't a zip/);
    await refused(makeZip([index]).subarray(0, 60), /isn't a zip/);
    const secrets = await openSiteZip(makeZip([index, { name: '.env', data: 'KEY=1' }]));
    assert.match(secrets.notes.join(' '), /"\.env" would be public/);
  });

  await step('a refused zip leaves nothing behind, and the same link takes the fixed one', async () => {
    const up = await ok('create_static_upload', { site_id: site });
    const form = (zip: Buffer) => { const f = new FormData(); f.append('file', new Blob([new Uint8Array(zip)]), 'site.zip'); return f; };
    const bad = await link('POST', up.upload_url, form(makeZip([{ name: 'index.html', data: randomBytes(100) }, { name: 'x', data: 'y', claimCrc: 5 }])));
    assert.equal(bad.status, 422);
    assert.match((await bad.json()).error, /"x" is damaged/);
    assert.deepEqual(Object.keys(db.storageObjects), []);
    const status = (await ok('get_static_site', { site_id: site })).versions[0];
    assert.equal(status.status, 'failed');
    assert.match(status.error, /"x" is damaged/);
    assert.match((await tool('publish_static_version', { site_id: site, version_id: up.version_id })).data.error, /no files/);

    const good = await link('POST', up.upload_url, new Uint8Array(makeZip(v1)), { 'content-type': 'application/zip' });
    const body = await good.json();
    assert.equal(good.status, 200, JSON.stringify(body));
    assert.equal(body.status, 'draft');
    assert.equal(body.files, 8);
    assert.match(body.notes.join(' '), /inside the folder "app".*Left out 2 files/);
    first = up.version_id;
    assert.equal((await link('POST', up.upload_url, new Uint8Array(makeZip(v1)))).status, 409, 'a finished version never changes');
    assert.match(await (await link('GET', up.upload_url)).text(), /Already uploaded/);
  });

  await step('upload links are private, single-version, and die with the feature', async () => {
    const up = await ok('create_static_upload', { site_id: site });
    const htmlPage = await link('GET', up.upload_url);
    assert.equal(htmlPage.status, 200);
    assert.match(htmlPage.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
    const script = await (await link('GET', `${up.upload_url}?script=1`)).text();
    assert.ok(script.startsWith('#!/usr/bin/env bash') && script.includes(up.upload_url));
    assert.equal((await link('GET', `${up.upload_url.slice(0, -3)}abc`)).status, 401);
    const { createUploadToken } = await import('../lib/v2/upload-token');
    assert.equal((await link('GET', `https://keystoneweb.ca/api/static-upload/${(await createUploadToken(site, owner.id, 600)).token}`)).status, 401, 'an image upload link is not one of these');
    assert.equal((await postJson(up.upload_url, { action: 'start', size: STATIC_LIMITS.zipBytes + 1 })).status, 413);
    assert.equal((await link('POST', up.upload_url, 'x', { 'content-length': '9000000' })).status, 413);
    const start = await (await postJson(up.upload_url, { action: 'start', size: 100 })).json();
    const finish = await postJson(up.upload_url, { action: 'finish', upload_id: start.upload_id });
    assert.match((await finish.json()).error, /Part 1 of 1/);
    db.tables.static_hosting_accounts = db.table('static_hosting_accounts').filter((a) => a.user_id !== owner.id);
    assert.equal((await link('GET', up.upload_url)).status, 403);
    db.table('static_hosting_accounts').push({ user_id: owner.id });
    await ok('delete_static_versions', { site_id: site, version_ids: [up.version_id] });
    assert.equal((await link('GET', up.upload_url)).status, 410);
  });

  await step('preview: an address of its own, noindex, nothing public yet', async () => {
    const { preview_url } = await ok('preview_static_version', { site_id: site });
    assert.match(preview_url, /^https:\/\/ksp-[a-z2-7]{26}\.kswd\.ca\/$/);
    const res = await visit(preview_url);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), page);
    assert.match(res.headers.get('x-robots-tag') || '', /noindex/);
    assert.match(res.headers.get('cache-control') || '', /private/);
    assert.equal(res.headers.get('vercel-cdn-cache-control'), null);
    assert.equal((await visit(`${preview_url}assets/logo.png`)).status, 200);
    assert.equal((await visit(`${SITE}/`)).status, 404);
    await ok('publish_static_version', { site_id: site });
    assert.equal((await visit(preview_url)).status, 404, 'publishing ends the preview');
    assert.equal((await visit(`https://ksp-${'a'.repeat(26)}.kswd.ca/`)).status, 404);
  });

  await step('serving: every file, byte for byte, at its path, whatever it is called', async () => {
    const { files, total } = await ok('list_static_files', { site_id: site });
    assert.equal(total, 8);
    for (const f of files) {
      const res = await visit(`${SITE}/${f.path.split('/').map(encodeURIComponent).join('/')}?v=1`);
      const body = Buffer.from(await res.arrayBuffer());
      assert.equal(res.status, 200, f.path);
      assert.deepEqual(body, original(f.path), f.path);
      assert.equal(sha(body), f.sha256);
      assert.equal(res.headers.get('content-length'), String(f.size));
      assert.equal(res.headers.get('etag'), `"${f.sha256}"`);
      assert.match(res.headers.get('x-robots-tag') || '', /noindex/, 'unlisted');
      assert.equal(res.headers.get('set-cookie'), null);
    }
    const home = await visit(`${SITE}/`);
    assert.equal(await home.text(), page, 'nothing added to the page');
    assert.equal(home.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(home.headers.get('content-security-policy'), "frame-ancestors 'self'");
    assert.equal(home.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
    assert.equal((await visit(`${SITE}/album.jpg.bin`)).headers.get('content-type'), 'application/octet-stream');
    assert.equal(contentTypeFor('a.html', Buffer.from([0x68, 0xe9])), 'text/html', 'no charset is claimed for text that is not UTF-8');
    assert.equal(contentTypeFor('a.constructor', Buffer.from('')), 'application/octet-stream');
  });

  await step('serving: 404s, no listing, no Keystone API, no service workers, ranges, 304s', async () => {
    for (const path of ['/nope', '/photos', '/photos/2024', '/INDEX.html', '/api/v2/engine', '/api/data', '/.well-known/x', '/ks/chat.js', '/admin', '/design', '/%zz', '/logo.png', '/assets/x.js']) {
      const res = await visit(`${SITE}${path}`);
      assert.equal(res.status, 404, path);
      assert.equal(await res.text(), 'Not found', path);
    }
    assert.equal((await visit(`${SITE}/`, { method: 'POST' })).status, 405);
    assert.equal((await visit(`${SITE}/js/app.js`, { headers: { 'service-worker': 'script' } })).status, 403);
    const head = await visit(`${SITE}/assets/logo.png`, { method: 'HEAD' });
    assert.equal(head.headers.get('content-length'), '500');
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    const bin = original('album.jpg.bin');
    const range = async (value: string, extra = {}) => visit(`${SITE}/album.jpg.bin`, { headers: { range: value, ...extra } });
    const part = await range('bytes=10-19');
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 10-19/4096');
    assert.equal(part.headers.get('vercel-cdn-cache-control'), null);
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), bin.subarray(10, 20));
    assert.deepEqual(Buffer.from(await (await range('bytes=-6')).arrayBuffer()), bin.subarray(-6));
    assert.equal((await range('bytes=5000-')).status, 416);
    assert.equal((await range('bytes=0-1', { 'if-range': '"other"' })).status, 200);
    const etag = (await visit(`${SITE}/`)).headers.get('etag')!;
    const same = await visit(`${SITE}/`, { headers: { 'if-none-match': `W/${etag}` } });
    assert.equal(same.status, 304);
    assert.equal(same.rewrite, null);
  });

  await step('the internal file route is no way around the middleware', async () => {
    const { rewrite } = await visit(`${SITE}/`);
    const path = new URL(rewrite!).pathname;
    const context = { params: Promise.resolve({ version: path.split('/')[2], file: path.split('/')[3] }) };
    const direct = (host: string, ctx = context) => fileRoute.GET(new NextRequest(`https://${host}${path}`, { headers: { host } }), ctx);
    for (const host of ['keystoneweb.ca', 'ops.keystoneweb.ca', 'bakery.kswd.ca', 'example.com']) assert.equal((await direct(host)).status, 404, host);
    assert.equal((await visit(`https://keystoneweb.ca${path}`)).status, 404);
    assert.equal((await visit(`${SITE}${path}`)).status, 404);
  });

  await step('publishing swaps everything at once; old files are gone; rolling back brings them back', async () => {
    const v2: ZipFile[] = [{ name: 'index.html', data: 'two' }, { name: 'new.js', data: 'new' }, { name: 'photos/big.bin', data: randomBytes(STATIC_LIMITS.partBytes + 5000) }];
    const up = await upload(site, makeZip(v2));
    assert.equal(up.status, 200, JSON.stringify(up.body));
    second = up.up.version_id;
    assert.equal(await (await visit(`${SITE}/`)).text(), page, 'a draft changes nothing');
    const oldEtag = (await visit(`${SITE}/`)).headers.get('etag')!;
    const oldRewrite = (await visit(`${SITE}/`)).rewrite;
    await ok('publish_static_version', { site_id: site });
    const now = await visit(`${SITE}/`, { headers: { 'if-none-match': oldEtag } });
    assert.equal(await now.text(), 'two', 'a browser with the old page gets the new one');
    assert.notEqual(now.rewrite, oldRewrite, 'a CDN copy of the old page is never asked for');
    for (const gone of ['/js/app.js', '/assets/logo.png', '/album.jpg.bin']) assert.equal((await visit(`${SITE}${gone}`)).status, 404, gone);
    assert.equal(await (await visit(`${SITE}/new.js`)).text(), 'new');
    assert.equal(sha(Buffer.from(await (await visit(`${SITE}/photos/big.bin`)).arrayBuffer())), sha(v2[2].data!));
    assert.equal((await visit(`${SITE}/photos/big.bin`)).headers.get('vercel-cdn-cache-control'), null, 'over what the CDN keeps');

    const old = new URL(oldRewrite!).pathname.split('/');
    const late = await fileRoute.GET(new NextRequest(`${SITE}/x`, { headers: { host: 'testapp.kswd.ca' } }), { params: Promise.resolve({ version: old[2], file: old[3] }) });
    assert.equal(late.status, 307, 'caught between two versions: ask again');
    assert.equal(late.headers.get('cache-control'), 'no-store');

    await ok('publish_static_version', { site_id: site, version_id: first });
    assert.equal(await (await visit(`${SITE}/`)).text(), page);
    assert.equal((await visit(`${SITE}/new.js`)).status, 404);
    assert.deepEqual((await ok('get_static_site', { site_id: site })).versions.map((v: { number: number; status: string }) => [v.number, v.status]), [[3, 'earlier version'], [1, 'live']]);
  });

  await step('deleting is for good and never touches the live version', async () => {
    assert.match((await tool('delete_static_versions', { site_id: site, version_ids: [first] })).data.error, /is live/);
    assert.match((await tool('delete_static_versions', { site_id: site, version_ids: [second] }, rival)).data.error, /not found/i);
    const stored = () => Object.keys(db.storageObjects).filter((k) => k.includes(second)).length;
    assert.equal(stored(), 3);
    await ok('delete_static_versions', { site_id: site, version_ids: [second] });
    assert.equal(stored(), 0);
    assert.equal(db.table('static_files').some((f) => f.version_id === second), false);
    assert.equal((await tool('publish_static_version', { site_id: site, version_id: second })).isError, true);
    assert.equal(await (await visit(`${SITE}/`)).text(), page);
  });

  await step('settings, traffic limit, unpublish, and the switch that takes an account offline', async () => {
    await ok('configure_static_site', { site_id: site, unlisted: false });
    assert.equal((await visit(`${SITE}/`)).headers.get('x-robots-tag'), null);
    const row = db.table('static_sites').find((s) => s.id === site)!;
    row.usage_bytes = 0;
    await visit(`${SITE}/album.jpg.bin`);
    await visit(`${SITE}/album.jpg.bin`, { headers: { range: 'bytes=0-9' } });
    await visit(`${SITE}/album.jpg.bin`, { method: 'HEAD' });
    assert.equal(row.usage_bytes, 4106);
    row.usage_bytes = monthlyBytes();
    assert.equal((await visit(`${SITE}/`)).status, 503);
    row.usage_month = '2020-01';
    assert.equal((await visit(`${SITE}/`)).status, 200, 'a new month starts at zero');

    await ok('unpublish_static_site', { site_id: site });
    assert.equal((await visit(`${SITE}/`)).status, 404);
    await ok('publish_static_version', { site_id: site });
    const accounts = db.table('static_hosting_accounts');
    db.tables.static_hosting_accounts = accounts.filter((a) => a.user_id !== owner.id);
    assert.equal((await visit(`${SITE}/`)).status, 404, 'feature turned off');
    db.tables.static_hosting_accounts = accounts;
    db.table('users').find((u) => u.id === owner.id)!.is_banned = true;
    assert.equal((await visit(`${SITE}/`)).status, 404, 'banned');
    db.table('users').find((u) => u.id === owner.id)!.is_banned = false;
    assert.equal((await visit(`${SITE}/`)).status, 200);
  });

  await step('normal sites go where they always went', async () => {
    Object.assign(db.table('sites')[0], { is_published: true });
    const rewritten = async (url: string) => { const r = (await visit(url)).rewrite; return r && r !== 'next' ? new URL(r).pathname : r; };
    assert.equal(await rewritten('https://bakery.kswd.ca/about'), '/v2r/pub/aaaaaaaa-0000-4000-8000-000000000001/about');
    for (const path of ['/api/contact', '/logo.png', '/assets/x.js', '/favicon.ico', '/auth/callback', '/ks/runtime.js']) assert.equal(await rewritten(`https://bakery.kswd.ca${path}`), 'next', path);
    Object.assign(db.table('sites')[0], { engine: 'blocks_v1' });
    assert.equal(await rewritten('https://bakery.kswd.ca/about'), '/public/bakery/about');
    assert.equal(await rewritten('https://nobody.kswd.ca/'), '/public/nobody');
    // Before migration 104 the lookups fail, and nothing changes either.
    const service = process.env.NEXT_PUBLIC_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:9';
    assert.equal(await rewritten('https://other.kswd.ca/api/contact'), 'next');
    process.env.NEXT_PUBLIC_SUPABASE_URL = service;
  });

  await fake.close();
  log(`static sites: ${passed} checks passed`);
}

main().catch((e) => { console.error(e); process.exit(1); });
