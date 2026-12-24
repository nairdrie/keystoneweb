/**
 * Ops mail, end to end, against a fake Supabase and a fake Resend: addressing,
 * sending, receiving, threading, files and who can read what.
 *
 *   npm run test:ops-mail
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startFakeResend } from './fixtures/fake-resend';
import { startFakeSupabase } from './fixtures/fake-supabase-server';

const SUPA_PORT = 54341;
const RESEND_PORT = 54342;
// Set before any app code loads, so nothing here can reach a real service.
Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${SUPA_PORT}`,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  RESEND_API_KEY: 're_dummy_key',
  RESEND_BASE_URL: `http://127.0.0.1:${RESEND_PORT}`,
  NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
  DEPLOY_ENV: 'test',
});

const ADA = '11111111-1111-4111-8111-111111111111'; // admin
const BEN = '22222222-2222-4222-8222-222222222222'; // admin
const CAL = '33333333-3333-4333-8333-333333333333';

async function main() {
  const a = await import('../lib/ops/mail/addresses');
  const h = await import('../lib/ops/mail/html');
  const { sendOpsMail } = await import('../lib/ops/mail/send');
  const { receiveOpsMail, recoverMissingBody } = await import('../lib/ops/mail/inbound');
  const { readMessage, mailboxFilter } = await import('../lib/ops/mail/identity');
  const { createAdminClient } = await import('../lib/db/supabase-admin');
  const { buildSignatureHtml } = await import('../lib/email/signature');

  const supa = await startFakeSupabase(SUPA_PORT);
  const mail = await startFakeResend(RESEND_PORT);
  const db = createAdminClient();
  let passed = 0;
  const test = async (name: string, run: () => void | Promise<void>) => {
    try {
      await run();
      passed++;
      console.log(`  ok  ${name}`);
    } catch (err) {
      console.error(`FAIL  ${name}`);
      throw err;
    }
  };

  supa.db.table('users').push(
    { id: ADA, email: 'ada@home.example', is_admin: true, work_email: 'ada@keystoneweb.ca', work_name: 'Ada Park' },
    { id: BEN, email: 'ben@home.example', is_admin: true, work_email: 'ben@keystoneweb.ca', work_name: 'Ben Cole' },
    { id: CAL, email: 'cal@home.example', is_admin: true, work_email: 'cal@keystoneweb.ca', work_name: 'Cal Moss' },
  );
  const LEAD = randomUUID();
  supa.db.table('leads').push({ id: LEAD, email: 'Lee@Bakery.example', contact_name: 'Lee' });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows come from an untyped in-memory table
  type Row = Record<string, any>;
  const rows = () => supa.db.table('support_requests') as Row[];
  const row = (id: string) => rows().find((r) => r.id === id)!;
  const ada = { userId: ADA, email: 'ada@keystoneweb.ca', name: 'Ada Park' };
  const ben = { userId: BEN, email: 'ben@keystoneweb.ca', name: 'Ben Cole' };
  const cal = { userId: CAL, email: 'cal@keystoneweb.ca', name: 'Cal Moss' };
  const to = (list: string) => a.parseAddressList(list).valid;
  const receive = async (incoming: Parameters<typeof mail.deliver>[0]) => {
    const result = await receiveOpsMail(db, mail.deliver(incoming));
    assert.equal(result.status, 'stored');
    if (result.status !== 'stored') throw new Error('unreachable');
    await result.finish();
    return result.ids.map(row);
  };
  const sendOk = async (input: Parameters<typeof sendOpsMail>[1]) => {
    const result = await sendOpsMail(db, input);
    if (!result.ok) throw new Error(result.error);
    return { ...result, email: mail.sent.find((s) => s.id === result.resendId)!, row: row(result.id) };
  };

  // ── Addresses ─────────────────────────────────────────────────────────────

  await test('address lists as people type and paste them', () => {
    const { valid, invalid } = a.parseAddressList('"Park, Ada" <ADA@x.example>; bob@y.example,\n Cy <cy@z.example>, nope, bob@y.example');
    assert.deepEqual(a.dedupeAddresses(valid).map((x) => [x.email, x.name]), [['ada@x.example', 'Park, Ada'], ['bob@y.example', null], ['cy@z.example', 'Cy']]);
    assert.deepEqual(invalid, ['nope']);
    assert.deepEqual(to(a.formatAddressList(valid)).map((x) => x.name), valid.map((x) => x.name));
  });

  await test('reply, reply all and forward pick the right people', () => {
    const source = {
      direction: 'inbound' as const, from_email: 'sam@x.example', from_name: 'Sam', reply_to_addrs: [],
      to_addrs: to('ada@keystoneweb.ca, pat@x.example'), cc_addrs: to('kim@x.example'),
    };
    const emails = (list: Array<{ email: string }>) => list.map((x) => x.email);
    const reply = a.replyRecipients(source, 'reply', 'ada@keystoneweb.ca');
    assert.deepEqual([emails(reply.to), emails(reply.cc)], [['sam@x.example'], []]);
    const all = a.replyRecipients(source, 'reply_all', 'ada@keystoneweb.ca');
    assert.deepEqual([emails(all.to), emails(all.cc)].flat().sort(), ['kim@x.example', 'pat@x.example', 'sam@x.example']);
    assert.deepEqual(a.replyRecipients(source, 'forward', 'ada@keystoneweb.ca').to, []);
    assert.deepEqual(emails(a.replyRecipients({ ...source, reply_to_addrs: to('desk@x.example') }, 'reply', 'ada@keystoneweb.ca').to), ['desk@x.example']);
    const own = { ...source, direction: 'outbound' as const, from_email: 'ada@keystoneweb.ca', to_addrs: to('sam@x.example') };
    assert.deepEqual(emails(a.replyRecipients(own, 'reply', 'ada@keystoneweb.ca').to), ['sam@x.example']);
  });

  await test('subjects get one Re: or Fwd:', () => {
    assert.equal(a.subjectFor('reply', 'Quote'), 'Re: Quote');
    assert.equal(a.subjectFor('reply', 'RE: Quote'), 'RE: Quote');
    assert.match(a.subjectFor('forward', 'Re: Quote'), /^Fwd: /);
  });

  await test('work emails must be personal keystoneweb.ca addresses', () => {
    assert.ok('email' in a.checkWorkEmail('ada'));
    for (const bad of ['support', 'support@keystoneweb.ca', 'ada@gmail.com', 'a b', '']) assert.ok('error' in a.checkWorkEmail(bad), bad);
  });

  // ── Sending ───────────────────────────────────────────────────────────────

  let first!: Awaited<ReturnType<typeof sendOk>>;
  await test('a new message with several To, Cc, Bcc and a file', async () => {
    const path = `up/${ADA}/x/quote.pdf`;
    supa.db.storageObjects[`ops-mail/${path}`] = Buffer.from('PDF');
    first = await sendOk({
      sender: ada, mode: 'new', to: to('Lee <lee@bakery.example>, pat@x.example'), cc: to('kim@x.example'), bcc: to('boss@x.example'),
      subject: 'Your quote\r\nBcc: evil@x.example', html: '<p>Hello <strong>Lee</strong></p><p>See attached.</p>',
      attachments: [{ filename: 'Quote é.pdf', contentType: 'application/pdf', size: 3, path }],
    });
    const { email } = first;
    assert.equal(email.from, 'Ada Park <ada@keystoneweb.ca>');
    assert.deepEqual([email.to, email.cc, email.bcc], [['Lee <lee@bakery.example>', 'pat@x.example'], ['kim@x.example'], ['boss@x.example']]);
    assert.ok(!/[\r\n]/.test(email.subject));
    assert.equal(email.attachments?.[0].filename, 'Quote é.pdf');
    assert.ok(!email.html.includes('boss@x.example') && !email.text.includes('boss@x.example'), 'Bcc stays hidden');
  });

  await test('the signature is the standard one, in both versions of the body', () => {
    assert.ok(first.email.html.includes(buildSignatureHtml({ senderName: 'Ada Park', fromEmail: 'ada@keystoneweb.ca' })));
    assert.match(first.email.text, /\n-- \nAda Park/);
    assert.match(first.email.text, /Hello Lee\nSee attached\.|Hello Lee\n\nSee attached\./);
  });

  await test('it lands in Sent, not the inbox, and on the lead timeline', () => {
    assert.equal(first.row.sent_by_user_id, ADA);
    assert.equal(first.row.mailbox_user_id, ADA);
    assert.equal(first.row.last_inbound_at, null);
    assert.equal(supa.db.table('ops_sent_emails').length, 4);
    const events = supa.db.table('lead_contact_events');
    assert.deepEqual(events.map((e) => [e.lead_id, e.kind]), [[LEAD, 'email_sent']]);
  });

  await test('pressing Send twice sends once', async () => {
    const before = mail.sent.length;
    const again = await sendOpsMail(db, { id: first.id, sender: ada, mode: 'new', to: to('lee@bakery.example'), subject: 'x', html: '<p>x</p>' });
    assert.ok(again.ok && again.alreadySent);
    assert.equal(mail.sent.length, before);
  });

  await test('the real Message-ID is read back', async () => {
    await first.finish();
    assert.equal(row(first.id).message_id_header, first.email.message_id);
  });

  await test('bad sends are refused and nothing is stored', async () => {
    const count = rows().length;
    const base = { sender: ada, mode: 'new' as const, subject: 's', html: '<p>x</p>' };
    const many = Array.from({ length: 51 }, (_, i) => ({ email: `p${i}@x.example`, name: null }));
    assert.ok(!(await sendOpsMail(db, { ...base, to: [] })).ok);
    assert.ok(!(await sendOpsMail(db, { ...base, to: many })).ok);
    assert.ok(!(await sendOpsMail(db, { ...base, to: to('p@x.example'), attachments: [{ filename: 'run.exe', contentType: '', size: 1, path: `up/${ADA}/x/run.exe` }] })).ok);
    // Someone else's upload
    assert.ok(!(await sendOpsMail(db, { ...base, to: to('p@x.example'), attachments: [{ filename: 'a.pdf', contentType: '', size: 1, path: `up/${BEN}/x/a.pdf` }] })).ok);
    mail.refuseWith('Domain not verified');
    const refused = await sendOpsMail(db, { ...base, to: to('p@x.example') });
    mail.refuseWith(null);
    assert.ok(!refused.ok && /Domain not verified/.test(refused.error));
    assert.equal(rows().length, count);
  });

  // ── Receiving ─────────────────────────────────────────────────────────────

  let answer!: Row;
  await test("a customer's reply joins the conversation in the sender's own inbox", async () => {
    [answer] = await receive({
      from: '"Lee Hart" <lee@bakery.example>', to: ['Ada Park <ada@keystoneweb.ca>'], cc: ['kim@x.example'], subject: 'Re: Your quote',
      html: '<div dir="ltr">Looks good</div><div class="gmail_quote"><blockquote>Hello Lee</blockquote></div>',
      headers: { 'In-Reply-To': first.email.message_id, References: first.email.message_id },
    });
    assert.equal(answer.thread_id, first.id);
    assert.equal(answer.mailbox_user_id, ADA);
    assert.equal(answer.from_name, 'Lee Hart');
    assert.deepEqual(answer.cc_addrs.map((x: Row) => x.email), ['kim@x.example']);
    const root = row(first.id);
    assert.deepEqual([root.is_read, root.status, root.message_count, Boolean(root.last_inbound_at)], [false, 'open', 2, true]);
    assert.match(root.last_snippet, /Looks good/);
  });

  await test('the owner is told at the login address only', () => {
    const note = mail.sent.at(-1)!;
    assert.deepEqual([note.to].flat(), ['ada@home.example']);
    assert.ok(!JSON.stringify([note.to, note.cc, note.bcc]).includes('@keystoneweb.ca'));
  });

  await test('the reply is on the lead timeline, so autopilot stops', () => {
    assert.equal(supa.db.table('lead_contact_events').filter((e) => e.kind === 'email_received' && e.lead_id === LEAD).length, 1);
  });

  await test('an out-of-office does not count as a reply from the lead', async () => {
    await receive({
      from: 'lee@bakery.example', to: ['ada@keystoneweb.ca'], subject: 'Out of office', text: 'Back Monday', headers: { 'Auto-Submitted': 'auto-replied' },
    });
    assert.equal(supa.db.table('lead_contact_events').filter((e) => e.kind === 'email_received').length, 1);
  });

  await test('answering keeps other mail apps threading, and quotes the original', async () => {
    const parent = (await readMessage(db, ada, answer.id))!;
    const reply = await sendOk({ sender: ada, mode: 'reply', parent, to: to('lee@bakery.example'), subject: 'Re: Your quote', html: '<p>Great!</p>', timeZone: 'America/Toronto' });
    assert.equal(reply.threadId, first.id);
    assert.equal(reply.email.headers?.['In-Reply-To'], answer.message_id_header);
    assert.equal(reply.email.headers?.References, `${first.email.message_id} ${answer.message_id_header}`);
    assert.match(reply.email.html, /gmail_quote/);
    assert.match(reply.email.text, /Great!/);
    assert.match(reply.email.text, /wrote:\n+(> ?.*\n?)*> ?Looks good/);
    assert.ok(reply.email.html.indexOf('Ada Park') < reply.email.html.indexOf('Looks good'), 'signature sits above the quote');
    assert.equal(row(first.id).is_read, true);
    const bare = await sendOk({ sender: ada, mode: 'reply', parent, to: to('lee@bakery.example'), subject: 'Re: Your quote', html: '<p>No quote</p>', includeQuote: false });
    assert.ok(!bare.email.html.includes('Looks good'));
  });

  await test('a reply that beats the Message-ID read-back still finds its thread', async () => {
    const quick = await sendOk({ sender: ada, mode: 'new', to: to('zoe@x.example'), subject: 'Quick one', html: '<p>Hi</p>' });
    assert.notEqual(quick.row.message_id_header, quick.email.message_id);
    const [back] = await receive({
      from: 'zoe@x.example', to: ['ada@keystoneweb.ca'], subject: 'Re: Quick one', text: 'Yes', headers: { 'In-Reply-To': quick.email.message_id },
    });
    assert.equal(back.thread_id, quick.id);
  });

  await test('mail to support@ and one person: a copy each, delivered once', async () => {
    const event = mail.deliver({ from: 'Mo <mo@x.example>', to: ['support@keystoneweb.ca'], cc: ['Ben <ben@keystoneweb.ca>'], subject: 'Help', text: 'Hi both' });
    const result = await receiveOpsMail(db, event);
    assert.ok(result.status === 'stored');
    assert.deepEqual(result.ids.map((id) => row(id).mailbox_user_id).sort(), [BEN, null].sort());
    assert.equal((await receiveOpsMail(db, event)).status, 'duplicate');
  });

  await test('mail that only blind-copied someone reaches them', async () => {
    const [got] = await receive({ from: 'mo@x.example', to: ['other@x.example'], bcc: ['cal@keystoneweb.ca'], subject: 'FYI', text: 'psst' });
    assert.equal(got.mailbox_user_id, CAL);
  });

  await test('answers to team mail stay in the team conversation', async () => {
    const [ticket] = await receive({ from: 'Mo <mo@x.example>', to: ['support@keystoneweb.ca'], subject: 'Broken page', text: 'It is broken' });
    assert.equal(ticket.mailbox_user_id, null);
    const parent = (await readMessage(db, ben, ticket.id))!;
    const reply = await sendOk({ sender: ben, mode: 'reply', parent, to: to('mo@x.example'), subject: 'Re: Broken page', html: '<p>Fixed</p>' });
    await reply.finish();
    assert.equal(reply.email.from, 'Ben Cole <ben@keystoneweb.ca>');
    assert.equal(reply.row.mailbox_user_id, null);
    const [back] = await receive({ from: 'mo@x.example', to: ['ben@keystoneweb.ca'], subject: 'Re: Broken page', text: 'Thanks', headers: { 'In-Reply-To': reply.email.message_id } });
    assert.deepEqual([back.thread_id, back.mailbox_user_id], [ticket.id, null]);
  });

  await test('autopilot mail from a shared address: the answer continues it in the team inbox', async () => {
    const auto = await sendOk({
      sender: { userId: null, email: 'sales@keystoneweb.ca', name: 'Keystone' }, mode: 'new', to: to('lee@bakery.example'),
      subject: 'A site for the bakery', html: h.textToHtml('Hi Lee\n<b>not markup</b>'), leadNote: '[autopilot] A site for the bakery',
    });
    await auto.finish();
    assert.ok(auto.email.html.includes('&lt;b&gt;not markup'));
    assert.ok(supa.db.table('lead_contact_events').some((e) => e.notes === '[autopilot] A site for the bakery'));
    const [back] = await receive({
      from: 'lee@bakery.example', to: ['sales@keystoneweb.ca'], subject: 'Re: A site for the bakery', text: 'Tell me more', headers: { 'In-Reply-To': auto.email.message_id },
    });
    assert.deepEqual([back.thread_id, back.mailbox_user_id], [auto.id, null]);
  });

  await test('an answer brings a closed or binned conversation back', async () => {
    const [ticket] = await receive({ from: 'mo@x.example', to: ['support@keystoneweb.ca'], subject: 'Old one', text: 'a', messageId: '<old-one@x.example>' });
    Object.assign(row(ticket.id), { status: 'resolved', is_read: true, trashed_at: new Date().toISOString() });
    await receive({ from: 'mo@x.example', to: ['support@keystoneweb.ca'], subject: 'Re: Old one', text: 'b', headers: { References: '<old-one@x.example>' } });
    const root = row(ticket.id);
    assert.deepEqual([root.status, root.is_read, root.trashed_at, root.message_count], ['open', false, null, 2]);
  });

  await test('the same subject from a stranger starts its own conversation', async () => {
    const [got] = await receive({ from: 'stranger@x.example', to: ['ada@keystoneweb.ca'], subject: 'Your quote', text: 'hello' });
    assert.equal(got.thread_id, null);
  });

  // ── Files and forwarding ──────────────────────────────────────────────────

  await test('forwarding carries the text, the pictures in it and the files', async () => {
    const png = Buffer.from('PNGDATA');
    const [got] = await receive({
      from: 'Mo <mo@x.example>', to: ['ada@keystoneweb.ca'], subject: 'Logo', html: '<p>See <img src="cid:logo1"></p>',
      files: [{ filename: 'logo.png', type: 'image/png', content: png, contentId: '<logo1>' }, { filename: 'brief.pdf', content: Buffer.from('BRIEF') }],
    });
    assert.ok(got.attachments.every((f: Row) => supa.db.storageObjects[`ops-mail/${f.path}`]), 'kept in our own storage');
    assert.ok(h.displayBody(got as never).html.includes(`/api/ops/mail/attachments/${got.id}/att-0?inline=1`));
    const parent = (await readMessage(db, ada, got.id))!;
    const forward = await sendOk({
      sender: ada, mode: 'forward', parent, to: to('designer@x.example'), subject: 'Fwd: Logo', html: '<p>Please use this</p>',
      attachments: [{ filename: 'brief.pdf', contentType: 'application/pdf', size: 5, fromMessageId: got.id, fromAttachmentId: 'att-1' }],
    });
    assert.match(forward.email.html, /Forwarded message/);
    assert.match(forward.email.text, /Forwarded message[\s\S]*From: Mo <mo@x\.example>[\s\S]*Subject: Logo/);
    assert.ok(forward.email.html.includes('cid:logo1'));
    assert.deepEqual(forward.email.attachments?.map((f) => [f.filename, f.content_id ?? null]), [['brief.pdf', null], ['logo.png', 'logo1']]);
    const theirs = new Set(got.attachments.map((f: Row) => f.path));
    assert.ok(forward.row.attachments.every((f: Row) => !theirs.has(f.path)), 'its own copies');
  });

  await test("nobody can forward a file from mail they can't read", async () => {
    const [adas] = await receive({ from: 'mo@x.example', to: ['ada@keystoneweb.ca'], subject: 'For Ada', text: 'x' });
    const own = (await receive({ from: 'mo@x.example', to: ['cal@keystoneweb.ca'], subject: 'Hi', text: 'x' }))[0];
    adas.attachments = [{ id: 'secret', filename: 's.pdf', content_type: 'x', size: 1, path: 'in/s', content_id: null, inline: false }];
    supa.db.storageObjects['ops-mail/in/s'] = Buffer.from('S');
    const parent = (await readMessage(db, cal, own.id))!;
    const result = await sendOpsMail(db, {
      sender: cal, mode: 'forward', parent, to: to('p@x.example'), subject: 's', html: '',
      attachments: [{ filename: 's.pdf', contentType: 'x', size: 1, fromMessageId: adas.id, fromAttachmentId: 'secret' }],
    });
    assert.ok(!result.ok);
  });

  await test("people read their own mail and the team inbox, not each other's mail", async () => {
    const team = rows().find((r) => r.subject === 'Broken page' && !r.thread_id)!;
    assert.ok(await readMessage(db, ada, team.id));
    assert.ok(await readMessage(db, cal, team.id));
    assert.equal(await readMessage(db, ben, first.id), null);
    const visible = async (who: typeof ada) => ((await db.from('support_requests').select('mailbox_user_id').or(mailboxFilter(who))).data ?? [])
      .map((r) => r.mailbox_user_id);
    assert.deepEqual(new Set(await visible(cal)), new Set([CAL, null]));
    assert.deepEqual(new Set(await visible(ada)), new Set([ADA, null]));
  });

  await test('mail for someone who is not an admin goes to the team', async () => {
    supa.db.table('users').push({ id: randomUUID(), email: 'old@home.example', is_admin: false, work_email: 'old@keystoneweb.ca', work_name: 'Old Hand' });
    const [got] = await receive({ from: 'mo@x.example', to: ['old@keystoneweb.ca'], subject: 'Still there?', text: 'x' });
    assert.equal(got.mailbox_user_id, null);
  });

  await test('received HTML is made safe', () => {
    const { html } = h.displayBody({
      id: randomUUID(), direction: 'inbound', body_text: null, attachments: [],
      body_html: '<html><head><script>x()</script></head><body bgcolor="#eee"><img src=x onerror=x()><a href="javascript:x()">go</a><form action="/x"><input></form><iframe src="/ops"></iframe><p style="color:red">Hi</p></body></html>',
    } as never);
    for (const bad of ['script', 'onerror', 'javascript:', '<form', '<input', '<iframe']) assert.ok(!html.toLowerCase().includes(bad), bad);
    assert.match(html, /color:red/);
  });

  await test("a message that arrived before its text is filled in when it's opened", async () => {
    const [got] = await receive({ from: 'mo@x.example', to: ['ada@keystoneweb.ca'], subject: 'Late', text: 'Here now' });
    Object.assign(row(got.id), { body_text: "[Keystone couldn't download this message from Resend (Resend 500). Email id: x]" });
    const fixed = await recoverMissingBody(db, row(got.id) as never);
    assert.equal(fixed.body_text, 'Here now');
    assert.equal(row(got.id).body_text, 'Here now');
  });

  await Promise.all([supa.close(), mail.close()]);
  console.log(`\n[ops-mail] ${passed} checks passed`);
}

main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
