/**
 * Where a v2 site uses its chatbot: data-ks-chat in section markup, or ks.chat
 * in section / global JS. No dependencies, so the renderer can use it.
 */
import type { ChatbotPublic, PageRecord, SiteBundle } from '../types';

/** The chat root itself: data-ks-chat, not data-ks-chat-log and friends. */
export const CHAT_ROOT_RE = /\sdata-ks-chat(?=[\s=/>])/;
const CHAT_API_RE = /\bks\.chat\b/;

export function usesChat(code: string | null | undefined): boolean {
  return !!code && (CHAT_ROOT_RE.test(code) || CHAT_API_RE.test(code));
}

function sectionUsesChat(bundle: SiteBundle, key: string | null | undefined): boolean {
  const s = key ? bundle.sections[key] : null;
  return !!s && (usesChat(s.html) || usesChat(s.js));
}

/** Chat in the header, footer or global JS is on every page (and Keystone's cart, booking and member pages). */
export function chromeUsesChat(bundle: SiteBundle): boolean {
  return usesChat(bundle.theme.global_js) || sectionUsesChat(bundle, bundle.theme.header_section) || sectionUsesChat(bundle, bundle.theme.footer_section);
}

export function pageUsesChat(bundle: SiteBundle, page: Pick<PageRecord, 'instances'> | null): boolean {
  return chromeUsesChat(bundle) || !!page?.instances.some((i) => !i.hidden && sectionUsesChat(bundle, i.section));
}

/** Which pages have the chatbot, for agents and the owner. */
export function chatPlacement(bundle: SiteBundle): { every_page: boolean; pages: string[] } {
  const everyPage = chromeUsesChat(bundle);
  return { every_page: everyPage, pages: bundle.pages.filter((p) => everyPage || pageUsesChat(bundle, p)).map((p) => p.slug) };
}

export function siteUsesChat(bundle: SiteBundle): boolean {
  return chromeUsesChat(bundle) || bundle.pages.some((p) => pageUsesChat(bundle, p));
}

/** The chatbot before anyone sets it up (or when a renderer wasn't given the settings). */
export function defaultChat(bundle: SiteBundle): ChatbotPublic {
  const title = bundle.site.title || 'our business';
  return { enabled: true, name: `${title} assistant`, welcome: `Hi! Ask me anything about ${title}.`, suggestions: [] };
}

/** Keeps `hidden` working whatever the design's CSS says, and sample messages out of sight until chat.js has replaced them. */
export const CHAT_STATE_CSS =
  '[data-ks-chat-panel][hidden],[data-ks-chat-typing][hidden]{display:none!important}' +
  '[data-ks-chat]:not([data-ks-chat-state]) :is([data-ks-chat-message],[data-ks-chat-typing],[data-ks-chat-suggestions]){visibility:hidden}';

export const CHAT_SCRIPT = '/ks/chat.js?v=1';
