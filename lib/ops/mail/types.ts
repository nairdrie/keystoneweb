/** Shared shapes for ops mail. Safe to import from the browser. */

export interface MailAddress {
  email: string;
  name: string | null;
}

export type ComposeMode = 'new' | 'reply' | 'reply_all' | 'forward';

export const COMPOSE_MODES: readonly ComposeMode[] = ['new', 'reply', 'reply_all', 'forward'];

/** An attachment as stored on a message row. */
export interface StoredAttachment {
  id: string;
  filename: string;
  content_type: string;
  size: number | null;
  /** Where the file is in the ops-mail bucket. Null until a received file has been copied there. */
  path: string | null;
  /** Content-ID without angle brackets, when the message body shows the file inline. */
  content_id: string | null;
  inline: boolean;
}

/** An attachment on a message being written: a fresh upload, or a file from a message being forwarded. */
export interface DraftAttachment {
  filename: string;
  contentType: string;
  size: number;
  path?: string;
  fromMessageId?: string;
  fromAttachmentId?: string;
}

export interface MailRow {
  id: string;
  thread_id: string | null;
  mailbox_user_id: string | null;
  sent_by_user_id: string | null;
  direction: 'inbound' | 'outbound';
  from_email: string;
  from_name: string | null;
  to_addrs: MailAddress[];
  cc_addrs: MailAddress[];
  bcc_addrs: MailAddress[];
  reply_to_addrs: MailAddress[];
  participants: string | null;
  subject: string | null;
  body_text: string | null;
  body_html: string | null;
  attachments: StoredAttachment[];
  message_id_header: string | null;
  in_reply_to: string | null;
  references_header: string | null;
  resend_email_id: string | null;
  status: string;
  priority: string;
  notes: string | null;
  is_read: boolean;
  message_count: number;
  last_snippet: string | null;
  last_message_at: string;
  last_inbound_at: string | null;
  trashed_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Who someone is when they use ops mail. */
export interface MailIdentity {
  userId: string;
  /** Their own @keystoneweb.ca address. Null until it is set, and then they can't send. */
  workEmail: string | null;
  /** Name on the From line and in the signature. */
  displayName: string;
}
