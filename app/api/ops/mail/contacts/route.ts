import { NextResponse } from 'next/server';
import { isSharedAddress } from '@/lib/ops/mail/addresses';
import { mailboxFilter, requireMailUser } from '@/lib/ops/mail/identity';
import type { MailAddress } from '@/lib/ops/mail/types';

/** GET: the address book. People from recent mail, then leads. */
export async function GET() {
  const { db, me, response } = await requireMailUser();
  if (response) return response;

  const [mail, leads, team] = await Promise.all([
    db
      .from('support_requests')
      .select('from_email, from_name, to_addrs, cc_addrs')
      .or(mailboxFilter(me))
      .is('trashed_at', null)
      .neq('status', 'spam')
      .order('created_at', { ascending: false })
      .limit(400),
    db.from('leads').select('email, contact_name, business_name').not('email', 'is', null).order('created_at', { ascending: false }).limit(500),
    db.from('users').select('work_email, work_name').not('work_email', 'is', null),
  ]);

  const book = new Map<string, MailAddress>();
  const add = (email: string | null | undefined, name: string | null | undefined) => {
    const key = email?.toLowerCase().trim();
    if (!key || key === me.workEmail || isSharedAddress(key)) return;
    const known = book.get(key);
    if (!known) book.set(key, { email: key, name: name?.trim() || null });
    else if (!known.name && name?.trim()) known.name = name.trim();
  };

  for (const row of mail.data ?? []) {
    add(row.from_email, row.from_name);
    for (const a of [...((row.to_addrs as MailAddress[]) ?? []), ...((row.cc_addrs as MailAddress[]) ?? [])]) add(a.email, a.name);
  }
  for (const u of team.data ?? []) add(u.work_email, u.work_name);
  for (const lead of leads.data ?? []) add(lead.email, lead.contact_name || lead.business_name);

  return NextResponse.json({ contacts: [...book.values()].slice(0, 800) });
}
