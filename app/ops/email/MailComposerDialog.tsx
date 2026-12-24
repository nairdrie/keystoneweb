'use client';

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Minus, Square, X } from 'lucide-react';
import MailComposer from './MailComposer';
import type { ComposeStart, MailIdentity } from './mail-client';

/** A new message in a window at the corner of the page. Closing it keeps the draft. */
export default function MailComposerDialog({
  start,
  identity,
  loginEmail,
  title = 'New message',
  onClose,
  onSent,
  onDraftChange,
}: {
  start: ComposeStart;
  identity?: MailIdentity;
  loginEmail?: string | null;
  title?: string;
  onClose: () => void;
  onSent: (sent: { id: string; threadId: string; saved: boolean }) => void;
  onDraftChange?: () => void;
}) {
  const [minimised, setMinimised] = useState(false);
  return createPortal(
    <div
      role="dialog"
      aria-label={title}
      className={`fixed inset-x-0 bottom-0 z-[80] flex flex-col overflow-hidden border border-gray-700 bg-gray-900 shadow-2xl sm:inset-x-auto sm:right-6 sm:w-[640px] sm:rounded-t-xl ${
        minimised ? '' : 'top-0 sm:top-auto sm:h-[min(760px,calc(100vh-80px))]'
      }`}
    >
      <div className="flex flex-none items-center gap-1 bg-gray-800 px-4 py-2">
        <h2 className="flex-1 truncate text-sm font-bold text-white">{title}</h2>
        <button
          type="button"
          onClick={() => setMinimised((v) => !v)}
          className="rounded p-1 text-gray-400 hover:bg-gray-700 hover:text-white"
          aria-label={minimised ? 'Open' : 'Minimise'}
        >
          {minimised ? <Square className="h-3.5 w-3.5" /> : <Minus className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-gray-400 hover:bg-gray-700 hover:text-white"
          title="Close and keep the draft"
          aria-label="Close and keep the draft"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      {/* Stays mounted while minimised, so nothing typed is lost. */}
      <MailComposer
        start={start}
        identity={identity}
        loginEmail={loginEmail}
        onClose={onClose}
        onSent={onSent}
        onDraftChange={onDraftChange}
        className={minimised ? 'hidden' : 'flex-1'}
      />
    </div>,
    document.body,
  );
}
