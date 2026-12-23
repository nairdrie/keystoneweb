'use client';

import { useMemo } from 'react';
import { buildSignatureHtml } from '@/lib/email/signature';

/** The signature as recipients see it. Renders the HTML that is sent, so the two can't drift apart. */
export default function EmailSignaturePreview({
  senderName,
  fromEmail,
  className = 'rounded-md border border-gray-700 bg-white px-4 pb-4',
}: {
  senderName: string;
  fromEmail: string;
  className?: string;
}) {
  // Name and address are escaped by buildSignatureHtml.
  const html = useMemo(() => buildSignatureHtml({ senderName, fromEmail }), [senderName, fromEmail]);
  return <div className={`overflow-x-auto [&_a]:pointer-events-none ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}
