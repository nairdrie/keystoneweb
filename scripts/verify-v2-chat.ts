/**
 * The AI chatbot on agent-built (v2) sites, against an in-memory database and a
 * fake Claude API: what it knows (and must never know), the markup agents can
 * write, custom context, limits, and the MCP tools.
 * Run: npm run test:v2
 */
import assert from 'node:assert/strict';
import { startFakeAnthropic, type FakeReply, type FakeRequest } from './fixtures/fake-anthropic';

process.env.RESEND_API_KEY ||= 're_test_dummy';
process.env.KS_V2_PREVIEW_SECRET ||= 'test-secret';
process.env.NEXT_PUBLIC_APP_URL ||= 'https://keystoneweb.ca';
process.env.AI_BUILDER_API_KEY = 'sk-test';
delete process.env.CHATBOT_API_KEY;
delete process.env.CHATBOT_MONTHLY_PRO;

async function main() {
  let reply: (req: FakeRequest) => FakeReply = () => ({ chunks: ['Hello.'] });
  const claude = await startFakeAnthropic((req) => reply(req));
  process.env.ANTHROPIC_BASE_URL = claude.url;

  const { FakeSupabase } = await import('./fixtures/fake-supabase');
  const { SAMPLE_SECTIONS } = await import('./fixtures/v2-sample-site');
  const { handleMcpHttp } = await import('../lib/v2/mcp-server');
  const { hashToken } = await import('../lib/v2/api-tokens');
  const { loadDraftBundle } = await import('../lib/v2/store');
  const { compileSection } = await import('../lib/v2/compile');
  const { renderSitePath } = await import('../lib/v2/articles');
  const { renderChrome } = await import('../lib/v2/render');
  const { htmlToText } = await import('../lib/v2/chat/html-text');
  const { MarkFilter, loadChatbotContext } = await import('../lib/v2/chat/answer');
  const { sendChatMessage, visitorHash, monthlyAllowance, recentConversations, unansweredQuestions, CHAT_RATE } = await import('../lib/v2/chat/conversations');
  const { opConfigureChatbot } = await import('../lib/v2/chat/settings');
  const { siteUsesChat, usesChat } = await import('../lib/v2/chat/markup');

  const db = new FakeSupabase();
  const OWNER = '11111111-1111-1111-1111-111111111111';
  db.table('users').push({ id: OWNER, email: 'owner@example.com', is_admin: false, is_banned: false });
  db.table('user_subscriptions').push({ user_id: OWNER, subscription_status: 'active', subscription_plan: 'pro' });
  const token = `ks_pat_owner${'x'.repeat(30)}`;
  db.table('api_tokens').push({ id: 'tok-owner', name: 'owner', user_id: OWNER, token_hash: hashToken(token), scopes: ['sites:read', 'sites:write', 'sites:publish'], revoked_at: null, expires_at: null, last_used_at: null });

  let rpcId = 0;
  async function tool(name: string, args: Record<string, unknown>) {
    const res = await handleMcpHttp(db as never, `Bearer ${token}`, { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } });
    const body = res.body as { result: { isError?: boolean; content: Array<{ text: string }> } };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- free-form tool JSON
    return { isError: !!body.result.isError, data: JSON.parse(body.result.content[0].text) as Record<string, any> };
  }
  async function ok(name: string, args: Record<string, unknown>) {
    const r = await tool(name, args);
    assert.equal(r.isError, false, `${name} failed: ${JSON.stringify(r.data)}`);
    return r.data;
  }
  let passed = 0;
  const step = async (label: string, fn: () => Promise<void> | void) => {
    await fn();
    passed++;
    console.log(`  ✓ ${label}`);
  };
  console.log('v2 chatbot');

  const site = (await ok('create_site', { name: 'Harbour Physio', business: { phone: '905-555-0100', email: 'hi@harbour.test', city: 'Oakville', region: 'ON', hours: ['Mo-Fr 08:00-17:00'] } })).site_id as string;
  for (const [key, html] of Object.entries(SAMPLE_SECTIONS)) await ok('put_section', { site_id: site, key, html });
  await ok('put_section', { site_id: site, key: 'copy', html: '<section><h2 data-ks="title">Title</h2><p data-ks="body">Body</p></section>' });
  await ok('set_layout', { site_id: site, header: 'header', footer: 'footer' });
  await ok('put_page', { site_id: site, slug: 'home', title: 'Home', sections: [{ section: 'hero' }] });
  await ok('put_page', {
    site_id: site, slug: 'about', title: 'About', sections: [
      { section: 'copy', id: 'a-pub', content: { title: 'Parking', body: 'Free parking behind the clinic.' } },
      { section: 'copy', id: 'a-mem', audience: 'members', content: { title: 'Secret', body: 'MEMBERSONLYSECTION' } },
      { section: 'copy', id: 'a-guest', audience: 'guests', content: { title: 'Join', body: 'Ask about joining.' } },
    ],
  });
  await ok('put_page', { site_id: site, slug: 'members', title: 'Members', access: { members: true }, sections: [{ section: 'copy', id: 'm-1', content: { title: 'Vault', body: 'MEMBERSONLYPAGE' } }] });
  db.table('v2_page_layouts').find((l) => (l.instances as Array<{ id: string }>).some((i) => i.id === 'a-pub'))!.instances = [
    ...(db.table('v2_page_layouts').find((l) => (l.instances as Array<{ id: string }>).some((i) => i.id === 'a-pub'))!.instances as object[]),
    { id: 'a-hidden', section: 'copy', hidden: true },
  ];
  db.table('v2_content').push({ site_id: site, instance_id: 'a-hidden', field: 'body', locale: 'default', value: { html: 'HIDDENSECTION' }, owner_edited: false, rev: 1 });
  db.table('booking_services').push(
    { id: 's1', site_id: site, name: 'Massage', description: 'Deep tissue.', price_cents: 9500, duration_minutes: 60, currency: 'CAD', status: 'published', is_active: true, is_archived: false, options: [{ name: '5-pack', price_cents: 42500 }], sort_order: 0 },
    { id: 's2', site_id: site, name: 'DRAFTSERVICE', price_cents: 1, status: 'draft', is_active: true, is_archived: false, sort_order: 1 },
  );
  db.table('booking_availability').push({ site_id: site, day_of_week: 1, start_time: '09:00:00', end_time: '17:00:00', is_active: true });
  db.table('products').push(
    { id: 'p1', site_id: site, name: 'Foam roller', description: '<p>Firm.</p>', price_cents: 3500, currency: 'CAD', status: 'published', is_active: true, is_archived: false, track_inventory: true, inventory_count: 37, images: [], variants: [{ name: 'Colour', options: ['Blue', 'Grey'] }], sort_order: 0 },
    { id: 'p2', site_id: site, name: 'DRAFTPRODUCT', price_cents: 1, status: 'draft', is_active: true, is_archived: false, images: [], sort_order: 1 },
  );
  db.table('blog_posts').push(
    { id: 'b1', site_id: site, title: 'Stretching', slug: 'stretching', excerpt: 'Why it helps.', content: `<p>${'Hold each stretch for thirty seconds. '.repeat(4)}</p>`, is_published: true, is_archived: false, tags: [], published_at: '2026-01-05T00:00:00Z' },
    { id: 'b2', site_id: site, title: 'DRAFTPOST', slug: 'draft', excerpt: '', content: '<p>x</p>', is_published: false, is_archived: false, tags: [] },
  );

  await step('knows every public page, service, product and post, and nothing private', async () => {
    const bundle = (await loadDraftBundle(db as never, site))!;
    const { system, knowledge } = await loadChatbotContext(db as never, site, bundle);
    for (const fact of ['905-555-0100', 'hi@harbour.test', 'Free parking behind the clinic.', 'Ask about joining.', 'Mo-Fr 08:00-17:00', '$95.00', '5-pack, $425.00', 'Monday: 09:00 to 17:00', 'Foam roller', 'Colour: Blue, Grey', 'Hold each stretch', '/blog/stretching', '# Page: About (/about)']) {
      assert.ok(system.includes(fact), `missing from knowledge: ${fact}`);
    }
    for (const secret of ['MEMBERSONLYSECTION', 'MEMBERSONLYPAGE', 'HIDDENSECTION', 'DRAFTSERVICE', 'DRAFTPRODUCT', 'DRAFTPOST', '37', OWNER, 'owner@example.com']) {
      assert.ok(!system.includes(secret), `leaked into knowledge: ${secret}`);
    }
    assert.ok(knowledge.notes.some((n) => n.includes('Members')), 'the agent is told what is left out');
    assert.equal(system, (await loadChatbotContext(db as never, site, bundle)).system, 'byte-stable, so the prompt cache works');
  });

  await step('html to text keeps headings, lists, links and tables; drops interface text', () => {
    const text = htmlToText('<h2>Prices</h2><ul><li>Cut <b>$40</b></li><li><a href="/book"><svg><text>x</text></svg>Book now</a></li></ul><table><tr><td>Mon</td><td>9-5</td></tr></table><script>evil()</script><div data-ks-chat><p>sample</p></div><p data-ks-show="members">hidden</p>');
    assert.match(text, /^### Prices/);
    assert.match(text, /- Cut \$40/);
    assert.match(text, /- \[Book now\]\(\/book\)/);
    assert.match(text, /Mon \| 9-5/);
    assert.doesNotMatch(text, /evil|sample|hidden/);
  });

  const CUSTOM = `<div class="desk" data-ks-chat><button data-ks-chat-toggle data-ks="bell">Help</button>
<div data-ks-chat-panel hidden><b data-ks="@chat.name">x</b><div data-ks-chat-log><div data-ks-chat-message="assistant"><div data-ks-chat-text>Sample answer</div></div><div data-ks-chat-message="user"><div data-ks-chat-text>Sample question</div></div></div>
<div data-ks-chat-suggestions><button data-ks-chat-suggestion>Sample chip</button></div><form data-ks-chat-form><input name="message" aria-label="Q"><button data-ks="send">Send</button></form></div></div>`;
  await step('compiler: any design with the needed parts passes; broken ones say what to fix', () => {
    const good = compileSection(CUSTOM);
    assert.deepEqual(good.issues, []);
    assert.deepEqual(good.fields.map((f) => f.id), ['bell', 'send']);
    const errors = (html: string) => compileSection(html).issues.filter((i) => i.level === 'error').map((i) => i.message).join(' | ');
    assert.equal(errors('<div data-ks-chat></div>'), '');
    assert.equal(errors('<div data-ks-chat="inline"></div>'), '');
    assert.equal(errors('<div data-ks-chat="headless"><canvas></canvas></div>'), '');
    assert.match(errors('<div data-ks-chat><p data-ks="a">Hi</p></div>'), /data-ks-chat-form.*data-ks-chat-log/);
    assert.match(errors(CUSTOM.replace('data-ks-chat-message="user"', '')), /no sample user message/);
    assert.match(errors(CUSTOM.replace(' data-ks-chat-toggle', '')), /there is none/);
    assert.match(errors('<div data-ks-chat="sidebar"></div>'), /Unknown data-ks-chat/);
    assert.match(errors('<div data-ks-chat data-ks-chat-colour="red"></div>'), /Unknown chat part/);
    assert.match(errors(CUSTOM.replace('<b data-ks="@chat.name">x</b>', '<b>Not editable</b>')), /not editable/);
    assert.equal(usesChat('<div data-ks-chat-open></div>'), false);
    assert.equal(usesChat('export default (r, ks) => ks.chat.send("x")'), true);
  });

  await step('add_chatbot: one call puts it on every page, once', async () => {
    const before = await ok('get_chatbot', { site_id: site });
    assert.deepEqual(before.on_draft, { every_page: false, pages: [] });
    const css = db.table('v2_sections').find((s) => s.site_id === site && s.key === 'footer')!.css;
    const added = await ok('add_chatbot', { site_id: site });
    assert.equal(added.added_to, 'every page');
    assert.equal((await ok('add_chatbot', { site_id: site })).already_on, 'every page');
    const footer = db.table('v2_sections').find((s) => s.site_id === site && s.key === 'footer')!;
    assert.equal(String(footer.html).match(/data-ks-chat/g)?.length, 1);
    assert.equal(footer.css, css, 'the footer keeps its design');
    assert.equal((await ok('validate', { site_id: site })).issues?.filter((i: { rule: string }) => i.rule === 'chat').length ?? 0, 0);
    assert.equal((await tool('add_chatbot', { site_id: site, style: 'inline' })).isError, true);
    await ok('add_chatbot', { site_id: site, style: 'inline', pages: ['about'] });
    assert.ok(siteUsesChat((await loadDraftBundle(db as never, site))!));
  });

  await step('rendering: chat config only where there is a chat; off removes it; instructions stay private', async () => {
    await ok('configure_chatbot', { site_id: site, name: 'Harb', welcome: 'Ahoy!', suggestions: ['Do you <b>bill</b> insurance?'], instructions: 'SECRETINSTRUCTION' });
    const bundle = (await loadDraftBundle(db as never, site))!;
    const page = (await renderSitePath(db as never, bundle, site, '/', { mode: 'published', siteUrl: 'https://x.test' })).html;
    assert.match(page, /\/ks\/chat\.js/);
    assert.match(page, /&quot;welcome&quot;:&quot;Ahoy!&quot;/);
    assert.match(page, /Do you bill insurance\?/);
    assert.match(page, /<div data-ks-chat(="")?><\/div>/);
    assert.doesNotMatch(page, /SECRETINSTRUCTION/);
    assert.match(renderChrome(bundle).config, /"chat"/, 'cart, booking and member pages have it too');

    await ok('configure_chatbot', { site_id: site, enabled: false });
    const off = (await renderSitePath(db as never, bundle, site, '/', { mode: 'published' })).html;
    assert.doesNotMatch(off, /<div data-ks-chat/);
    assert.match(off, /&quot;enabled&quot;:false/);
    await ok('configure_chatbot', { site_id: site, enabled: true });

    const plain = (await ok('create_site', { name: 'Plain site' })).site_id as string;
    await ok('put_section', { site_id: plain, key: 'copy', html: '<section><h1 data-ks="title">Hi</h1></section>' });
    await ok('put_page', { site_id: plain, slug: 'home', title: 'Home', sections: [{ section: 'copy' }] });
    const none = (await renderSitePath(db as never, (await loadDraftBundle(db as never, plain))!, plain, '/', { mode: 'published' })).html;
    assert.doesNotMatch(none, /chat/);
  });

  await step('custom context: agents add it, owners keep the last word', async () => {
    const ctx = { db: db as never, siteId: site, actor: { type: 'owner' as const, label: 'owner' } };
    const saved = await ok('configure_chatbot', { site_id: site, knowledge: [{ title: 'Refunds', content: 'Within 30 days.' }, { title: 'Insurance', content: 'We bill directly.' }] });
    assert.deepEqual(saved.knowledge_saved, ['Refunds', 'Insurance']);
    await ok('configure_chatbot', { site_id: site, knowledge: [{ title: 'refunds', content: 'Within 14 days.' }] });
    assert.equal(db.table('v2_chatbot_knowledge').filter((k) => k.site_id === site).length, 2, 'same title updates the entry');

    await opConfigureChatbot(ctx, { welcome: 'Owner welcome', knowledge: [{ title: 'Refunds', content: 'Owner policy.' }] }, { asOwner: true });
    const blocked = await ok('configure_chatbot', { site_id: site, welcome: 'Agent welcome', name: 'Skipper', knowledge: [{ title: 'Refunds', content: 'Agent policy.' }] });
    assert.deepEqual(blocked.saved, ['name']);
    assert.equal(blocked.skipped.length, 2);
    await ok('configure_chatbot', { site_id: site, welcome: 'Forced', force: true });
    const state = await ok('get_chatbot', { site_id: site });
    assert.equal(state.settings.welcome, 'Forced');
    assert.equal(state.knowledge.find((k: { title: string }) => k.title === 'Refunds').content, 'Owner policy.');
    const tooMuch = await tool('configure_chatbot', { site_id: site, knowledge: Array.from({ length: 8 }, (_, i) => ({ title: `T${i}`, content: 'x'.repeat(5900) })) });
    assert.equal(tooMuch.isError, true);
    assert.match(tooMuch.data.error, /limit is 40000/);
    const { system } = await loadChatbotContext(db as never, site, (await loadDraftBundle(db as never, site))!);
    assert.match(system, /Owner policy\./);
    assert.match(system, /SECRETINSTRUCTION/);
  });

  await step('the unanswered mark never reaches the visitor, however it is split', () => {
    const run = (chunks: string[]) => { const f = new MarkFilter(); const out = chunks.map((c) => f.push(c)).join('') + f.end(); return { out, unanswered: f.unanswered }; };
    assert.deepEqual(run(['I am not sure.\n\n[[unans', 'wered]]']), { out: 'I am not sure.', unanswered: true });
    assert.deepEqual(run([...'Call us.\n[[unanswered]]\n']), { out: 'Call us.', unanswered: true });
    assert.deepEqual(run(['See [Contact', '](/contact) for', ' more [[']), { out: 'See [Contact](/contact) for more [[', unanswered: false });
    assert.deepEqual(run(['Cut off [[unansw']), { out: 'Cut off', unanswered: true });
    assert.deepEqual(run(['a\n\n', 'b']), { out: 'a\n\nb', unanswered: false });
  });

  const context = await loadChatbotContext(db as never, site, (await loadDraftBundle(db as never, site))!);
  const chat = (message: string, extra: Record<string, unknown> = {}) => sendChatMessage({ db: db as never, siteId: site, ownerId: OWNER, apiKey: 'sk-test', channel: 'site', visitor: visitorHash('1.2.3.4', site), message, path: '/about', context, ...extra });

  await step('a conversation: streamed, remembered on the server, and unanswered questions flagged', async () => {
    reply = () => ({ chunks: ['We open ', 'at **8**.'] });
    const streamed: string[] = [];
    const first = await chat('When do you open?', { onText: (t: string) => streamed.push(t) });
    assert.ok(first.ok);
    assert.equal(streamed.join(''), 'We open at **8**.');
    const sent = claude.requests.at(-1)!;
    assert.equal(sent.model, 'claude-haiku-5-5');
    assert.ok(sent.system[0].cache_control);
    assert.equal('temperature' in sent, false);
    assert.equal(sent.messages.at(-1)!.role, 'system');
    assert.match(sent.messages.at(-1)!.content, /\/about/);

    reply = () => ({ chunks: ["I don't know. Call us.\n[[unans", 'wered]]'] });
    const second = await chat('Do you treat dogs?', { conversationId: first.conversationId });
    assert.ok(second.ok && second.unanswered);
    assert.equal(second.conversationId, first.conversationId);
    assert.deepEqual(claude.requests.at(-1)!.messages.slice(0, 3).map((m) => m.role), ['user', 'assistant', 'user']);
    assert.deepEqual((await unansweredQuestions(db as never, site)).map((q) => q.question), ['Do you treat dogs?']);
    assert.equal((await recentConversations(db as never, site)).length, 1);
    assert.ok(!JSON.stringify(db.table('v2_chatbot_messages')).includes('1.2.3.4'), 'addresses are not stored');

    const other = await sendChatMessage({ db: db as never, siteId: '22222222-2222-2222-2222-222222222222', ownerId: OWNER, apiKey: 'sk-test', channel: 'site', visitor: 'v', message: 'hi', conversationId: first.conversationId, context });
    assert.notEqual(other.conversationId, first.conversationId, 'a conversation belongs to one site');
  });

  await step('failures and refusals give the visitor a way to reach the business', async () => {
    const quiet = console.error; console.error = () => {};
    reply = () => ({ status: 400 });
    const failed = await chat('hi');
    console.error = quiet;
    assert.ok(!failed.ok && failed.reason === 'error');
    assert.match(failed.text, /905-555-0100/);
    reply = () => ({ chunks: [], stop: 'refusal' });
    const refused = await chat('bad');
    assert.ok(refused.ok);
    assert.match(refused.text, /can't help with that/);
  });

  await step('limits: per visitor, per day, per month by plan; and they fail closed', async () => {
    reply = () => ({ chunks: ['ok'] });
    let last;
    for (let i = 0; i < CHAT_RATE.visitorPerMinute + 1; i++) last = await chat('again', { visitor: 'flood' });
    assert.ok(last && !last.ok && last.reason === 'rate');
    const calls = claude.requests.length;
    await chat('again', { visitor: 'flood' });
    assert.equal(claude.requests.length, calls, 'a limited message costs nothing');
    assert.equal(monthlyAllowance('Pro'), 3000);
    assert.equal(monthlyAllowance('Basic'), 1000);
    process.env.CHATBOT_MONTHLY_PRO = '5';
    const over = await chat('hello', { visitor: 'someone-else' });
    assert.ok(!over.ok && over.reason === 'allowance');
    delete process.env.CHATBOT_MONTHLY_PRO;
    const broken = { ...db, from: (name: string) => { const q = db.from(name); const select = q.select.bind(q); q.select = ((c?: string, o?: { count?: string }) => (o?.count ? { eq() { return this; }, gt() { return this; }, then: (r: (v: unknown) => void) => r({ count: null, error: { message: 'down' } }) } : select(c, o))) as never; return q; } };
    await assert.rejects(() => chat('hello', { db: broken, visitor: 'x' }), /limits/);
  });

  await step('ask_chatbot answers for agents without using the allowance', async () => {
    const used = (await ok('get_chatbot', { site_id: site })).answers_this_month.used;
    reply = () => ({ chunks: ['Yes, we bill directly.'] });
    const a = await ok('ask_chatbot', { site_id: site, question: 'Insurance?' });
    assert.equal(a.answer, 'Yes, we bill directly.');
    assert.equal(a.answered, true);
    assert.equal(a.answered_from, 'draft');
    assert.equal((await ok('get_chatbot', { site_id: site })).answers_this_month.used, used);
  });

  await claude.close();
  console.log(`v2 chatbot: ${passed} checks passed`);
}

main().catch((e) => { console.error(e); process.exit(1); });
