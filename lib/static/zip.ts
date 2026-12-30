/**
 * Reads an uploaded zip without trusting it. Nothing is written to disk and
 * nothing in it runs here: entries are checked, inflated in memory within hard
 * limits, and handed on one at a time.
 */
import { crc32 } from 'node:zlib';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import { STATIC_LIMITS } from './config';

/** The zip was refused. The message names the file and the reason, for the person uploading. */
export class ZipError extends Error {}

export interface ZipEntry {
  path: string;
  size: number;
  read: () => Promise<Buffer>;
}

const mb = (bytes: number) => `${Math.ceil((bytes / 1024 / 1024) * 10) / 10} MB`;
const quote = (name: string) => `"${name.replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 200)}"`;

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;
const S_IFREG = 0o100000;

/** Files macOS adds to zips by itself; they were never part of the folder. */
const isMacJunk = (path: string) => path.startsWith('__MACOSX/') || path.split('/').pop() === '.DS_Store';

export async function openSiteZip(data: Buffer): Promise<{ entries: ZipEntry[]; notes: string[]; totalBytes: number; close: () => void }> {
  let zip: ZipFile;
  try {
    zip = await new Promise<ZipFile>((resolve, reject) =>
      yauzl.fromBuffer(data, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (err, file) => (err ? reject(err) : resolve(file))));
  } catch {
    throw new ZipError("This isn't a zip file, or it is damaged or incomplete.");
  }
  // Checked before reading the list, so a tiny zip can't claim millions of entries.
  if (zip.entryCount > STATIC_LIMITS.files * 5) throw new ZipError(`The zip has ${zip.entryCount} entries. A site can have up to ${STATIC_LIMITS.files} files.`);

  const raw = await new Promise<Entry[]>((resolve, reject) => {
    const list: Entry[] = [];
    zip.on('entry', (entry) => { list.push(entry); zip.readEntry(); });
    zip.on('end', () => resolve(list));
    zip.on('error', (err: Error) => reject(new ZipError(describeZipError(err))));
    zip.readEntry();
  });

  const files: Array<{ path: string; entry: Entry }> = [];
  const notes: string[] = [];
  let total = 0;
  let junk = 0;
  for (const entry of raw) {
    const path = entry.fileName.replace(/^(\.\/)+/, '');
    const type = (entry.externalFileAttributes >>> 16) & S_IFMT;
    if (type === S_IFLNK) throw new ZipError(`${quote(entry.fileName)} is a link. Links aren't allowed: put the real file in the zip.`);
    if (path === '' || path.endsWith('/')) { checkPath(path.replace(/\/$/, ''), entry.fileName, true); continue; }
    checkPath(path, entry.fileName);
    if (type && type !== S_IFREG) throw new ZipError(`${quote(entry.fileName)} is not a normal file.`);
    if (isMacJunk(path)) { junk++; continue; }
    if (entry.isEncrypted()) throw new ZipError(`${quote(path)} is password-protected by the zip. Make the zip without a password (files you encrypted yourself are fine).`);
    if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) throw new ZipError(`${quote(path)} uses a compression type that isn't supported. Make a normal zip (Deflate).`);
    if (entry.uncompressedSize > STATIC_LIMITS.fileBytes) throw new ZipError(`${quote(path)} is ${mb(entry.uncompressedSize)}. The limit is ${mb(STATIC_LIMITS.fileBytes)} per file.`);
    total += entry.uncompressedSize;
    if (total > STATIC_LIMITS.siteBytes) throw new ZipError(`The files add up to more than ${mb(STATIC_LIMITS.siteBytes)}, the limit for a site (reached at ${quote(path)}).`);
    files.push({ path, entry });
    if (files.length > STATIC_LIMITS.files) throw new ZipError(`There are more than ${STATIC_LIMITS.files} files, the limit for a site (reached at ${quote(path)}).`);
  }
  if (!files.length) throw new ZipError('The zip has no files in it.');

  // One folder around everything: use what's inside it.
  const top = files[0].path.includes('/') ? files[0].path.slice(0, files[0].path.indexOf('/') + 1) : '';
  if (top && files.every((f) => f.path.startsWith(top))) {
    for (const f of files) f.path = f.path.slice(top.length);
    notes.push(`Everything was inside the folder ${quote(top.slice(0, -1))}, so the site starts from there.`);
  }

  const seen = new Set<string>();
  for (const { path } of files) {
    if (seen.has(path)) throw new ZipError(`${quote(path)} is in the zip twice.`);
    seen.add(path);
    if (/^(_next|_vercel)\//.test(path)) throw new ZipError(`${quote(path)} can't be hosted: addresses under /${path.split('/')[0]}/ are used by the server itself. Rename that folder in your build settings.`);
  }
  if (!seen.has('index.html')) {
    const elsewhere = files.find((f) => /(^|\/)index\.html?$/i.test(f.path));
    throw new ZipError(`There is no index.html at the top of the zip${elsewhere ? ` (found ${quote(elsewhere.path)})` : ''}. Zip the folder that contains index.html.`);
  }
  if (junk) notes.push(`Left out ${junk} file${junk === 1 ? '' : 's'} macOS adds to zips (.DS_Store, __MACOSX).`);
  const secrets = files.filter((f) => /(^|\/)(\.git\/|\.env($|\.)|\.ssh\/|\.npmrc$|\.aws\/)/.test(f.path));
  if (secrets.length) notes.push(`Check this before publishing: ${quote(secrets[0].path)}${secrets.length > 1 ? ` and ${secrets.length - 1} more like it` : ''} would be public and may hold passwords or keys.`);

  return {
    entries: files.map(({ path, entry }) => ({ path, size: entry.uncompressedSize, read: () => readEntry(zip, entry, path) })),
    notes,
    totalBytes: total,
    close: () => zip.close(),
  };
}

function checkPath(path: string, original: string, folder = false) {
  if (folder && path === '') return;
  const segments = path.split('/');
  if (segments.includes('..')) throw new ZipError(`${quote(original)} points outside the folder.`);
  if (path.startsWith('/') || /^[a-z]:/i.test(path)) throw new ZipError(`${quote(original)} is an absolute path. Paths must be inside the folder.`);
  if (segments.some((s) => s === '' || s === '.')) throw new ZipError(`${quote(original)} is not a valid path.`);
  if (/[\u0000-\u001f\u007f\ufffd]/.test(path)) throw new ZipError(`${quote(original)} has characters in its name that can't be used.`);
  if (Buffer.byteLength(path) > STATIC_LIMITS.pathBytes) throw new ZipError(`${quote(original)} has a path that is too long.`);
}

/** yauzl refuses some names itself, before we see them. */
function describeZipError(err: Error): string {
  const bad = /^(invalid relative path|absolute path|invalid characters in fileName): ([\s\S]*)$/.exec(err.message);
  if (bad) return bad[1] === 'absolute path' ? `${quote(bad[2])} is an absolute path. Paths must be inside the folder.` : `${quote(bad[2])} points outside the folder.`;
  return 'The zip is damaged or incomplete. Make it again and retry.';
}

async function readEntry(zip: ZipFile, entry: Entry, path: string): Promise<Buffer> {
  try {
    const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) =>
      zip.openReadStream(entry, (err, s) => (err ? reject(err) : resolve(s))));
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      size += (chunk as Buffer).length;
      // The declared size was checked against the limits; the real bytes may not exceed it.
      if (size > entry.uncompressedSize) throw new Error('larger than declared');
      chunks.push(chunk as Buffer);
    }
    const data = Buffer.concat(chunks);
    if (data.length !== entry.uncompressedSize || crc32(data) !== entry.crc32) throw new Error('checksum');
    return data;
  } catch {
    throw new ZipError(`${quote(path)} is damaged in the zip (its contents don't match its size or checksum). Make the zip again and retry.`);
  }
}
