/**
 * The link for showing somebody a draft: /preview/<name>/<code>, e.g.
 * /preview/mike-the-mechanic/x7k2m9pq. Every place that hands out a preview (MCP,
 * the editors' Share windows, emails) gets it from here, so it is always the same one.
 *
 * One link per site, valid for 30 days from the last time it was asked for. The
 * code decides which site opens; the name is only there to be read.
 */
import { randomInt } from 'crypto';
import { APP_URL } from '@/lib/env/domain';
import { draftUrl } from '@/lib/v2/preview-token';
import { loadSiteRow, siteMetaFromRow, type Db, type SiteRow } from '@/lib/v2/store';
import { ENGINE_V2 } from '@/lib/v2/types';

export const PREVIEW_LINK_DAYS = 30;
const DAY = 24 * 3600 * 1000;

// No vowels or lookalikes (0/o, 1/l/i): codes can't spell a word and survive being read out.
const ALPHABET = 'bcdfghjkmnpqrstvwxyz23456789';
/** 28^8 is about 380 billion codes, so guessing one that exists isn't practical. */
const CODE_LENGTH = 8;

function newCode(): string {
  return Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

/** "Mike's Café & Grill" → "mikes-cafe-grill". */
export function previewName(title: string): string {
  const name = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f'’]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '');
  return name || 'website';
}

const expiry = () => new Date(Date.now() + PREVIEW_LINK_DAYS * DAY).toISOString();

/** The site's code, made or renewed as needed. Null when links can't be stored (e.g. before the migration). */
async function codeFor(db: Db, siteId: string): Promise<string | null> {
  const read = () => db.from('preview_links').select('code, expires_at').eq('site_id', siteId).maybeSingle();
  const { data, error } = await read();
  if (error) {
    console.error('[preview links] could not read:', error.message);
    return null;
  }
  if (data) {
    // Building a site asks for the link after every step. Once a day is enough to renew it.
    if (Date.parse(data.expires_at) < Date.now() + (PREVIEW_LINK_DAYS - 1) * DAY) {
      await renewPreviewLink(db, data.code).catch((e) => console.error('[preview links] could not renew:', e));
    }
    return data.code;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = newCode();
    const { error: failed } = await db.from('preview_links').insert({ code, site_id: siteId, expires_at: expiry() });
    if (!failed) return code;
    if (failed.code !== '23505') {
      console.error('[preview links] could not create:', failed.message);
      return null;
    }
    // Either another request just made this site's link, or the code is taken.
    const { data: theirs } = await read();
    if (theirs) return theirs.code;
  }
  return null;
}

/** The link to send somebody. The caller has checked that the user may share this site. */
export async function previewUrl(db: Db, site: string | SiteRow, path = '/', origin: string = APP_URL): Promise<string> {
  const siteId = typeof site === 'string' ? site : site.id;
  const [row, code] = await Promise.all([typeof site === 'string' ? loadSiteRow(db, siteId) : site, codeFor(db, siteId)]);
  if (row && code) {
    const suffix = path === '/' ? '' : path.startsWith('/') ? path : `/${path}`;
    return `${origin.replace(/\/$/, '')}/preview/${previewName(siteMetaFromRow(row).title)}/${code}${suffix}`;
  }
  if (row && row.engine !== ENGINE_V2) return `${origin.replace(/\/$/, '')}/preview?siteId=${siteId}`;
  return draftUrl(origin, siteId, 'preview', 7 * 24 * 3600, path);
}

export async function findPreviewLink(db: Db, code: string): Promise<{ code: string; siteId: string; expired: boolean } | null> {
  const clean = code.toLowerCase();
  if (clean.length !== CODE_LENGTH || [...clean].some((c) => !ALPHABET.includes(c))) return null;
  const { data } = await db.from('preview_links').select('code, site_id, expires_at').eq('code', clean).maybeSingle();
  return data ? { code: data.code, siteId: data.site_id, expired: Date.parse(data.expires_at) <= Date.now() } : null;
}

export async function renewPreviewLink(db: Db, code: string): Promise<void> {
  const { error } = await db.from('preview_links').update({ expires_at: expiry() }).eq('code', code);
  if (error) throw new Error(error.message);
}
