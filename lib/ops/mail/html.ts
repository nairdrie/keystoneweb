/**
 * Message bodies: making received HTML safe to show, and building outgoing
 * HTML and plain text that other email clients display and thread correctly.
 */
import sanitizeHtml from 'sanitize-html';
import { buildSignatureHtml, buildSignatureText } from '@/lib/email/signature';
import { sanitizeEmailHtml } from '@/lib/email/sanitize';
import { formatAddress, formatAddressList } from './addresses';
import type { ComposeMode, MailRow, StoredAttachment } from './types';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Plain text as HTML, with line breaks kept and links made clickable. */
export function textToHtml(text: string): string {
  return escapeHtml(text.replace(/\r\n?/g, '\n').trimEnd())
    .replace(/\bhttps?:\/\/[^\s<]+[^\s<.,:;!?)\]'"]/g, (url) => `<a href="${url}">${url}</a>`)
    .replace(/\n/g, '<br>');
}

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", copy: '©', reg: '®', trade: '™', hellip: '…',
  mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', zwnj: '', zwj: '', shy: '',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] !== '#') return NAMED_ENTITIES[code.toLowerCase()] ?? whole;
    const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
  });
}

/** HTML as readable plain text: paragraphs, lists, links and "> " quotes survive. */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return '';
  let out = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/\s+/g, ' ');

  // Innermost quotes first, so nested ones gain a ">" per level.
  const innermostQuote = /<blockquote\b[^>]*>((?:(?!<blockquote\b)[\s\S])*?)<\/blockquote>/i;
  for (let match = out.match(innermostQuote), n = 0; match && n < 200; match = out.match(innermostQuote), n++) {
    const inner = tagsToText(match[1]).split('\n').map((line) => (line.startsWith('>') ? `>${line}` : `> ${line}`).trimEnd());
    const block = `<br><br>${inner.map((l) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')).join('<br>')}<br><br>`;
    out = out.slice(0, match.index) + block + out.slice(match.index! + match[0].length);
  }
  return tagsToText(out);
}

function tagsToText(html: string): string {
  const counters: Array<number | null> = [];
  const text = html
    .replace(/<a\b[^>]*?href\s*=\s*("([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi, (_whole, _q, dq, sq, label: string) => {
      const href = String(dq ?? sq ?? '').trim();
      const shown = label.replace(/<[^>]+>/g, '').trim();
      if (!/^https?:/i.test(href)) return label;
      if (!shown) return '';
      const same = decodeEntities(href).replace(/\/$/, '') === decodeEntities(shown).replace(/\/$/, '');
      return same ? shown : `${shown} (${href})`;
    })
    .replace(/<(\/?)(ul|ol|li)\b[^>]*>/gi, (_whole, close: string, tag: string) => {
      const name = tag.toLowerCase();
      if (name !== 'li') {
        if (close) counters.pop();
        else counters.push(name === 'ol' ? 0 : null);
        return '\n';
      }
      if (close) return '';
      const top = counters.length - 1;
      const indent = '  '.repeat(Math.max(top, 0));
      if (top >= 0 && counters[top] !== null) {
        counters[top] = (counters[top] as number) + 1;
        return `\n${indent}${counters[top]}. `;
      }
      return `\n${indent}- `;
    })
    .replace(/ *<br\b[^>]*> */gi, '\n')
    .replace(/<\/(td|th)>\s*(?=<(td|th)\b)/gi, ' ')
    .replace(/<hr\b[^>]*>/gi, '\n----------\n')
    .replace(/<\/(p|h[1-6]|table|pre)>/gi, '\n\n')
    .replace(/<\/(div|tr|section|article|header|footer)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(text)
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+$/g, '').replace(/^ (?=\S)/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const LAYOUT_ATTRIBUTES = [
  'style', 'class', 'align', 'valign', 'width', 'height', 'bgcolor', 'background', 'border', 'cellpadding', 'cellspacing',
  'color', 'face', 'size', 'dir', 'lang', 'title', 'colspan', 'rowspan', 'role',
];

const RECEIVED_TAGS = [
  'html', 'body', 'center', 'font', 'p', 'br', 'span', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'b', 'i', 'u', 's',
  'strike', 'del', 'ins', 'small', 'big', 'sub', 'sup', 'mark', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'blockquote', 'pre', 'code', 'tt',
  'a', 'img', 'hr', 'table', 'caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'section', 'article',
  'header', 'footer', 'main', 'figure', 'figcaption', 'address', 'abbr', 'cite', 'q', 'label', 'wbr',
];

/**
 * Make someone else's HTML safe while keeping its layout. No scripts, forms,
 * frames or event handlers. `keepStyles` keeps <style> blocks, which is fine in
 * the viewer's isolated frame but not inside a message we send.
 */
export function sanitizeReceivedHtml(
  html: string,
  { keepStyles = false, imageSrc }: { keepStyles?: boolean; imageSrc?: (src: string) => string | null } = {},
): string {
  return sanitizeHtml(html, {
    allowedTags: keepStyles ? [...RECEIVED_TAGS, 'style'] : RECEIVED_TAGS,
    allowVulnerableTags: keepStyles,
    allowedAttributes: {
      '*': LAYOUT_ATTRIBUTES,
      a: ['href', 'name', 'target', 'rel'],
      img: ['src', 'alt'],
      col: ['span'],
      ol: ['start', 'type'],
      ul: ['type'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https', 'cid', 'data'] },
    allowProtocolRelative: false,
    exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src,
    transformTags: {
      // The viewer supplies the document, so the message's own wrappers become plain blocks.
      html: 'div',
      body: 'div',
      a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } }),
      img: (tagName, attribs) => {
        const src = attribs.src && imageSrc ? imageSrc(attribs.src) : attribs.src;
        const rest = { ...attribs };
        delete rest.src;
        return { tagName, attribs: src ? { ...rest, src } : rest };
      },
    },
  }).trim();
}

/** The old panel put a "ref:<id>" line in every reply to find the thread again. Don't show it. */
const REF_TOKEN = /\s*ref:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*/gi;

export function stripRefToken(value: string): string {
  return value.replace(REF_TOKEN, '\n').trimEnd();
}

function contentIdOf(src: string): string | null {
  const m = src.match(/^cid:(.+)$/i);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]).replace(/^<|>$/g, '');
  } catch {
    return m[1];
  }
}

/** Which stored files the HTML shows inline through cid: links. */
export function referencedInlineFiles(html: string, attachments: StoredAttachment[]): StoredAttachment[] {
  const ids = new Set(Array.from(html.matchAll(/\bcid:([^"'\s)>]+)/gi), (m) => contentIdOf(`cid:${m[1]}`)));
  return attachments.filter((a) => a.content_id && ids.has(a.content_id));
}

export interface DisplayBody {
  /** Everything in the message. */
  html: string;
  /** Without the quoted history, when there is some to hide. */
  shortHtml: string | null;
}

const QUOTE_STARTS = [
  /<div[^>]*class=["'][^"']*\bgmail_quote\b/i,
  /<div[^>]*class=["'][^"']*\bgmail_extra\b/i,
  /<div[^>]*class=["'][^"']*\bmoz-cite-prefix\b/i,
  /<div[^>]*class=["'][^"']*\byahoo_quoted\b/i,
  /<div[^>]*id=["'](?:appendonsend|divRplyFwdMsg)["']/i,
  /<blockquote\b/i,
];

const TEXT_QUOTE_STARTS = [
  /^[ \t]*on\s[^\n]{5,200}(?:\n[^\n]{0,120})?\swrote:[ \t]*$/im,
  /^[ \t]*-{2,}\s*original message\s*-{2,}[ \t]*$/im,
];

function quoteStart(value: string, patterns: RegExp[]): number {
  const found = patterns.map((re) => value.search(re)).filter((i) => i > 0);
  return found.length ? Math.min(...found) : -1;
}

/**
 * A message ready for the viewer's isolated frame. Inline images are pointed at
 * our own attachment route, which checks access.
 */
export function displayBody(
  message: Pick<MailRow, 'id' | 'body_html' | 'body_text' | 'subject' | 'attachments'>,
): DisplayBody {
  const isForward = /^\s*(fwd?|fw)\s*:/i.test(message.subject ?? '');

  if (message.body_html?.trim()) {
    const byContentId = new Map((message.attachments ?? []).filter((a) => a.content_id).map((a) => [a.content_id, a.id]));
    const render = (source: string) =>
      sanitizeReceivedHtml(source, {
        keepStyles: true,
        imageSrc: (src) => {
          const contentId = contentIdOf(src);
          if (!contentId) return src;
          const id = byContentId.get(contentId);
          return id ? `/api/ops/mail/attachments/${message.id}/${encodeURIComponent(id)}?inline=1` : null;
        },
      });
    const source = message.body_html.replace(REF_TOKEN, '');
    const html = render(source);
    // Cut the original, not the sanitised copy: the markers are ids that sanitising removes.
    const at = isForward ? -1 : quoteStart(source, QUOTE_STARTS);
    const shortHtml = at > 0 ? render(source.slice(0, at)) : null;
    return { html, shortHtml: shortHtml && htmlToText(shortHtml) ? shortHtml : null };
  }

  const text = stripRefToken(message.body_text ?? '').replace(/\r\n?/g, '\n');
  const at = isForward ? -1 : quoteStart(text, TEXT_QUOTE_STARTS);
  const short = at > 0 ? text.slice(0, at).trimEnd() : '';
  return { html: textToHtml(text), shortHtml: short ? textToHtml(short) : null };
}

/** One line for the thread list: the new part of the message, without quotes. */
export function snippetOf(message: Pick<MailRow, 'body_html' | 'body_text'>): string {
  const text = stripRefToken(message.body_text || htmlToText(message.body_html)).replace(/\r\n?/g, '\n');
  const at = quoteStart(text, TEXT_QUOTE_STARTS);
  return (at > 0 ? text.slice(0, at) : text)
    .split('\n')
    .filter((line) => !line.startsWith('>'))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

// ── Building outgoing mail ─────────────────────────────────────────────────

const DEFAULT_TIME_ZONE = 'America/Toronto';

export function mailDate(iso: string, timeZone?: string | null): string {
  const format = (zone: string) => {
    const date = new Date(iso);
    const day = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: zone }).format(date);
    const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone }).format(date).replace(/\u202f/g, ' ');
    return `${day} at ${time}`;
  };
  try {
    return format(timeZone || DEFAULT_TIME_ZONE);
  } catch {
    return format(DEFAULT_TIME_ZONE); // the browser sent a zone this server doesn't know
  }
}

/** What the editor produced, tidied so clients that add their own paragraph gaps don't. */
export function cleanComposedHtml(html: string): string {
  return sanitizeEmailHtml(html)
    .replace(/<p(?: style="([^"]*)")?>\s*<\/p>/g, '<p><br></p>')
    .replace(/<p(?: style="([^"]*)")?>/g, (_whole, style?: string) => `<p style="margin:0${style ? `;${style}` : ''}">`)
    .replace(/<blockquote(?: style="[^"]*")?>/g, '<blockquote style="margin:0 0 0 0.8ex;border-left:1px solid #cccccc;padding-left:1ex">')
    .trim();
}

const BODY_STYLE = 'font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937';

/** The original message as HTML we can put inside our own. */
function quotableHtml(parent: MailRow): string {
  if (!parent.body_html?.trim()) return textToHtml(stripRefToken(parent.body_text ?? ''));
  const known = new Set((parent.attachments ?? []).map((a) => a.content_id).filter(Boolean));
  return sanitizeReceivedHtml(parent.body_html.replace(REF_TOKEN, ''), {
    // Many clients drop data: images, and a cid: link without its file is a broken image.
    imageSrc: (src) => {
      if (/^data:/i.test(src)) return null;
      const contentId = contentIdOf(src);
      return contentId && !known.has(contentId) ? null : src;
    },
  });
}

export interface OutgoingBody {
  html: string;
  text: string;
}

/**
 * The full message: what was typed, the locked signature, then the quoted or
 * forwarded original in the markup Gmail, Outlook and Apple Mail recognise and
 * fold away.
 */
export function buildOutgoingBody(input: {
  html: string;
  sender: { name: string; email: string };
  mode: ComposeMode;
  parent?: MailRow | null;
  includeQuote?: boolean;
  timeZone?: string | null;
}): OutgoingBody {
  const typed = cleanComposedHtml(input.html);
  const signature = { senderName: input.sender.name, fromEmail: input.sender.email };

  let html = `<div style="${BODY_STYLE}">${typed}</div>${buildSignatureHtml(signature)}`;
  let text = `${htmlToText(typed)}\n\n${buildSignatureText(signature)}`;

  const { parent, mode } = input;
  if (parent && mode === 'forward') {
    const from = formatAddress({ email: parent.from_email, name: parent.from_name });
    const lines: Array<[string, string]> = [
      ['From', from],
      ['Date', mailDate(parent.created_at, input.timeZone)],
      ['Subject', parent.subject ?? ''],
      ['To', formatAddressList(parent.to_addrs)],
      ['Cc', formatAddressList(parent.cc_addrs)],
    ];
    const shown = lines.filter(([, value]) => value);
    html += `<br><div class="gmail_quote" style="${BODY_STYLE}"><div>---------- Forwarded message ---------<br>${
      shown.map(([label, value]) => `${label}: ${escapeHtml(value)}`).join('<br>')
    }</div><br>${quotableHtml(parent)}</div>`;
    text += `\n\n---------- Forwarded message ---------\n${
      shown.map(([label, value]) => `${label}: ${value}`).join('\n')
    }\n\n${plainBody(parent)}`;
  } else if (parent && mode !== 'new' && input.includeQuote !== false) {
    const from = formatAddress({ email: parent.from_email, name: parent.from_name });
    const attribution = `On ${mailDate(parent.created_at, input.timeZone)} ${from} wrote:`;
    html += `<br><div class="gmail_quote"><div dir="ltr" class="gmail_attr" style="${BODY_STYLE}">${escapeHtml(attribution)}</div>`
      + `<blockquote class="gmail_quote" style="margin:0 0 0 0.8ex;border-left:1px solid #cccccc;padding-left:1ex">${quotableHtml(parent)}</blockquote></div>`;
    const quoted = plainBody(parent).split('\n').map((line) => (line.startsWith('>') ? `>${line}` : `> ${line}`).trimEnd());
    text += `\n\n${attribution}\n\n${quoted.join('\n')}`;
  }

  return { html, text };
}

function plainBody(row: MailRow): string {
  return stripRefToken(row.body_text || htmlToText(row.body_html)).replace(/\r\n?/g, '\n');
}
