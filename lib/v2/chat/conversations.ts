/**
 * Chatbot conversations: history kept on the server (visitors can't put words
 * in the bot's mouth), limits that protect the owner's allowance and our bill,
 * and the owner's view of what people ask and what the bot couldn't answer.
 */
import { createHmac, randomUUID } from 'crypto';
import type { Db } from '../store';
import { getPlanByName, PLANS } from '@/lib/plans';
import { hasPaidAccess } from '@/lib/subscription/access';
import { answerChat, contactLine, MESSAGE_MAX, type ChatAnswer, type ChatbotContext, type ChatTurn } from './answer';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Channel = 'site' | 'test';

const envNumber = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

export const CHAT_RATE = { visitorPerMinute: 8, visitorPerHour: 40, testsPerDay: 100 };

/** Answers per month included with the owner's plan, for each site. */
export function monthlyAllowance(plan: string | null | undefined): number {
  return getPlanByName(plan) === PLANS.pro ? envNumber('CHATBOT_MONTHLY_PRO', 3000) : envNumber('CHATBOT_MONTHLY_BASIC', 1000);
}

export interface ChatUsage { used: number; limit: number; period_start: string }

function monthStart(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/** Counts visitors' questions since a moment. Throws if it can't, so limits never fail open. */
async function countQuestions(db: Db, siteId: string, channel: Channel, since: string, visitorHash?: string): Promise<number> {
  let query = db
    .from('v2_chatbot_messages')
    .select('id', { count: 'exact', head: true })
    .eq('site_id', siteId)
    .eq('channel', channel)
    .eq('role', 'user')
    .gt('created_at', since);
  if (visitorHash) query = query.eq('visitor_hash', visitorHash);
  const { count, error } = await query;
  if (error || count === null || count === undefined) throw new Error(`Could not check chatbot limits: ${error?.message || 'no count'}`);
  return count;
}

export async function chatUsage(db: Db, siteId: string, ownerId: string | null): Promise<ChatUsage> {
  const { data: sub } = ownerId
    ? await db.from('user_subscriptions').select('subscription_status, subscription_plan').eq('user_id', ownerId).maybeSingle()
    : { data: null };
  const since = monthStart();
  return { used: await countQuestions(db, siteId, 'site', since), limit: monthlyAllowance(sub && hasPaidAccess(sub) ? sub.subscription_plan : null), period_start: since };
}

/** A keyed hash, so visitors can be told apart for limits without storing their address. */
export function visitorHash(ip: string, siteId: string): string {
  const secret = process.env.KS_V2_PREVIEW_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error('Missing KS_V2_PREVIEW_SECRET (or SUPABASE_SERVICE_ROLE_KEY)');
  return createHmac('sha256', secret).update(`chatbot:${siteId}:${ip}`).digest('hex').slice(0, 40);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function loadHistory(db: Db, siteId: string, conversationId: unknown, channel: Channel): Promise<{ id: string; turns: ChatTurn[] } | null> {
  if (typeof conversationId !== 'string' || !UUID_RE.test(conversationId)) return null;
  const { data } = await db
    .from('v2_chatbot_messages')
    .select('role, content, created_at')
    .eq('conversation_id', conversationId)
    .eq('site_id', siteId)
    .eq('channel', channel)
    .order('created_at', { ascending: false })
    .limit(20);
  if (!data?.length) return null;
  return { id: conversationId, turns: (data as Row[]).reverse().map((m) => ({ role: m.role, content: m.content })) };
}

export type ChatResult =
  | ({ ok: true; conversationId: string } & ChatAnswer)
  /** Not answered by the model; `text` is fit to show the visitor. */
  | { ok: false; reason: 'rate' | 'allowance' | 'error'; conversationId: string; text: string };

export async function sendChatMessage(opts: {
  db: Db;
  siteId: string;
  ownerId: string | null;
  apiKey: string;
  channel: Channel;
  visitor: string;
  message: string;
  conversationId?: unknown;
  path?: string | null;
  context: ChatbotContext;
  onText?: (text: string) => void;
}): Promise<ChatResult> {
  const { db, siteId, channel, visitor, context } = opts;
  const message = opts.message.trim().slice(0, MESSAGE_MAX);
  const previous = await loadHistory(db, siteId, opts.conversationId, channel);
  const conversationId = previous?.id || randomUUID();

  // Saved before counting, so a burst of simultaneous messages is counted too.
  const { data: saved, error } = await db
    .from('v2_chatbot_messages')
    .insert({ site_id: siteId, conversation_id: conversationId, visitor_hash: visitor, role: 'user', content: message, page_path: opts.path || null, channel })
    .select('id')
    .single();
  if (error || !saved) throw new Error(`Could not save the message: ${error?.message || 'no row'}`);
  const messageId = saved.id as string;

  const over = await overLimit(db, siteId, opts.ownerId, channel, visitor);
  if (over) {
    await db.from('v2_chatbot_messages').delete().eq('id', messageId);
    const text = over === 'rate'
      ? `You've sent a lot of messages. Please wait a little and try again. ${contactLine(context.bundle)}`
      : `I can't answer any more questions right now. ${contactLine(context.bundle)}`;
    return { ok: false, reason: over, conversationId, text };
  }

  let answer: ChatAnswer;
  try {
    answer = await answerChat({ apiKey: opts.apiKey, context, history: previous?.turns || [], message, path: opts.path, onText: opts.onText });
  } catch (e) {
    console.error('[chatbot] answer failed', e);
    return { ok: false, reason: 'error', conversationId, text: `Sorry, I couldn't answer just now. Please try again. ${contactLine(context.bundle)}` };
  }

  const { error: saveError } = await db.from('v2_chatbot_messages').insert({
    site_id: siteId, conversation_id: conversationId, visitor_hash: visitor, role: 'assistant', content: answer.text.slice(0, 8000), page_path: opts.path || null, channel,
  });
  if (saveError) console.error('[chatbot] could not save the answer', saveError);
  // The flag goes on the question: that's what the owner has to answer.
  if (answer.unanswered) await db.from('v2_chatbot_messages').update({ unanswered: true }).eq('id', messageId);
  return { ok: true, conversationId, ...answer };
}

async function overLimit(db: Db, siteId: string, ownerId: string | null, channel: Channel, visitor: string): Promise<'rate' | 'allowance' | null> {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  if (channel === 'test') return (await countQuestions(db, siteId, 'test', ago(24 * 3600_000))) > CHAT_RATE.testsPerDay ? 'allowance' : null;
  const [minute, hour, today, usage] = await Promise.all([
    countQuestions(db, siteId, channel, ago(60_000), visitor),
    countQuestions(db, siteId, channel, ago(3600_000), visitor),
    countQuestions(db, siteId, channel, ago(24 * 3600_000)),
    chatUsage(db, siteId, ownerId),
  ]);
  if (minute > CHAT_RATE.visitorPerMinute || hour > CHAT_RATE.visitorPerHour) return 'rate';
  // One bad day (or one bot) can't use up the whole month.
  if (usage.used > usage.limit || today > Math.ceil(usage.limit / 5)) return 'allowance';
  return null;
}

// ── What the owner and agents see ───────────────────────────────────────────

export interface UnansweredQuestion { id: string; question: string; page: string | null; asked_at: string; conversation_id: string }

export async function unansweredQuestions(db: Db, siteId: string, limit = 50): Promise<UnansweredQuestion[]> {
  const { data } = await db
    .from('v2_chatbot_messages')
    .select('id, content, page_path, created_at, conversation_id')
    .eq('site_id', siteId)
    .eq('channel', 'site')
    .eq('unanswered', true)
    .is('resolved_at', null)
    .order('created_at', { ascending: false })
    .limit(limit);
  return ((data || []) as Row[]).map((m) => ({ id: m.id, question: m.content, page: m.page_path, asked_at: m.created_at, conversation_id: m.conversation_id }));
}

export async function resolveUnanswered(db: Db, siteId: string, id: string): Promise<void> {
  await db.from('v2_chatbot_messages').update({ resolved_at: new Date().toISOString() }).eq('id', id).eq('site_id', siteId);
}

export interface ConversationSummary {
  id: string;
  started_at: string;
  last_at: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string; page: string | null; at: string; unanswered: boolean }>;
}

/** The most recent conversations, newest first, from the last few hundred messages. */
export async function recentConversations(db: Db, siteId: string, limit = 30): Promise<ConversationSummary[]> {
  const { data } = await db
    .from('v2_chatbot_messages')
    .select('conversation_id, role, content, page_path, unanswered, created_at')
    .eq('site_id', siteId)
    .eq('channel', 'site')
    .order('created_at', { ascending: false })
    .limit(400);
  const byId = new Map<string, ConversationSummary>();
  for (const m of (data || []) as Row[]) {
    let c = byId.get(m.conversation_id);
    if (!c) {
      if (byId.size >= limit) continue;
      c = { id: m.conversation_id, started_at: m.created_at, last_at: m.created_at, messages: [] };
      byId.set(m.conversation_id, c);
    }
    c.started_at = m.created_at;
    c.messages.unshift({ role: m.role, content: m.content, page: m.page_path, at: m.created_at, unanswered: !!m.unanswered });
  }
  return [...byId.values()];
}
