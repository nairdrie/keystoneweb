import { NextRequest, NextResponse } from 'next/server';
import { MAIL_BUCKET, findStoredFile } from '@/lib/ops/mail/attachments';
import { readMessage, requireMailUser } from '@/lib/ops/mail/identity';

/** Pictures a browser can show without running anything. */
const SHOWN_INLINE = /^image\/(png|jpe?g|gif|webp|bmp|avif)$/i;

/** GET: open an attachment. `?inline=1` is for pictures inside the message body. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ messageId: string; attachmentId: string }> },
) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;

  const { messageId, attachmentId } = await params;
  const message = await readMessage(db, me, messageId);
  const file = message ? await findStoredFile(db, message, attachmentId) : null;
  if (!file?.path) return NextResponse.json({ error: 'This attachment is no longer available.' }, { status: 404 });

  const inline = request.nextUrl.searchParams.has('inline') && SHOWN_INLINE.test(file.content_type);
  const { data, error } = await db.storage
    .from(MAIL_BUCKET)
    .createSignedUrl(file.path, 300, inline ? undefined : { download: file.filename });
  if (error || !data) return NextResponse.json({ error: "Couldn't open this attachment." }, { status: 500 });

  const redirect = NextResponse.redirect(data.signedUrl);
  redirect.headers.set('Cache-Control', 'private, max-age=240');
  return redirect;
}
