/**
 * Static sites: accounts, sites, versions and uploads. All functions take a
 * service-role client; callers have identified the user first.
 */
import { createHash, randomBytes, randomUUID } from 'crypto';
import { APP_URL, PUBLISHED_ROOT } from '@/lib/env/domain';
import { OpError } from '@/lib/v2/ops';
import type { Db } from '@/lib/v2/store';
import { monthlyBytes, normalizeAddress, previewUrl, publicUrl, STATIC_BUCKET, STATIC_LIMITS } from './config';
import { contentTypeFor } from './mime';
import { createStaticUploadToken, STATIC_UPLOAD_HOURS } from './upload-token';
import { openSiteZip, ZipError } from './zip';

export interface StaticSite {
  id: string;
  user_id: string | null;
  name: string;
  address: string;
  is_published: boolean;
  live_version_id: string | null;
  unlisted: boolean;
  usage_month: string | null;
  usage_bytes: number;
  created_at: string;
}

interface UploadState { id: string; parts: number; size: number }

export interface StaticVersion {
  id: string;
  site_id: string;
  number: number;
  status: 'uploading' | 'processing' | 'ready' | 'failed' | 'deleted';
  label: string | null;
  error: string | null;
  notes: string[];
  upload: UploadState | null;
  processing_started_at: string | null;
  file_count: number | null;
  total_bytes: number | null;
  preview_key: string | null;
  preview_expires_at: string | null;
  created_by: string | null;
  created_at: string;
  published_at: string | null;
}

const PREVIEW_DAYS = 7;
/** Longer than a server call can run: after this, an unfinished one died. */
const PROCESSING_TIMEOUT = 6 * 60_000;
const ABANDONED_AFTER = 24 * 3600_000;

function check(error: { message: string } | null, what: string) {
  if (error) throw new OpError(`${what}: ${error.message}`, 500);
}

// ── Accounts ────────────────────────────────────────────────────────────────

/** Off unless someone turned it on for this account (or if migration 104 isn't applied). */
export async function staticHostingEnabled(db: Db, userId: string): Promise<boolean> {
  const { data, error } = await db.from('static_hosting_accounts').select('user_id').eq('user_id', userId).maybeSingle();
  return !error && !!data;
}

/** Is this address held by a static site? For normal sites picking theirs. */
export async function isStaticSiteAddress(db: Db, address: string): Promise<boolean> {
  const { data, error } = await db.from('static_sites').select('id').eq('address', address.toLowerCase()).maybeSingle();
  return !error && !!data;
}

// ── Sites ───────────────────────────────────────────────────────────────────

export async function createStaticSite(db: Db, userId: string, input: { name: string; address: string; unlisted?: boolean }): Promise<StaticSite> {
  const name = input.name.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!name) throw new OpError('name is required');
  const address = normalizeAddress(input.address);
  if (!address) throw new OpError(`"${input.address}" can't be used as an address. Use 3 to 40 letters, digits and hyphens, e.g. "my-app" for my-app.${PUBLISHED_ROOT}. Some names are reserved.`);
  const { data: taken } = await db.from('sites').select('id').eq('published_domain', address).limit(1);
  if (taken?.length || (await isStaticSiteAddress(db, address))) throw new OpError(`${address}.${PUBLISHED_ROOT} is taken. Choose another address.`, 409);
  const { data, error } = await db.from('static_sites').insert({ user_id: userId, name, address, unlisted: !!input.unlisted }).select('*').single();
  if (error?.code === '23505') throw new OpError(`${address}.${PUBLISHED_ROOT} is taken. Choose another address.`, 409);
  check(error, 'Could not create the site');
  return data as StaticSite;
}

export async function loadStaticSite(db: Db, userId: string, siteId: string): Promise<StaticSite> {
  if (!/^[0-9a-f-]{36}$/i.test(siteId)) throw new OpError('site_id is required (from create_static_site or get_static_site)');
  const { data } = await db.from('static_sites').select('*').eq('id', siteId).eq('user_id', userId).maybeSingle();
  if (!data) throw new OpError('Static site not found', 404);
  return data as StaticSite;
}

export async function listStaticSites(db: Db, userId: string): Promise<StaticSite[]> {
  const { data, error } = await db.from('static_sites').select('*').eq('user_id', userId).order('created_at', { ascending: false });
  check(error, 'Could not list static sites');
  return (data || []) as StaticSite[];
}

export async function updateStaticSite(db: Db, siteId: string, patch: Partial<Pick<StaticSite, 'name' | 'unlisted' | 'is_published' | 'live_version_id'>>) {
  const { error } = await db.from('static_sites').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', siteId);
  check(error, 'Could not save the site');
}

export function describeSite(site: StaticSite) {
  const used = site.usage_month === new Date().toISOString().slice(0, 7) ? Number(site.usage_bytes) : 0;
  return {
    site_id: site.id,
    name: site.name,
    url: publicUrl(site.address),
    published: site.is_published,
    unlisted: site.unlisted,
    traffic_this_month: { used_mb: Math.round(used / 1024 / 1024), limit_mb: Math.round(monthlyBytes() / 1024 / 1024) },
  };
}

// ── Versions ────────────────────────────────────────────────────────────────

export async function listVersions(db: Db, siteId: string): Promise<StaticVersion[]> {
  const { data, error } = await db.from('static_versions').select('*').eq('site_id', siteId).neq('status', 'deleted').order('number', { ascending: false });
  check(error, 'Could not list versions');
  return (data || []) as StaticVersion[];
}

export async function loadVersion(db: Db, siteId: string, versionId: string): Promise<StaticVersion> {
  const { data } = await db.from('static_versions').select('*').eq('site_id', siteId).eq('id', versionId).maybeSingle();
  if (!data) throw new OpError('Version not found', 404);
  return data as StaticVersion;
}

const timedOut = (v: StaticVersion) => v.status === 'processing' && Date.now() - new Date(v.processing_started_at || 0).getTime() > PROCESSING_TIMEOUT;

export function describeVersion(site: StaticSite, v: StaticVersion) {
  const status = timedOut(v) ? 'failed' : v.status;
  return {
    version_id: v.id,
    number: v.number,
    status: status === 'ready' ? (site.live_version_id === v.id && site.is_published ? 'live' : v.published_at ? 'earlier version' : 'draft') : status,
    ...(v.label ? { label: v.label } : {}),
    ...(status === 'failed' ? { error: v.error || 'Unpacking the zip took too long or was interrupted. Upload it again with the same link.' } : {}),
    ...(v.file_count !== null ? { files: v.file_count, bytes: Number(v.total_bytes) } : {}),
    ...(v.notes?.length ? { notes: v.notes } : {}),
    created_at: v.created_at,
    published_at: v.published_at,
  };
}

/** A new draft version and the link to upload its zip with. */
export async function createUpload(db: Db, site: StaticSite, userId: string, input: { label?: string; hours?: number; by: string }) {
  const versions = await listVersions(db, site.id);
  if (versions.filter((v) => v.status === 'ready').length >= STATIC_LIMITS.versions) {
    throw new OpError(`This site keeps ${STATIC_LIMITS.versions} versions already. Delete ones you don't need with delete_static_versions first.`, 409);
  }
  for (const v of versions) {
    if (v.status !== 'ready' && Date.now() - new Date(v.created_at).getTime() > ABANDONED_AFTER) await deleteVersion(db, site, v).catch(() => {});
  }
  const { data: last } = await db.from('static_versions').select('number').eq('site_id', site.id).order('number', { ascending: false }).limit(1).maybeSingle();
  const { data, error } = await db.from('static_versions').insert({
    site_id: site.id,
    number: (Number(last?.number) || 0) + 1,
    status: 'uploading',
    label: input.label?.trim().slice(0, 120) || null,
    created_by: input.by.slice(0, 200),
  }).select('*').single();
  check(error, 'Could not start a new version');
  const version = data as StaticVersion;
  const hours = Number.isFinite(input.hours) && input.hours! > 0 ? Math.min(input.hours!, STATIC_UPLOAD_HOURS.max) : STATIC_UPLOAD_HOURS.default;
  const { token, expiresAt } = await createStaticUploadToken({ siteId: site.id, versionId: version.id, userId }, hours);
  return { version, url: `${APP_URL.replace(/\/$/, '')}/api/static-upload/${token}`, expiresAt };
}

const partKey = (v: StaticVersion, uploadId: string, n: number) => `${v.site_id}/${v.id}/upload-${uploadId}/${n}`;

/** Delete what storage holds for a version, by looking there: this also finds what an interrupted run left behind. */
async function removeStored(db: Db, v: StaticVersion, keep?: string) {
  const bucket = db.storage.from(STATIC_BUCKET);
  const root = `${v.site_id}/${v.id}`;
  const fail = (message: string) => new OpError(`Some files could not be deleted from storage: ${message}. Delete the version again to finish.`, 502);
  const { data: folders, error } = await bucket.list(root, { limit: 1000 });
  if (error) throw fail(error.message);
  for (const { name } of folders || []) {
    if (name === keep) continue;
    for (let round = 0; round < 20; round++) {
      const { data: files, error: listError } = await bucket.list(`${root}/${name}`, { limit: 1000 });
      if (listError) throw fail(listError.message);
      if (!files?.length) break;
      const { error: removeError } = await bucket.remove(files.map((f) => `${root}/${name}/${f.name}`));
      if (removeError) throw fail(removeError.message);
    }
  }
}

/** Step 1 of an upload: links to send the zip's parts to, straight into private storage. */
export async function startUpload(db: Db, version: StaticVersion, size: number): Promise<{ id: string; partBytes: number; urls: string[] }> {
  if (!Number.isInteger(size) || size <= 0) throw new OpError('size must be the zip\'s size in bytes');
  if (size > STATIC_LIMITS.zipBytes) throw new OpError(`The zip is ${Math.round(size / 1024 / 1024)} MB. The limit is ${STATIC_LIMITS.siteBytes / 1024 / 1024} MB per site.`, 413);
  const upload: UploadState = { id: randomUUID().slice(0, 8), parts: Math.ceil(size / STATIC_LIMITS.partBytes), size };
  const { data } = await db.from('static_versions').update({ upload, status: 'uploading', error: null })
    .eq('id', version.id).in('status', openStatuses(version)).select('id');
  if (!data?.length) throw new OpError('This version is being unpacked already. Wait for it to finish.', 409);
  await removeStored(db, version).catch(() => {}); // an earlier try on this link
  const urls = await Promise.all(Array.from({ length: upload.parts }, async (_, n) => {
    const { data: signed, error } = await db.storage.from(STATIC_BUCKET).createSignedUploadUrl(partKey(version, upload.id, n), { upsert: true });
    if (error || !signed) throw new OpError(`Could not prepare the upload: ${error?.message || 'unknown error'}`, 502);
    return signed.signedUrl;
  }));
  return { id: upload.id, partBytes: STATIC_LIMITS.partBytes, urls };
}

/** Statuses a new try may start from. A version that is ready never changes again. */
const openStatuses = (v: StaticVersion) => (timedOut(v) ? ['uploading', 'failed', 'processing'] : ['uploading', 'failed']);

/** Step 2: put the parts back together and unpack. */
export async function finishUpload(db: Db, version: StaticVersion, uploadId: string): Promise<StaticVersion> {
  const upload = version.upload;
  if (!upload || upload.id !== uploadId) throw new OpError('This upload was replaced by a newer one. Start again.', 409);
  return processZip(db, version, async () => {
    const parts: Buffer[] = [];
    for (let n = 0; n < upload.parts; n++) {
      const { data, error } = await db.storage.from(STATIC_BUCKET).download(partKey(version, upload.id, n));
      if (error || !data) throw new ZipError(`Part ${n + 1} of ${upload.parts} of the zip didn't arrive. Upload it again.`);
      parts.push(Buffer.from(await data.arrayBuffer()));
      if (parts.reduce((sum, p) => sum + p.length, 0) > upload.size) break;
    }
    const zip = Buffer.concat(parts);
    if (zip.length !== upload.size) throw new ZipError('The zip arrived incomplete. Upload it again.');
    return zip;
  });
}

/** Check the zip, store every file, and make the version a draft. Refusals are kept on the version, with the reason. */
export async function processZip(db: Db, version: StaticVersion, getZip: () => Promise<Buffer>): Promise<StaticVersion> {
  // Only one call may unpack a version.
  const { data: claimed } = await db.from('static_versions')
    .update({ status: 'processing', processing_started_at: new Date().toISOString(), error: null })
    .eq('id', version.id).in('status', openStatuses(version)).select('id');
  if (!claimed?.length) throw new OpError('This version is being unpacked already, or is finished.', 409);

  const run = randomUUID().slice(0, 8);
  try {
    const zip = await openSiteZip(await getZip());
    const rows: Array<Record<string, unknown>> = [];
    try {
      const queue = zip.entries.map((entry, index) => ({ entry, index }));
      const worker = async () => {
        for (let job = queue.shift(); job; job = queue.shift()) {
          const { entry, index } = job;
          const data = await entry.read();
          const key = data.length ? `${version.site_id}/${version.id}/${run}/${index}` : null;
          if (key) await store(db, key, data);
          rows.push({
            version_id: version.id,
            path: entry.path,
            sha256: createHash('sha256').update(data).digest('hex'),
            size: data.length,
            content_type: contentTypeFor(entry.path, data),
            object_key: key,
          });
        }
      };
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => worker().catch((e) => { queue.length = 0; throw e; })));
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) throw (failed as PromiseRejectedResult).reason;
    } finally {
      zip.close();
    }

    await db.from('static_files').delete().eq('version_id', version.id);
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await db.from('static_files').insert(rows.slice(i, i + 500));
      check(error, 'Could not save the list of files');
    }
    const ready = { status: 'ready' as const, notes: zip.notes, file_count: rows.length, total_bytes: zip.totalBytes, upload: null, error: null };
    const { data: done } = await db.from('static_versions').update(ready).eq('id', version.id).eq('status', 'processing').select('id');
    if (!done?.length) throw new OpError('This version was deleted while it was being unpacked.', 409);
    await removeStored(db, version, run).catch(() => {});
    return { ...version, ...ready };
  } catch (e) {
    const known = e instanceof ZipError || e instanceof OpError;
    if (!known) console.error('[static] unpacking failed', e);
    const message = known ? (e as Error).message : 'Something went wrong while unpacking. Upload the zip again.';
    await db.from('static_versions').update({ status: 'failed', error: message, upload: null }).eq('id', version.id).eq('status', 'processing');
    await db.from('static_files').delete().eq('version_id', version.id);
    await removeStored(db, version).catch(() => {});
    throw e instanceof OpError ? e : new OpError(message, e instanceof ZipError ? 422 : 500);
  }
}

async function store(db: Db, key: string, data: Buffer) {
  for (let attempt = 1; ; attempt++) {
    // Stored as plain bytes whatever they are, so nothing on the way treats them as an image or a page.
    const { error } = await db.storage.from(STATIC_BUCKET).upload(key, data, { contentType: 'application/octet-stream', upsert: true });
    if (!error) return;
    if (attempt === 3) throw new OpError(`Storage did not accept a file: ${error.message}`, 502);
    await new Promise((r) => setTimeout(r, attempt * 500));
  }
}

export async function listFiles(db: Db, versionId: string, opts: { prefix?: string; offset: number; limit: number }) {
  // PostgREST returns at most 1,000 rows at a time.
  const files: Array<{ path: string; size: number; sha256: string; content_type: string }> = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('static_files').select('path, size, sha256, content_type').eq('version_id', versionId).order('path').range(from, from + 999);
    check(error, 'Could not list the files');
    files.push(...((data || []) as typeof files));
    if ((data || []).length < 1000) break;
  }
  const matching = opts.prefix ? files.filter((f) => f.path.startsWith(opts.prefix!)) : files;
  return { total: matching.length, files: matching.slice(opts.offset, opts.offset + opts.limit).map((f) => ({ ...f, size: Number(f.size) })) };
}

/** A private link to a version that isn't live. Asking again keeps the same link working for another week. */
export async function previewVersion(db: Db, version: StaticVersion): Promise<{ url: string; expiresAt: string }> {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  const key = version.preview_key || Array.from(randomBytes(26), (b) => alphabet[b % 32]).join('');
  const expiresAt = new Date(Date.now() + PREVIEW_DAYS * 24 * 3600_000).toISOString();
  const { error } = await db.from('static_versions').update({ preview_key: key, preview_expires_at: expiresAt }).eq('id', version.id);
  check(error, 'Could not create a preview link');
  return { url: previewUrl(key), expiresAt };
}

/** Put a version live. The site row is the only thing visitors' requests look at, so everyone switches at once. */
export async function publishVersion(db: Db, site: StaticSite, version: StaticVersion) {
  if (version.status !== 'ready') throw new OpError(`Version ${version.number} can't be published: its upload is ${timedOut(version) ? 'failed' : version.status}.`, 409);
  await updateStaticSite(db, site.id, { live_version_id: version.id, is_published: true });
  await db.from('static_versions').update({ published_at: new Date().toISOString(), preview_key: null, preview_expires_at: null }).eq('id', version.id);
}

/** Delete for good. The version stops being served before its files go. */
export async function deleteVersion(db: Db, site: StaticSite, version: StaticVersion) {
  if (site.is_published && site.live_version_id === version.id) throw new OpError(`Version ${version.number} is live. Publish another version or unpublish the site first.`, 409);
  if (version.status === 'processing' && !timedOut(version)) throw new OpError(`Version ${version.number} is being unpacked. Try again in a minute.`, 409);
  const { error } = await db.from('static_versions').update({ status: 'deleted', preview_key: null, preview_expires_at: null }).eq('id', version.id);
  check(error, 'Could not delete the version');
  if (site.live_version_id === version.id) await updateStaticSite(db, site.id, { live_version_id: null });
  await removeStored(db, version);
  await db.from('static_files').delete().eq('version_id', version.id);
}
