'use client';

import { useId, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { formatAddress, parseAddress, parseAddressList } from '@/lib/ops/mail/addresses';
import type { MailAddress } from './mail-client';

/** Finished addresses, plus whatever is still being typed. */
export interface Recipients {
  chips: string[];
  text: string;
}

export const NO_RECIPIENTS: Recipients = { chips: [], text: '' };

export function toRecipients(list: string | undefined): Recipients {
  const { valid, invalid } = parseAddressList(list);
  return { chips: [...valid.map(formatAddress), ...invalid], text: '' };
}

export function recipientsText(value: Recipients): string {
  return [...value.chips, value.text.trim()].filter(Boolean).join(', ');
}

/** One of To, Cc or Bcc. Takes typing, pasted lists and picks from the address book. */
export default function RecipientField({
  label,
  value,
  onChange,
  contacts,
  autoFocus,
  disabled,
  children,
}: {
  label: string;
  value: Recipients;
  onChange: (value: Recipients) => void;
  contacts: MailAddress[];
  autoFocus?: boolean;
  disabled?: boolean;
  children?: React.ReactNode;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState(0);

  const matches = useMemo(() => {
    const query = value.text.trim().toLowerCase();
    if (!query) return [];
    const used = new Set(value.chips.map((c) => parseAddress(c)?.email));
    // Best match first: the start of the name or address, then the start of a later word, then anywhere.
    const rank = (c: MailAddress) => {
      const name = c.name?.toLowerCase() ?? '';
      if (name.startsWith(query) || c.email.startsWith(query)) return 0;
      if (name.includes(` ${query}`)) return 1;
      return name.includes(query) || c.email.includes(query) ? 2 : 3;
    };
    return contacts
      .filter((c) => !used.has(c.email) && rank(c) < 3)
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, 6);
  }, [contacts, value]);
  const open = focused && matches.length > 0;

  function commit(text: string) {
    const { valid, invalid } = parseAddressList(text);
    const chips = [...value.chips];
    for (const chip of [...valid.map(formatAddress), ...invalid]) if (!chips.includes(chip)) chips.push(chip);
    onChange({ chips, text: '' });
    setHighlight(0);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) return; // that means Send
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setHighlight((h) => (h + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
    } else if (open && (e.key === 'Enter' || e.key === 'Tab')) {
      e.preventDefault();
      commit(formatAddress(matches[Math.min(highlight, matches.length - 1)]));
    } else if (value.text.trim() && (e.key === 'Enter' || e.key === 'Tab')) {
      if (e.key === 'Enter') e.preventDefault();
      commit(value.text);
    } else if ((e.key === ',' || e.key === ';') && parseAddress(value.text)) {
      e.preventDefault();
      commit(value.text);
    } else if (e.key === 'Enter') {
      e.preventDefault();
    } else if (e.key === 'Backspace' && !value.text && value.chips.length > 0) {
      onChange({ chips: value.chips.slice(0, -1), text: '' });
    }
  }

  return (
    <div className="relative flex items-start gap-2 border-b border-gray-800 px-3 py-1.5">
      <label htmlFor={id} className="w-10 shrink-0 pt-1 text-xs text-gray-500">{label}</label>
      <div className="flex min-w-0 flex-1 cursor-text flex-wrap items-center gap-1" onClick={() => inputRef.current?.focus()}>
        {value.chips.map((chip) => {
          const parsed = parseAddress(chip);
          return (
            <span
              key={chip}
              title={parsed ? parsed.email : 'Not a valid email address'}
              className={`inline-flex max-w-full items-center gap-1 rounded-full py-0.5 pl-2 pr-1 text-xs ${
                parsed ? 'bg-gray-800 text-gray-200' : 'bg-red-950 text-red-300 ring-1 ring-red-800'
              }`}
            >
              <span className="truncate">{chip}</span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onChange({ ...value, chips: value.chips.filter((c) => c !== chip) })}
                className="rounded-full p-0.5 text-gray-500 hover:bg-gray-700 hover:text-white"
                aria-label={`Remove ${chip}`}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          );
        })}
        <input
          ref={inputRef}
          id={id}
          type="text"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus={autoFocus}
          disabled={disabled}
          value={value.text}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            if (value.text.trim()) commit(value.text);
          }}
          onChange={(e) => {
            setHighlight(0);
            onChange({ ...value, text: e.target.value });
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData('text');
            const { valid } = parseAddressList(pasted);
            if (valid.length === 0) return;
            e.preventDefault();
            commit(`${value.text}${pasted}`);
          }}
          onKeyDown={onKeyDown}
          className="min-w-[8rem] flex-1 bg-transparent py-0.5 text-sm text-white placeholder-gray-600 outline-none"
        />
      </div>
      {children}
      {open && (
        <ul
          id={`${id}-list`}
          role="listbox"
          className="absolute left-12 right-3 top-full z-20 overflow-hidden rounded-lg border border-gray-700 bg-gray-900 py-1 shadow-xl"
        >
          {matches.map((c, i) => (
            <li
              key={c.email}
              role="option"
              aria-selected={i === highlight}
              // mousedown, so the pick lands before the input loses focus
              onMouseDown={(e) => {
                e.preventDefault();
                commit(formatAddress(c));
              }}
              onMouseEnter={() => setHighlight(i)}
              className={`cursor-pointer px-3 py-1.5 text-xs ${i === highlight ? 'bg-gray-800' : ''}`}
            >
              {c.name && <span className="font-semibold text-white">{c.name} </span>}
              <span className="text-gray-400">{c.email}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
