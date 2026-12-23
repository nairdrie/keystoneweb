import { NextRequest, NextResponse } from 'next/server';
import { readDraftAttachments } from '@/lib/ops/mail/attachments';
import { DRAFT_COLUMNS, draftFields } from '@/lib/ops/mail/drafts';
import { isUuid, readMessage, requireMailUser } from '@/lib/ops/mail/identity';

/** POST: start a draft. */
export async function POST(request: NextRequest) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;
  const body = await request.json().catch(() => ({}));
  const parent = isUuid(body.parentId) ? await readMessage(db, me, body.parentId) : null;
  const { data, error } = await db
    .from('ops_email_drafts')
    .insert({ ...draftFields(body), attachments: readDraftAttachments(body.attachments), parent_id: parent?.id ?? null, user_id: me.userId })
    .select(DRAFT_COLUMNS)
    .single();
  if (error || !data) {
    console.error('[ops/mail/drafts]', error?.message);
    return NextResponse.json({ error: "Couldn't save the draft." }, { status: 500 });
  }
  return NextResponse.json({ draft: data });
}
