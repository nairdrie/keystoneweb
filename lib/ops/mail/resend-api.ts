/**
 * The parts of Resend's API that the installed SDK doesn't fully cover: received
 * mail with cid: images kept as they were sent, and the Message-ID a sent email
 * really went out with.
 */
import { IS_STAGING } from '@/lib/env/domain';

export interface ReceivedAttachment {
  id: string;
  filename: string | null;
  content_type: string | null;
  content_disposition: string | null;
  content_id: string | null;
  size?: number | null;
}

export interface ReceivedEmail {
  id: string;
  from: string;
  to: string[] | null;
  cc: string[] | null;
  bcc: string[] | null;
  reply_to: string[] | null;
  received_for?: string[] | null;
  subject: string | null;
  html: string | null;
  text: string | null;
  headers: Record<string, string> | null;
  message_id: string | null;
  attachments: ReceivedAttachment[] | null;
}

const BASE = () => process.env.RESEND_BASE_URL || 'https://api.resend.com';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function get<T>(path: string): Promise<{ data: T | null; error: string | null; status: number }> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { data: null, error: 'RESEND_API_KEY is not set', status: 0 };
  try {
    const res = await fetch(`${BASE()}${path}`, {
      headers: { Authorization: `Bearer ${key}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { data: null, error: `Resend ${res.status}`, status: res.status };
    return { data: (await res.json()) as T, error: null, status: res.status };
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Resend request failed', status: 0 };
  }
}

/** A received email in full. Resend can fire the webhook before the body is ready, so this waits for it. */
export async function fetchReceivedEmail(
  emailId: string,
  delays: number[] = [0, 2000, 5000],
): Promise<{ email: ReceivedEmail | null; error: string | null }> {
  let email: ReceivedEmail | null = null;
  let error: string | null = null;
  for (const delay of delays) {
    if (delay) await wait(delay);
    const res = await get<ReceivedEmail>(`/emails/receiving/${encodeURIComponent(emailId)}?html_format=cid`);
    if (res.data) {
      email = res.data;
      error = null;
      if (email.html || email.text) break;
    } else {
      error = res.error;
      if (res.status === 401 || res.status === 403) break;
    }
  }
  return { email, error };
}

/** The bytes of one received attachment. */
export async function fetchReceivedAttachment(emailId: string, attachmentId: string): Promise<Buffer | null> {
  const { data } = await get<{ download_url?: string }>(
    `/emails/receiving/${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(attachmentId)}`,
  );
  if (!data?.download_url) return null;
  try {
    const res = await fetch(data.download_url, { cache: 'no-store', signal: AbortSignal.timeout(60_000) });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** The Message-ID recipients see. The mail server can replace the one we ask for, so read it back. */
export async function fetchSentMessageId(resendId: string, delays: number[] = [0]): Promise<string | null> {
  if (IS_STAGING) return null;
  for (const delay of delays) {
    if (delay) await wait(delay);
    const { data } = await get<{ message_id?: string | null }>(`/emails/${encodeURIComponent(resendId)}`);
    if (data?.message_id) return data.message_id;
  }
  return null;
}
