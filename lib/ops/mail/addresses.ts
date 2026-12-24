/**
 * Address and subject rules for ops mail. No server imports: the composer in
 * the browser and the send route use the same functions.
 */
import type { ComposeMode, MailAddress } from './types';

export const WORK_DOMAIN = 'keystoneweb.ca';

/** Shared addresses. Mail to these goes to the team inbox, so nobody can claim one as their own. */
export const SHARED_LOCAL_PARTS: readonly string[] = [
  'support', 'ops', 'hello', 'contact', 'sales', 'info', 'admin', 'billing', 'team', 'help',
  'noreply', 'no-reply', 'postmaster', 'abuse', 'hostmaster', 'webmaster', 'security', 'privacy', 'legal',
];

/** Resend's limit across To, Cc and Bcc together. */
export const MAX_RECIPIENTS = 50;

const EMAIL_RE = /^[^\s@<>(),;:"\\[\]]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

export function isEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value);
}

export function isWorkDomain(email: string): boolean {
  return email.toLowerCase().trim().endsWith(`@${WORK_DOMAIN}`);
}

export function isSharedAddress(email: string): boolean {
  const lower = email.toLowerCase().trim();
  return isWorkDomain(lower) && SHARED_LOCAL_PARTS.includes(lower.split('@')[0]);
}

/** Check an address someone wants as their own. Returns the clean address or a reason it can't be used. */
export function checkWorkEmail(raw: string): { email: string } | { error: string } {
  const typed = raw.toLowerCase().trim();
  const email = typed.includes('@') ? typed : `${typed}@${WORK_DOMAIN}`;
  if (!isWorkDomain(email)) return { error: `Your work email has to end in @${WORK_DOMAIN}.` };
  const local = email.slice(0, -1 - WORK_DOMAIN.length);
  if (!/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(local) || local.includes('..')) {
    return { error: 'Use letters, numbers, dots, dashes or underscores.' };
  }
  if (SHARED_LOCAL_PARTS.includes(local)) {
    return { error: `${email} is a shared address. Its mail goes to the team inbox.` };
  }
  return { email };
}

function cleanName(raw: string): string | null {
  const name = raw
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .replace(/^"([\s\S]*)"$/, '$1')
    .replace(/\\(.)/g, '$1')
    .trim();
  return name || null;
}

/** Split on commas, semicolons and new lines, but not inside quotes or angle brackets. */
function splitList(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  let angled = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted && ch === '\\' && i + 1 < input.length) {
      current += ch + input[++i];
      continue;
    }
    if (ch === '"' && !angled) quoted = !quoted;
    else if (ch === '<' && !quoted) angled = true;
    else if (ch === '>' && !quoted) angled = false;
    if (!quoted && !angled && (ch === ',' || ch === ';' || ch === '\n' || ch === '\r')) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

export function parseAddress(raw: string): MailAddress | null {
  const value = raw.trim();
  const angled = value.match(/^([\s\S]*?)<\s*([^<>]+?)\s*>\s*$/);
  const email = (angled ? angled[2] : value).replace(/^mailto:/i, '').toLowerCase();
  if (!isEmail(email)) return null;
  return { email, name: angled ? cleanName(angled[1]) : null };
}

/**
 * Read what someone typed or pasted into To, Cc or Bcc, or what arrived in a
 * header: `Ann <a@x.com>, "Smith, Bob" <b@x.com>; c@x.com`.
 */
export function parseAddressList(input: string | string[] | null | undefined): { valid: MailAddress[]; invalid: string[] } {
  const valid: MailAddress[] = [];
  const invalid: string[] = [];
  const raw = Array.isArray(input) ? input.join(',') : input ?? '';
  for (const part of splitList(raw)) {
    const one = parseAddress(part);
    if (one) {
      valid.push(one);
      continue;
    }
    // A column pasted from a sheet can be separated by spaces only.
    const words = part.split(/\s+/);
    if (words.length > 1 && words.every((w) => isEmail(w.toLowerCase()))) {
      valid.push(...words.map((w) => ({ email: w.toLowerCase(), name: null })));
    } else {
      invalid.push(part);
    }
  }
  return { valid: dedupeAddresses(valid), invalid };
}

export function dedupeAddresses(list: MailAddress[], exclude: Iterable<string> = []): MailAddress[] {
  const seen = new Set(Array.from(exclude, (e) => e.toLowerCase()));
  const out: MailAddress[] = [];
  for (const a of list) {
    const key = a.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

/** `Ann <a@x.com>`, quoting the name when it needs it. Safe to put in a header. */
export function formatAddress(a: MailAddress): string {
  const name = a.name ? cleanName(a.name) : null;
  if (!name || name.toLowerCase() === a.email.toLowerCase()) return a.email;
  const needsQuotes = /[()<>[\]:;@\\,."]/.test(name);
  return `${needsQuotes ? `"${name.replace(/(["\\])/g, '\\$1')}"` : name} <${a.email}>`;
}

export function formatAddressList(list: MailAddress[] | null | undefined): string {
  return (list ?? []).map(formatAddress).join(', ');
}

/** What the reply buttons need to know about the message being answered. */
export interface ReplySource {
  direction: 'inbound' | 'outbound';
  from_email: string;
  from_name: string | null;
  to_addrs?: MailAddress[] | null;
  cc_addrs?: MailAddress[] | null;
  reply_to_addrs?: MailAddress[] | null;
}

/**
 * Who a reply goes to. Reply honours Reply-To. Reply all keeps everyone else
 * from To and Cc, minus yourself and the shared addresses (their copy is already
 * in the team inbox). Answering your own message writes to the same people again.
 */
export function replyRecipients(
  source: ReplySource,
  mode: ComposeMode,
  ownEmail: string | null,
): { to: MailAddress[]; cc: MailAddress[] } {
  if (mode === 'new' || mode === 'forward') return { to: [], cc: [] };

  const others = (list: MailAddress[]) =>
    list.filter((a) => a.email.toLowerCase() !== ownEmail?.toLowerCase() && !isSharedAddress(a.email));
  const to = source.to_addrs ?? [];
  const cc = source.cc_addrs ?? [];

  if (source.direction === 'outbound') {
    return {
      to: dedupeAddresses(to),
      cc: mode === 'reply_all' ? dedupeAddresses(cc, to.map((a) => a.email)) : [],
    };
  }

  const sender: MailAddress = { email: source.from_email, name: source.from_name };
  const replyTo = source.reply_to_addrs ?? [];
  const primary = dedupeAddresses(replyTo.length > 0 ? replyTo : [sender]);
  if (mode === 'reply') return { to: primary, cc: [] };

  const allTo = dedupeAddresses([...primary, ...others(to)]);
  return { to: allTo, cc: dedupeAddresses(others(cc), allTo.map((a) => a.email)) };
}

export function hasOtherRecipients(source: ReplySource, ownEmail: string | null): boolean {
  const one = replyRecipients(source, 'reply', ownEmail);
  const all = replyRecipients(source, 'reply_all', ownEmail);
  return all.to.length + all.cc.length > one.to.length;
}

/** Gmail and Outlook only keep a reply in its thread when the subject still matches after "Re:". */
export function subjectFor(mode: ComposeMode, original: string | null | undefined): string {
  const subject = (original ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (mode === 'forward') return /^(fwd?|fw)\s*:/i.test(subject) ? subject : `Fwd: ${subject}`.trim();
  if (mode === 'reply' || mode === 'reply_all') return /^re\s*:/i.test(subject) ? subject : `Re: ${subject}`.trim();
  return subject;
}

/** File types Resend refuses to send. */
const BLOCKED_EXTENSIONS = new Set(
  ('adp app asp bas bat cer chm cmd com cpl crt csh der exe fxp gadget hlp hta inf ins isp its js jse ksh lib lnk mad maf mag '
    + 'mam maq mar mas mat mau mav maw mda mdb mde mdt mdw mdz msc msh msh1 msh2 mshxml msh1xml msh2xml msi msp mst ops pcd pif '
    + 'plg prf prg reg scf scr sct shb shs sys ps1 ps1xml ps2 ps2xml psc1 psc2 tmp url vb vbe vbs vps vsmacros vss vst vsw vxd '
    + 'ws wsc wsf wsh xnk').split(' '),
);

export function isBlockedAttachment(filename: string): boolean {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  return filename.includes('.') && BLOCKED_EXTENSIONS.has(ext);
}

/** Gmail refuses more than 25 MB, so a bigger message would bounce for many people. */
export const MAX_ATTACHMENTS_BYTES = 25 * 1024 * 1024;

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
