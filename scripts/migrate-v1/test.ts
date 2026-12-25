/** Converter checks on a made-up site. No database, no browser: npx tsx scripts/migrate-v1/test.ts */
import assert from 'node:assert/strict';
import type { Capture } from './capture';
import { checkPlan, convertSite, type V1Export } from './convert';
import { canMatch, pruneCss, usedIn } from './css';

const used = usedIn('<div class="w-[1.2em] aspect-[4/3] hover:shadow-xl md:flex"><a href="/x" class="btn">x</a></div>');
assert(canMatch('.w-\\[1\\.2em\\]', used), 'arbitrary-value classes are not attribute selectors');
assert(canMatch('.aspect-\\[4\\/3\\]', used));
assert(canMatch('.hover\\:shadow-xl:hover', used));
assert(canMatch('.btn:not(.gone)', used), ':not() never rules a selector out');
assert(!canMatch('.md\\:grid', used));
assert(!canMatch('[data-x="1"] .btn', used));
assert(!canMatch('table .btn', used));
const css = pruneCss(':root{--a:var(--b);--b:1px;--c:2px} .btn{width:var(--a);animation:spin 1s} .gone{color:red} @keyframes spin{to{rotate:1turn}} @keyframes old{to{opacity:0}} @media(min-width:9px){.gone{x:y}}', used);
assert.equal(css, ':root{--a:var(--b);--b:1px}.btn{width:var(--a);animation:spin 1s}@keyframes spin{to{rotate:1turn}}');

const block = (id: string, type: string, inner: string) => `<div class="w-full ks-block" data-block-id="${id}" id="${type}" style="--primary: #112233; --secondary: #445566; --accent: #778899"><section>${inner}</section></div>`;
const card = (i: number, extra = '') => `<div class="card" style="opacity:1;transform:translateY(20px)"><div class="badge">${i + 1}</div><h3 data-ks-field="item_${i}_title"><span>Card ${i}</span></h3><p style="color:#112233cc" data-ks-field="item_${i}_desc">Text ${i}</p>${extra}</div>`;
const page = (blocks: string) => `<div class="template-wrapper"><header></header><main>${blocks}</main><footer class="ks-site-footer"><img class="ks-footer-logo" src="https://x.test/l.png"><p>Powered by <a href="https://keystoneweb.ca">Keystone</a></p></footer></div>`;
const make = (cards: string, data: Record<string, unknown> = {}, type = 'servicesGrid'): [V1Export, Capture] => {
  const published = { blocks: [{ id: 'b1', type, data: {} }], ...data };
  const site = { __selectedPalette: 'custom', __customPalette_primary: '#112233', __customPalette_secondary: '#445566', __customPalette_accent: '#778899', siteTitle: 'Acme {{Co}}', titleFont: 'Inter', bodyFont: 'Inter', __navItems: [{ label: 'Start', linkType: 'page', pageId: 'p1' }] };
  return [
    { site: { id: 's1', published_data: site, design_data: site }, pages: [{ id: 'p1', slug: 'home', title: 'Home', display_name: 'Home', nav_order: 0, is_visible_in_nav: true, published_data: published, design_data: published }] },
    { siteCss: '.card{color:#112233}.unused{color:red}', fontLinks: ['https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap'], headerHeight: { desktop: '76px', mobile: '60px' },
      openHeader: '<header class="ks-site-header"><a aria-label="Home" href="/"><img class="ks-header-logo" src="https://x.test/l.png"></a><nav><span><a href="/" class="underline" aria-current="page">Start</a></span></nav></header>',
      pages: { home: { html: page(block('b1', type, `<h1 data-ks-field="title">Hello</h1><div class="ks-layout-grid">${cards}</div>`)), styles: [], title: 'Home | Acme', description: 'About' } } },
  ];
};

const plan = convertSite(...make(card(0) + card(1) + card(2)));
assert.deepEqual(checkPlan(plan).errors, []);
assert.equal(plan.siteTitle, 'Acme Co');
assert.equal(plan.pages[0].navLabel, 'Start');
const html = plan.sections[0].html;
assert.equal(html.match(/data-ks-item/g)?.length, 3);
assert(html.includes('data-ks-list="services"') && html.includes('data-ks="description"') && html.includes('ks-num') && html.includes('ks-reveal'));
assert(html.includes('var(--primary) 80%') && !/#112233|translateY|data-ks-field/.test(html), 'palette colours become theme colours');
assert(plan.theme.global_css.includes('.card{color:var(--primary)}') && !plan.theme.global_css.includes('unused'));
assert(plan.footer.html.includes('data-ks-attribution'));
assert(!plan.theme.global_js.includes('noindex'));
assert(convertSite(...make(card(0), { robotsNoindex: true })).theme.global_js.includes('["/"]'));

// Anything it can't carry over must stop it.
assert.throws(() => convertSite(...make(card(0), {}, 'gallery')), /no mapping/);
assert.throws(() => convertSite(...make(card(0) + card(1, '<img src="x">'))), /laid out differently/);
assert.throws(() => convertSite(...make(card(0), { membersOnly: true })), /not mapped/);
const [v1, cap] = make(card(0));
cap.pages.home.html = cap.pages.home.html.replace('--secondary: #445566', '--secondary: #000000');
assert.throws(() => convertSite(v1, cap), /own secondary colour/);
console.log('migrate-v1: all checks passed');
