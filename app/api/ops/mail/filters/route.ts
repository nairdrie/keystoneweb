import { NextRequest, NextResponse } from 'next/server';
import { isUuid, mailboxFilter, requireMailUser } from '@/lib/ops/mail/identity';

/** GET: the searches that send new mail to Spam, for my mailbox and the team's. */
export async function GET() {
  const { db, me, response } = await requireMailUser();
  if (response) return response;
  const { data, error } = await db
    .from('ops_mail_filters')
    .select('id, mailbox_user_id, query')
    .or(mailboxFilter(me))
    .order('created_at', { ascending: false });
  if (error) {
    console.error('[ops/mail/filters]', error.message);
    return NextResponse.json({ error: "Couldn't load the spam filters." }, { status: 500 });
  }
  return NextResponse.json({ filters: (data ?? []).map((f) => ({ id: f.id, query: f.query, team: f.mailbox_user_id === null })) });
}

/** DELETE { ids }: stop filtering. Mail already in Spam stays there. */
export async function DELETE(request: NextRequest) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;
  const { ids } = await request.json().catch(() => ({}));
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isUuid)) return NextResponse.json({ error: 'Nothing to remove' }, { status: 400 });
  const { error } = await db.from('ops_mail_filters').delete().in('id', ids).or(mailboxFilter(me));
  if (error) {
    console.error('[ops/mail/filters]', error.message);
    return NextResponse.json({ error: "Couldn't remove the filter." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
