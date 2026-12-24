/**
 * HTTP emulation of the parts of Resend's API that ops mail uses: sending,
 * reading back a sent email's Message-ID, received emails and their files.
 * Point RESEND_BASE_URL at it and nothing leaves this computer. Test-only.
 */
import http from 'node:http';

export interface SentEmail {
  id: string;
  message_id: string;
  idempotencyKey: string | null;
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  attachments?: Array<{ filename: string; content: unknown; content_type?: string; content_id?: string }>;
}

export interface Incoming {
  /** `Name <address>`, as in the raw header. */
  from: string;
  to: string[];
  cc?: string[];
  /** Addresses it was delivered for that aren't in To or Cc. */
  bcc?: string[];
  subject?: string;
  text?: string | null;
  html?: string | null;
  headers?: Record<string, string>;
  messageId?: string;
  files?: Array<{ filename: string; content: Buffer; type?: string; contentId?: string }>;
}

const bare = (address: string) => address.match(/<([^>]+)>/)?.[1] ?? address;

export async function startFakeResend(port: number) {
  const sent: SentEmail[] = [];
  const received = new Map<string, Record<string, unknown>>();
  const files = new Map<string, Buffer>();
  let refuse: string | null = null;
  let count = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (req.method === 'POST' && url.pathname === '/emails') {
      if (refuse) return send(422, { name: 'validation_error', message: refuse, statusCode: 422 });
      const key = String(req.headers['idempotency-key'] || '') || null;
      const again = key && sent.find((s) => s.idempotencyKey === key);
      if (again) return send(200, { id: again.id });
      const n = ++count;
      // The real service can replace the Message-ID it is given, so this one always does.
      const email = { ...JSON.parse(Buffer.concat(chunks).toString()), id: `sent-${n}`, message_id: `<real-${n}@mail.example>`, idempotencyKey: key };
      sent.push(email);
      return send(200, { id: email.id });
    }
    const file = files.get(url.pathname);
    if (file) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return res.end(file);
    }
    const attachment = url.pathname.match(/^\/emails\/receiving\/([^/]+)\/attachments\/([^/]+)$/);
    if (attachment) return send(200, { download_url: `http://127.0.0.1:${port}/files/${attachment[1]}/${attachment[2]}` });
    const incoming = url.pathname.match(/^\/emails\/receiving\/([^/]+)$/);
    if (incoming) {
      const email = received.get(incoming[1]);
      return email ? send(200, email) : send(404, { message: 'not found' });
    }
    const one = url.pathname.match(/^\/emails\/([^/]+)$/);
    const found = one && sent.find((s) => s.id === one[1]);
    return found ? send(200, found) : send(404, { message: 'not found' });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

  /** Deliver an email. Returns the webhook's `data`, which like the real one has no body, headers or names. */
  function deliver(mail: Incoming) {
    const id = `in-${++count}`;
    const messageId = mail.messageId ?? `<${id}@customer.example>`;
    const attachments = (mail.files ?? []).map((f, i) => {
      files.set(`/files/${id}/att-${i}`, f.content);
      return {
        id: `att-${i}`, filename: f.filename, content_type: f.type ?? 'application/octet-stream', size: f.content.length,
        content_disposition: f.contentId ? 'inline' : 'attachment', content_id: f.contentId ?? null,
      };
    });
    received.set(id, {
      id, from: bare(mail.from), to: mail.to.map(bare), cc: (mail.cc ?? []).map(bare), bcc: [], reply_to: [],
      subject: mail.subject ?? '', html: mail.html ?? null, text: mail.text ?? null, message_id: messageId, attachments,
      headers: { from: mail.from, to: mail.to.join(', '), ...(mail.cc?.length ? { cc: mail.cc.join(', ') } : {}), ...mail.headers },
    });
    return {
      email_id: id, from: bare(mail.from), to: mail.to.map(bare), cc: (mail.cc ?? []).map(bare), bcc: [] as string[],
      received_for: [...mail.to, ...(mail.cc ?? []), ...(mail.bcc ?? [])].map(bare), subject: mail.subject ?? '', message_id: messageId,
    };
  }

  return {
    sent,
    received,
    deliver,
    /** Make the next sends fail with this message; null to accept again. */
    refuseWith: (message: string | null) => { refuse = message; },
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}
