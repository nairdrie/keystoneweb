'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, FileText, Loader2, Lock, Paperclip, Send, Settings, Trash2, X } from 'lucide-react';
import EmailRichEditor from '@/app/components/email/EmailRichEditor';
import EmailSignaturePreview from '@/app/components/email/EmailSignaturePreview';
import { supabase } from '@/lib/db/supabase';
import { MAX_ATTACHMENTS_BYTES, formatAddress, formatBytes, isBlockedAttachment, parseAddressList } from '@/lib/ops/mail/addresses';
import MailFrame from './MailFrame';
import MailSettings from './MailSettings';
import RecipientField, { recipientsText, toRecipients, type Recipients } from './RecipientField';
import { longDate, mailApi, type ComposeStart, type DraftAttachment, type MailAddress, type MailIdentity, type SavedDraft } from './mail-client';

interface Upload extends DraftAttachment {
  key: string;
  state: 'uploading' | 'ready' | 'failed';
  error?: string;
}

const AUTOSAVE_MS = 1500;

let bookPromise: Promise<MailAddress[]> | null = null;
/** The address book, loaded once per page. */
function loadContacts(): Promise<MailAddress[]> {
  bookPromise ??= mailApi<{ contacts: MailAddress[] }>('contacts').then((r) => {
    if (r.data) return r.data.contacts;
    bookPromise = null;
    return [];
  });
  return bookPromise;
}

/**
 * Write and send one message. Used by the email page (new, reply, reply all,
 * forward, drafts), the leads page and the users page.
 */
export default function MailComposer({
  start,
  identity: givenIdentity,
  loginEmail = null,
  onSent,
  onClose,
  onDraftChange,
  className = '',
}: {
  start: ComposeStart;
  /** Left out outside the email page; the composer then looks it up. */
  identity?: MailIdentity;
  loginEmail?: string | null;
  onSent: (sent: { id: string; threadId: string; saved: boolean }) => void;
  onClose?: () => void;
  /** A draft was saved or thrown away. */
  onDraftChange?: () => void;
  className?: string;
}) {
  const [ownIdentity, setOwnIdentity] = useState<MailIdentity | null>(null);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const identity = givenIdentity ?? ownIdentity;
  const [showSettings, setShowSettings] = useState(false);
  const [contacts, setContacts] = useState<MailAddress[]>([]);

  const [to, setTo] = useState<Recipients>(() => toRecipients(start.to));
  const [cc, setCc] = useState<Recipients>(() => toRecipients(start.cc));
  const [bcc, setBcc] = useState<Recipients>(() => toRecipients(start.bcc));
  const [showCc, setShowCc] = useState(Boolean(start.cc));
  const [showBcc, setShowBcc] = useState(Boolean(start.bcc));
  const [subject, setSubject] = useState(start.subject ?? '');
  const [html, setHtml] = useState(start.html ?? '');
  const [plain, setPlain] = useState('');
  const [files, setFiles] = useState<Upload[]>(() =>
    (start.attachments ?? []).map((a, i) => ({ ...a, key: `start-${i}`, state: 'ready' as const })));
  const [includeQuote, setIncludeQuote] = useState(true);
  const [showQuote, setShowQuote] = useState(start.mode === 'forward');
  const [dragging, setDragging] = useState(false);

  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftState, setDraftState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');

  const messageId = useRef<string>(crypto.randomUUID());
  const draftId = useRef<string | null>(start.draftId ?? null);
  const fileInput = useRef<HTMLInputElement>(null);
  const closed = useRef(false);

  useEffect(() => {
    if (!givenIdentity) {
      mailApi<{ identity: MailIdentity }>('settings').then((r) => (r.data ? setOwnIdentity(r.data.identity) : setIdentityError(r.error)));
    }
    loadContacts().then(setContacts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Drafts ────────────────────────────────────────────────────────────────

  const draftBody = JSON.stringify({
    mode: start.mode,
    parentId: start.parentId ?? null,
    to: recipientsText(to),
    cc: recipientsText(cc),
    bcc: recipientsText(bcc),
    subject,
    html,
    attachments: files.filter((f) => f.state === 'ready').map(({ filename, contentType, size, path, fromMessageId, fromAttachmentId }) => (
      { filename, contentType, size, path, fromMessageId, fromAttachmentId }
    )),
  });
  const latest = useRef(draftBody);
  const savedAs = useRef<string | null>(null);
  latest.current = draftBody;
  // What the composer opened with isn't a draft until something changes.
  if (savedAs.current === null) savedAs.current = draftBody;

  const saving = useRef<Promise<void>>(Promise.resolve());
  const saveDraft = useCallback((): Promise<void> => {
    // One save at a time, always with the newest text, so two can't create two drafts.
    saving.current = saving.current.then(async () => {
      const text = latest.current;
      if (closed.current || text === savedAs.current) return;
      setDraftState('saving');
      const id = draftId.current;
      const res = id
        ? await mailApi(`drafts/${id}`, { method: 'PUT', body: JSON.parse(text) })
        : await mailApi<{ draft: SavedDraft }>('drafts', { method: 'POST', body: JSON.parse(text) });
      if (res.error !== null) {
        setDraftState('failed');
        return;
      }
      if (!id) draftId.current = (res.data as { draft: SavedDraft }).draft.id;
      savedAs.current = text;
      setDraftState('saved');
      onDraftChange?.();
    });
    return saving.current;
  }, [onDraftChange]);

  useEffect(() => {
    if (draftBody === savedAs.current) return;
    const timer = setTimeout(() => void saveDraft(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [draftBody, saveDraft]);

  // Leaving the conversation or closing the window keeps what was written.
  const saveRef = useRef(saveDraft);
  saveRef.current = saveDraft;
  useEffect(() => () => void saveRef.current(), []);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (!closed.current && latest.current !== savedAs.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  async function discard() {
    const written = Boolean(draftId.current) || latest.current !== savedAs.current;
    if (written && !window.confirm('Throw this draft away?')) return;
    closed.current = true;
    await saving.current;
    if (draftId.current) {
      await mailApi(`drafts/${draftId.current}`, { method: 'DELETE' });
      onDraftChange?.();
    }
    onClose?.();
  }

  // ── Attachments ───────────────────────────────────────────────────────────

  async function addFiles(list: File[]) {
    setError(null);
    let total = files.reduce((sum, f) => sum + f.size, 0);
    for (const file of list) {
      const name = file.name || 'image.png';
      if (isBlockedAttachment(name)) {
        setError(`${name} is a type of file that email providers block. Zip it or share a link.`);
        continue;
      }
      if (total + file.size > MAX_ATTACHMENTS_BYTES) {
        setError(`${name} doesn't fit. Attachments can add up to 25 MB; share a link for bigger files.`);
        continue;
      }
      total += file.size;
      void upload(file, name);
    }
  }

  async function upload(file: File, name: string) {
    const key = crypto.randomUUID();
    const contentType = file.type || 'application/octet-stream';
    setFiles((prev) => [...prev, { key, filename: name, contentType, size: file.size, state: 'uploading' }]);
    const update = (patch: Partial<Upload>) => setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, ...patch } : f)));

    const ticket = await mailApi<{ bucket: string; path: string; token: string; filename: string }>('attachments', {
      method: 'POST',
      body: { filename: name, size: file.size },
    });
    if (ticket.error !== null) return update({ state: 'failed', error: ticket.error });
    const { bucket, path, token, filename } = ticket.data;
    const { error: uploadError } = await supabase.storage.from(bucket).uploadToSignedUrl(path, token, file, { contentType });
    if (uploadError) return update({ state: 'failed', error: "Upload failed. Remove it and try again." });
    update({ state: 'ready', path, filename });
  }

  // ── Sending ───────────────────────────────────────────────────────────────

  const uploading = files.some((f) => f.state === 'uploading');

  async function send() {
    if (sending) return;
    setError(null);
    const lists = [to, cc, bcc].map(recipientsText);
    const parsed = lists.map((l) => parseAddressList(l));
    const invalid = parsed.flatMap((p) => p.invalid);
    if (invalid.length > 0) return setError(`Not a valid email address: ${invalid.join(', ')}`);
    if (parsed[0].valid.length === 0) return setError('Add someone to the To line.');
    if (uploading) return setError('Wait for the attachments to finish uploading.');
    if (files.some((f) => f.state === 'failed')) return setError("Remove the attachment that didn't upload, then send again.");
    if (start.mode !== 'forward' && !plain.trim() && !hasText(html) && files.length === 0) return setError('Write a message first.');
    if (!subject.trim() && !window.confirm('Send without a subject?')) return;

    setSending(true);
    // The draft is the safety net: if this page closes or the send fails, the text is still there.
    await saveDraft();
    const res = await mailApi<{ id: string; threadId: string; saved: boolean }>('send', {
      method: 'POST',
      body: {
        ...JSON.parse(latest.current),
        id: messageId.current,
        draftId: draftId.current,
        includeQuote,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    });
    setSending(false);
    if (res.error !== null) {
      // Same id after a dropped connection: it may have gone out, and must not go twice.
      if (!res.offline) messageId.current = crypto.randomUUID();
      return setError(res.error);
    }
    closed.current = true;
    onDraftChange?.();
    onSent(res.data);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void send();
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────

  if (!identity) {
    return (
      <div className={`flex items-center justify-center bg-gray-900 p-8 text-sm text-gray-500 ${className}`}>
        {identityError ?? <Loader2 className="h-5 w-5 animate-spin" />}
      </div>
    );
  }

  const settings = showSettings && (
    <MailSettings
      identity={identity}
      loginEmail={loginEmail}
      onClose={() => setShowSettings(false)}
      onSaved={(next) => { setOwnIdentity(next); setShowSettings(false); }}
    />
  );

  if (!identity.workEmail) {
    return (
      <div className={`bg-gray-900 p-6 text-center ${className}`}>
        <p className="text-sm font-semibold text-white">You don&apos;t have a work email yet</p>
        <p className="mt-1 text-xs text-gray-400">
          Choose your @keystoneweb.ca address to start sending.
        </p>
        {!givenIdentity && (
          <button
            type="button"
            onClick={() => setShowSettings(true)}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-emerald-500"
          >
            <Settings className="h-3.5 w-3.5" /> Set it up
          </button>
        )}
        {settings}
      </div>
    );
  }

  const quote = start.original;
  const isForward = start.mode === 'forward';

  return (
    <div
      className={`relative flex min-h-0 flex-col bg-gray-900 ${className}`}
      onKeyDown={onKeyDown}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
      onDropCapture={(e) => {
        if (e.dataTransfer.files.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        setDragging(false);
        void addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex items-center gap-2 border-b border-gray-800 px-3 py-1.5 text-sm">
          <span className="w-10 shrink-0 text-xs text-gray-500">From</span>
          <span className="min-w-0 flex-1 truncate text-gray-300" title="Mail always goes out from your work email">
            {formatAddress({ name: identity.displayName, email: identity.workEmail })}
          </span>
        </div>

        <RecipientField label="To" value={to} onChange={setTo} contacts={contacts} disabled={sending} autoFocus={!start.to}>
          <div className="flex shrink-0 gap-2 pt-1 text-xs text-gray-500">
            {!showCc && <button type="button" className="hover:text-white" onClick={() => setShowCc(true)}>Cc</button>}
            {!showBcc && <button type="button" className="hover:text-white" onClick={() => setShowBcc(true)}>Bcc</button>}
          </div>
        </RecipientField>
        {showCc && <RecipientField label="Cc" value={cc} onChange={setCc} contacts={contacts} disabled={sending} autoFocus={!start.cc} />}
        {showBcc && <RecipientField label="Bcc" value={bcc} onChange={setBcc} contacts={contacts} disabled={sending} autoFocus={!start.bcc} />}

        <label className="flex items-center gap-2 border-b border-gray-800 px-3 py-1.5">
          <span className="w-10 shrink-0 text-xs text-gray-500">Subj.</span>
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            disabled={sending}
            aria-label="Subject"
            className="min-w-0 flex-1 bg-transparent py-0.5 text-sm font-semibold text-white outline-none"
          />
        </label>

        <div className="space-y-3 p-3">
          <EmailRichEditor
            value={html}
            onChange={(nextHtml, nextPlain) => { setHtml(nextHtml); setPlain(nextPlain); }}
            onImageFile={(file) => void addFiles([file])}
            placeholder={isForward ? 'Add a note (optional)…' : 'Write your message…'}
            minHeight={140}
            autoFocus={Boolean(start.to)}
            // Lines sit as close together here as they will in the recipient's inbox.
            editorClassName="[&_p]:!my-0 [&_ul]:!my-0 [&_ol]:!my-0 [&_li]:!my-0 text-gray-800"
          />

          <div>
            <p className="mb-1 flex items-center gap-1 text-[11px] text-gray-500">
              <Lock className="h-3 w-3" /> Signature, added automatically
            </p>
            <EmailSignaturePreview senderName={identity.displayName} fromEmail={identity.workEmail} className="rounded-lg bg-white px-3 pb-3 [&_table]:!mt-3" />
          </div>

          {quote && (
            <div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-gray-500">
                <button type="button" onClick={() => setShowQuote((v) => !v)} className="flex items-center gap-1 hover:text-white">
                  {showQuote ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  {isForward ? 'Forwarded message' : 'Original message'}
                </button>
                {!isForward && (
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={includeQuote} onChange={(e) => setIncludeQuote(e.target.checked)} className="accent-emerald-600" />
                    Include it below my reply
                  </label>
                )}
              </div>
              {showQuote && (
                <div className="mt-2 rounded-lg border border-gray-800 bg-gray-950 p-2">
                  <p className="mb-2 px-1 text-[11px] text-gray-500">
                    {formatAddress({ name: quote.from_name, email: quote.from_email })} · {longDate(quote.created_at)}
                  </p>
                  <MailFrame html={quote.body.html} title="Original message" />
                </div>
              )}
            </div>
          )}

          {files.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {files.map((f) => (
                <li
                  key={f.key}
                  className={`flex max-w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                    f.state === 'failed' ? 'border-red-800 bg-red-950 text-red-300' : 'border-gray-700 bg-gray-800 text-gray-200'
                  }`}
                >
                  {f.state === 'uploading' ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> : <FileText className="h-3.5 w-3.5 shrink-0" />}
                  <span className="truncate" title={f.error ?? f.filename}>{f.filename}</span>
                  <span className="shrink-0 text-[10px] text-gray-500">{f.state === 'failed' ? 'failed' : formatBytes(f.size)}</span>
                  <button
                    type="button"
                    onClick={() => setFiles((prev) => prev.filter((x) => x.key !== f.key))}
                    disabled={sending}
                    className="shrink-0 rounded p-0.5 text-gray-500 hover:text-white"
                    aria-label={`Remove ${f.filename}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="flex flex-none items-start gap-1.5 border-t border-red-900/50 bg-red-950/40 px-3 py-2 text-xs text-red-300">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" /> {error}
        </p>
      )}

      <div className="flex flex-none items-center gap-2 border-t border-gray-800 px-3 py-2">
        <button
          type="button"
          onClick={() => void send()}
          disabled={sending}
          title="Send (Ctrl+Enter)"
          className="flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-bold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
        >
          {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          {sending ? 'Sending…' : 'Send'}
        </button>
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          disabled={sending}
          className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold text-gray-400 hover:bg-gray-800 hover:text-white"
        >
          <Paperclip className="h-3.5 w-3.5" /> Attach
        </button>
        <input
          ref={fileInput}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            void addFiles(Array.from(e.target.files ?? []));
            e.target.value = '';
          }}
        />
        <span className="ml-auto text-[11px] text-gray-500" aria-live="polite">
          {draftState === 'saving' && 'Saving draft…'}
          {draftState === 'saved' && 'Draft saved'}
          {draftState === 'failed' && <span className="text-amber-400">Draft not saved</span>}
        </span>
        {onClose && (
          <button
            type="button"
            onClick={() => void discard()}
            disabled={sending}
            className="rounded-lg p-1.5 text-gray-500 hover:bg-red-500/10 hover:text-red-400"
            title="Discard draft"
            aria-label="Discard draft"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}
      </div>

      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center border-2 border-dashed border-emerald-500 bg-gray-950/80 text-sm font-bold text-emerald-300">
          Drop files to attach them
        </div>
      )}
      {settings}
    </div>
  );
}

function hasText(html: string): boolean {
  return html.replace(/<[^>]+>|&nbsp;|\s/g, '').length > 0;
}
