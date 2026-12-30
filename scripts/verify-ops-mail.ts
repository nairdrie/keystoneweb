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
  const { handleMcpHttp } = await import('../lib/v2/mcp-server');
  const { hashToken } = await import('../lib/v2/api-tokens');
  const { TEAM_SENDERS } = await import('../lib/ops/mail/mcp-tools');
  const { matchesSearch, searchFilter, spamFilterProblem } = await import('../lib/ops/mail/search');
  const { saveSpamFilter } = await import('../lib/ops/mail/spam-filters');
  const { changeThreads, findThreads, selectedThreads } = await import('../lib/ops/mail/threads');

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

  // ── Many at once, and spam ────────────────────────────────────────────────

  const view = (folder: 'inbox' | 'archive' | 'spam' | 'trash', search: string | null = null, mailbox: 'all' | 'mine' | 'team' = 'all') => ({ folder, mailbox, search });
  const pitch = (n: number, when: string, more: Row = {}) => {
    const added = Array.from({ length: n }, (_, i) => ({
      id: randomUUID(), thread_id: null, mailbox_user_id: null, direction: 'inbound', from_email: `rep${i}@pitch.example`, from_name: null,
      participants: `rep${i}@pitch.example support@keystoneweb.ca`, subject: 'Rank higher', body_text: 'Cheap SEO audit', attachments: [],
      status: 'open', is_read: false, trashed_at: null, resend_email_id: null, last_message_at: when, last_inbound_at: when, created_at: when, ...more,
    }));
    rows().push(...added);
    return added;
  };

  await test('a search means the same to the database and to a spam filter', async () => {
    const texts = ['50% off, "today" (only)', 'a_b', 'axb', 'back\\slash', 'SEO Audit\nnow', 'x*y', 'plain'];
    const made = texts.map((subject) => pitch(1, '2020-01-01T00:00:00.000Z', { subject, body_text: '', participants: '', from_email: 'q@q.example' })[0]);
    for (const q of ['50% off', '% off, "today" (', 'a_b', 'back\\s', '\\', 'seo audit', 'x*y', '%', '_', '.', ')', '"']) {
      const { data } = await db.from('support_requests').select('id').in('id', made.map((r) => r.id)).or(searchFilter(q));
      assert.deepEqual(new Set((data ?? []).map((r) => r.id)), new Set(made.filter((r) => matchesSearch(r as never, q)).map((r) => r.id)), q);
    }
    assert.deepEqual(made.filter((r) => matchesSearch(r as never, 'a_b')).map((r) => r.subject), ['a_b']);
    supa.db.tables.support_requests = rows().filter((r) => !made.some((m) => m.id === r.id));
  });

  await test('selecting every match reaches all of them, not one page', async () => {
    const old = pitch(1234, '2026-01-01T00:00:00.000Z');
    const newest = pitch(1, '2026-01-02T00:00:00.000Z')[0];
    const later = pitch(1, '2026-01-03T00:00:00.000Z')[0];
    const bens = pitch(1, '2026-01-01T00:00:00.000Z', { mailbox_user_id: BEN })[0];
    // Only a reply in this one matches the search.
    const quiet = pitch(1, '2026-01-01T00:00:00.000Z', { subject: 'Hello', body_text: 'Hi' })[0];
    pitch(1, '2026-01-01T00:00:00.000Z', { thread_id: quiet.id });

    assert.equal((await findThreads(db, ada, view('inbox', 'seo AUDIT'))).length, 1237);
    const ids = await selectedThreads(db, ada, view('inbox', 'seo audit'), { all: true, ids: [old[0].id], before: Date.parse(newest.last_message_at) });
    assert.equal(ids.length, 1235);
    assert.ok(ids.includes(quiet.id) && ids.includes(newest.id));
    for (const left of [old[0], later, bens]) assert.ok(!ids.includes(left.id), 'unticked, not seen yet, or in someone else\'s mailbox');

    const others = rows().filter((r) => !ids.includes(r.id) && r.thread_id !== quiet.id && r.trashed_at).length;
    await changeThreads(db, ids, 'trash');
    assert.ok(ids.every((id) => row(id).trashed_at));
    assert.ok(rows().find((r) => r.thread_id === quiet.id)!.trashed_at, 'replies follow');
    assert.equal(rows().filter((r) => !ids.includes(r.id) && r.thread_id !== quiet.id && r.trashed_at).length, others, 'nothing else moved');
  });

  await test("ticked ids count only in that folder and in mail this person can read", async () => {
    const [mine, bens] = [pitch(1, '2026-01-01T00:00:00.000Z', { mailbox_user_id: ADA })[0], pitch(1, '2026-01-01T00:00:00.000Z', { mailbox_user_id: BEN })[0]];
    const pick = (folder: 'inbox' | 'trash') => selectedThreads(db, ada, view(folder), { all: false, ids: [mine.id, bens.id] });
    assert.deepEqual(await pick('inbox'), [mine.id]);
    assert.deepEqual(await pick('trash'), []);
  });

  await test('deleting many for good keeps files someone else still has', async () => {
    const file = (path: string) => {
      supa.db.storageObjects[`ops-mail/${path}`] = Buffer.from('F');
      return [{ id: 'f', filename: 'f', content_type: 'x', size: 1, path, content_id: null, inline: false }];
    };
    const gone = { trashed_at: '2026-01-01T00:00:00.000Z' };
    const shared = pitch(1, '2026-01-01T00:00:00.000Z', { ...gone, resend_email_id: 'both', attachments: file('in/both') })[0];
    const copy = pitch(1, '2026-01-01T00:00:00.000Z', { mailbox_user_id: BEN, resend_email_id: 'both', attachments: shared.attachments })[0];
    const alone = pitch(1, '2026-01-01T00:00:00.000Z', { ...gone, resend_email_id: 'alone', attachments: file('in/alone') })[0];
    const reply = pitch(1, '2026-01-01T00:00:00.000Z', { ...gone, thread_id: alone.id, direction: 'outbound', attachments: file('up/reply') })[0];
    await changeThreads(db, [shared.id, alone.id], 'delete');
    assert.deepEqual([shared, alone, reply, copy].map((r) => Boolean(row(r.id))), [false, false, false, true]);
    assert.deepEqual(['in/both', 'in/alone', 'up/reply'].map((p) => Boolean(supa.db.storageObjects[`ops-mail/${p}`])), [true, false, false]);
  });

  await test('a filter that would catch ordinary mail is refused', () => {
    for (const bad of ['ab', 'keystone', 'support', '@', 'ADA@keystoneweb.ca', 'ada']) assert.ok(spamFilterProblem(bad, 'ada@keystoneweb.ca'), bad);
    for (const fine of ['seo audit', '@pitch.example', '50% off']) assert.equal(spamFilterProblem(fine, 'ada@keystoneweb.ca'), null, fine);
  });

  await test('new mail matching a remembered filter goes to Spam, without an alert', async () => {
    await saveSpamFilter(db, ada, 'all', 'SEO audit');
    await saveSpamFilter(db, ada, 'all', 'SEO audit');
    assert.equal(supa.db.table('ops_mail_filters').length, 2, 'once per mailbox');
    const sent = mail.sent.length;
    const got = await receive({
      from: 'Rep <rep@new.example>', to: ['ada@keystoneweb.ca', 'support@keystoneweb.ca', 'ben@keystoneweb.ca'], subject: 'Offer', html: '<p>A free <b>seo audit</b></p>',
      messageId: '<pitch@new.example>',
    });
    const status = (owner: string | null) => got.find((r) => r.mailbox_user_id === owner)!.status;
    assert.deepEqual([status(ADA), status(null), status(BEN)], ['spam', 'spam', 'open'], "another admin's mailbox isn't filtered");
    assert.deepEqual(mail.sent.slice(sent).map((s) => [s.to].flat()), [['ben@home.example']]);
    const inbox = (await findThreads(db, ada, view('inbox', 'free seo audit'))).map((t) => t.id);
    assert.ok(!got.some((r) => inbox.includes(r.id)));

    // A second message in it stays in Spam.
    await receive({ from: 'rep@new.example', to: ['support@keystoneweb.ca'], subject: 'Re: Offer', text: 'Any thoughts?', headers: { 'In-Reply-To': '<pitch@new.example>' } });
    const team = got.find((r) => r.mailbox_user_id === null)!;
    assert.deepEqual([row(team.id).status, row(team.id).message_count], ['spam', 2]);
    assert.equal(mail.sent.length, sent + 1, 'still no alert');
  });

  await test('real conversations are safe from a filter', async () => {
    const [ticket] = await receive({ from: 'mo@x.example', to: ['ada@keystoneweb.ca'], subject: 'Site', text: 'hi', messageId: '<site@x.example>' });
    await receive({ from: 'mo@x.example', to: ['ada@keystoneweb.ca'], subject: 'Re: Site', text: 'Do you do an SEO audit?', headers: { 'In-Reply-To': '<site@x.example>' } });
    assert.deepEqual([row(ticket.id).status, row(ticket.id).message_count], ['open', 2]);

    // Writing back to spam takes it out of Spam, so the answer is seen.
    const [caught] = await receive({ from: 'real@x.example', to: ['ada@keystoneweb.ca'], subject: 'Quote', text: 'I need an SEO audit' });
    assert.equal(caught.status, 'spam');
    const parent = (await readMessage(db, ada, caught.id))!;
    await sendOk({ sender: ada, mode: 'reply', parent, to: to('real@x.example'), subject: 'Re: Quote', html: '<p>Sure</p>' });
    assert.equal(row(caught.id).status, 'in_progress');
  });

  await test('without the filters table, mail still arrives', async () => {
    const filters = supa.db.tables.ops_mail_filters;
    Object.defineProperty(supa.db.tables, 'ops_mail_filters', { configurable: true, get() { throw new Error('relation does not exist'); } });
    const [got] = await receive({ from: 'x@x.example', to: ['ada@keystoneweb.ca'], subject: 'Plain', text: 'SEO audit' });
    Object.defineProperty(supa.db.tables, 'ops_mail_filters', { configurable: true, writable: true, enumerable: true, value: filters });
    assert.equal(got.status, 'open');
  });

  // ── Over MCP ──────────────────────────────────────────────────────────────

  const DEE = '44444444-4444-4444-8444-444444444444'; // not an admin
  supa.db.table('users').push({ id: DEE, email: 'dee@home.example', is_admin: false });
  const mcpToken = (user: string, scopes: string[]) => {
    const token = `ks_pat_${randomUUID().replace(/-/g, '')}`;
    supa.db.table('api_tokens').push({ id: randomUUID(), name: 'Claude', user_id: user, token_hash: hashToken(token), scopes, revoked_at: null, expires_at: null, last_used_at: new Date().toISOString() });
    return token;
  };
  const rpc = async (token: string, method: string, params: object = {}) =>
    ((await handleMcpHttp(db, `Bearer ${token}`, { jsonrpc: '2.0', id: 1, method, params }, null, undefined, () => {})).body as { result: Row }).result;
  const call = async (token: string, name: string, args: object) => {
    const result = await rpc(token, 'tools/call', { name, arguments: args });
    return { failed: Boolean(result.isError), ...JSON.parse(result.content[0].text) } as Row;
  };
  const adaMcp = mcpToken(ADA, ['sites:read', 'ops:mail']);
  const benMcp = mcpToken(BEN, ['sites:read', 'ops:mail']);
  const NAMES = ['send_email', 'list_emails', 'read_email', 'update_email'];

  await test('mcp: email tools are for admins who allowed them', async () => {
    const listed = async (token: string) => (await rpc(token, 'tools/list')).tools.map((t: Row) => t.name).filter((n: string) => NAMES.includes(n));
    assert.deepEqual(await listed(adaMcp), NAMES);
    const dee = mcpToken(DEE, ['sites:read', 'sites:write', 'ops:mail']);
    assert.deepEqual(await listed(dee), []);
    const before = mail.sent.length;
    for (const name of NAMES) assert.match((await call(dee, name, { to: 'x@x.example', subject: 'x', body: 'x' })).error, /Unknown tool/);
    const old = mcpToken(ADA, ['sites:read', 'sites:write', 'sites:publish']);
    for (const name of NAMES) assert.match((await call(old, name, { to: 'x@x.example', subject: 'x', body: 'x' })).error, /connect it again/);
    assert.equal(mail.sent.length, before);
    assert.ok(TEAM_SENDERS.every(a.isSharedAddress));
  });

  await test('mcp: send a preview link, once, with the signature', async () => {
    const link = 'https://keystoneweb.ca/preview/mike-the-mechanic/x7k2m9pq';
    const email = { to: 'Mike <mike@garage.example>', subject: 'Your new website', body: `Hi Mike,\n\nHere it is: ${link}` };
    const before = mail.sent.length;
    const sent = await call(adaMcp, 'send_email', email);
    assert.deepEqual([sent.failed, sent.sent, sent.from], [false, true, 'Ada Park <ada@keystoneweb.ca>']);
    const out = mail.sent[before];
    assert.equal(out.from, 'Ada Park <ada@keystoneweb.ca>');
    assert.ok(out.html.includes(`<a href="${link}"`) && out.html.includes(buildSignatureHtml({ senderName: 'Ada Park', fromEmail: 'ada@keystoneweb.ca' })));
    assert.equal(row(sent.thread_id).mailbox_user_id, ADA);

    const again = await call(adaMcp, 'send_email', email);
    assert.deepEqual([again.sent, Boolean(again.note), again.thread_id], [true, true, sent.thread_id]);
    assert.equal(mail.sent.length, before + 1, 'a retry sends nothing');

    // Unanswered, so it is in Sent and not the inbox. A follow-up stays in the conversation.
    assert.equal((await call(adaMcp, 'list_emails', { folder: 'sent', search: 'garage.example' })).emails[0].thread_id, sent.thread_id);
    assert.equal((await call(adaMcp, 'list_emails', { search: 'garage.example' })).emails.length, 0);
    const nudge = await call(adaMcp, 'send_email', { thread_id: sent.thread_id, body: 'Did you get a chance to look?' });
    assert.deepEqual([nudge.thread_id, nudge.to, nudge.subject], [sent.thread_id, 'Mike <mike@garage.example>', 'Re: Your new website']);
    assert.equal(mail.sent[before + 1].headers?.['In-Reply-To'], row(sent.thread_id).message_id_header);
  });

  await test('mcp: read answers, reply, and tidy up', async () => {
    const thread = (await call(adaMcp, 'list_emails', { folder: 'sent', search: 'garage.example' })).emails[0].thread_id;
    await receive({ from: 'Mike <mike@garage.example>', to: ['ada@keystoneweb.ca'], subject: 'Re: Your new website', text: 'Love it! How much?', headers: { 'In-Reply-To': row(thread).message_id_header } });
    const unread = await call(adaMcp, 'list_emails', { unread_only: true, search: 'garage.example' });
    assert.deepEqual(unread.emails.map((e: Row) => [e.thread_id, e.unread, e.messages]), [[thread, true, 3]]);
    const read = await call(adaMcp, 'read_email', { thread_id: thread });
    assert.deepEqual(read.messages.map((m: Row) => m.direction), ['sent', 'sent', 'received']);
    assert.equal(read.messages[2].body, 'Love it! How much?');
    assert.equal(row(thread).is_read, false, 'reading over MCP leaves it unread for the person');
    assert.equal((await call(benMcp, 'read_email', { thread_id: thread })).failed, true, "another admin can't read it");
    assert.equal((await call(benMcp, 'send_email', { thread_id: thread, body: 'hi' })).failed, true);

    const answer = await call(adaMcp, 'send_email', { thread_id: thread, body: 'It is $50 a month.' });
    assert.equal(answer.to, 'Mike <mike@garage.example>');
    await call(adaMcp, 'update_email', { thread_id: thread, read: false });
    assert.equal(row(thread).is_read, false);
    await call(adaMcp, 'update_email', { thread_id: thread, read: true, folder: 'archive' });
    assert.equal((await call(adaMcp, 'list_emails', { search: 'garage.example' })).emails.length, 0);
    assert.equal((await call(adaMcp, 'list_emails', { folder: 'archive', search: 'garage.example' })).emails.length, 1);
  });

  await test('mcp: a shared sender keeps the answer in the same conversation', async () => {
    const sent = await call(adaMcp, 'send_email', { from: 'sales', to: 'pam@shop.example', subject: 'Hello', body: 'Hi Pam' });
    assert.equal(sent.from, 'Ada Park <sales@keystoneweb.ca>');
    assert.equal(row(sent.thread_id).mailbox_user_id, null);
    await receive({ from: 'pam@shop.example', to: ['sales@keystoneweb.ca'], subject: 'Re: Hello', text: 'Hi!', headers: { 'In-Reply-To': row(sent.thread_id).message_id_header } });
    assert.equal(row(sent.thread_id).message_count, 2);
    assert.equal((await call(benMcp, 'send_email', { thread_id: sent.thread_id, body: 'Ben here' })).from, 'Ben Cole <sales@keystoneweb.ca>');
  });

  await test('mcp: bad requests send nothing', async () => {
    const before = mail.sent.length;
    const ok = { to: 'x@x.example', subject: 'S', body: 'B' };
    for (const [args, why] of [
      [{ ...ok, from: 'ben@keystoneweb.ca' }, /can't send from/], [{ ...ok, from: 'me@gmail.com' }, /can't send from/], [{ ...ok, from: 'noreply' }, /can't send from/],
      [{ ...ok, to: 'nope' }, /Not a valid/], [{ ...ok, to: '' }, /who it goes to/], [{ ...ok, subject: ' ' }, /subject/], [{ ...ok, body: ' ' }, /message/],
      [{ body: 'B', thread_id: randomUUID() }, /not found/],
    ] as const) assert.match((await call(adaMcp, 'send_email', args)).error, why);
    assert.equal(mail.sent.length, before);
  });

  await Promise.all([supa.close(), mail.close()]);
  console.log(`\n[ops-mail] ${passed} checks passed`);
}

main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
