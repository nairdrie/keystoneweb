/**
 * Everything a v2 site's chatbot knows, as one text document:
 * business details, the owner's and agent's own notes, every public page in
 * full, and live services, booking hours, products, shipping, memberships and
 * blog posts. Collected from the site itself, so it is right without setup and
 * stays right as the site changes.
 *
 * Only what a signed-out visitor could see goes in: the bot repeats what it
 * knows to anyone. Members-only pages and sections, drafts, archived records
 * and exact stock counts stay out.
 */
import type { SectionRecord, SiteBundle } from '../types';
import { GLOBAL_INSTANCE_FOOTER, GLOBAL_INSTANCE_HEADER } from '../types';
import type { Db } from '../store';
import { load } from 'cheerio';
import { effectiveAudience, pagePath, renderInstance } from '../render';
import { fetchCollections, formatDuration, formatMoney } from '../collections';
import { htmlToText } from './html-text';
import type { KnowledgeEntry } from './settings';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Whole document, in characters (about 30K tokens). Everything normally fits; a
 * very large site is trimmed from the bottom of this list up, and the coverage
 * report says what was cut. Keeps an answer to a fraction of a cent.
 */
export const KNOWLEDGE_BUDGET = 120_000;
const PAGE_MAX = 14_000;
const SECTION_MAX = { pages: 60_000, services: 20_000, products: 25_000 };

export interface KnowledgePart {
  /** What it is, e.g. "Page: About" */
  label: string;
  path?: string;
  chars: number;
  /** Set when part of it didn't fit. */
  trimmed?: boolean;
}

export interface SiteKnowledge {
  text: string;
  chars: number;
  timezone: string;
  parts: KnowledgePart[];
  /** Public things deliberately or necessarily left out, in plain words. */
  notes: string[];
}

export async function buildKnowledge(db: Db, siteId: string, bundle: SiteBundle, entries: KnowledgeEntry[]): Promise<SiteKnowledge> {
  const [collections, servicesRes, productsRes, bookingRes, hoursRes, blockedRes, shippingRes, packagesRes, postsRes] = await Promise.all([
    fetchCollections(db, siteId, new Set(['products', 'services', 'posts'])),
    db.from('booking_services').select('*').eq('site_id', siteId).eq('is_active', true).eq('status', 'published').limit(200),
    db.from('products').select('*').eq('site_id', siteId).eq('is_active', true).eq('status', 'published').limit(200),
    db.from('booking_settings').select('*').eq('site_id', siteId).maybeSingle(),
    db.from('booking_availability').select('*').eq('site_id', siteId),
    db.from('booking_blocked_dates').select('blocked_date').eq('site_id', siteId),
    db.from('shipping_zones').select('*').eq('site_id', siteId).order('sort_order', { ascending: true }),
    db.from('membership_packages').select('*').eq('site_id', siteId).eq('is_archived', false).order('sort_order', { ascending: true }),
    db.from('blog_posts').select('id, content').eq('site_id', siteId).eq('is_published', true).eq('is_archived', false).order('published_at', { ascending: false, nullsFirst: false }).limit(100),
  ]);
  const booking = (bookingRes.data || null) as Row | null;
  const doc = new KnowledgeDoc();

  // ── The business ──
  doc.add('Business details', businessText(bundle));

  // ── Custom context ──
  if (entries.length) {
    doc.add('Extra knowledge (from the owner)', `# Extra knowledge from the business\nWhere this differs from a page below, this is right.\n\n${entries.map((k) => `## ${k.title}\n${k.content}`).join('\n\n')}`);
  }

  // ── Services and booking ──
  const serviceRows = new Map(((servicesRes.data || []) as Row[]).map((r) => [String(r.id), r]));
  const services = collections.services || [];
  if (services.length) {
    doc.add('Services', [
      '# Services (book online at /book)',
      ...services.map((s) => {
        const options = Array.isArray(serviceRows.get(s.id)?.options) ? (serviceRows.get(s.id)!.options as Row[]) : [];
        return line([
          `- [${s.name}](${s.url})`,
          s.duration, s.price || 'price not listed', s.compare_price ? `was ${s.compare_price}` : '',
          options.length ? `options: ${options.map((o) => optionText(o, serviceRows.get(s.id)?.currency)).filter(Boolean).join('; ')}` : '',
        ], full(serviceRows.get(s.id)?.description, 1500));
      }),
    ].join('\n'), { max: SECTION_MAX.services });
    const text = bookingText(booking, (hoursRes.data || []) as Row[], (blockedRes.data || []) as Row[]);
    if (text) doc.add('Booking hours and rules', text);
  }

  // ── Pages ──
  let pagesLeft = SECTION_MAX.pages;
  const header = chromeText(bundle, 'header');
  const footer = chromeText(bundle, 'footer');
  if (header || footer) doc.add('Header and footer', `# On every page\n${[header, footer].filter(Boolean).join('\n')}`, { max: 4000 });
  const membersPages: string[] = [];
  for (const page of bundle.pages) {
    if (page.template === 'post') continue;
    if (page.access) {
      membersPages.push(page.display_name || page.title);
      // A members-only page may still have sections for everyone; only those are read below.
      if (!page.instances.some((i) => effectiveAudience(page, i) !== 'members')) continue;
    }
    const body = page.instances
      .filter((i) => !i.hidden && effectiveAudience(page, i) !== 'members')
      .map((i) => {
        const section = bundle.sections[i.section];
        return section ? htmlToText(renderInstance(bundle, withoutCollections(section), i, page, 'published')) : '';
      })
      .filter(Boolean)
      .join('\n\n');
    if (!body) continue;
    const title = page.display_name || page.title;
    const text = `# Page: ${title} (${pagePath(page)})\n${page.seo.description ? `Summary: ${page.seo.description}\n` : ''}${body}`;
    pagesLeft -= doc.add(`Page: ${title}`, text, { path: pagePath(page), max: Math.min(PAGE_MAX, Math.max(0, pagesLeft)) });
  }

  // ── Store ──
  const productRows = new Map(((productsRes.data || []) as Row[]).map((r) => [String(r.id), r]));
  const products = collections.products || [];
  if (products.length) {
    // The longer the catalogue, the shorter each description, so every product is at least named and priced.
    const each = Math.max(0, Math.min(800, Math.floor(SECTION_MAX.products / products.length) - 160));
    doc.add('Products', [
      '# Products',
      ...products.map((p) => {
        const row = productRows.get(p.id) || {};
        const choices = [...(Array.isArray(row.variants) ? row.variants : []), ...(Array.isArray(row.options) ? row.options : [])] as Row[];
        return line([
          `- [${p.name}](${p.url})`, p.price, p.compare_price ? `was ${p.compare_price}` : '', p.category, p.brand,
          p.in_stock ? '' : 'SOLD OUT',
          choices.map((c) => choiceText(c, row.currency)).filter(Boolean).join('; '),
        ], full(row.description, each));
      }),
    ].join('\n'), { max: SECTION_MAX.products });
    const shipping = shippingText((shippingRes.data || []) as Row[]);
    if (shipping) doc.add('Shipping', shipping);
  }

  // ── Memberships ──
  const packages = ((packagesRes.data || []) as Row[]).filter((p) => p.is_active !== false);
  if (packages.length) {
    doc.add('Memberships', [
      '# Memberships (join at /signup, members sign in at /signin)',
      ...packages.map((p) => {
        const paid = Number(p.price_cents) > 0;
        const per = p.billing_interval === 'month' ? ' per month' : p.billing_interval === 'year' ? ' per year' : p.billing_interval === 'one_time' ? ' once' : '';
        return line([
          `- [${p.name}](/signup?package=${p.id})`, paid ? `${formatMoney(p.price_cents, p.currency)}${per}` : 'free',
          Number(p.trial_days) > 0 ? `${p.trial_days}-day free trial` : '',
          Array.isArray(p.features) && p.features.length ? `includes: ${p.features.join('; ')}` : '',
        ], full(p.description, 1000));
      }),
    ].join('\n'));
  }
  if (membersPages.length) {
    doc.add('Members area', `# Members area\nThese pages are for signed-in members only, and you can't see them: ${membersPages.join(', ')}. Members sign in at [Sign in](/signin).`);
    doc.notes.push(`Members-only pages are never shared with the chatbot: ${membersPages.join(', ')}.`);
  }

  // ── Blog: every title and summary, then as many full articles as fit ──
  const posts = collections.posts || [];
  if (posts.length) {
    doc.add('Blog posts', ['# Blog posts, newest first', ...posts.map((p) => line([`- [${p.title}](${p.url})`, p.date], p.excerpt))].join('\n'), { max: 20_000 });
    const bodies = new Map(((postsRes.data || []) as Row[]).map((r) => [String(r.id), r.content]));
    let left = 0;
    for (const p of posts) {
      const body = htmlToText(String(bodies.get(p.id) || ''));
      if (!body || body.length <= p.excerpt.length + 20) continue;
      const text = `# Article: ${p.title} (${p.url})\n${body}`;
      if (doc.room < Math.min(text.length, 1500)) { left++; continue; }
      doc.add(`Article: ${p.title}`, text, { path: p.url, max: 12_000 });
    }
    if (left) doc.notes.push(`${left} older article${left === 1 ? ' is' : 's are'} known by title and summary only (the chatbot reads up to ${KNOWLEDGE_BUDGET / 1000}K characters).`);
  }

  const trimmed = doc.parts.filter((p) => p.trimmed).map((p) => p.label);
  if (trimmed.length) doc.notes.push(`Too long to read in full: ${trimmed.join(', ')}. Put anything important that was cut in the chatbot's knowledge.`);
  return { text: doc.text(), chars: doc.size, timezone: String(booking?.timezone || 'America/Toronto'), parts: doc.parts, notes: doc.notes };
}

/** Collects the parts in order of importance, within the budget. */
class KnowledgeDoc {
  parts: KnowledgePart[] = [];
  notes: string[] = [];
  size = 0;
  private chunks: string[] = [];

  get room(): number { return KNOWLEDGE_BUDGET - this.size; }

  add(label: string, text: string, opts: { path?: string; max?: number } = {}): number {
    const max = Math.max(0, Math.min(this.room, opts.max ?? Infinity));
    const clean = text.trim();
    const kept = clean.length > max ? cut(clean, max) : clean;
    if (kept) {
      this.chunks.push(kept);
      this.size += kept.length + 2;
    }
    this.parts.push({ label, ...(opts.path ? { path: opts.path } : {}), chars: kept.length, ...(kept.length < clean.length ? { trimmed: true } : {}) });
    return kept.length;
  }

  text(): string { return this.chunks.join('\n\n'); }
}

function cut(text: string, max: number): string {
  if (max < 200) return '';
  const slice = text.slice(0, max - 20);
  const at = slice.lastIndexOf('\n');
  return `${at > max / 2 ? slice.slice(0, at) : slice}\n(continues)`;
}

/** Live lists are described once under Services / Products / Blog, not repeated on each page that shows them. */
function withoutCollections(section: SectionRecord): SectionRecord {
  if (!/data-ks-collection/.test(section.html)) return section;
  const $ = load(section.html, null, false);
  $('[data-ks-collection]').each((_, el) => {
    const kind = $(el).attr('data-ks-collection');
    $(el).replaceWith(kind === 'post' ? '' : `<p data-ks-static>(This page lists the ${kind === 'posts' ? 'blog posts' : kind}.)</p>`);
  });
  return { ...section, html: $.html() };
}

function chromeText(bundle: SiteBundle, slot: 'header' | 'footer'): string {
  const key = slot === 'header' ? bundle.theme.header_section : bundle.theme.footer_section;
  const section = key ? bundle.sections[key] : null;
  if (!section) return '';
  const id = slot === 'header' ? GLOBAL_INSTANCE_HEADER : GLOBAL_INSTANCE_FOOTER;
  return htmlToText(renderInstance(bundle, withoutCollections(section), { id, section: section.key }, null, 'published'));
}

function businessText(bundle: SiteBundle): string {
  const bp = (bundle.site.businessProfile || {}) as Row;
  const address = [bp.streetAddress, bp.addressLocality, bp.addressRegion, bp.postalCode, bp.addressCountry].filter((x) => x && String(x).trim()).join(', ');
  const rows: Array<[string, unknown]> = [
    ['Name', bundle.site.title],
    ['Legal name', bp.legalName && bp.legalName !== bundle.site.title ? bp.legalName : ''],
    ['Phone', bp.telephone],
    ['Email', bundle.site.contactEmail],
    ['Address', address],
    ['Opening hours', Array.isArray(bp.openingHours) ? bp.openingHours.join('; ') : ''],
    ['Price range', bp.priceRange],
    ['Website', bundle.site.domain ? `https://${bundle.site.domain}` : ''],
  ];
  return `# The business\n${rows.filter(([, v]) => v && String(v).trim()).map(([k, v]) => `${k}: ${v}`).join('\n')}`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function bookingText(settings: Row | null, availability: Row[], blocked: Row[]): string {
  const hours = availability
    .filter((a) => a.is_active !== false)
    .sort((a, b) => a.day_of_week - b.day_of_week)
    .map((a) => `- ${DAYS[a.day_of_week] || a.day_of_week}: ${String(a.start_time).slice(0, 5)} to ${String(a.end_time).slice(0, 5)}`);
  const today = new Date().toISOString().slice(0, 10);
  const closed = blocked.map((b) => String(b.blocked_date)).filter((d) => d >= today).sort().slice(0, 40);
  if (!hours.length && !settings) return '';
  return [
    '# Online booking',
    'Exact open times are on the booking page, [Book](/book). You can\'t see the calendar or make a booking yourself.',
    ...(hours.length ? [`Appointments are offered (${settings?.timezone || 'local time'}):`, ...hours] : []),
    settings?.max_advance_days ? `Bookings open up to ${settings.max_advance_days} days ahead.` : '',
    settings?.cancellation_notice_hours ? `Cancel at least ${settings.cancellation_notice_hours} hours before.` : '',
    closed.length ? `Closed for bookings on: ${closed.join(', ')}` : '',
  ].filter(Boolean).join('\n');
}

function shippingText(zones: Row[]): string {
  const rows = zones.filter((z) => !z.is_archived).map((z) => {
    const where = [...(Array.isArray(z.regions) ? z.regions : []), ...(Array.isArray(z.countries) ? z.countries : [])].join(', ');
    const rate = z.is_local_pickup ? 'local pickup' + (Number(z.rate_cents) ? ` ${formatMoney(z.rate_cents)}` : ', free')
      : z.rate_type === 'free' ? 'free'
        : z.rate_type === 'free_above' ? `${formatMoney(z.rate_cents)}, free over ${formatMoney(z.free_threshold_cents)}`
          : z.rate_type === 'carrier' ? 'calculated at checkout'
            : formatMoney(z.rate_cents);
    return `- ${z.name}${where ? ` (${where})` : ''}: ${rate}`;
  });
  return rows.length ? `# Shipping\n${rows.join('\n')}` : '';
}

function optionText(option: Row, currency?: string): string {
  const name = option?.name || option?.label;
  if (!name) return '';
  return [name, formatDuration(option.duration_minutes), Number(option.price_cents) > 0 ? `${option.price_type === 'addon' ? '+' : ''}${formatMoney(option.price_cents, currency)}` : ''].filter(Boolean).join(', ');
}

/** Product variants ({ name, options: [text] }) and options ({ name, values: [{ label, priceModifierCents }] }). */
function choiceText(choice: Row, currency?: string): string {
  const values = Array.isArray(choice?.options) ? choice.options : Array.isArray(choice?.values) ? choice.values : [];
  const labels = values
    .map((v: unknown) => {
      if (typeof v === 'string') return v;
      const o = (v || {}) as Row;
      const extra = Number(o.priceModifierCents) || 0;
      const label = o.label || o.name || '';
      return label && extra ? `${label} (${extra > 0 ? '+' : '-'}${formatMoney(Math.abs(extra), currency)})` : label;
    })
    .filter(Boolean);
  return labels.length ? `${choice.name || 'Choices'}: ${labels.join(', ')}` : '';
}

function full(value: unknown, max: number): string {
  const text = htmlToText(String(value ?? '')).replace(/\s+/g, ' ');
  return text.length > max ? (max > 20 ? `${text.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : '') : text;
}

function line(facts: Array<string | undefined>, description: string): string {
  return `${facts.filter(Boolean).join(' · ')}${description ? `. ${description}` : ''}`;
}
