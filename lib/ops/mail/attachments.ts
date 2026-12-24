import { randomUUID } from 'node:crypto';
import { MAX_ATTACHMENTS_BYTES, isBlockedAttachment } from './addresses';
import { readMessage, type AdminDb } from './identity';
import { fetchReceivedAttachment, type ReceivedAttachment } from './resend-api';
import type { DraftAttachment, MailIdentity, MailRow, StoredAttachment } from './types';

export const MAIL_BUCKET = 'ops-mail';

/** A name that is safe both as a storage key and in a Content-Disposition header. */
export function safeFilename(name: string | null | undefined, fallback = 'attachment'): string {
  const base = (name ?? '').split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim();
  return base.slice(-120) || fallback;
}

/** Storage keys only take plain characters; the real name is kept on the message. */
function storageKey(name: string): string {
  return name.normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+/, '').slice(-80) || 'file';
}

/** Where someone's own uploads go until the message is sent. */
export function uploadPath(userId: string, filename: string): string {
  return `up/${userId}/${randomUUID()}/${storageKey(safeFilename(filename))}`;
}

export function isOwnUpload(path: string, userId: string): boolean {
  return path.startsWith(`up/${userId}/`) && !path.includes('..');
}

export function describeReceived(list: ReceivedAttachment[] | null | undefined): StoredAttachment[] {
  return (list ?? []).map((a, i) => {
    const contentId = a.content_id?.trim().replace(/^<|>$/g, '') || null;
    return {
      id: a.id,
      filename: safeFilename(a.filename, `attachment-${i + 1}`),
      content_type: a.content_type || 'application/octet-stream',
      size: a.size ?? null,
      path: null,
      content_id: contentId,
      inline: a.content_disposition === 'inline' && Boolean(contentId),
    };
  });
}

/**
 * Copy a received email's files into our own storage: Resend deletes them after
 * 30 days. Every mailbox copy of the message points at the same files.
 */
export async function storeReceivedAttachments(db: AdminDb, emailId: string, attachments: StoredAttachment[]): Promise<StoredAttachment[]> {
  const stored: StoredAttachment[] = [];
  for (const att of attachments) {
    if (att.path) {
      stored.push(att);
      continue;
    }
    const bytes = await fetchReceivedAttachment(emailId, att.id);
    if (!bytes) {
      console.error(`[ops/mail] could not download attachment ${att.id} of ${emailId}`);
      stored.push(att);
      continue;
    }
    const path = `in/${emailId}/${att.id}/${storageKey(att.filename)}`;
    const { error } = await db.storage.from(MAIL_BUCKET).upload(path, bytes, { contentType: att.content_type, upsert: true });
    if (error) {
      console.error(`[ops/mail] could not store attachment ${att.id} of ${emailId}:`, error.message);
      stored.push(att);
      continue;
    }
    stored.push({ ...att, path, size: bytes.length });
  }
  if (stored.some((a, i) => a.path !== attachments[i].path)) {
    await db.from('support_requests').update({ attachments: stored }).eq('resend_email_id', emailId).eq('direction', 'inbound');
  }
  return stored;
}

/** One file of a message, copied from Resend first if that hasn't happened yet. */
export async function findStoredFile(db: AdminDb, message: MailRow, attachmentId: string): Promise<StoredAttachment | null> {
  const att = message.attachments.find((a) => a.id === attachmentId);
  if (!att) return null;
  if (att.path || message.direction !== 'inbound' || !message.resend_email_id) return att.path ? att : null;
  const stored = await storeReceivedAttachments(db, message.resend_email_id, message.attachments);
  return stored.find((a) => a.id === attachmentId && a.path) ?? null;
}

async function readFile(db: AdminDb, path: string): Promise<Buffer | null> {
  const { data, error } = await db.storage.from(MAIL_BUCKET).download(path);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

export interface OutgoingFile {
  record: StoredAttachment;
  content: Buffer;
}

/**
 * Load the files for an outgoing message. A file taken from another message is
 * copied, so deleting the original later doesn't empty the one that was sent.
 */
export async function loadOutgoingFiles(
  db: AdminDb,
  me: Pick<MailIdentity, 'userId'>,
  messageId: string,
  wanted: DraftAttachment[],
  inline: { message: MailRow; files: StoredAttachment[] } | null,
): Promise<{ files: OutgoingFile[] } | { error: string }> {
  const files: OutgoingFile[] = [];

  const copyFrom = async (source: MailRow, attachmentId: string, isInline: boolean) => {
    const original = await findStoredFile(db, source, attachmentId);
    const content = original?.path ? await readFile(db, original.path) : null;
    if (!original || !content) return false;
    const path = `out/${messageId}/${files.length + 1}/${storageKey(original.filename)}`;
    const { error } = await db.storage.from(MAIL_BUCKET).upload(path, content, { contentType: original.content_type, upsert: true });
    if (error) return false;
    files.push({
      record: { ...original, id: randomUUID(), path, size: content.length, content_id: isInline ? original.content_id : null, inline: isInline },
      content,
    });
    return true;
  };

  for (const item of wanted) {
    const filename = safeFilename(item.filename);
    if (isBlockedAttachment(filename)) return { error: `${filename} is a type of file that email providers block. Zip it or share a link.` };
    if (item.path) {
      if (!isOwnUpload(item.path, me.userId)) return { error: `${filename} could not be attached. Remove it and add it again.` };
      const content = await readFile(db, item.path);
      if (!content) return { error: `${filename} didn't finish uploading. Remove it and add it again.` };
      files.push({
        record: {
          id: randomUUID(),
          filename,
          content_type: item.contentType || 'application/octet-stream',
          size: content.length,
          path: item.path,
          content_id: null,
          inline: false,
        },
        content,
      });
    } else {
      const source = await readMessage(db, me, item.fromMessageId);
      if (!source || !(await copyFrom(source, String(item.fromAttachmentId ?? ''), false))) {
        return { error: `${filename} from the original message is no longer available. Remove it to send without it.` };
      }
    }
  }

  // Pictures shown inside the quoted message. Not worth failing a send over.
  for (const file of inline?.files ?? []) {
    if (!(await copyFrom(inline!.message, file.id, true))) {
      console.warn(`[ops/mail] inline image ${file.id} of ${inline!.message.id} is gone; sending without it`);
    }
  }

  const total = files.reduce((sum, f) => sum + f.content.length, 0);
  if (total > MAX_ATTACHMENTS_BYTES) return { error: 'The attachments add up to more than 25 MB. Remove one or share a link instead.' };
  return { files };
}

export async function removeFiles(db: AdminDb, paths: Array<string | null | undefined>): Promise<void> {
  const list = paths.filter((p): p is string => Boolean(p));
  if (list.length === 0) return;
  const { error } = await db.storage.from(MAIL_BUCKET).remove(list);
  if (error) console.error('[ops/mail] could not remove files:', error.message);
}

/** Read the attachment list a browser sent, dropping anything malformed. */
export function readDraftAttachments(value: unknown): DraftAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 50).flatMap((raw) => {
    if (!raw || typeof raw !== 'object') return [];
    const a = raw as Record<string, unknown>;
    const text = (key: string) => (typeof a[key] === 'string' ? (a[key] as string) : undefined);
    const item: DraftAttachment = {
      filename: safeFilename(text('filename')),
      contentType: text('contentType') ?? 'application/octet-stream',
      size: typeof a.size === 'number' && a.size >= 0 ? a.size : 0,
      path: text('path'),
      fromMessageId: text('fromMessageId'),
      fromAttachmentId: text('fromAttachmentId'),
    };
    return item.path || (item.fromMessageId && item.fromAttachmentId) ? [item] : [];
  });
}
