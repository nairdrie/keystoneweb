/**
 * Step 2: turn a captured v1 site into a v2 design (theme, sections, pages). Pure: reads
 * JSON, returns a plan, writes nothing to any database.
 *
 *   npx tsx scripts/migrate-v1/convert.ts <siteId>   → v1-export/plan/<siteId>.json + report
 *
 * Every block type needs an entry in BLOCKS. Anything this file doesn't know how to carry
 * over (a block type, a slider, a nested menu, cards that differ from each other) throws,
 * so nothing is dropped silently.
 */
import fs from 'node:fs';
import path from 'node:path';
import { load, type Cheerio, type CheerioAPI } from 'cheerio';
import type { Element } from 'domhandler';
import { compileSection } from '../../lib/v2/compile';
import { BUDGETS } from '../../lib/v2/policy';
import type { ThemeToken } from '../../lib/v2/types';
import type { Capture } from './capture';
import { pruneCss, usedIn } from './css';

type Json = Record<string, unknown>;
interface V1Page { id: string; slug: string; title: string; display_name: string | null; nav_order: number; is_visible_in_nav: boolean; published_data: Json | null; design_data: Json | null }
export interface V1Export { site: Json & { id: string; published_data: Json; design_data: Json }; pages: V1Page[] }

export interface PlanSection { key: string; name: string; html: string; css: string; js: string }
export interface Plan {
  siteTitle: string;
  theme: { tokens: ThemeToken[]; fonts: Array<{ family: string; weights: string }>; global_css: string; global_js: string; platform: Record<string, string> };
  header: PlanSection;
  footer: PlanSection;
  sections: PlanSection[];
  pages: Array<{ slug: string; title: string; navLabel: string; inNav: boolean; navOrder: number; seo: { title: string; description: string }; sections: Array<{ id: string; section: string }> }>;
  /** Things the owner or we should know: draft edits that aren't live, parts that aren't owner-editable. */
  notes: string[];
}

class Unsupported extends Error {}

const clean = (s: unknown) => String(s ?? '').replace(/\{\{|\}\}/g, '').replace(/\s+/g, ' ').trim();

// ── Colours: v1 writes palette colours inline; v2 uses the theme tokens so the Brand panel works ──

function hexToRgb(hex: string): string {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',');
}

function paletteVars(palette: Record<string, string>) {
  const byRgb = new Map(Object.entries(palette).filter(([, v]) => /^#[0-9a-f]{6}$/i.test(v)).map(([name, v]) => [hexToRgb(v.toLowerCase()), name]));
  const mix = (name: string, alpha: number) => (alpha >= 1 ? `var(--${name})` : `color-mix(in srgb, var(--${name}) ${+(alpha * 100).toFixed(2)}%, transparent)`);
  return (value: string) => value
    .replace(/#([0-9a-f]{8}|[0-9a-f]{6})\b/gi, (m) => {
      const name = byRgb.get(hexToRgb(m.slice(0, 7).toLowerCase()));
      return name ? mix(name, m.length === 9 ? parseInt(m.slice(7), 16) / 255 : 1) : m;
    })
    .replace(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)/gi, (m, r, g, b, a) => {
      const name = byRgb.get(`${+r},${+g},${+b}`);
      return name ? mix(name, a === undefined ? 1 : Number(a)) : m;
    });
}

// ── Shared markup steps ──────────────────────────────────────────────────────

interface Ctx { $: CheerioAPI; slug: string; notes: string[]; buttons: Map<string, string>; data: Json }

const camel = (s: string) => s.replace(/[_-]+([a-zA-Z0-9])/g, (_, c: string) => c.toUpperCase()).replace(/^[A-Z]/, (c) => c.toLowerCase());

function dropClasses($el: Cheerio<Element>, names: string[]) {
  $el.removeClass(names.join(' '));
}

/** v1 wraps text in plain spans; owners should edit the words, not the wrappers. */
function unwrapSpans($: CheerioAPI, $el: Cheerio<Element>) {
  for (let again = true; again;) {
    again = false;
    $el.find('span').each((_, n) => {
      if (Object.keys((n as Element).attribs).length) return;
      $(n).replaceWith($(n).contents());
      again = true;
      return false;
    });
  }
}

/** Reveal elements were captured with reduced motion: visible, but still carrying their start offset. */
function markReveals($: CheerioAPI) {
  $('[style]').each((_, n) => {
    const style = $(n).attr('style')!;
    if (!/transform:\s*translateY\(20px\)/.test(style)) {
      if (/transform:\s*(translateX\(-32px\)|scale\(0?\.94\))/.test(style)) throw new Unsupported('Only the fade-up animation is mapped');
      return;
    }
    const rest = style.split(';').map((s) => s.trim()).filter((s) => s && !/^(opacity|transform)\s*:/.test(s)).join(';');
    if (rest) $(n).attr('style', rest); else $(n).removeAttr('style');
    $(n).addClass('ks-reveal');
  });
}

function bindField($: CheerioAPI, $el: Cheerio<Element>, id: string) {
  const tag = $el.get(0)!.tagName.toLowerCase();
  if ($el.is('[data-ks-editable-button], a')) {
    if (tag !== 'a') throw new Unsupported(`Button "${id}" is a <${tag}>, not a link`);
    if ($el.find('svg').length) {
      const $label = $el.find('span').filter((_, s) => !$(s).children().length && !!$(s).text().trim()).first();
      if (!$label.length) throw new Unsupported(`Icon button "${id}" has no label`);
      $label.attr('data-ks', `${id}Label`);
    } else {
      unwrapSpans($, $el);
      const text = $el.text().trim();
      $el.empty().text(text).addClass('whitespace-nowrap');
    }
    $el.attr('data-ks', id);
    return;
  }
  const $img = $el.is('img') ? $el : $el.find('img').first();
  if ($img.length && !$el.text().trim()) {
    $img.attr('data-ks', id);
    return;
  }
  if ($el.find('[data-ks-field]').length) throw new Unsupported(`Field "${id}" contains other fields`);
  unwrapSpans($, $el);
  $el.attr('data-ks', id);
}

/** item_0_title, stat_2_value, about_item_1 → [index, field] */
function numbered(field: string): [number, string] | null {
  const m = field.match(/^[a-zA-Z_]*?_(\d+)(?:_(.+))?$/);
  return m ? [Number(m[1]), m[2] || 'text'] : null;
}

/** Repeated cards → data-ks-list, so the owner can add, remove and reorder them. */
function buildList($: CheerioAPI, $root: Cheerio<Element>, listId: string, rename: Record<string, string> = {}): Cheerio<Element> | null {
  const items = new Map<number, Cheerio<Element>[]>();
  $root.find('[data-ks-field]').each((_, n) => {
    const hit = numbered($(n).attr('data-ks-field')!);
    if (hit) items.set(hit[0], [...(items.get(hit[0]) || []), $(n as Element)]);
  });
  if (!items.size) return null;

  const roots = [...items.entries()].sort((a, b) => a[0] - b[0]).map(([index, fields]) => {
    let $item = fields[0];
    for (;;) {
      const $parent = $item.parent() as Cheerio<Element>;
      const others = $parent.find('[data-ks-field]').toArray().some((n) => numbered($(n).attr('data-ks-field')!)?.[0] !== index);
      if (others || $parent.is('.ks-layout-grid, ul, section') || !$parent.length) return $item;
      $item = $parent;
    }
  });
  const container = roots[0].parent().get(0);
  if (roots.some(($r) => $r.parent().get(0) !== container)) throw new Unsupported(`"${listId}" items don't share one container`);

  for (const $item of roots) {
    $item.attr('data-ks-item', '');
    $item.find('[data-ks-field]').addBack('[data-ks-field]').each((_, n) => {
      const name = numbered($(n).attr('data-ks-field')!)![1];
      bindField($, $(n as Element), rename[name] || camel(name));
    });
  }
  const $list = $(container as Element) as Cheerio<Element>;
  $list.attr('data-ks-list', listId);
  return $list;
}

/** v2 renders every item from the first one, so all items must be the same apart from their words. */
function assertUniform($: CheerioAPI, $list: Cheerio<Element>, listId: string) {
  const shape = (n: Element) => {
    const $c = load($.html(n), null, false);
    $c('[data-ks]').each((_, f) => { const $f = $c(f); if ($f.is('img')) $f.attr('src', '').attr('alt', ''); else if ($f.find('[data-ks]').length) $f.attr('href', ''); else $f.empty().attr('href', $f.is('a') ? '' : null); });
    return $c.html().replace(/ data-ks-(field|editable-button-id)="[^"]*"/g, '').replace(/ks-field--\w+/g, '').replace(/\s+/g, ' ');
  };
  const shapes = $list.children('[data-ks-item]').toArray().map((n) => shape(n as Element));
  const odd = shapes.findIndex((s) => s !== shapes[0]);
  if (odd > 0) throw new Unsupported(`"${listId}" item ${odd + 1} is laid out differently from the first:\n  ${shapes[0].slice(0, 400)}\n  ${shapes[odd].slice(0, 400)}`);
}

// ── Block types ──────────────────────────────────────────────────────────────

interface BlockSpec { name: string; convert?: ($block: Cheerio<Element>, ctx: Ctx) => { js?: string } | void; list?: { id: string; rename?: Record<string, string> } }

const FAQ_JS = `export default (root) => {
  const list = root.querySelector('.ks-faq');
  if (!list) return;
  const items = [...list.children];
  const set = (open) => items.forEach((item) => {
    item.classList.toggle('is-open', item === open);
    item.querySelector('.ks-faq-btn').setAttribute('aria-expanded', String(item === open));
  });
  set(items[0]);
  list.classList.add('is-ready');
  items.forEach((item) => item.querySelector('.ks-faq-btn').addEventListener('click', () => set(item.classList.contains('is-open') ? null : item)));
};`;

const FORM_JS = `export default (root) => {
  const form = root.querySelector('form[data-ks-form]');
  if (!form) return;
  const message = form.querySelector('textarea');
  const count = form.querySelector('.ks-count');
  const update = () => { count.textContent = message.value.length + '/2000'; count.classList.toggle('is-long', message.value.length > 1800); };
  message.addEventListener('input', update);
  form.addEventListener('reset', () => setTimeout(update));
  form.querySelector('.ks-again').addEventListener('click', () => {
    form.removeAttribute('data-ks-form-state');
    form.querySelector('.ks-sent').hidden = true;
  });
};`;

const BLOCKS: Record<string, BlockSpec> = {
  hero: {
    name: 'Hero',
    convert($block, { $ }) {
      const $hero = $block.find('section.hero');
      if ($hero.attr('data-hero-cards') !== '1') throw new Unsupported('Hero sliders are not mapped yet');
      // v1 stacks the visible card over an invisible copy that gives it its height. One copy is enough.
      $hero.children('.invisible[aria-hidden="true"]').remove();
      const $card = $hero.children('.ks-hero-card-active');
      dropClasses($card, ['absolute', 'inset-0', 'ks-hero-card-active']);
      $card.addClass('relative h-full').removeAttr('style').removeAttr('aria-hidden');
      $hero.removeAttr('data-hero-cards');
      $hero.find('.hero-bg-image').attr('data-ks', 'background').attr('data-ks-type', 'bg');
    },
  },
  stats: { name: 'Stats', list: { id: 'stats' } },
  servicesGrid: {
    name: 'Services',
    list: { id: 'services', rename: { desc: 'description' } },
    convert($block, { $ }) {
      // The number badges count themselves, so they stay right when cards are added or moved.
      const $list = $block.find('[data-ks-list]');
      $list.find('div').filter((_, n) => !$(n).children().length && /^\d+$/.test($(n).text().trim())).each((_, n) => { $(n).empty().addClass('ks-num'); });
      if ($list.find('.ks-num').length) $list.addClass('ks-numbered');
    },
  },
  testimonials: {
    name: 'Testimonials',
    list: { id: 'reviews', rename: { name: 'author' } },
    convert($block, { $, data }) {
      const items = (data.items as Array<{ rating?: number }>) || [];
      const $list = $block.find('[data-ks-list]').attr('data-ks-schema', 'reviews');
      $list.children().each((i, n) => {
        const $stars = $(n).find('svg').first().parent();
        const rating = items[i]?.rating;
        if ($stars.length && rating) $stars.append(`<span class="sr-only" data-ks="rating">${rating} stars</span>`);
      });
    },
  },
  cta: { name: 'Call to action' },
  aboutImageText: { name: 'Image and text', list: { id: 'points' } },
  faq: {
    name: 'FAQ',
    list: { id: 'faq' },
    convert($block, { $ }) {
      const $list = $block.find('[data-ks-list]').attr('data-ks-schema', 'faq').addClass('ks-faq');
      $list.children().each((_, n) => {
        const $btn = $(n).find('button').attr('type', 'button').addClass('ks-faq-btn');
        dropClasses($btn.find('svg').addClass('ks-faq-icon') as unknown as Cheerio<Element>, ['rotate-180']);
        const $panel = $btn.parent().next() as Cheerio<Element>;
        if (!/max-h-(0|96)/.test($panel.attr('class') || '')) throw new Unsupported('FAQ answer panel not found');
        dropClasses($panel, ['max-h-0', 'max-h-96', 'overflow-hidden', 'opacity-0', 'opacity-100']);
        $panel.addClass('ks-faq-panel');
      });
      return { js: FAQ_JS };
    },
  },
  contact: { name: 'Contact details' },
  map: {
    name: 'Map',
    convert($block, { notes, slug }) {
      if ($block.find('iframe').length !== 1) throw new Unsupported('Only the single Google map embed is mapped');
      notes.push(`${slug}: the map location is part of the design. The owner can edit its title, but changing the address needs Archie or us.`);
    },
  },
  contact_form: {
    name: 'Contact form',
    convert($block, { $, data }) {
      const $form = $block.find('form');
      const $inputs = { name: $form.find('input[type=text]').not('[name=_hp]'), email: $form.find('input[type=email]'), phone: $form.find('input[type=tel]'), message: $form.find('textarea') };
      $form.find('input[name=_hp]').closest('div').remove(); // the v2 runtime adds its own
      for (const [name, $input] of Object.entries($inputs)) {
        if ($input.length !== 1) throw new Unsupported(`Contact form has ${$input.length} "${name}" inputs`);
        const id = `${$block.attr('data-block-id')}-${name}`;
        $input.attr('name', name).attr('id', id).removeAttr('value');
        $input.closest('.space-y-2').find('label').attr('for', id).attr('data-ks', `${name}Label`);
      }
      const $count = $inputs.message.closest('.space-y-2').find('span').first().addClass('ks-count').attr('data-ks-static', '');
      $count.text('0/2000');
      const $submit = $form.find('button[type=submit]');
      const $label = $submit.children('div');
      const label = $label.text().trim();
      $label.contents().filter((_, n) => n.type === 'text').remove();
      $label.addClass('ks-idle').append($('<span data-ks="submitLabel"></span>').text(label));
      $submit.append('<svg class="ks-busy" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56"></path></svg>');
      const send = $.html($label.children('svg'));
      const thanks = clean(data.successMessage) || 'Thank you for your message! We will get back to you shortly.';
      // The card moves inside the <form> so the thank-you panel can take its place, as in v1.
      const card = $form.attr('class') || '';
      const $h2 = $block.find('h2');
      $h2.attr('data-ks', 'title');
      $h2.next('p').attr('data-ks', 'description');
      $form.attr('class', 'ks-form').attr('data-ks-form', 'contact').html(
        `<div class="${card} ks-form-card">` +
        `<div class="p-4 bg-red-50 text-red-700 border border-red-200 rounded-xl text-sm font-medium" data-ks-form-error hidden></div>${$form.html()}</div>` +
        `<div class="ks-sent bg-green-50 border border-green-200 rounded-2xl p-8 text-center space-y-4" data-ks-form-success hidden>` +
        `<div class="w-16 h-16 bg-green-100 text-green-600 rounded-full flex items-center justify-center mx-auto mb-4">${send.replace('w-5 h-5', 'w-8 h-8')}</div>` +
        `<h3 class="text-2xl font-bold text-green-800" data-ks="successTitle">Message Sent!</h3>` +
        `<p class="text-green-700" data-ks="successMessage">${load('<i></i>', null, false)('i').text(thanks).html()}</p>` +
        `<button type="button" class="ks-again mt-6 px-6 py-2 bg-green-600 hover:bg-green-700 text-white font-medium rounded-lg transition-colors" data-ks="sendAnother">Send Another Message</button></div>`,
      );
      return { js: FORM_JS };
    },
  },
};

/** Ticks, quote marks and the like are decoration; links that hold icons or fields keep an editable URL. */
function finishMarkup($: CheerioAPI, $root: Cheerio<Element>) {
  $root.find('*').each((_, n) => {
    const $n = $(n as Element);
    const own = (n as Element).children.filter((c) => c.type === 'text').map((c) => (c as unknown as { data: string }).data).join('').trim();
    if (own && !/[\p{L}\p{N}]/u.test(own) && !$n.children().length && !$n.closest('[data-ks],[data-ks-static],svg').length) $n.attr('data-ks-static', '');
  });
  const seen = new Set($root.find('[data-ks]').toArray().map((n) => $(n).attr('data-ks')));
  $root.find('a').not('[data-ks],[data-ks-nav] a,[data-ks-attribution] a,[aria-label="Home"]').each((_, n) => {
    const $a = $(n as Element);
    const inner = $a.find('[data-ks]').last().attr('data-ks');
    let id = inner ? `${inner.replace(/(Value|Label)$/, '')}Link` : camel(clean($a.attr('aria-label') || 'link').toLowerCase().replace(/[^a-z0-9]+/g, '-'));
    for (let i = 2; seen.has(id); i++) id = `${id.replace(/\d+$/, '')}${i}`;
    seen.add(id);
    $a.attr('data-ks', id);
  });
}

/** Attributes v1's editor needs and v2 would strip or misread. Button style rules follow their button by a stable id. */
function stripV1Attributes($: CheerioAPI, $root: Cheerio<Element>, prefix: string, buttons: Map<string, string>) {
  const V2 = /^data-ks(-(type|list|item|nav|static|schema|attribution|form|form-success|form-error|label))?$/;
  let n = 0;
  $root.find('*').addBack().each((_, node) => {
    const el = node as Element;
    const button = el.attribs?.['data-ks-editable-button-id'];
    if (button) {
      const id = `${prefix}-${++n}`;
      buttons.set(button, id);
      el.attribs['data-v1-btn'] = id;
    }
    for (const name of Object.keys(el.attribs || {})) if (name.startsWith('data-ks') && !V2.test(name)) delete el.attribs[name];
    if (el.attribs?.class !== undefined) {
      const classes = el.attribs.class.split(/\s+/).filter((c) => c && !/^ks-field(--.*)?$/.test(c)).join(' ');
      if (classes) el.attribs.class = classes; else delete el.attribs.class;
    }
  });
  $root.find('*').contents().filter((_, c) => c.type === 'comment').remove();
}

// ── Header and footer ────────────────────────────────────────────────────────

const HEADER_JS = `export default (root) => {
  const header = root.querySelector('header');
  if (!header) return;
  new ResizeObserver(([e]) => document.documentElement.style.setProperty('--ks-header-height', Math.round(e.contentRect.height) + 'px')).observe(header);
  const buttons = [...root.querySelectorAll('.ks-menu-btn')];
  if (!buttons.length) return;
  const set = (open) => {
    header.classList.toggle('is-open', open);
    buttons.forEach((b) => { b.setAttribute('aria-expanded', String(open)); b.setAttribute('aria-label', open ? 'Close menu' : 'Open menu'); });
  };
  set(false);
  buttons.forEach((b) => b.addEventListener('click', () => set(!header.classList.contains('is-open'))));
  root.querySelectorAll('.ks-h-drawer-host a').forEach((a) => a.addEventListener('click', () => set(false)));
};`;

function convertHeader(html: string, title: string, buttons: Map<string, string>, recolor: (s: string) => string): string {
  const $ = load(html, null, false);
  const $header = $('header') as Cheerio<Element>;
  $header.find('img.ks-header-logo').attr('data-ks', '@site.logo').attr('alt', title);
  $header.find('nav').each((_, n) => {
    const $nav = $(n).attr('data-ks-nav', '');
    if ($nav.find('ul,button').length) throw new Unsupported('Nested menus are not mapped yet');
    $nav.children().slice(1).remove();
    dropClasses($nav.find('a').removeAttr('aria-current') as unknown as Cheerio<Element>, ['underline', 'underline-offset-4', 'decoration-2']);
  });
  $header.find('button').each((_, n) => {
    const $b = $(n as Element);
    if (!/menu/i.test($b.attr('aria-label') || '')) throw new Unsupported(`Header button "${$b.attr('aria-label')}" is not mapped`);
    $b.attr('type', 'button').attr('aria-label', 'Open menu').addClass('ks-menu-btn');
    dropClasses($b.find('svg') as unknown as Cheerio<Element>, ['opacity-0', 'opacity-100', 'rotate-90', '-rotate-90', 'rotate-0', 'scale-50', 'scale-100']);
    $b.find('.lucide-menu').addClass('ks-ico-menu');
    $b.find('.lucide-x').addClass('ks-ico-close');
  });
  $header.find('.ks-h-drawer-host').removeAttr('style');
  const seen = new Set<string>();
  $header.find('[data-ks-field]').each((_, n) => {
    let id = camel($(n).attr('data-ks-field')!);
    if (seen.has(id)) id += 'Menu';
    seen.add(id);
    bindField($, $(n as Element), id);
  });
  $header.find('[data-ks="navButtonText"],[data-ks="navButtonTextLabel"]').attr('data-ks-label', 'Header button');
  $header.find('[data-ks="navButtonTextMenu"],[data-ks="navButtonTextMenuLabel"]').attr('data-ks-label', 'Mobile menu button');
  return finish($, $header, 'header', buttons, recolor);
}

function convertFooter(html: string, title: string, buttons: Map<string, string>, recolor: (s: string) => string): string {
  const $ = load(html, null, false);
  const $footer = $('footer') as Cheerio<Element>;
  $footer.find('img.ks-footer-logo').attr('data-ks', '@site.logo').attr('alt', title);
  $footer.find('[data-ks-field]').each((_, n) => bindField($, $(n as Element), camel($(n).attr('data-ks-field')!)));
  const $by = $footer.find('a[href^="https://keystoneweb.ca"]').closest('p');
  if ($by.length !== 1) throw new Unsupported('"Powered by Keystone" not found in the footer');
  $by.empty().attr('data-ks-attribution', '');
  return finish($, $footer, 'footer', buttons, recolor);
}

function finish($: CheerioAPI, $root: Cheerio<Element>, key: string, buttons: Map<string, string>, recolor: (s: string) => string): string {
  finishMarkup($, $root);
  stripV1Attributes($, $root, key, buttons);
  $root.find('[style]').addBack('[style]').each((_, n) => { $(n).attr('style', recolor($(n).attr('style')!)); });
  return $.html($root);
}

// ── The site ─────────────────────────────────────────────────────────────────

const GLOBAL_JS = (staggerMs: number, noindex: string[]) => `export default () => {
${noindex.length ? `  // v1's "hide from search engines" setting, which v2 has no field for.
  if (${JSON.stringify(noindex)}.includes(location.pathname.replace(/\\/+$/, '') || '/')) document.head.insertAdjacentHTML('beforeend', '<meta name="robots" content="noindex">');
` : ''}  const all = [...document.querySelectorAll('.ks-reveal')];
  all.forEach((el) => {
    const group = el.parentElement;
    const i = group && group.matches('[data-stagger]') ? [...group.children].indexOf(el) : 0;
    if (i > 0) el.style.transitionDelay = i * ${staggerMs} + 'ms';
  });
  const io = new IntersectionObserver((entries) => entries.forEach((e) => {
    if (!e.isIntersecting) return;
    io.unobserve(e.target);
    e.target.classList.add('is-in');
    const wait = parseFloat(e.target.style.transitionDelay) || 0;
    setTimeout(() => { e.target.style.transitionDelay = ''; e.target.classList.remove('ks-reveal', 'is-in'); }, wait + 1100);
  }), { rootMargin: '-50px' });
  all.forEach((el) => io.observe(el));
};`;

/** Behaviour and state styles that v1 did in React. One fix: v1's card grids stick out 44px on phones, which widened the page; main clips them. */
const MIGRATION_CSS = (c: { bg: string; body: string; title: string; header: { desktop: string; mobile: string }; ms: number }) => `
:root{--ks-header-height:${c.header.desktop}}
@media(max-width:768px){:root{--ks-header-height:${c.header.mobile}}}
body{min-height:100vh;display:flex;flex-direction:column;margin:0;background:${c.bg};color:var(--color-gray-200,#e5e7eb);font-family:${c.body};-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
body>main{flex:1 1 0%;width:100%;display:flex;flex-direction:column;min-height:50vh;overflow-x:clip}
.ks-site-header nav a[aria-current=page]{text-decoration-line:underline;text-underline-offset:4px;text-decoration-thickness:2px}
.ks-menu-btn .ks-ico-close{opacity:0;rotate:-90deg;scale:.5}
.is-open .ks-menu-btn .ks-ico-menu{opacity:0;rotate:90deg;scale:.5}
.is-open .ks-menu-btn .ks-ico-close{opacity:1;rotate:none;scale:none}
html:not(.ks-mode-edit) .ks-site-header:not(.is-open) .ks-h-drawer-host{max-height:0;opacity:0;visibility:hidden;transition:max-height .22s ease-out,opacity .22s ease-out,visibility 0s .22s}
.ks-h-drawer-host{max-height:800px}
[data-ks-attribution] a{text-decoration:underline;transition:opacity .15s}
[data-ks-attribution] a:hover{opacity:.8}
.ks-numbered{counter-reset:ks-num}
.ks-num::before{counter-increment:ks-num;content:counter(ks-num)}
.ks-faq-panel{max-height:24rem;overflow:hidden}
html:not(.ks-mode-edit) .ks-faq.is-ready>:not(.is-open) .ks-faq-panel,html:not(.ks-mode-edit) .ks-faq:not(.is-ready)>:not(:first-child) .ks-faq-panel{max-height:0;visibility:hidden;transition:max-height .2s,visibility 0s .2s}
.ks-faq>.is-open .ks-faq-icon,.ks-faq:not(.is-ready)>:first-child .ks-faq-icon{rotate:180deg}
.ks-faq-icon{transition:rotate .2s}
.ks-form [hidden]{display:none!important}
.ks-form[data-ks-form-state=success] .ks-form-card{display:none}
.ks-count.is-long{color:#fb2c36!important}
.ks-busy{display:none;animation:ks-spin 1s linear infinite}
.ks-form[data-ks-form-state=sending] .ks-busy{display:block}
.ks-form[data-ks-form-state=sending] .ks-idle{display:none}
@keyframes ks-spin{to{transform:rotate(360deg)}}
@keyframes ks-show{to{opacity:1;transform:none}}
@media (scripting:enabled) and (prefers-reduced-motion:no-preference){
html:not(.ks-mode-edit) .ks-reveal:not(.is-in){opacity:0;transform:translateY(20px);animation:ks-show .3s 5s forwards}
html:not(.ks-mode-edit) .ks-reveal.is-in{transition:opacity ${c.ms}ms cubic-bezier(.22,1,.36,1),transform ${c.ms}ms cubic-bezier(.22,1,.36,1)}
}`;

function fontsFrom(links: string[]) {
  const fonts = new Map<string, string>();
  for (const link of links) {
    for (const f of new URL(link).searchParams.getAll('family')) {
      const [family, axis] = f.split(':wght@');
      fonts.set(family, axis || '400;700');
    }
  }
  return [...fonts].map(([family, weights]) => ({ family, weights }));
}

export function convertSite(v1: V1Export, cap: Capture): Plan {
  const pub = v1.site.published_data;
  const notes: string[] = [];
  const buttons = new Map<string, string>();
  for (const key of Object.keys(pub)) if (/^__animation_(effect|reduceMotion)$/.test(key)) throw new Unsupported(`Site setting ${key} is not mapped`);
  if (pub.__selectedPalette !== 'custom') throw new Unsupported('Only custom palettes are mapped (template palettes need template_metadata)');
  const palette = Object.fromEntries(['primary', 'secondary', 'accent'].map((k) => [k, String(pub[`__customPalette_${k}`] || '')]));
  for (const [k, v] of Object.entries(palette)) if (!/^#[0-9a-f]{6}$/i.test(v)) throw new Unsupported(`Palette ${k} is "${v}"`);
  const recolor = paletteVars(palette);
  const siteTitle = clean(pub.seoTitle || pub.siteTitle);

  // Navigation: v2 builds menus from the page list, so v1's menu must be plain page links.
  const nav = (pub.__navItems as Array<{ label: string; linkType: string; pageId: string; children?: unknown[] }>) || [];
  for (const item of nav) if (item.linkType !== 'page' || item.children?.length || !v1.pages.some((p) => p.id === item.pageId)) throw new Unsupported(`Menu item "${item.label}" is not a plain page link`);

  const headerHtml = convertHeader(cap.openHeader, siteTitle, buttons, recolor);
  const $home = load(cap.pages.home.html, null, false);
  const footerHtml = convertFooter($home.html($home('footer.ks-site-footer')), siteTitle, buttons, recolor);

  const noindex = v1.pages.filter((p) => p.published_data?.robotsNoindex).map((p) => (p.slug === 'home' ? '/' : `/${p.slug}`));
  const sections: PlanSection[] = [];
  const pages: Plan['pages'] = [];
  for (const page of [...v1.pages].sort((a, b) => a.nav_order - b.nav_order)) {
    const captured = cap.pages[page.slug];
    if (!captured) throw new Unsupported(`Page "${page.slug}" was not captured`);
    const $ = load(captured.html, null, false);
    markReveals($);
    for (const key of Object.keys(page.published_data || {})) if (!['blocks', 'seoTitle', 'seoDescription', 'robotsNoindex'].includes(key) && !/^__(selectedPalette|customPalette_\w+)$/.test(key) && page.published_data![key]) throw new Unsupported(`${page.slug}: page setting "${key}" is not mapped`);
    const published = (page.published_data?.blocks as Array<{ id: string; type: string; data: Json }>) || [];
    const $blocks = $('[data-block-id]');
    const rendered = $blocks.toArray().map((n) => $(n).attr('data-block-id'));
    if (JSON.stringify(rendered) !== JSON.stringify(published.map((b) => b.id))) throw new Unsupported(`${page.slug}: rendered blocks don't match the published ones`);
    if (JSON.stringify(page.design_data) !== JSON.stringify(page.published_data)) notes.push(`${page.slug}: has draft edits that were never published. The published version was migrated.`);

    // A page can have its own palette; v2 has one per site.
    $blocks.each((_, n) => {
      for (const [k, v] of Object.entries(palette)) {
        const seen = new RegExp(`--${k}:\\s*(#[0-9a-f]{6})`, 'i').exec($(n).attr('style') || '')?.[1];
        if (seen && seen.toLowerCase() !== v.toLowerCase()) throw new Unsupported(`${page.slug}: uses its own ${k} colour ${seen}`);
      }
    });

    const instances: Array<{ id: string; section: string }> = [];
    published.forEach((block, i) => {
      const spec = BLOCKS[block.type];
      if (!spec) throw new Unsupported(`${page.slug}: block type "${block.type}" has no mapping`);
      const $block = $blocks.eq(i) as Cheerio<Element>;
      let key = `${page.slug}-${block.type.replace(/([a-z])([A-Z])/g, '$1-$2').replace(/_/g, '-').toLowerCase()}`.slice(0, 44);
      for (let n = 2; sections.some((s) => s.key === key); n++) key = `${key.replace(/-\d+$/, '')}-${n}`;
      const ctx: Ctx = { $, slug: page.slug, notes, buttons, data: block.data };

      if (block.type === 'hero') spec.convert!($block, ctx); // drops the duplicate copy before fields are read
      if (spec.list) {
        const $list = buildList($, $block, spec.list.id, spec.list.rename);
        if (!$list) throw new Unsupported(`${key}: no items found`);
      }
      $block.find('[data-ks-field]').not('[data-ks],[data-ks-list] *').each((_, n) => {
        if (!$(n).find('[data-ks]').length) bindField($, $(n as Element), camel($(n).attr('data-ks-field')!));
      });
      const extra = block.type === 'hero' ? undefined : spec.convert?.($block, ctx);
      $block.find('.ks-reveal').each((_, n) => { if ($(n).siblings('.ks-reveal').length && ($(n).is('[data-ks-item]') || $(n).parent().is('.grid'))) $(n).parent().attr('data-stagger', ''); });
      if (spec.list) assertUniform($, $block.find('[data-ks-list]') as Cheerio<Element>, `${key}.${spec.list.id}`);

      $block.removeAttr('style');
      const html = finish($, $block, key, buttons, recolor);
      const label = clean($block.find('[data-ks="title"]').first().text()).slice(0, 40);
      sections.push({ key, name: `${spec.name}${label ? ` — ${label}` : ''}`, html, css: '', js: extra?.js || '' });
      instances.push({ id: key, section: key });
    });
    const at = nav.findIndex((n) => n.pageId === page.id);
    pages.push({
      slug: page.slug, title: page.title, navLabel: at >= 0 ? nav[at].label : page.display_name || page.title, inNav: at >= 0, navOrder: at >= 0 ? at + 1 : 0,
      seo: { title: captured.title, description: captured.description }, sections: instances,
    });
  }
  if (JSON.stringify(v1.site.design_data) !== JSON.stringify(pub)) {
    const changed = [...new Set([...Object.keys(v1.site.design_data), ...Object.keys(pub)])].filter((k) => JSON.stringify(v1.site.design_data[k]) !== JSON.stringify(pub[k]));
    notes.push(`Site settings have draft edits that were never published (${changed.join(', ')}). The published version was migrated.`);
  }

  const header = { key: 'site-header', name: 'Header', html: headerHtml, css: '', js: HEADER_JS };
  const footer = { key: 'site-footer', name: 'Footer', html: footerHtml, css: '', js: '' };

  // ── Theme ──
  const font = (v: unknown, fallback: string) => (v ? `'${v}', ${fallback}` : fallback);
  const tokens: ThemeToken[] = [
    { name: 'primary', value: palette.primary, type: 'color', label: 'Primary colour', group: 'Colours', editable: true },
    { name: 'secondary', value: palette.secondary, type: 'color', label: 'Highlight colour', group: 'Colours', editable: true },
    { name: 'accent', value: palette.accent, type: 'color', label: 'Soft background', group: 'Colours', editable: true },
    { name: 'font-title', value: font(pub.titleFont, 'sans-serif'), type: 'font', label: 'Heading font', group: 'Fonts', editable: true },
    { name: 'font-body', value: font(pub.bodyFont, 'sans-serif'), type: 'font', label: 'Body font', group: 'Fonts', editable: true },
  ];
  // Buttons are styled by React ids that change on every render: point those rules at our stable ids.
  const blockCss = [...new Set(Object.keys(cap.pages).sort().flatMap((slug) => cap.pages[slug].styles))].join('\n')
    .replace(/\[data-ks-editable-button\]\s*\[data-ks-editable-button-id="([^"]+)"\]/g, (_, id: string) => `[data-v1-btn="${buttons.get(id) || 'gone'}"]`)
    .replace(/\.template-wrapper\s+/g, 'body ')
    .replace(new RegExp(`font-family:\\s*"${pub.titleFont}",\\s*monospace`, 'g'), 'font-family: var(--font-title)');
  const state = 'is-open is-ready is-in is-long ks-again ks-site-header ks-h-drawer-host';
  const used = usedIn([header, footer, ...sections].map((s) => s.html).join('\n') + `<html><body><main class="${state}"></main></body></html>`);
  const own = MIGRATION_CSS({ bg: 'var(--accent)', body: 'var(--font-body)', title: 'var(--font-title)', header: cap.headerHeight, ms: 600 });
  const global_css = recolor(pruneCss(`${cap.siteCss}\n${blockCss}\n${own}`, used));
  return {
    siteTitle,
    theme: { tokens, fonts: fontsFrom(cap.fontLinks), global_css, global_js: GLOBAL_JS(Number(pub.__animation_staggerMs ?? 150), noindex), platform: { primary: 'primary', secondary: 'secondary', accent: 'accent' } },
    header, footer, sections, pages, notes: [...new Set(notes)],
  };
}

/** Everything the v2 validator would reject, before anything is written. */
export function checkPlan(plan: Plan): { errors: string[]; warnings: string[]; fields: number } {
  const errors: string[] = [];
  const warnings: string[] = [];
  let fields = 0;
  for (const s of [plan.header, plan.footer, ...plan.sections]) {
    const c = compileSection(s.html);
    fields += c.stats.boundFields;
    for (const i of c.issues) (i.level === 'error' ? errors : warnings).push(`${s.key}: ${i.message}${i.snippet ? `  ${i.snippet}` : ''}`);
  }
  const size = Buffer.byteLength(plan.theme.global_css);
  if (size > BUDGETS.globalCssBytes) errors.push(`Global CSS is ${Math.round(size / 1000)}KB (max ${BUDGETS.globalCssBytes / 1000}KB)`);
  return { errors, warnings, fields };
}

if (require.main === module) {
  const root = path.resolve(__dirname, '../..');
  const id = process.argv[2];
  const read = (dir: string) => JSON.parse(fs.readFileSync(`${root}/v1-export/${dir}/${id}.json`, 'utf8'));
  const plan = convertSite(read('sites'), read('capture'));
  const check = checkPlan(plan);
  fs.mkdirSync(`${root}/v1-export/plan`, { recursive: true });
  fs.writeFileSync(`${root}/v1-export/plan/${id}.json`, JSON.stringify(plan, null, 1));
  console.log(`${plan.pages.length} pages, ${plan.sections.length} sections, ${check.fields} editable fields, global CSS ${(Buffer.byteLength(plan.theme.global_css) / 1000).toFixed(1)}KB`);
  for (const p of plan.pages) console.log(`  /${p.slug === 'home' ? '' : p.slug}${p.inNav ? '' : ' (not in menu)'}: ${p.sections.map((s) => s.section).join(', ')}`);
  for (const n of plan.notes) console.log('note:', n);
  for (const w of check.warnings) console.log('warning:', w);
  for (const e of check.errors) console.log('ERROR:', e);
  process.exit(check.errors.length ? 1 : 0);
}
