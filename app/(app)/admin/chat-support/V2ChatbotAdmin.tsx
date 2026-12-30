'use client';

/**
 * Admin → Chat for agent-built sites: what the AI chatbot says and knows, what
 * visitors asked, and what it couldn't answer. Data: /api/v2/chatbot.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, BookOpen, ChevronDown, Loader2, MessageCircle, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { useAdminContext } from '../admin-context';

interface Knowledge { id: string; title: string; content: string; source: 'owner' | 'agent' }
interface Placement { every_page: boolean; pages: string[] }
interface Message { role: 'user' | 'assistant'; content: string; page: string | null; at: string; unanswered: boolean }
interface Data {
  enabled: boolean;
  on_draft: Placement;
  on_live_site: Placement | null;
  settings: { name: string; welcome: string; suggestions: string[]; instructions: string; using_defaults: string[] };
  knowledge: Knowledge[];
  knows: { from: string; characters: number; parts: Array<{ label: string; path?: string; chars: number; trimmed?: boolean }>; notes?: string[] };
  unanswered_questions: Array<{ id: string; question: string; page: string | null; asked_at: string }>;
  answers_this_month: { used: number; limit: number };
  conversations: Array<{ id: string; started_at: string; last_at: string; messages: Message[] }>;
}
interface Form { name: string; welcome: string; suggestions: string; instructions: string }
interface Draft { id?: string; title: string; content: string; question?: string }

const card = 'bg-white border border-slate-200 rounded-xl p-5';
const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-200';
const primary = 'inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed';
const quiet = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40';

const toForm = (d: Data): Form => ({
  // Defaults show as placeholders, so they keep following the site until the owner writes their own.
  name: d.settings.using_defaults.includes('name') ? '' : d.settings.name,
  welcome: d.settings.using_defaults.includes('welcome') ? '' : d.settings.welcome,
  suggestions: d.settings.using_defaults.includes('suggestions') ? '' : d.settings.suggestions.join('\n'),
  instructions: d.settings.instructions,
});

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/** Answers use a little Markdown; show it as plain words here. */
const plain = (text: string) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1');
const where = (p: Placement | null) => (!p || (!p.every_page && !p.pages.length) ? '' : p.every_page ? 'every page' : p.pages.map((s) => (s === 'home' ? 'Home' : `/${s}`)).join(', '));

export default function V2ChatbotAdmin({ siteId }: { siteId: string }) {
  const { setHasUnsavedChanges } = useAdminContext();
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [saved, setSaved] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const editor = useRef<HTMLDivElement>(null);

  const load = useCallback(async (keepForm = false) => {
    const res = await fetch(`/api/v2/chatbot?siteId=${siteId}`, { credentials: 'include' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Could not load the chatbot.');
    setData(body as Data);
    if (!keepForm) setForm(toForm(body as Data));
  }, [siteId]);

  useEffect(() => { load().catch((e) => setError((e as Error).message)); }, [load]);

  const dirty = !!data && !!form && JSON.stringify(form) !== JSON.stringify(toForm(data));
  useEffect(() => {
    setHasUnsavedChanges(dirty || !!draft);
    return () => setHasUnsavedChanges(false);
  }, [dirty, draft, setHasUnsavedChanges]);

  /** Runs one change, then reloads. Returns whether it worked. */
  const send = async (label: string, body: Record<string, unknown>, keepForm = true): Promise<boolean> => {
    setBusy(label);
    setError('');
    try {
      const res = await fetch('/api/v2/chatbot', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ siteId, ...body }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || 'Something went wrong. Please try again.');
      await load(keepForm);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy('');
    }
  };

  const saveForm = async () => {
    if (!form) return;
    const ok = await send('form', {
      op: 'save', name: form.name, welcome: form.welcome, instructions: form.instructions,
      suggestions: form.suggestions.split('\n').map((s) => s.trim()).filter(Boolean),
    }, false);
    if (ok) { setSaved(true); setTimeout(() => setSaved(false), 2500); }
  };

  const openDraft = (d: Draft) => {
    setDraft(d);
    setTimeout(() => editor.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  };

  const saveDraft = async () => {
    if (!draft) return;
    const questionId = draft.question;
    const ok = await send('knowledge', { op: 'save', knowledge: [{ id: draft.id, title: draft.title, content: draft.content }] });
    if (!ok) return;
    setDraft(null);
    if (questionId) await send('resolve', { op: 'resolve', id: questionId });
  };

  if (!data || !form) {
    return error
      ? <div className="max-w-3xl mx-auto py-16 px-4"><ErrorNote text={error} /></div>
      : <div className="flex items-center justify-center py-24"><Loader2 className="w-6 h-6 text-slate-400 animate-spin" /></div>;
  }

  const live = where(data.on_live_site);
  const onDraft = where(data.on_draft);
  const usage = data.answers_this_month;
  const status = !data.enabled ? 'Turned off. Visitors don’t see it.'
    : live ? `Live on ${live}.`
      : onDraft ? `Added to ${onDraft} in your draft. Publish your site to put it live.`
        : 'Not on your site yet.';

  return (
    <div className="max-w-3xl mx-auto py-6 px-4 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2"><MessageCircle className="w-5 h-5" /> AI chatbot</h1>
          <p className="text-sm text-slate-600 mt-1">{status}</p>
          <p className={`text-sm mt-0.5 ${usage.used >= usage.limit ? 'text-red-700 font-medium' : 'text-slate-500'}`}>
            {usage.used.toLocaleString()} of {usage.limit.toLocaleString()} answers used this month{usage.used >= usage.limit ? '. Visitors are pointed to your contact details until next month.' : ''}
          </p>
        </div>
        {(live || onDraft) ? (
          <label className="flex items-center gap-2 text-sm font-medium text-slate-700 cursor-pointer">
            <input type="checkbox" className="h-4 w-4 accent-slate-900" checked={data.enabled} disabled={!!busy} onChange={(e) => void send('enabled', { op: 'save', enabled: e.target.checked })} />
            Chatbot on
          </label>
        ) : (
          <button className={primary} disabled={!!busy} onClick={() => void send('add', { op: 'add' })}>
            {busy === 'add' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Add to my site
          </button>
        )}
      </div>

      {error && <ErrorNote text={error} />}

      {data.unanswered_questions.length > 0 && (
        <section className="rounded-xl border border-amber-300 bg-amber-50 p-5">
          <h2 className="text-sm font-semibold text-amber-950">Questions it couldn’t answer ({data.unanswered_questions.length})</h2>
          <p className="text-sm text-amber-900 mt-0.5">Write the answer once and your chatbot will know it from now on.</p>
          <ul className="mt-3 divide-y divide-amber-200">
            {data.unanswered_questions.map((q) => (
              <li key={q.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                <div className="min-w-0 flex-1 basis-60">
                  <p className="text-sm text-slate-900 break-words">{q.question}</p>
                  <p className="text-xs text-slate-600">{when(q.asked_at)}</p>
                </div>
                <div className="flex gap-2">
                  <button className={quiet} disabled={!!busy} onClick={() => openDraft({ title: q.question.slice(0, 200), content: '', question: q.id })}>Add answer</button>
                  <button className={quiet} disabled={!!busy} onClick={() => void send('resolve', { op: 'resolve', id: q.id })}>Dismiss</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <TryIt siteId={siteId} name={data.settings.name} from={data.knows.from} />

      <section className={card}>
        <h2 className="text-sm font-semibold text-slate-800">What it says</h2>
        <div className="mt-4 space-y-4">
          <Field label="Name"><input className={input} maxLength={60} value={form.name} placeholder={data.settings.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="First message"><textarea className={input} rows={2} maxLength={400} value={form.welcome} placeholder={data.settings.welcome} onChange={(e) => setForm({ ...form, welcome: e.target.value })} /></Field>
          <Field label="Starter questions" hint="One per line, up to 6. Visitors tap one to ask it.">
            <textarea className={input} rows={3} value={form.suggestions} placeholder={data.settings.suggestions.join('\n')} onChange={(e) => setForm({ ...form, suggestions: e.target.value })} />
          </Field>
          <Field label="How it should behave" hint="Tone, what to recommend, when to send people to the phone. Visitors never see this.">
            <textarea className={input} rows={4} maxLength={4000} value={form.instructions} placeholder="Friendly and brief. For emergencies, give our phone number first." onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
          </Field>
          <div className="flex items-center gap-3">
            <button className={primary} disabled={!dirty || !!busy} onClick={() => void saveForm()}>{busy === 'form' && <Loader2 className="w-4 h-4 animate-spin" />} Save</button>
            <span className="text-sm text-slate-500" role="status">{saved ? 'Saved. Your chatbot uses it within a minute.' : ''}</span>
          </div>
        </div>
      </section>

      <section className={card}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-800">Extra knowledge</h2>
            <p className="text-sm text-slate-500 mt-0.5">It already reads your whole website. Add what your site doesn’t say, like policies or your service area.</p>
          </div>
          {!draft && <button className={`${quiet} shrink-0`} onClick={() => openDraft({ title: '', content: '' })}><Plus className="w-4 h-4" /> Add</button>}
        </div>
        {draft && (
          <div ref={editor} className="mt-4 space-y-3 rounded-lg border border-slate-300 bg-slate-50 p-4">
            <Field label="Topic or question"><input className={input} maxLength={200} value={draft.title} placeholder="Refund policy" onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></Field>
            <Field label="What it should know"><textarea autoFocus className={input} rows={4} maxLength={6000} value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} /></Field>
            <div className="flex gap-2">
              <button className={primary} disabled={!draft.title.trim() || !draft.content.trim() || !!busy} onClick={() => void saveDraft()}>{busy === 'knowledge' && <Loader2 className="w-4 h-4 animate-spin" />} Save</button>
              <button className={quiet} onClick={() => setDraft(null)}>Cancel</button>
            </div>
          </div>
        )}
        {data.knowledge.length > 0 && (
          <ul className="mt-4 divide-y divide-slate-100">
            {data.knowledge.map((k) => (
              <li key={k.id} className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900 break-words">{k.title}</p>
                  <p className="text-sm text-slate-600 whitespace-pre-wrap break-words line-clamp-3">{k.content}</p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <button className="p-2 rounded-lg text-slate-500 hover:bg-slate-100" aria-label={`Edit ${k.title}`} onClick={() => openDraft({ id: k.id, title: k.title, content: k.content })}><Pencil className="w-4 h-4" /></button>
                  <button className="p-2 rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-700" aria-label={`Delete ${k.title}`} disabled={!!busy} onClick={() => { if (confirm(`Delete “${k.title}”?`)) void send('remove', { op: 'save', remove_knowledge: [k.id] }); }}><Trash2 className="w-4 h-4" /></button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Fold title="Everything it knows" icon={<BookOpen className="w-4 h-4" />} summary={`${data.knows.parts.length} parts, read from your ${data.knows.from}`}>
        <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2 text-sm text-slate-700">
          {data.knows.parts.map((p, i) => <li key={i} className="flex justify-between gap-3"><span className="truncate">{p.label}</span>{p.trimmed && <span className="shrink-0 text-amber-700">partly</span>}</li>)}
        </ul>
        {data.knows.notes?.map((n) => <p key={n} className="mt-3 text-sm text-slate-600">{n}</p>)}
      </Fold>

      <section className={card}>
        <h2 className="text-sm font-semibold text-slate-800">Conversations</h2>
        {!data.conversations.length && <p className="mt-2 text-sm text-slate-500">Conversations with visitors will show up here.</p>}
        <ul className="mt-3 space-y-2">
          {data.conversations.map((c) => (
            <li key={c.id}>
              <details className="group rounded-lg border border-slate-200">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3">
                  <span className="min-w-0 truncate text-sm text-slate-900">{c.messages.find((m) => m.role === 'user')?.content}</span>
                  <span className="shrink-0 text-xs text-slate-500">{when(c.last_at)}</span>
                </summary>
                <div className="space-y-2 border-t border-slate-100 p-4"><Thread messages={c.messages} /></div>
              </details>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function TryIt({ siteId, name, from }: { siteId: string; name: string; from: string }) {
  const [messages, setMessages] = useState<Array<Pick<Message, 'role' | 'content' | 'unanswered'>>>([]);
  const [question, setQuestion] = useState('');
  const [conversation, setConversation] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const ask = async () => {
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    setError('');
    setQuestion('');
    setMessages((m) => [...m, { role: 'user', content: text, unanswered: false }]);
    try {
      const res = await fetch('/api/v2/chatbot', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId, op: 'ask', question: text, conversation_id: conversation }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'It couldn’t answer just now. Please try again.');
      setConversation(body.conversation_id);
      setMessages((m) => [...m, { role: 'assistant', content: body.answer, unanswered: !body.answered }]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={card}>
      <h2 className="text-sm font-semibold text-slate-800">Try it</h2>
      <p className="text-sm text-slate-500 mt-0.5">Ask what a customer would ask. It answers from your {from}, and these don’t count towards your answers.</p>
      {messages.length > 0 && <div className="mt-4 max-h-96 space-y-2 overflow-y-auto" aria-live="polite"><Thread messages={messages} /></div>}
      {busy && <p className="mt-3 text-sm text-slate-500">{name} is writing…</p>}
      {error && <div className="mt-3"><ErrorNote text={error} /></div>}
      <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
        <input className={input} maxLength={1000} value={question} placeholder="Ask a question" aria-label="Ask a question" onChange={(e) => setQuestion(e.target.value)} />
        <button className={primary} disabled={busy || !question.trim()} aria-label="Send"><Send className="w-4 h-4" /></button>
      </form>
    </section>
  );
}

function Thread({ messages }: { messages: Array<Pick<Message, 'role' | 'content' | 'unanswered'>> }) {
  return messages.map((m, i) => (
    <div key={i} className={m.role === 'user' ? 'flex flex-col items-end' : 'flex flex-col items-start'}>
      <p className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm ${m.role === 'user' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-900'}`}>{m.role === 'user' ? m.content : plain(m.content)}</p>
      {m.unanswered && <span className="mt-1 text-xs text-amber-700">Your site doesn’t cover this yet</span>}
    </div>
  ));
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-sm font-medium text-slate-700">{label}</span>
      {hint && <span className="block text-xs text-slate-500">{hint}</span>}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

function Fold({ title, icon, summary, children }: { title: string; icon: React.ReactNode; summary: string; children: React.ReactNode }) {
  return (
    <details className={`${card} group`}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4">
        <span className="flex items-center gap-2 text-sm font-semibold text-slate-800">{icon}{title}</span>
        <span className="flex items-center gap-2 text-sm text-slate-500">{summary}<ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" /></span>
      </summary>
      <div className="mt-4">{children}</div>
    </details>
  );
}

function ErrorNote({ text }: { text: string }) {
  return <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"><AlertCircle className="mt-0.5 w-4 h-4 shrink-0" />{text}</p>;
}
