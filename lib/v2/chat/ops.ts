/** Chatbot operations shared by the MCP tools and Admin → Chat. */
import type { SiteBundle } from '../types';
import { loadDraftBundle, loadRelease, loadSiteRow } from '../store';
import { OpError, opPageSections, opPutSection, type OpsContext } from '../ops';
import { loadChatbotContext, MESSAGE_MAX } from './answer';
import { chatUsage, sendChatMessage, unansweredQuestions, visitorHash } from './conversations';
import { buildKnowledge } from './knowledge';
import { chatPlacement, CHAT_ROOT_RE, chromeUsesChat, pageUsesChat, usesChat } from './markup';
import { loadChatbot, loadKnowledge, publicChatbot } from './settings';

export function chatbotApiKey(): string | null {
  return process.env.CHATBOT_API_KEY || process.env.AI_BUILDER_API_KEY || null;
}

async function draftOrThrow(ctx: OpsContext): Promise<SiteBundle> {
  const bundle = await loadDraftBundle(ctx.db, ctx.siteId);
  if (!bundle) throw new OpError('Site not found', 404);
  return bundle;
}

async function liveBundle(ctx: OpsContext): Promise<{ bundle: SiteBundle | null; ownerId: string | null }> {
  const site = await loadSiteRow(ctx.db, ctx.siteId);
  if (!site) throw new OpError('Site not found', 404);
  const live = site.is_published && site.v2_release_id ? await loadRelease(ctx.db, site.v2_release_id) : null;
  return { bundle: live, ownerId: site.user_id };
}

/** Everything about a site's chatbot: where it is, how it's set up, what it knows and what it couldn't answer. */
export async function opGetChatbot(ctx: OpsContext) {
  const [draft, live, row, knowledge, unanswered] = await Promise.all([
    draftOrThrow(ctx), liveBundle(ctx), loadChatbot(ctx.db, ctx.siteId), loadKnowledge(ctx.db, ctx.siteId), unansweredQuestions(ctx.db, ctx.siteId),
  ]);
  const [known, usage] = await Promise.all([
    buildKnowledge(ctx.db, ctx.siteId, live.bundle || draft, knowledge),
    chatUsage(ctx.db, ctx.siteId, live.ownerId),
  ]);
  const shown = publicChatbot(draft, row);
  return {
    enabled: shown.enabled,
    on_draft: chatPlacement(draft),
    on_live_site: live.bundle ? chatPlacement(live.bundle) : null,
    settings: {
      name: shown.name,
      welcome: shown.welcome,
      suggestions: shown.suggestions,
      instructions: row?.instructions || '',
      using_defaults: [!row?.name && 'name', !row?.welcome && 'welcome', !row?.suggestions.length && 'suggestions'].filter(Boolean),
      set_by_owner: row?.owner_edited || [],
    },
    knowledge,
    knows: { from: live.bundle ? 'live site' : 'draft', characters: known.chars, parts: known.parts, ...(known.notes.length ? { notes: known.notes } : {}) },
    unanswered_questions: unanswered,
    answers_this_month: usage,
  };
}

const INLINE_SECTION = {
  key: 'chatbot-inline',
  name: 'Ask a question',
  html: `<section class="ask">
  <div class="ask__copy">
    <h2 data-ks="title">Have a question?</h2>
    <p data-ks="intro">Ask our assistant about what we do, prices, hours or anything else on this site.</p>
  </div>
  <div data-ks-chat="inline"></div>
</section>`,
  css: `.ask{max-width:44rem;margin:0 auto;padding:clamp(3rem,8vw,6rem) 1.25rem}
.ask__copy{margin-bottom:1.5rem;text-align:center}`,
};

/**
 * Put Keystone's ready-made chatbot on the draft. Without pages, a bubble goes in
 * the footer, so it is on every page. Pages that already have a chat are left alone.
 */
export async function opAddChatbot(ctx: OpsContext, input: { style?: string; pages?: string[]; position?: string } = {}) {
  const style = input.style === 'inline' ? 'inline' : 'bubble';
  const pages = Array.isArray(input.pages) ? input.pages.map(String).filter(Boolean) : [];
  const bundle = await draftOrThrow(ctx);
  if (style === 'inline' && !pages.length) throw new OpError('Choose the pages for an in-page chat, e.g. pages: ["contact"]');
  const missing = pages.filter((slug) => !bundle.pages.some((p) => p.slug === slug));
  if (missing.length) throw new OpError(`No such page: ${missing.join(', ')}`, 404);

  const tag = `<div data-ks-chat${input.position === 'left' ? ' data-ks-chat-position="left"' : ''}></div>`;
  const chromeKey = bundle.theme.footer_section || bundle.theme.header_section;
  const chrome = chromeKey ? bundle.sections[chromeKey] : null;

  if (!pages.length && chrome) {
    if (chromeUsesChat(bundle)) return { added_to: [], already_on: 'every page', chatbot: chatPlacement(bundle) };
    await opPutSection(ctx, { key: chrome.key, name: chrome.name, html: `${chrome.html}\n${tag}`, css: chrome.css, js: chrome.js, expected_version: chrome.version });
  } else {
    const section = style === 'inline' ? INLINE_SECTION : { key: 'chatbot', name: 'Chatbot', html: tag, css: '' };
    if (!CHAT_ROOT_RE.test(bundle.sections[section.key]?.html || '')) await opPutSection(ctx, section);
    for (const page of bundle.pages) {
      if (pages.length && !pages.includes(page.slug)) continue;
      const has = style === 'inline' ? page.instances.some((i) => !i.hidden && usesChat(bundle.sections[i.section]?.html)) : pageUsesChat(bundle, page);
      if (!has) await opPageSections(ctx, { page: page.slug, action: 'add', section: section.key });
    }
  }
  const after = await draftOrThrow(ctx);
  const before = chatPlacement(bundle);
  const now = chatPlacement(after);
  return { added_to: now.every_page && !before.every_page ? 'every page' : now.pages.filter((p) => !before.pages.includes(p)), chatbot: now, note: 'This is on the draft; publish to put it on the live site.' };
}

/** Ask the chatbot something, as a visitor would. Answers here don't count towards the site's allowance. */
export async function opAskChatbot(ctx: OpsContext, input: { question: string; conversation_id?: string; source?: string; page?: string }) {
  const question = String(input.question || '').trim();
  if (!question) throw new OpError('question is required');
  if (question.length > MESSAGE_MAX) throw new OpError(`Keep the question under ${MESSAGE_MAX} characters`);
  const apiKey = chatbotApiKey();
  if (!apiKey) throw new OpError('The chatbot can\'t answer here: this Keystone server has no AI key set.', 503);

  const live = await liveBundle(ctx);
  const useLive = input.source === 'live' || (input.source !== 'draft' && !!live.bundle);
  if (useLive && !live.bundle) throw new OpError('This site is not published yet. Use source: "draft".');
  const bundle = useLive ? live.bundle! : await draftOrThrow(ctx);
  const context = await loadChatbotContext(ctx.db, ctx.siteId, bundle);
  const result = await sendChatMessage({
    db: ctx.db, siteId: ctx.siteId, ownerId: live.ownerId, apiKey, channel: 'test', visitor: visitorHash(`test:${ctx.actor.label}`, ctx.siteId),
    message: question, conversationId: input.conversation_id, path: input.page || '/', context,
  });
  if (!result.ok) {
    throw new OpError(result.reason === 'error' ? 'The chatbot could not answer just now. Try again.' : 'That is the limit of test questions for today (100 per site).', result.reason === 'error' ? 502 : 429);
  }
  return {
    answer: result.text,
    /** False when the site's knowledge didn't cover the question. */
    answered: !result.unanswered,
    conversation_id: result.conversationId,
    answered_from: useLive ? 'live site' : 'draft',
  };
}
