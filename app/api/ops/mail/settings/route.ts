import { NextRequest, NextResponse } from 'next/server';
import { checkWorkEmail } from '@/lib/ops/mail/addresses';
import { requireMailUser } from '@/lib/ops/mail/identity';

/** GET: who I am in ops mail (name, work email). */
export async function GET() {
  const { me, response } = await requireMailUser();
  if (response) return response;
  return NextResponse.json({ identity: me });
}

/**
 * PATCH { displayName?, workEmail? }: change my own settings.
 * The signature itself isn't here on purpose: it is the same for everyone.
 */
export async function PATCH(request: NextRequest) {
  const { db, me, response } = await requireMailUser();
  if (response) return response;

  const body = await request.json().catch(() => ({}));
  const patch: Record<string, unknown> = {};

  if (typeof body.displayName === 'string') {
    const name = body.displayName.replace(/[\r\n\t]+/g, ' ').trim();
    if (!name) return NextResponse.json({ error: 'Enter the name people should see.' }, { status: 400 });
    if (name.length > 80) return NextResponse.json({ error: 'That name is too long.' }, { status: 400 });
    patch.work_name = name;
  }

  if (typeof body.workEmail === 'string') {
    const checked = checkWorkEmail(body.workEmail);
    if ('error' in checked) return NextResponse.json({ error: checked.error }, { status: 400 });
    if (checked.email !== me.workEmail) {
      const { data: holder } = await db.from('users').select('id, is_admin').eq('work_email', checked.email).neq('id', me.userId).maybeSingle();
      if (holder?.is_admin) return NextResponse.json({ error: `${checked.email} belongs to someone else.` }, { status: 409 });
      // Someone who is no longer an admin can't use their address, so it is free to take.
      if (holder) await db.from('users').update({ work_email: null }).eq('id', holder.id);
      patch.work_email = checked.email;
    }
  }

  if (Object.keys(patch).length > 0) {
    const { error } = await db.from('users').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', me.userId);
    if (error?.code === '23505') return NextResponse.json({ error: 'That address belongs to someone else.' }, { status: 409 });
    if (error) {
      console.error('[ops/mail/settings]', error.message);
      return NextResponse.json({ error: "Couldn't save your settings." }, { status: 500 });
    }
  }

  return NextResponse.json({
    identity: {
      ...me,
      displayName: (patch.work_name as string) ?? me.displayName,
      workEmail: (patch.work_email as string) ?? me.workEmail,
    },
  });
}
