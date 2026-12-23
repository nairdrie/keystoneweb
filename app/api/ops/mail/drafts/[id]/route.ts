import { NextRequest, NextResponse } from 'next/server';
import { readDraftAttachments, removeFiles } from '@/lib/ops/mail/attachments';
import { DRAFT_COLUMNS, draftFields } from '@/lib/ops/mail/drafts';
import { isUuid, requireMailUser, type AdminDb } from '@/lib/ops/mail/identity';
import type { DraftAttachment } from '@/lib/ops/mail/types';

type Params = { params: Promise<{ id: string }> };

async function readDraft(db: AdminDb, userId: string, id: string) {
  if (!isUuid(id)) return null;
  const { data } = await db.from('ops_email_drafts').select(DRAFT_COLUMNS).eq('id', id).eq('user_id', userId).maybeSingle();
  return data as unknown as { id: string; attachments: DraftAttachment[] } | null;
}

export async function GET(_request: NextRequest, { params }: Params) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;
  const draft = await readDraft(db, me.userId, (await params).id);
  if (!draft) return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
  return NextResponse.json({ draft });
}

/** PUT: save the draft again. Files taken off it are deleted. */
export async function PUT(request: NextRequest, { params }: Params) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;
  const draft = await readDraft(db, me.userId, (await params).id);
  if (!draft) return NextResponse.json({ error: 'Draft not found' }, { status: 404 });

  const body = await request.json().catch(() => ({}));
  const attachments = readDraftAttachments(body.attachments);
  const { error } = await db.from('ops_email_drafts').update({ ...draftFields(body), attachments }).eq('id', draft.id).eq('user_id', me.userId);
  if (error) return NextResponse.json({ error: "Couldn't save the draft." }, { status: 500 });

  const kept = new Set(attachments.map((a) => a.path));
  await removeUnsent(db, me.userId, ownUploads(draft.attachments, me.userId).filter((path) => !kept.has(path)));
  return NextResponse.json({ ok: true });
}

/** DELETE: throw the draft away, with its uploads. */
export async function DELETE(_request: NextRequest, { params }: Params) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;
  const draft = await readDraft(db, me.userId, (await params).id);
  if (!draft) return NextResponse.json({ ok: true });
  const { error } = await db.from('ops_email_drafts').delete().eq('id', draft.id).eq('user_id', me.userId);
  if (error) return NextResponse.json({ error: "Couldn't delete the draft." }, { status: 500 });
  await removeUnsent(db, me.userId, ownUploads(draft.attachments, me.userId));
  return NextResponse.json({ ok: true });
}

/** A sent message keeps using the files it was sent with, even if its draft was left behind. */
async function removeUnsent(db: AdminDb, userId: string, paths: string[]): Promise<void> {
  const unsent: string[] = [];
  for (const path of paths) {
    const { data, error } = await db
      .from('support_requests')
      .select('id')
      .eq('sent_by_user_id', userId)
      .contains('attachments', JSON.stringify([{ path }]))
      .limit(1);
    if (!error && !data?.length) unsent.push(path);
  }
  await removeFiles(db, unsent);
}

function ownUploads(attachments: DraftAttachment[] | null, userId: string): string[] {
  return (attachments ?? []).map((a) => a.path).filter((p): p is string => Boolean(p?.startsWith(`up/${userId}/`)));
}
