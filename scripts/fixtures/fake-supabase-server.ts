/**
 * HTTP emulation of the Supabase endpoints the app uses (PostgREST /rest/v1,
 * GoTrue /auth/v1/user + token refresh, Storage upload/public objects), backed
 * by the in-memory FakeSupabase. Lets the real Next.js server, middleware and
 * routes run end-to-end in tests. Test-only.
 */
import http from 'node:http';
import { FakeSupabase } from './fake-supabase';
import { STATIC_RPCS } from './static-rpcs';

type Row = Record<string, unknown>;

export interface FakeSession {
  access_token: string;
  refresh_token: string;
  token_type: 'bearer';
  expires_in: number;
  expires_at: number;
  user: Row;
}

const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);

/** Split `a.eq.1,and(b.is.null,c.eq."x,y")` on its top-level commas. */
function splitGroup(group: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let part = '';
  let escaped = false;
  for (const ch of group) {
    if (ch === '"' && !escaped) quoted = !quoted;
    escaped = quoted && ch === '\\' && !escaped;
    if (!quoted && ch === '(') depth++;
    if (!quoted && ch === ')') depth--;
    if (ch === ',' && !quoted && depth === 0) {
      parts.push(part);
      part = '';
    } else part += ch;
  }
  return part ? [...parts, part] : parts;
}

/** One condition of an `or=(…)` filter: `column.op.value`, or a nested and()/or(). */
function parseCondition(raw: string): (row: Row) => boolean {
  const nested = raw.match(/^(and|or)\(([\s\S]*)\)$/);
  if (nested) {
    const inner = splitGroup(nested[2]).map(parseCondition);
    return (row) => (nested[1] === 'and' ? inner.every((f) => f(row)) : inner.some((f) => f(row)));
  }
  const dot = raw.indexOf('.');
  const column = raw.slice(0, dot);
  const test = parseFilter(raw.slice(dot + 1).replace(/\."([\s\S]*)"$/, (_, text: string) => `.${text.replace(/\\([\s\S])/g, '$1')}`));
  return (row) => test(row[column]);
}

/** jsonb @>, for the arrays of objects the app stores. */
function contains(have: unknown, want: unknown): boolean {
  if (Array.isArray(want)) return Array.isArray(have) && want.every((w) => have.some((h) => contains(h, w)));
  if (want && typeof want === 'object') {
    return Boolean(have) && typeof have === 'object'
      && Object.entries(want).every(([k, v]) => contains((have as Row)[k], v));
  }
  return have === want;
}

function parseFilter(raw: string): (v: unknown) => boolean {
  if (raw.startsWith('not.')) {
    const inner = parseFilter(raw.slice(4));
    return (v) => !inner(v);
  }
  const dot = raw.indexOf('.');
  const op = raw.slice(0, dot);
  const val = raw.slice(dot + 1);
  const s = (v: unknown) => (v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
  switch (op) {
    case 'eq': return (v) => s(v) === val;
    case 'neq': return (v) => s(v) !== val;
    case 'gt': return (v) => (s(v) ?? '') > val;
    case 'gte': return (v) => (s(v) ?? '') >= val;
    case 'lt': return (v) => (s(v) ?? '') < val;
    case 'lte': return (v) => (s(v) ?? '') <= val;
    case 'cs': return (v) => contains(v, JSON.parse(val));
    case 'is': return (v) => (val === 'null' ? v === null || v === undefined : s(v) === val);
    case 'in': {
      const items = splitGroup(val.replace(/^\(|\)$/g, '')).map((x) => x.trim().replace(/^"|"$/g, ''));
      return (v) => items.includes(s(v) as string);
    }
    case 'ilike':
    case 'like': {
      // As in Postgres: % is anything, _ is one character, and a backslash makes either one literal.
      const source = val.replace(/\\([\s\S])|[%*]|_|[.+?^${}()|[\]]/g, (ch, literal?: string) =>
        literal ? literal.replace(/[^\w\s]/, '\\$&') : ch === '_' ? '.' : /[%*]/.test(ch) ? '.*' : `\\${ch}`);
      const re = new RegExp(`^${source}$`, op === 'ilike' ? 'is' : 's');
      return (v) => re.test(s(v) ?? '');
    }
    default: return () => true;
  }
}

/** storage-js uploads files as a form; keep just the file's bytes. */
function fileFromForm(raw: Buffer, contentType: string): Buffer {
  const boundary = contentType.match(/boundary=(.+)$/)?.[1];
  if (!boundary) return raw;
  const at = raw.lastIndexOf('Content-Disposition: form-data; name=""');
  const start = raw.indexOf('\r\n\r\n', at) + 4;
  return raw.subarray(start, raw.indexOf(`\r\n--${boundary}`, start));
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'Content-Range',
};

export async function startFakeSupabase(port: number) {
  const db = new FakeSupabase();
  const sessions = new Map<string, FakeSession>();
  const log: string[] = [];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    const send = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...CORS, ...headers });
      res.end(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body));
    };
    log.push(`${req.method} ${url.pathname}${url.search}`);
    // Browser-side Supabase clients (e.g. the auth context) call this server cross-origin.
    if (req.method === 'OPTIONS') return send(204);

    try {
      // ── Auth ──────────────────────────────────────────────────────────────
      if (url.pathname === '/auth/v1/user') {
        const token = (req.headers.authorization || '').replace(/^Bearer /i, '');
        const session = sessions.get(token);
        return session ? send(200, session.user) : send(401, { code: 401, msg: 'invalid JWT', error_code: 'bad_jwt' });
      }
      if (url.pathname === '/auth/v1/token') {
        const body = raw.length ? JSON.parse(raw.toString()) : {};
        const session = [...sessions.values()].find((s) => s.refresh_token === body.refresh_token);
        return session ? send(200, session) : send(400, { error: 'invalid_grant' });
      }
      const adminUser = url.pathname.match(/^\/auth\/v1\/admin\/users\/([^/]+)$/);
      if (adminUser) {
        const row = db.table('users').find((u) => u.id === adminUser[1]);
        return row ? send(200, { id: row.id, email: row.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} }) : send(404, { msg: 'User not found' });
      }
      if (url.pathname.startsWith('/auth/v1/')) return send(200, {});

      // ── Storage ───────────────────────────────────────────────────────────
      const pub = url.pathname.match(/^\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/);
      if (pub) {
        const buf = db.storageObjects[`${pub[1]}/${decodeURIComponent(pub[2])}`];
        if (!buf) return send(404, { error: 'not found' });
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        return res.end(buf);
      }
      // Private buckets: signed uploads, signed downloads, removal.
      const signUpload = url.pathname.match(/^\/storage\/v1\/object\/upload\/sign\/([^/]+)\/(.+)$/);
      if (signUpload) {
        if (req.method === 'POST') return send(200, { url: `/object/upload/sign/${signUpload[1]}/${signUpload[2]}?token=upload-token` });
        if (url.searchParams.get('token') !== 'upload-token') return send(400, { message: 'bad token' });
        const path = decodeURIComponent(signUpload[2]);
        db.storageObjects[`${signUpload[1]}/${path}`] = fileFromForm(raw, String(req.headers['content-type'] || ''));
        return send(200, { Key: `${signUpload[1]}/${path}` });
      }
      const signed = url.pathname.match(/^\/storage\/v1\/object\/sign\/([^/]+)\/(.+)$/);
      if (signed) {
        const buf = db.storageObjects[`${signed[1]}/${decodeURIComponent(signed[2])}`];
        if (!buf) return send(400, { error: 'not_found', message: 'Object not found' });
        if (req.method === 'POST') return send(200, { signedURL: `/object/sign/${signed[1]}/${signed[2]}?token=read-token` });
        const type = /\.png$/i.test(signed[2]) ? 'image/png' : 'application/octet-stream';
        const name = url.searchParams.get('download');
        res.writeHead(200, { 'Content-Type': type, ...CORS, ...(name ? { 'Content-Disposition': `attachment; filename="${name}"` } : {}) });
        return res.end(buf);
      }
      const bucketOnly = url.pathname.match(/^\/storage\/v1\/object\/([^/]+)$/);
      if (bucketOnly && req.method === 'DELETE') {
        const { prefixes = [] } = JSON.parse(raw.toString() || '{}') as { prefixes?: string[] };
        for (const p of prefixes) delete db.storageObjects[`${bucketOnly[1]}/${p}`];
        return send(200, prefixes.map((name) => ({ name })));
      }
      const up = url.pathname.match(/^\/storage\/v1\/object\/([^/]+)\/(.+)$/);
      if (up && req.method === 'GET' && up[1] !== 'list') {
        const buf = db.storageObjects[`${up[1]}/${decodeURIComponent(up[2])}`];
        if (!buf) return send(400, { error: 'not_found', message: 'Object not found' });
        const range = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range || ''));
        if (range) {
          res.writeHead(206, { 'Content-Type': 'application/octet-stream' });
          return res.end(buf.subarray(Number(range[1]), Number(range[2]) + 1));
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        return res.end(buf);
      }
      if (up && up[1] === 'list' && up[2] === 'static-sites') {
        // One level of a folder, like the real API: files, and folders (id null).
        const { prefix = '', limit = 100 } = JSON.parse(raw.toString() || '{}') as { prefix?: string; limit?: number };
        const root = `${up[2]}/${prefix}/`;
        const names = new Map<string, boolean>();
        for (const key of Object.keys(db.storageObjects)) {
          if (key.startsWith(root)) names.set(key.slice(root.length).split('/')[0], key.slice(root.length).includes('/'));
        }
        return send(200, [...names].slice(0, limit).map(([name, folder]) => ({ name, id: folder ? null : name })));
      }
      if (up && req.method === 'POST') {
        const path = decodeURIComponent(up[2]);
        db.storageObjects[`${up[1]}/${path}`] = raw;
        return send(200, { Key: `${up[1]}/${path}`, Id: path });
      }
      if (url.pathname.startsWith('/storage/v1/object/list/')) return send(200, []);

      // ── PostgREST ─────────────────────────────────────────────────────────
      const m = url.pathname.match(/^\/rest\/v1\/(.+)$/);
      if (!m) return send(404, { message: 'not found' });
      if (m[1].startsWith('rpc/')) {
        const fn = STATIC_RPCS[m[1].slice(4)];
        return fn ? send(200, fn(db, JSON.parse(raw.toString() || '{}')) ?? 'null') : send(200, null);
      }
      const table = m[1];
      const prefer = String(req.headers.prefer || '');
      const wantsObject = String(req.headers.accept || '').includes('vnd.pgrst.object+json');
      const filters: Array<(row: Row) => boolean> = [];
      for (const [k, v] of url.searchParams) {
        if (RESERVED.has(k)) continue;
        if (k === 'or' || k === 'and') filters.push(parseCondition(`${k}${v}`));
        else {
          const test = parseFilter(v);
          filters.push((r) => test(r[k]));
        }
      }
      const match = (r: Row) => filters.every((f) => f(r));

      const respond = (rows: Row[], total: number) => {
        const headers: Record<string, string> = {};
        if (/count=/.test(prefer)) headers['Content-Range'] = rows.length ? `0-${rows.length - 1}/${total}` : `*/${total}`;
        if (wantsObject) {
          if (rows.length !== 1) return send(406, { code: 'PGRST116', details: `The result contains ${rows.length} rows`, hint: null, message: 'JSON object requested, multiple (or no) rows returned' }, headers);
          return send(200, rows[0], headers);
        }
        if (req.method === 'HEAD') return send(200, undefined, headers);
        return send(200, rows, headers);
      };

      if (req.method === 'GET' || req.method === 'HEAD') {
        let rows = db.table(table).filter(match).map((r) => structuredClone(r));
        const total = rows.length;
        const order = url.searchParams.get('order');
        if (order) {
          const [col, dir] = order.split('.');
          rows.sort((a, b) => (String(a[col] ?? '') < String(b[col] ?? '') ? -1 : String(a[col] ?? '') > String(b[col] ?? '') ? 1 : 0) * (dir === 'desc' ? -1 : 1));
        }
        rows = rows.slice(Number(url.searchParams.get('offset') || 0));
        const limit = url.searchParams.get('limit');
        if (limit) rows = rows.slice(0, Number(limit));
        return respond(rows, total);
      }

      if (req.method === 'POST') {
        const body = raw.length ? JSON.parse(raw.toString()) : [];
        const rows: Row[] = Array.isArray(body) ? body : [body];
        const onConflict = url.searchParams.get('on_conflict');
        const isUpsert = /resolution=(merge|ignore)-duplicates/.test(prefer);
        const q = db.from(table);
        const builder = isUpsert
          ? q.upsert(rows, { onConflict: onConflict || undefined, ignoreDuplicates: /ignore-duplicates/.test(prefer) })
          : q.insert(rows);
        const result = await builder.select();
        if (result.error) return send(409, result.error);
        if (!/return=representation/.test(prefer)) return send(201);
        return respond((result.data as Row[]) || [], ((result.data as Row[]) || []).length);
      }

      if (req.method === 'PATCH') {
        const patch = JSON.parse(raw.toString() || '{}');
        const rows = db.table(table).filter(match);
        for (const r of rows) Object.assign(r, patch);
        if (!/return=representation/.test(prefer)) return send(204);
        return respond(rows.map((r) => structuredClone(r)), rows.length);
      }

      if (req.method === 'DELETE') {
        db.tables[table] = db.table(table).filter((r) => !match(r));
        return send(204);
      }
      return send(405, { message: 'method not allowed' });
    } catch (e) {
      return send(500, { message: (e as Error).message });
    }
  });

  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

  function addSession(user: { id: string; email: string }): { session: FakeSession; cookieName: string; cookieValue: string } {
    const session: FakeSession = {
      access_token: `at-${user.id}`,
      refresh_token: `rt-${user.id}`,
      token_type: 'bearer',
      expires_in: 3600 * 24,
      expires_at: Math.floor(Date.now() / 1000) + 3600 * 24,
      user: { id: user.id, aud: 'authenticated', role: 'authenticated', email: user.email, app_metadata: { provider: 'email' }, user_metadata: {}, created_at: new Date().toISOString() },
    };
    sessions.set(session.access_token, session);
    return {
      session,
      cookieName: 'sb-127-auth-token',
      cookieValue: `base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}`,
    };
  }

  return { db, server, log, addSession, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
