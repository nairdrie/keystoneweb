'use client';

import { useState } from 'react';
import { ChevronDown, Download, FileText, Forward, MoreHorizontal, Printer, Reply, ReplyAll } from 'lucide-react';
import { formatAddress, formatAddressList, formatBytes, hasOtherRecipients } from '@/lib/ops/mail/addresses';
import MailFrame, { printMail } from './MailFrame';
import { longDate, shortDate, type ComposeMode, type Message } from './mail-client';

export function initialOf(name: string | null, email: string): string {
  return ((name?.trim() || email)[0] ?? '?').toUpperCase();
}

function escape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** One message in a conversation. Older ones start folded to a single line. */
export default function MailMessage({
  message,
  ownEmail,
  startOpen,
  onCompose,
}: {
  message: Message;
  ownEmail: string | null;
  startOpen: boolean;
  onCompose: (mode: ComposeMode, message: Message) => void;
}) {
  const [open, setOpen] = useState(startOpen);
  const [showDetails, setShowDetails] = useState(false);
  const [showQuoted, setShowQuoted] = useState(false);
  const { body } = message;
  const from = formatAddress({ name: message.from_name, email: message.from_email });
  const sender = message.mine ? 'You' : message.from_name || message.from_email;
  const recipients = [...message.to_addrs, ...message.cc_addrs, ...message.bcc_addrs]
    .map((a) => (a.email === ownEmail ? 'me' : a.name || a.email));

  const details: Array<[string, string]> = [
    ['From', from],
    ['Reply to', formatAddressList(message.reply_to_addrs)],
    ['To', formatAddressList(message.to_addrs)],
    ['Cc', formatAddressList(message.cc_addrs)],
    ['Bcc', formatAddressList(message.bcc_addrs)],
    ['Date', longDate(message.created_at)],
    ['Subject', message.subject ?? ''],
    ['Message ID', message.message_id ?? ''],
  ];
  const shown = details.filter(([, value]) => value);

  function print() {
    const head = shown.filter(([label]) => label !== 'Subject' && label !== 'Message ID')
      .map(([label, value]) => `<div><b>${label}:</b> ${escape(value)}</div>`).join('');
    printMail(`<h1>${escape(message.subject || '(no subject)')}</h1>${head}`, body.html);
  }

  const icon = 'rounded-lg p-1.5 text-gray-500 transition-colors hover:bg-gray-800 hover:text-white';

  return (
    <article className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900">
      <header className="flex items-start gap-3 px-3 py-2.5 sm:px-4">
        <button type="button" onClick={() => setOpen((v) => !v)} className="flex min-w-0 flex-1 items-start gap-3 text-left" aria-expanded={open}>
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
            message.direction === 'outbound' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-gray-800 text-gray-300'
          }`}>
            {initialOf(message.from_name, message.from_email)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span className="truncate text-sm font-bold text-white">{sender}</span>
              {open && !message.mine && message.from_name && <span className="hidden truncate text-xs text-gray-500 sm:inline">{message.from_email}</span>}
              <time className="ml-auto shrink-0 text-[11px] text-gray-500" title={longDate(message.created_at)}>{shortDate(message.created_at)}</time>
            </span>
            <span className="block truncate text-xs text-gray-500">
              {open
                ? recipients.length > 0 ? `to ${recipients.join(', ')}` : 'recipients not recorded'
                : message.snippet}
            </span>
          </span>
        </button>
        {open && (
          <span className="flex shrink-0 items-center">
            <button type="button" className={icon} title="Reply" aria-label="Reply" onClick={() => onCompose('reply', message)}><Reply className="h-4 w-4" /></button>
            {hasOtherRecipients(message, ownEmail) && (
              <button type="button" className={icon} title="Reply all" aria-label="Reply all" onClick={() => onCompose('reply_all', message)}><ReplyAll className="h-4 w-4" /></button>
            )}
            <button type="button" className={icon} title="Forward" aria-label="Forward" onClick={() => onCompose('forward', message)}><Forward className="h-4 w-4" /></button>
            <button type="button" className={`${icon} hidden sm:block`} title="Print" aria-label="Print" onClick={print}><Printer className="h-4 w-4" /></button>
            <button
              type="button"
              className={icon}
              title={showDetails ? 'Hide details' : 'Show details'}
              aria-label="Message details"
              aria-expanded={showDetails}
              onClick={() => setShowDetails((v) => !v)}
            >
              <ChevronDown className={`h-4 w-4 transition-transform ${showDetails ? 'rotate-180' : ''}`} />
            </button>
          </span>
        )}
      </header>

      {open && (
        <div className="px-3 pb-3 sm:px-4 sm:pb-4">
          {showDetails && (
            <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg bg-gray-950 px-3 py-2 text-xs">
              {shown.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-gray-500">{label}</dt>
                  <dd className="select-text break-words text-gray-300">{value}</dd>
                </div>
              ))}
            </dl>
          )}

          {body.html
            ? <MailFrame html={showQuoted || !body.shortHtml ? body.html : body.shortHtml} title={`Message from ${sender}`} />
            : <p className="text-sm italic text-gray-500">This message has no text.</p>}
          {body.shortHtml && (
            <button
              type="button"
              onClick={() => setShowQuoted((v) => !v)}
              className="mt-2 rounded bg-gray-800 px-2 py-0.5 text-gray-400 hover:bg-gray-700 hover:text-white"
              title={showQuoted ? 'Hide earlier messages' : 'Show earlier messages'}
              aria-label={showQuoted ? 'Hide earlier messages' : 'Show earlier messages'}
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
          )}

          {message.attachments.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-2">
              {message.attachments.map((a) => (
                <li key={a.id} className="max-w-full">
                  <a
                    href={`/api/ops/mail/attachments/${message.id}/${encodeURIComponent(a.id)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-xs text-gray-200 transition-colors hover:border-gray-500"
                  >
                    <FileText className="h-4 w-4 shrink-0 text-gray-400" />
                    <span className="truncate">{a.filename}</span>
                    <span className="shrink-0 text-[10px] text-gray-500">{formatBytes(a.size)}</span>
                    <Download className="h-3.5 w-3.5 shrink-0 text-gray-500" />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </article>
  );
}
