/**
 * Rendered section HTML → readable text for the chatbot: headings, lists and
 * links keep their shape so the bot can quote prices from tables, point people
 * to the right page and tell sections apart.
 */
import { load } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';

const SKIP_TAGS = new Set(['script', 'style', 'svg', 'template', 'noscript', 'canvas', 'video', 'audio', 'iframe', 'math', 'select', 'option', 'textarea', 'input', 'object']);
/** Interface text rather than what the site says. */
const SKIP_ATTRS = ['data-ks-chat', 'data-ks-attribution', 'data-ks-form-success', 'data-ks-form-error', 'data-ks-cart-count', 'data-ks-member-field'];
const BLOCK_TAGS = new Set(['address', 'article', 'aside', 'blockquote', 'dd', 'details', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'header', 'hr', 'label', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tr', 'ul', 'button']);

export function htmlToText(html: string): string {
  const $ = load(html || '', null, false);
  const out: string[] = [];

  const visit = (node: AnyNode) => {
    if (node.type === 'text') {
      out.push((node as unknown as { data: string }).data.replace(/\s+/g, ' '));
      return;
    }
    if (node.type !== 'tag') return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    const attrs = el.attribs || {};
    if (SKIP_TAGS.has(tag) || SKIP_ATTRS.some((a) => a in attrs) || attrs['data-ks-show'] === 'members') return;
    if (tag === 'br') {
      out.push('\n');
      return;
    }
    if (tag === 'img') {
      const alt = (attrs.alt || '').trim();
      if (alt) out.push(` (photo: ${alt}) `);
      return;
    }
    const heading = /^h([1-6])$/.exec(tag);
    if (heading) {
      out.push(`\n\n${'#'.repeat(Math.min(6, Number(heading[1]) + 1))} `);
      el.children.forEach(visit);
      out.push('\n');
      return;
    }
    if (tag === 'a') {
      const href = (attrs.href || '').trim();
      const label = inlineText($, el);
      if (!label) return;
      out.push(href && href !== '#' && !href.startsWith('#') ? ` [${label}](${href}) ` : ` ${label} `);
      return;
    }
    if (tag === 'td' || tag === 'th') {
      el.children.forEach(visit);
      out.push(' | ');
      return;
    }
    const block = BLOCK_TAGS.has(tag);
    if (block) out.push(tag === 'li' ? '\n- ' : '\n');
    el.children.forEach(visit);
    if (block) out.push('\n');
  };
  $.root().contents().toArray().forEach(visit);

  return tidy(out.join(''));
}

function inlineText($: ReturnType<typeof load>, el: Element): string {
  const $copy = $(el).clone();
  $copy.find('svg,script,style,template').remove();
  const text = $copy.text().replace(/\s+/g, ' ').trim();
  return text || (el.attribs['aria-label'] || $(el).find('img[alt]').first().attr('alt') || '').trim();
}

function tidy(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').replace(/ ([.,;:!?])/g, '$1').trim())
    .filter((line, i, all) => line !== '-' && !(line === '' && all[i - 1] === ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    // "- \n text" → "- text"
    .replace(/^-\s*\n+(?=\S)/gm, '- ')
    .trim();
}
