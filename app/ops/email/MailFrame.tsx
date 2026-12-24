'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * No scripts, no forms, no frames, whatever slips through sanitising. Pictures
 * and web fonts may load; nothing else may.
 */
const POLICY = "default-src 'none'; img-src http: https: data:; style-src 'unsafe-inline' https:; font-src https: data:";

export function mailDocument(html: string, extraCss = ''): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}">`
    + '<meta name="referrer" content="no-referrer"><base target="_blank"><style>'
    + 'html,body{margin:0;padding:0;background:#fff}body{padding:16px;font:14px/1.5 Arial,Helvetica,sans-serif;color:#1f2937;overflow-wrap:anywhere}'
    + 'img{max-width:100%}table{max-width:100%}pre{white-space:pre-wrap}a{color:#2563eb}'
    + `${extraCss}</style></head><body>${html}</body></html>`;
}

/**
 * Someone else's email, shown the way they designed it. It sits in its own
 * document so its styles can't leak into the panel, or the panel's into it.
 */
export default function MailFrame({ html, title }: { html: string; title: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(80);
  const doc = useMemo(() => mailDocument(html), [html]);

  const measure = useCallback(() => {
    const body = ref.current?.contentDocument?.body;
    if (!body) return;
    // The body grows with its content. The html element would never shrink again.
    const wide = body.scrollWidth > body.clientWidth + 1;
    setHeight(Math.min(20_000, Math.ceil(body.getBoundingClientRect().height) + (wide ? 18 : 0)));
  }, []);

  const observer = useRef<ResizeObserver | null>(null);
  useEffect(() => () => observer.current?.disconnect(), []);

  const onLoad = useCallback(() => {
    measure();
    const body = ref.current?.contentDocument?.body;
    observer.current?.disconnect();
    if (!body) return;
    observer.current = new ResizeObserver(measure);
    observer.current.observe(body);
  }, [measure]);

  return (
    <iframe
      ref={ref}
      title={title}
      srcDoc={doc}
      onLoad={onLoad}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      className="block w-full rounded-lg bg-white"
      style={{ height }}
    />
  );
}

/** Print one message with its headers, in its own page rather than the whole panel. */
export function printMail(headerHtml: string, bodyHtml: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  frame.srcdoc = mailDocument(
    `<div class="ks-print-head">${headerHtml}</div>${bodyHtml}`,
    '.ks-print-head{border-bottom:1px solid #ccc;margin-bottom:16px;padding-bottom:12px;font-size:12px}.ks-print-head h1{font-size:18px;margin:0 0 8px}',
  );
  frame.onload = () => {
    frame.contentWindow?.addEventListener('afterprint', () => frame.remove());
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  };
  document.body.appendChild(frame);
}
