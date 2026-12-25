'use client';

/**
 * Archie v2 for the agent-built site editor.
 *
 * - useArchie(): Archie's saved work for the site (runs), the live run being
 *   streamed, polling for a run that is still going (e.g. after a refresh),
 *   stop and undo. Lives in the editor so closing the popover loses nothing.
 * - <ArchiePopover>: placed beside a spot the owner clicked that they can't
 *   edit themselves (anchored), or under "Ask for a change" (docked, with the
 *   recent history). On phones it's a sheet above the keyboard, and tapping
 *   something else on the page points it there without losing what's typed.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowUp, ImagePlus, Loader2, RotateCcw, Square, X } from 'lucide-react';
import ArchieAIIcon from '@/app/components/ArchieAIIcon';
import { isImageFile, shrinkImage } from './shrink-image';
import { useCover, usePhoneUi } from './mobile-ui';

// ── Types ────────────────────────────────────────────────────────────────────

export interface ArchieTarget {
  label?: string | null;
  instance: string | null;
  section: string | null;
  tag: string;
  selector: string | null;
  text: string;
  html: string | null;
  hints: string[];
}

export interface Box { top: number; left: number; right: number; bottom: number }

export interface ArchieOpen {
  /** The clicked element's box in this window's coordinates, or null for the docked panel. */
  rect: Box | null;
  /** Where the click landed (used when the element is too big to sit beside). */
  point: { x: number; y: number } | null;
  target: ArchieTarget | null;
  /** Changes whenever a new spot is picked, to start a fresh thread. */
  key: number;
}

export interface ArchieRun {
  id: string;
  createdAt: string;
  prompt: string;
  pageSlug: string | null;
  target: { label: string | null; instance: string | null; section: string | null } | null;
  status: 'running' | 'done' | 'error' | 'stopped';
  progress: string | null;
  reply: string | null;
  changed: boolean;
  undoVersionId: string | null;
  images?: ArchieImage[];
  undone?: boolean;
}

/** An image attached to a request, already uploaded to the site's media library. */
export interface ArchieImage { url: string; name?: string | null }

/** Same cap as the server (lib/v2/archie.ts ARCHIE_MAX_IMAGES). */
const MAX_IMAGES = 4;

interface LiveRun { id: string | null; prompt: string; target: ArchieRun['target']; progress: string; images: ArchieImage[] }

// ── State hook ───────────────────────────────────────────────────────────────

export function useArchie(siteId: string, opts: { onChanged: () => void; toast: (text: string, tone?: 'ok' | 'warn' | 'error') => void }) {
  const [runs, setRuns] = useState<ArchieRun[]>([]);
  const [live, setLive] = useState<LiveRun | null>(null);
  const liveRef = useRef<LiveRun | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const runsRef = useRef<ArchieRun[]>([]);

  const reload = useCallback(async (): Promise<ArchieRun[]> => {
    try {
      const res = await fetch(`/api/v2/archie?siteId=${encodeURIComponent(siteId)}`, { credentials: 'include', cache: 'no-store' });
      if (!res.ok) return runsRef.current;
      const { runs: next } = (await res.json()) as { runs: ArchieRun[] };
      // A run that finished while we were only watching it (e.g. after a refresh).
      for (const r of next) {
        const before = runsRef.current.find((x) => x.id === r.id);
        if (before?.status === 'running' && r.status !== 'running' && !liveRef.current) {
          if (r.changed) optsRef.current.onChanged();
          optsRef.current.toast(r.status === 'done' ? 'Archie finished your change.' : r.status === 'stopped' ? 'Archie stopped.' : "Archie couldn't finish.", r.status === 'done' ? 'ok' : 'warn');
        }
      }
      runsRef.current = next;
      setRuns(next);
      return next;
    } catch {
      return runsRef.current;
    }
  }, [siteId]);

  useEffect(() => { void reload(); }, [reload]);

  // Watch a run that is going on without a live stream here.
  const watching = !live && runs.some((r) => r.status === 'running');
  useEffect(() => {
    if (!watching) return;
    const t = setInterval(() => { void reload(); }, 2500);
    return () => clearInterval(t);
  }, [watching, reload]);

  const setLiveBoth = (v: LiveRun | null) => { liveRef.current = v; setLive(v); };

  const send = useCallback(async (prompt: string, target: ArchieTarget | null, pageSlug: string, images: ArchieImage[] = []): Promise<{ runId?: string; error?: string; upgrade?: boolean }> => {
    const summary = target ? { label: target.label ?? null, instance: target.instance, section: target.section } : null;
    setLiveBoth({ id: null, prompt, target: summary, progress: 'Taking a look…', images });
    let runId: string | undefined;
    let changed = false;
    try {
      const res = await fetch('/api/v2/archie', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId, prompt, pageSlug, target, images }),
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({}));
        return { error: body.error || 'Something went wrong. Please try again.', upgrade: !!body.upgradeRequired };
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          let event: { type: string; id?: string; text?: string; changed?: boolean };
          try { event = JSON.parse(line); } catch { continue; }
          if (event.type === 'run' && event.id) { runId = event.id; setLiveBoth({ ...liveRef.current!, id: event.id }); }
          else if ((event.type === 'status' || event.type === 'tool') && liveRef.current) setLiveBoth({ ...liveRef.current, progress: event.text || '' });
          else if (event.type === 'done') changed = !!event.changed;
        }
      }
      return { runId };
    } catch {
      // Lost the live view (network, sleep…). The run carries on server-side; polling picks it up.
      return { runId };
    } finally {
      setLiveBoth(null);
      await reload();
      if (changed) optsRef.current.onChanged();
    }
  }, [reload, siteId]);

  const stop = useCallback(async (runId: string | null) => {
    const id = runId || runsRef.current.find((r) => r.status === 'running')?.id;
    if (!id) return;
    if (liveRef.current) setLiveBoth({ ...liveRef.current, progress: 'Stopping…' });
    await fetch('/api/v2/archie', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteId, op: 'stop', runId: id }),
    }).catch(() => {});
    void reload();
  }, [reload, siteId]);

  const undo = useCallback(async (runId: string) => {
    const res = await fetch('/api/v2/archie', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteId, op: 'undo', runId }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) optsRef.current.toast(body.error || 'Could not undo that change', 'error');
    else { optsRef.current.toast("Undid Archie's change"); optsRef.current.onChanged(); }
    await reload();
  }, [reload, siteId]);

  const running = runs.find((r) => r.status === 'running') || null;
  /** Upload an image picked, pasted or dropped in the chat box. */
  const upload = useCallback(async (file: File): Promise<ArchieImage> => {
    const small = await shrinkImage(file);
    const form = new FormData();
    form.append('siteId', siteId);
    form.append('file', small, small.name);
    const res = await fetch('/api/v2/archie/upload', { method: 'POST', credentials: 'include', body: form });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.url) throw new Error(body.error || `Upload failed (${res.status})`);
    return { url: body.url, name: file.name };
  }, [siteId]);

  return { runs, live, running, busy: !!live || !!running, send, stop, undo, upload };
}

export type ArchieApi = ReturnType<typeof useArchie>;

// ── Placement ────────────────────────────────────────────────────────────────

const CARD_W = 360;
const GAP = 12;
const ROBOT = 52; // Archie peeks out this far left of the card
const MARGIN = 12;
const TOP_MIN = 64; // below the editor's top bar

type Side = 'below' | 'above' | 'right' | 'left' | 'point';

function place(rect: Box, point: { x: number; y: number } | null, h: number, prefer: Side | null): { left: number; top: number; side: Side } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clampX = (x: number) => Math.max(ROBOT + MARGIN, Math.min(x, vw - CARD_W - MARGIN));
  const clampY = (y: number) => Math.max(TOP_MIN, Math.min(y, vh - h - MARGIN));
  const options: Record<Side, () => { left: number; top: number } | null> = {
    below: () => (rect.bottom + GAP + h <= vh - MARGIN && rect.bottom >= TOP_MIN ? { left: clampX(rect.left), top: rect.bottom + GAP } : null),
    above: () => (rect.top - GAP - h >= TOP_MIN && rect.top <= vh ? { left: clampX(rect.left), top: rect.top - GAP - h } : null),
    right: () => (rect.right + ROBOT + CARD_W <= vw - MARGIN ? { left: rect.right + ROBOT, top: clampY(rect.top) } : null),
    left: () => (rect.left - GAP - CARD_W >= ROBOT + MARGIN ? { left: rect.left - GAP - CARD_W, top: clampY(rect.top) } : null),
    // Element too big to sit beside (a whole section): stay near the click instead.
    point: () => ({ left: clampX((point?.x ?? rect.left) + 24), top: clampY((point?.y ?? rect.top) + 24) }),
  };
  const order: Side[] = ['below', 'above', 'right', 'left', 'point'];
  for (const side of prefer ? [prefer, ...order] : order) {
    const p = options[side]();
    if (p) return { ...p, side };
  }
  return { ...options.point()!, side: 'point' };
}

// ── Popover ──────────────────────────────────────────────────────────────────

const timeLabel = (iso: string): string => {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
};

export function describeTarget(t: ArchieTarget, sectionName?: string): string {
  // Opened from a section's toolbar: the request is about the whole section.
  if (t.tag === 'section' && !t.selector) return sectionName ? `the “${sectionName}” section` : 'this section';
  const what = t.tag === 'svg' ? 'this graphic' : t.tag === 'img' ? 'this image' : t.text ? `“${t.text.slice(0, 40)}${t.text.length > 40 ? '…' : ''}”` : 'this spot';
  return sectionName ? `${what} in ${sectionName}` : what;
}

export default function ArchiePopover({
  api,
  pageSlug,
  open,
  sectionName,
  onClose,
  onAskTeam,
}: {
  api: ArchieApi;
  pageSlug: string;
  open: ArchieOpen;
  sectionName?: string;
  onClose: () => void;
  onAskTeam: () => void;
}) {
  const { phone, keyboard, height } = usePhoneUi();
  const docked = phone ? !open.target : !open.rect;
  // Remounted per clicked spot (key), so each spot starts its own thread.
  const [input, setInput] = useState('');
  const [target, setTarget] = useState<ArchieTarget | null>(() => (open.target ? { ...open.target, label: describeTarget(open.target, sectionName) } : null));
  const [threadIds, setThreadIds] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ text: string; upgrade?: boolean } | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const sideRef = useRef<Side | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useCover('archie', cardRef, phone);
  useEffect(() => { if (!phone) setTimeout(() => inputRef.current?.focus(), 30); }, [phone]);
  // iOS only opens the keyboard for focus that happens during the tap itself.
  useLayoutEffect(() => { if (phone) inputRef.current?.focus({ preventScroll: true }); }, [phone]);
  // Phone: a tap elsewhere on the page re-aims this request.
  const aimed = useRef(open.target);
  useEffect(() => {
    if (!phone || aimed.current === open.target) return;
    aimed.current = open.target;
    setTarget(open.target ? { ...open.target, label: describeTarget(open.target, sectionName) } : null);
    setThreadIds([]);
  }, [phone, open.target, sectionName]);
  const refocus = () => { if (!phone) setTimeout(() => inputRef.current?.focus(), 30); };

  // Docked: the recent history. Anchored: this spot's thread, plus anything still running.
  const shown = useMemo(
    () => (docked ? api.runs : api.runs.filter((r) => threadIds.includes(r.id) || r.status === 'running')).filter((r) => r.id !== api.live?.id),
    [api.runs, api.live?.id, docked, threadIds],
  );
  const lastRun = api.runs[api.runs.length - 1];

  // Sit beside the clicked element (below, above, right or left — whichever fits), never on top of it.
  useLayoutEffect(() => {
    const compute = () => {
      const h = cardRef.current?.offsetHeight || 230;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (!open.rect) {
        setPos({ left: Math.max(ROBOT + MARGIN, vw - CARD_W - 20), top: 66, maxHeight: vh - 86 });
        return;
      }
      const p = place(open.rect, open.point, h, sideRef.current);
      sideRef.current = p.side;
      setPos({ left: p.left, top: p.top, maxHeight: vh - p.top - MARGIN });
    };
    compute();
    window.addEventListener('resize', compute);
    return () => window.removeEventListener('resize', compute);
  }, [open.rect, open.point, shown.length, api.live, notice, attachments.length]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }); }, [shown.length, api.live?.progress, notice]);

  // Escape closes; so does clicking elsewhere in the editor when nothing is typed. Closing never stops Archie.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const onDown = (e: MouseEvent) => {
      if (phone || input.trim() || attachments.length || cardRef.current?.contains(e.target as Node)) return;
      if ((e.target as HTMLElement | null)?.closest?.('[data-archie-trigger]')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [input, attachments.length, onClose, phone]);

  // Revoke thumbnail object URLs when the popover goes away.
  const attachmentsRef = useRef(attachments);
  useEffect(() => { attachmentsRef.current = attachments; }, [attachments]);
  useEffect(() => () => { for (const a of attachmentsRef.current) URL.revokeObjectURL(a.preview); }, []);

  const addFiles = useCallback((list: FileList | File[] | null | undefined) => {
    const files = Array.from(list || []).filter(isImageFile);
    if (!files.length) return;
    const room = MAX_IMAGES - attachmentsRef.current.length;
    if (room <= 0) { setNotice({ text: `You can attach up to ${MAX_IMAGES} images at a time.` }); return; }
    if (files.length > room) setNotice({ text: `Only the first ${room} image${room === 1 ? '' : 's'} were added (up to ${MAX_IMAGES} at a time).` });
    for (const file of files.slice(0, room)) {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setAttachments((a) => [...a, { id, name: file.name, preview: URL.createObjectURL(file), status: 'uploading' }]);
      api.upload(file).then(
        (image) => setAttachments((a) => a.map((x) => (x.id === id ? { ...x, status: 'ready', image } : x))),
        (e: Error) => setAttachments((a) => a.map((x) => (x.id === id ? { ...x, status: 'error', error: e.message || 'Upload failed' } : x))),
      );
    }
    refocus();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, phone]);

  const removeAttachment = (id: string) => setAttachments((a) => {
    const gone = a.find((x) => x.id === id);
    if (gone) URL.revokeObjectURL(gone.preview);
    return a.filter((x) => x.id !== id);
  });

  const uploading = attachments.some((a) => a.status === 'uploading');
  const ready = attachments.filter((a) => a.status === 'ready' && a.image).map((a) => a.image!);

  const send = useCallback(async () => {
    const typed = input.trim();
    if ((!typed && !ready.length) || api.busy || uploading) return;
    // Images on their own still need words in the chat (the server uses the same default).
    const prompt = typed || (ready.length === 1 ? 'Here’s an image for my site.' : 'Here are some images for my site.');
    const sent = attachments;
    setInput('');
    setAttachments([]);
    setNotice(null);
    if (phone) inputRef.current?.blur(); // keyboard away: the page is what matters now
    const r = await api.send(prompt, target, pageSlug, ready);
    if (r.runId) setThreadIds((ids) => [...ids, r.runId!]);
    if (r.error) { setNotice({ text: r.error, upgrade: r.upgrade }); setInput(typed); setAttachments(sent); }
    else for (const a of sent) URL.revokeObjectURL(a.preview);
    refocus();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, attachments, input, pageSlug, phone, ready, target, uploading]);

  const activeId = api.live?.id || api.running?.id || null;
  const placeholder = api.busy
    ? 'Archie is working on your last request…'
    : shown.length ? 'Anything else?' : target ? 'What would you like to change here?' : 'What would you like to change?';

  if (!pos && !phone) return null;
  const sendSize = phone ? 'bottom-2.5 flex w-11 items-center justify-center [&>svg]:h-5 [&>svg]:w-5' : 'bottom-2.5 p-1.5';
  const small = phone ? 'text-[15px]' : 'text-[12.5px]';
  return (
    <div
      ref={cardRef}
      className={phone ? 'ks-sheet fixed inset-x-0 z-[110]' : 'fixed z-[110] animate-in fade-in zoom-in-95'}
      style={phone ? { bottom: keyboard } : { left: pos!.left, top: pos!.top, width: CARD_W }}
      role="dialog"
      aria-label="Ask Archie"
      onDragEnter={(e) => { if (!api.busy && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragOver={(e) => { if (!api.busy && e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
      onDragLeave={(e) => { if (!cardRef.current?.contains(e.relatedTarget as Node)) setDragging(false); }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); if (!api.busy) addFiles(e.dataTransfer.files); }}
    >
      {/* Archie peeks out from behind the left edge of the card. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/assets/archie.png" alt="" aria-hidden="true" draggable={false} className={`pointer-events-none absolute select-none drop-shadow-sm ${phone ? '-top-9 right-14 w-11' : 'top-1 -left-[50px] w-[58px]'}`} />
      <div
        className={`relative flex flex-col overflow-hidden border border-violet-100 bg-white shadow-2xl ring-1 ring-black/5 ${phone ? 'rounded-t-2xl' : 'rounded-2xl'}`}
        // Phones: leave room above to see the spot being changed.
        style={phone ? { maxHeight: Math.round(height * (keyboard ? 0.7 : 0.5)), paddingBottom: keyboard ? 0 : 'env(safe-area-inset-bottom, 0px)' } : { maxHeight: pos!.maxHeight }}
      >
        {dragging && (
          <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-violet-400 bg-violet-50/90 text-[12.5px] font-semibold text-violet-700">
            <ImagePlus className="h-6 w-6" /> Drop images for Archie
          </div>
        )}
        <div className="flex items-center gap-2 border-b border-violet-100 bg-gradient-to-r from-violet-50 to-fuchsia-50 px-3.5 py-2">
          <ArchieAIIcon className="h-4 w-4 shrink-0" />
          <span className="text-[12px] font-bold text-violet-800">Archie</span>
          {docked && api.runs.length > 0 && <span className="text-[10.5px] font-medium text-violet-500">Recent work</span>}
          {target && (
            <span className="flex min-w-0 items-center gap-1 rounded-full bg-white/80 px-2 py-0.5 text-[10.5px] font-medium text-violet-700 ring-1 ring-violet-200">
              <span className="truncate">{target.label}</span>
              {!threadIds.length && !api.live && (
                <button onClick={() => setTarget(null)} className="ks-tight flex shrink-0 items-center justify-center text-violet-400 hover:text-violet-700" aria-label="Don't point at this spot">
                  <X className={phone ? 'h-4 w-4' : 'h-3 w-3'} />
                </button>
              )}
            </span>
          )}
          <button onClick={onClose} className={`ml-auto shrink-0 rounded-md p-1 text-slate-400 hover:bg-white hover:text-slate-700 ${phone ? '-my-1.5 -mr-2 flex w-11 items-center justify-center' : ''}`} aria-label="Close">
            <X className={phone ? 'h-5 w-5' : 'h-3.5 w-3.5'} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain px-3.5 py-3" hidden={!!(phone && keyboard && !shown.length && !api.live && !notice)}>
          {!shown.length && !api.live && !(phone && keyboard) && (
            <p className={`${phone ? 'text-sm' : 'text-[12px]'} leading-relaxed text-slate-500`}>
              {target
                ? "Tell me what you'd like — new colours, a different shape, move it, remove it — and I'll redesign it."
                : "Hi, I'm Archie! Tell me what you'd like changed — layouts, colours, new sections, anything — and I'll do it."}
            </p>
          )}
          {shown.map((r) => (
            <div key={r.id} className="space-y-1.5">
              <div className="flex flex-col items-end">
                {docked && (
                  <span className="mb-0.5 text-[10px] text-slate-400">
                    {timeLabel(r.createdAt)}{r.target?.label ? ` · ${r.target.label}` : r.pageSlug ? ` · ${r.pageSlug === 'home' ? 'Home' : `/${r.pageSlug}`}` : ''}
                  </span>
                )}
                <SentImages images={r.images} />
                <div className={`max-w-[88%] whitespace-pre-wrap rounded-xl rounded-br-sm bg-violet-600 px-3 py-2 ${small} leading-relaxed text-white`}>{r.prompt}</div>
              </div>
              <div className="flex flex-col items-start">
                {r.status === 'running' ? (
                  <Working text={r.progress || 'Working on it…'} onStop={() => void api.stop(r.id)} />
                ) : (
                  <div className={`max-w-[88%] whitespace-pre-wrap rounded-xl rounded-bl-sm px-3 py-2 ${small} leading-relaxed ${
                    r.status === 'error' ? 'border border-red-200 bg-red-50 text-red-700' : r.status === 'stopped' ? 'bg-slate-50 text-slate-500 ring-1 ring-slate-200' : 'bg-slate-100 text-slate-800'
                  }`}>
                    {r.reply || (r.status === 'stopped' ? 'Stopped.' : 'Done.')}
                  </div>
                )}
                {r.id === lastRun?.id && r.changed && r.undoVersionId && !r.undone && r.status !== 'running' && (
                  <button
                    disabled={api.busy}
                    onClick={() => void api.undo(r.id)}
                    className="mt-1 flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-slate-500 hover:text-slate-800 disabled:opacity-40"
                  >
                    <RotateCcw className="h-2.5 w-2.5" /> Undo
                  </button>
                )}
                {r.undone && <span className="mt-1 px-1.5 text-[10.5px] text-slate-400">Undone</span>}
              </div>
            </div>
          ))}
          {api.live && (
            <div className="space-y-1.5">
              <div className="flex flex-col items-end">
                <SentImages images={api.live.images} />
                <div className={`max-w-[88%] whitespace-pre-wrap rounded-xl rounded-br-sm bg-violet-600 px-3 py-2 ${small} leading-relaxed text-white`}>{api.live.prompt}</div>
              </div>
              <Working text={api.live.progress} onStop={() => void api.stop(api.live?.id || null)} />
            </div>
          )}
          {notice && (
            <div className="max-w-[88%] rounded-xl rounded-bl-sm border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] leading-relaxed text-red-700">
              {notice.text}
              {notice.upgrade && <Link href="/pricing" className="mt-1 block font-semibold underline">See plans</Link>}
            </div>
          )}
          <div ref={endRef} />
        </div>

        <form className="border-t border-slate-100 p-2.5" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {attachments.map((a) => (
                <div key={a.id} className={`relative h-14 w-14 overflow-hidden rounded-lg ring-1 ${a.status === 'error' ? 'ring-red-300' : 'ring-slate-200'}`} title={a.error || a.name}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={a.preview} alt={a.name} className={`h-full w-full object-cover ${a.status === 'ready' ? '' : 'opacity-50'}`} />
                  {a.status === 'uploading' && <Loader2 className="absolute inset-0 m-auto h-4 w-4 animate-spin text-violet-600" aria-label="Uploading" />}
                  {a.status === 'error' && <span className="absolute inset-x-0 bottom-0 bg-red-600/90 px-0.5 text-center text-[9px] font-semibold text-white">Failed</span>}
                  <button type="button" onClick={() => removeAttachment(a.id)} className="absolute right-0.5 top-0.5 rounded-full bg-black/60 p-0.5 text-white hover:bg-black/80" aria-label={`Remove ${a.name}`}>
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="relative">
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value.slice(0, 2000))}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData?.files || []).filter(isImageFile);
                if (files.length) { e.preventDefault(); addFiles(files); }
              }}
              placeholder={placeholder}
              rows={2}
              disabled={api.busy}
              className={`w-full resize-none rounded-xl border border-slate-200 bg-slate-50 py-2 ${phone ? 'pl-11 pr-14' : 'px-3 pl-9 pr-10 text-[12.5px]'} text-slate-800 placeholder-slate-400 focus:border-violet-300 focus:outline-none focus:ring-2 focus:ring-violet-200 disabled:opacity-60`}
            />
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={api.busy || attachments.length >= MAX_IMAGES}
              className={`absolute rounded-lg text-slate-400 ${phone ? 'bottom-2 left-0 flex w-11 items-center justify-center' : 'bottom-2.5 left-2 p-1'} hover:bg-violet-50 hover:text-violet-700 disabled:opacity-30`}
              title="Attach images (or paste / drop them here)"
              aria-label="Attach images"
            >
              <ImagePlus className={phone ? 'h-5 w-5' : 'h-4 w-4'} />
            </button>
            {api.busy ? (
              <button type="button" onClick={() => void api.stop(activeId)} className={`absolute right-2 rounded-lg bg-slate-700 text-white hover:bg-slate-800 ${sendSize}`} title="Stop Archie" aria-label="Stop Archie">
                <Square className="h-3 w-3 fill-current" />
              </button>
            ) : (
              <button type="submit" disabled={(!input.trim() && !ready.length) || uploading} title={uploading ? 'Waiting for images to upload' : undefined} className={`absolute right-2 rounded-lg bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-30 ${sendSize}`} aria-label="Send">
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className={`mt-1.5 items-center justify-between px-1 ${phone && keyboard ? 'hidden' : 'flex'} ${phone ? 'text-xs' : 'text-[10.5px]'} text-slate-400`}>
            <span>{api.busy ? 'You can close this — Archie keeps going.' : 'Changes show up right away.'}</span>
            <button type="button" onClick={onAskTeam} className="font-medium hover:text-slate-600">Ask a human</button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface Attachment {
  id: string;
  name: string;
  /** Local object URL for the thumbnail. */
  preview: string;
  status: 'uploading' | 'ready' | 'error';
  image?: ArchieImage;
  error?: string;
}

function SentImages({ images }: { images?: ArchieImage[] }) {
  if (!images?.length) return null;
  return (
    <div className="mb-1 flex max-w-[88%] flex-wrap justify-end gap-1">
      {images.map((img) => (
        <a key={img.url} href={img.url} target="_blank" rel="noreferrer" className="block h-14 w-14 overflow-hidden rounded-lg ring-1 ring-slate-200">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={img.url} alt={img.name || 'Attached image'} className="h-full w-full object-cover" />
        </a>
      ))}
    </div>
  );
}

function Working({ text, onStop }: { text: string; onStop: () => void }) {
  return (
    <div className="flex items-center gap-2 rounded-xl rounded-bl-sm bg-slate-100 px-3 py-2 text-[12px] text-slate-500">
      <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-500" />
      <span>{text}</span>
      <button type="button" onClick={onStop} className="ml-1 text-[10.5px] font-semibold text-slate-400 hover:text-slate-700">Stop</button>
    </div>
  );
}
