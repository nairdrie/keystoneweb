import { NextRequest, NextResponse } from 'next/server';
import { MAX_ATTACHMENTS_BYTES, isBlockedAttachment } from '@/lib/ops/mail/addresses';
import { MAIL_BUCKET, safeFilename, uploadPath } from '@/lib/ops/mail/attachments';
import { requireMailUser } from '@/lib/ops/mail/identity';

/**
 * POST { filename, size }: get a one-time link to upload an attachment straight
 * to storage. Files can't come through here: request bodies are capped at 4.5 MB.
 */
export async function POST(request: NextRequest) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;

  const body = await request.json().catch(() => ({}));
  const filename = safeFilename(typeof body.filename === 'string' ? body.filename : '');
  if (isBlockedAttachment(filename)) {
    return NextResponse.json({ error: `${filename} is a type of file that email providers block. Zip it or share a link.` }, { status: 400 });
  }
  if (typeof body.size !== 'number' || body.size <= 0) return NextResponse.json({ error: `${filename} is empty.` }, { status: 400 });
  if (body.size > MAX_ATTACHMENTS_BYTES) {
    return NextResponse.json({ error: `${filename} is over 25 MB. Share a link instead.` }, { status: 400 });
  }

  const { data, error } = await db.storage.from(MAIL_BUCKET).createSignedUploadUrl(uploadPath(me.userId, filename));
  if (error || !data) {
    console.error('[ops/mail/attachments]', error?.message);
    return NextResponse.json({ error: "Couldn't start the upload." }, { status: 500 });
  }
  return NextResponse.json({ bucket: MAIL_BUCKET, path: data.path, token: data.token, filename });
}
