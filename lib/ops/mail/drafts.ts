import { COMPOSE_MODES } from './types';

export const DRAFT_COLUMNS =
  'id, mode, parent_id, to_text, cc_text, bcc_text, subject, body_html, attachments, created_at, updated_at';

/** The parts of a draft that come straight from the composer. */
export function draftFields(body: Record<string, unknown>) {
  const text = (key: string, max: number) => (typeof body[key] === 'string' ? (body[key] as string).slice(0, max) : '');
  return {
    mode: COMPOSE_MODES.find((m) => m === body.mode) ?? 'new',
    to_text: text('to', 20_000),
    cc_text: text('cc', 20_000),
    bcc_text: text('bcc', 20_000),
    subject: text('subject', 1_000),
    body_html: text('html', 500_000),
    updated_at: new Date().toISOString(),
  };
}
