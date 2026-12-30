/**
 * A v2 site's chatbot: how it introduces itself, how it behaves, and the extra
 * knowledge written for it (custom context). What the site itself says is
 * collected automatically (./knowledge.ts); this is only for what it doesn't.
 *
 * Agents set it over MCP, owners in Admin → Chat. As with page content, agents
 * never overwrite what the owner set unless the human asked (force).
 * Changes apply to the live chatbot right away; there is no draft of them.
 */
import type { ChatbotPublic, SiteBundle } from '../types';
import type { Db } from '../store';
import { loadSiteRow, logActivity } from '../store';
import { OpError, type OpsContext } from '../ops';
import { featuresIn } from '../collections';
import { moderate } from '../posts';
import { toPlainText } from '../sanitize';
import { defaultChat } from './markup';

export const CHAT_LIMITS = {
  name: 60,
  welcome: 400,
  suggestions: 6,
  suggestion: 100,
  instructions: 4000,
  knowledgeEntries: 60,
  knowledgeTitle: 200,
  knowledgeContent: 6000,
  /** All entries together: they are always read in full by the bot, so this is part of its cost per answer. */
  knowledgeTotal: 40_000,
};

export interface ChatbotRow {
  site_id: string;
  enabled: boolean;
  name: string | null;
  welcome: string | null;
  suggestions: string[];
  instructions: string | null;
  owner_edited: string[];
}

export interface KnowledgeEntry {
  id: string;
  title: string;
  content: string;
  source: 'owner' | 'agent';
  updated_at?: string;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []);

/** The stored settings, or null when nothing has been set. Throws when they can't be read. */
export async function loadChatbot(db: Db, siteId: string): Promise<ChatbotRow | null> {
  const { data, error } = await db.from('v2_chatbots').select('*').eq('site_id', siteId).maybeSingle();
  if (error) throw new Error(`Could not load the chatbot: ${error.message}`);
  if (!data) return null;
  return { ...data, enabled: data.enabled !== false, suggestions: strings(data.suggestions), owner_edited: strings(data.owner_edited) } as ChatbotRow;
}

export async function loadKnowledge(db: Db, siteId: string): Promise<KnowledgeEntry[]> {
  const { data, error } = await db
    .from('v2_chatbot_knowledge')
    .select('id, title, content, source, updated_at')
    .eq('site_id', siteId)
    .order('created_at', { ascending: true })
    .limit(CHAT_LIMITS.knowledgeEntries);
  if (error) throw new Error(`Could not load the chatbot's knowledge: ${error.message}`);
  return (data || []) as KnowledgeEntry[];
}

/** Starter questions for a site that hasn't set any, from what it actually offers. */
function defaultSuggestions(bundle: SiteBundle): string[] {
  const features = featuresIn(Object.values(bundle.sections).map((s) => s.html));
  const hours = (bundle.site.businessProfile as { openingHours?: unknown } | null)?.openingHours;
  return [
    features.booking ? 'How do I book?' : 'What do you offer?',
    features.ecommerce ? 'What do you sell?' : '',
    Array.isArray(hours) && hours.length ? 'When are you open?' : 'How can I contact you?',
  ].filter(Boolean);
}

/** What visitors see, with sensible defaults, so a chatbot works before anyone configures it. */
export function publicChatbot(bundle: SiteBundle, row: ChatbotRow | null): ChatbotPublic {
  const defaults = defaultChat(bundle);
  return {
    enabled: row?.enabled !== false,
    name: row?.name || defaults.name,
    welcome: row?.welcome || defaults.welcome,
    suggestions: row?.suggestions.length ? row.suggestions : defaultSuggestions(bundle),
  };
}

/** For rendering pages. If the settings can't be read, the page still renders, with the chatbot off. */
export async function publicChatbotFor(db: Db, bundle: SiteBundle): Promise<ChatbotPublic> {
  try {
    return publicChatbot(bundle, await loadChatbot(db, bundle.site.id));
  } catch (e) {
    console.error('[chatbot]', e);
    return { ...publicChatbot(bundle, null), enabled: false };
  }
}

export interface ChatbotInput {
  enabled?: boolean;
  name?: string | null;
  welcome?: string | null;
  suggestions?: string[] | null;
  instructions?: string | null;
  /** Entries to add, or change when they carry an id or the title of an existing one. */
  knowledge?: Array<{ id?: string; title?: string; content?: string }>;
  remove_knowledge?: string[];
}

/** Plain text, keeping line breaks (knowledge is read by the model, never rendered as HTML). */
function text(value: unknown, max: number, field: string): string {
  const clean = String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => toPlainText(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (clean.length > max) throw new OpError(`${field} is ${clean.length} characters; the limit is ${max}`);
  return clean;
}

const FIELDS = ['enabled', 'name', 'welcome', 'suggestions', 'instructions'] as const;
type Field = (typeof FIELDS)[number];

/**
 * Save chatbot settings and knowledge. `asOwner`: the change comes from the owner
 * (Admin), so it is protected from agents; otherwise owner-set values are skipped
 * and reported unless `force`.
 */
export async function opConfigureChatbot(ctx: OpsContext, input: ChatbotInput, opts: { asOwner?: boolean; force?: boolean } = {}) {
  const asOwner = !!opts.asOwner;
  const [site, row, knowledge] = await Promise.all([loadSiteRow(ctx.db, ctx.siteId), loadChatbot(ctx.db, ctx.siteId), loadKnowledge(ctx.db, ctx.siteId)]);
  if (!site) throw new OpError('Site not found', 404);

  // ── Settings ──
  const next: Partial<Record<Field, unknown>> = {};
  if (input.enabled !== undefined) next.enabled = !!input.enabled;
  if (input.name !== undefined) next.name = text(input.name, CHAT_LIMITS.name, 'name').replace(/\n+/g, ' ') || null;
  if (input.welcome !== undefined) next.welcome = text(input.welcome, CHAT_LIMITS.welcome, 'welcome') || null;
  if (input.instructions !== undefined) next.instructions = text(input.instructions, CHAT_LIMITS.instructions, 'instructions') || null;
  if (input.suggestions !== undefined) {
    const list = strings(input.suggestions || []).map((s) => text(s, CHAT_LIMITS.suggestion, 'A suggestion').replace(/\n+/g, ' ')).filter(Boolean);
    if (list.length > CHAT_LIMITS.suggestions) throw new OpError(`At most ${CHAT_LIMITS.suggestions} suggestions`);
    next.suggestions = list;
  }

  const current: Record<Field, unknown> = {
    enabled: row?.enabled !== false, name: row?.name ?? null, welcome: row?.welcome ?? null, suggestions: row?.suggestions ?? [], instructions: row?.instructions ?? null,
  };
  const owned = new Set(row?.owner_edited || []);
  const saved: string[] = [];
  const skipped: Array<{ field: string; reason: string }> = [];
  const patch: Partial<Record<Field, unknown>> = {};
  for (const field of FIELDS) {
    if (!(field in next) || JSON.stringify(next[field]) === JSON.stringify(current[field])) continue;
    if (!asOwner && owned.has(field) && !opts.force) {
      skipped.push({ field, reason: 'skipped_owner_edit' });
      continue;
    }
    patch[field] = next[field];
    saved.push(field);
    if (!asOwner) continue;
    // Clearing a field hands it back: the default applies, and an agent may fill it in again.
    const cleared = next[field] === null || (Array.isArray(next[field]) && !(next[field] as unknown[]).length);
    if (cleared) owned.delete(field);
    else owned.add(field);
  }

  // ── Knowledge ──
  const remove = new Set(strings(input.remove_knowledge || []));
  const upserts: Array<{ existing: KnowledgeEntry | null; title: string; content: string }> = [];
  for (const id of [...remove]) {
    const entry = knowledge.find((k) => k.id === id);
    if (!entry) throw new OpError(`Knowledge entry ${id} not found`, 404);
    if (!asOwner && entry.source === 'owner' && !opts.force) {
      skipped.push({ field: `knowledge "${entry.title}"`, reason: 'skipped_owner_edit' });
      remove.delete(id);
    }
  }
  for (const [i, k] of (Array.isArray(input.knowledge) ? input.knowledge : []).filter((k) => k && typeof k === 'object').entries()) {
    const title = k.title === undefined ? undefined : text(k.title, CHAT_LIMITS.knowledgeTitle, `knowledge[${i}].title`).replace(/\n+/g, ' ');
    const content = k.content === undefined ? undefined : text(k.content, CHAT_LIMITS.knowledgeContent, `knowledge[${i}].content`);
    const existing = k.id
      ? knowledge.find((e) => e.id === k.id) || null
      : knowledge.find((e) => !remove.has(e.id) && e.title.toLowerCase() === (title || '').toLowerCase()) || null;
    if (k.id && !existing) throw new OpError(`Knowledge entry ${k.id} not found`, 404);
    const merged = { existing, title: title ?? existing?.title ?? '', content: content ?? existing?.content ?? '' };
    if (!merged.title || !merged.content) throw new OpError(`knowledge[${i}] needs a title and content`);
    if (existing && merged.title === existing.title && merged.content === existing.content) continue;
    if (existing && !asOwner && existing.source === 'owner' && !opts.force) {
      skipped.push({ field: `knowledge "${existing.title}"`, reason: 'skipped_owner_edit' });
      continue;
    }
    upserts.push(merged);
  }

  const changedIds = new Set(upserts.map((u) => u.existing?.id).filter(Boolean));
  const kept = knowledge.filter((k) => !remove.has(k.id) && !changedIds.has(k.id));
  const total = [...kept, ...upserts].reduce((n, k) => n + k.title.length + k.content.length, 0);
  if (kept.length + upserts.length > CHAT_LIMITS.knowledgeEntries) throw new OpError(`At most ${CHAT_LIMITS.knowledgeEntries} knowledge entries`);
  if (total > CHAT_LIMITS.knowledgeTotal) {
    throw new OpError(`The knowledge entries add up to ${total} characters; the limit is ${CHAT_LIMITS.knowledgeTotal}. Leave out what the site already says: the bot reads every public page by itself.`);
  }

  const written = [
    patch.name, patch.welcome, patch.instructions, ...(Array.isArray(patch.suggestions) ? patch.suggestions : []),
    ...upserts.flatMap((u) => [u.title, u.content]),
  ].filter(Boolean).join('\n\n');
  if (written && site.user_id) await moderate(ctx, site.user_id, written, 'chatbot text');

  // ── Write ──
  const now = new Date().toISOString();
  if (saved.length) {
    const { error } = await ctx.db.from('v2_chatbots').upsert({ site_id: ctx.siteId, ...patch, owner_edited: [...owned], updated_at: now }, { onConflict: 'site_id' });
    if (error) throw new OpError(`Could not save the chatbot: ${error.message}`, 500);
  }
  for (const id of remove) {
    const { error } = await ctx.db.from('v2_chatbot_knowledge').delete().eq('id', id).eq('site_id', ctx.siteId);
    if (error) throw new OpError(`Could not remove knowledge: ${error.message}`, 500);
  }
  const source = asOwner ? 'owner' : 'agent';
  for (const u of upserts) {
    const values = { title: u.title, content: u.content, source, updated_at: now };
    const { error } = u.existing
      ? await ctx.db.from('v2_chatbot_knowledge').update(values).eq('id', u.existing.id).eq('site_id', ctx.siteId)
      : await ctx.db.from('v2_chatbot_knowledge').insert({ site_id: ctx.siteId, ...values });
    if (error) throw new OpError(`Could not save knowledge "${u.title}": ${error.message}`, 500);
  }
  if (saved.length || upserts.length || remove.size) {
    await logActivity(ctx.db, ctx.siteId, ctx.actor, 'configure_chatbot', { fields: saved, knowledge_saved: upserts.length, knowledge_removed: remove.size });
  }
  return { saved, knowledge_saved: upserts.map((u) => u.title), knowledge_removed: remove.size, ...(skipped.length ? { skipped } : {}) };
}
