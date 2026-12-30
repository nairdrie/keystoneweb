/**
 * The authoring contract for agents building Keystone sites, served by the
 * MCP `get_guide` tool. Update this (and the validator) as the platform and
 * agents improve — not the editor.
 */
import { GLOBAL_BINDINGS, SCRIPT_HOST_ALLOWLIST, BUDGETS } from './policy';

export const GUIDE_TOPICS = ['overview', 'sections', 'theme', 'content', 'business', 'membership', 'chatbot', 'forms', 'scripts', 'quality', 'workflow', 'example', 'static'] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

const overview = `# Building a Keystone site

You design the site. The business owner edits the words, images and links later in a click-to-edit
editor, and never sees your code. Keystone hosts it, runs forms and analytics, and keeps every change versioned.

A site has three layers:
- **Design** (yours): theme tokens, global CSS/JS, and *sections* — HTML + CSS + JS templates.
- **Content** (shared): the value of every editable field. You seed it; the owner edits it.
  Once the owner edits a field, you cannot overwrite it unless the human explicitly asked (force: true).
- **Structure**: pages, and the ordered section instances on each page. Header and footer are global sections.

There are no fixed blocks and no style limits: write any HTML/CSS/JS you want, as long as everything a
visitor can read or see is editable by the owner (see "sections").

**Required on every site: a small "Powered by Keystone" link.** Put an empty \`<p data-ks-attribution></p>\` (or
\`<span>\`) in your footer; Keystone fills in the text and the link to keystoneweb.ca. Style it to fit your design
(\`[data-ks-attribution]\` and \`[data-ks-attribution] a\` in the footer CSS: font, colour, alignment, spacing), but keep
it visible and legible. Never hide, cover, shrink or remove it, from CSS or JS. If the footer has no slot, Keystone
adds a plain line below it; if it is hidden, Keystone puts a plain one back.

Call get_guide with topic = sections | theme | content | business | membership | chatbot | forms | scripts | quality | workflow | example.`;

const sections = `# Sections (annotated HTML)

A section is plain HTML. Mark what the owner can edit with data attributes. The text, images and links you
write become the defaults; the owner's edits are stored separately and survive your redesigns as long as
the field ids stay the same — so keep ids stable when you iterate.

| Attribute | Meaning |
|---|---|
| \`data-ks="id"\` | Editable field. Type is inferred: \`<img>\` → image, \`<a>\` → link (label + URL), anything else → text (inline formatting kept: em, strong, b, i, u, mark, small and span, each with an optional class, plus br). |
| \`data-ks-type="richtext"\` | Multi-paragraph text (p, h2–h4, lists, blockquote). Put it on a wrapper \`<div>\`. |
| \`data-ks-type="bg"\` | Background image on any element (set \`style="background-image:url(...)"\`). Its children can hold other fields. |
| \`data-ks-list="id"\` + \`data-ks-item\` | Repeatable items. Every direct child marked \`data-ks-item\` is one item; they must share the same fields. The owner can add, remove, duplicate and reorder. Field ids inside an item are scoped to the item. |
| \`data-ks-static\` | Purely decorative subtree (ornamental numbers, marquee words, decorative images). Not editable. Use sparingly. |
| \`data-ks-nav\` | A container whose links are generated from the site's pages (in nav order). Put one example link inside, e.g. \`<ul data-ks-nav><li><a href="/">Home</a></li></ul>\`. The current page gets \`aria-current="page"\`. |
| \`data-ks-attribution\` | Required, once, in the footer: the "Powered by Keystone" link. Leave it empty; Keystone writes the text and link. Style it, don't hide it. |
| \`data-ks="@business.phone"\` | Site-wide values the owner sets once: ${GLOBAL_BINDINGS.join(', ')}. On an \`<a>\`, phone/email also set tel:/mailto: hrefs; \`@site.logo\` goes on an \`<img>\`. |

Owners can remove any editable field, list or section. Removed fields are stored as \`hidden: true\`.

Accents inside text (a highlighted word, a script-font phrase, a gradient keyword): wrap the words in an inline
element with a class and style the class in your CSS, e.g. \`<h1 data-ks="title">Roofs that <em class="accent">last</em></h1>\`.
Owners edit text with a formatting bar, and every class you use inside a field becomes a style they can put on
other words in that field, so your accents survive their edits and they stay on-brand. Inline \`style=""\` inside
text is removed, so don't rely on it. Owners can also colour words with your theme's colour tokens, and add bold,
italic, underline and links; fonts and sizes stay yours.

Hints the editor enforces so owners can't break your layout:
\`data-ks-label="Hero headline"\`, \`data-ks-max="60"\` (characters), \`data-ks-aspect="4/5"\` (image crop),
\`data-ks-min="1"\` / \`data-ks-max-items="6"\` (lists).

Rules (the validator rejects violations):
- Every visible text node and every \`<img>\` must be inside a \`data-ks\` field, a list item field, \`data-ks-nav\`, or \`data-ks-static\`.
  Text inside svg, select/option and textarea is exempt.
- Field ids: letters, numbers, - and _, starting with a letter; unique within the section (or within a list item).
- A text field can't contain other fields. A link whose content is complex (icons, nested fields) becomes
  "URL only" and its children are bound separately.
- No inline event handlers (onclick=…), no \`<script>\` tags in the HTML (use the section JS), no javascript: URLs.
- Internal links are plain paths: \`href="/contact"\`. Link only to pages that exist (create them with put_page).

Lists are about labelling, not looks. When you repeat one structure and the owner might want more or fewer of
it (stats, badges, steps, cards, logos, team members), make it a \`data-ks-list\` instead of numbered ids like
\`stat1\`, \`stat2\`. Design it however you like; just mark the container and its items. Skip it when the exact
count is part of the design (cap it with \`data-ks-max-items\` if only a few fit). Owners can reorder, add,
duplicate and hide sections, so each section should look right on its own, whatever is above or below it.

You may include \`<style>\` and \`<script type="module">\` blocks at the end of the section HTML; they are moved
into the section's CSS and JS. Section CSS is automatically scoped to the section: write plain selectors.
\`:root\`, \`html\`, \`body\` and \`:scope\` inside section CSS mean "this section". @keyframes and @font-face stay global.`;

const theme = `# Theme

set_theme takes:
- **tokens**: CSS custom properties, e.g. \`{ name: "color-brand", value: "#0f766e", type: "color", label: "Brand colour", group: "Colours", editable: true }\`.
  They become \`:root { --color-brand: #0f766e }\`. Use them everywhere in your CSS. Mark the 2–5 that an owner
  should reasonably change (brand colours, heading font, body font) as \`editable: true\` — those appear in the
  owner's Brand panel. Font tokens (type "font", value like \`'Fraunces', serif\`) are loaded from Google Fonts automatically.
- **fonts**: extra Google Font families to load: \`[{ family: "Inter", weights: "400;600" }]\`.
- **global_css**: resets, typography, utilities, shared component classes. Not scoped.
- **global_js**: an ES module \`export default (ks) => { ... }\`, run once per page.

Header and footer are sections too: create them with put_section, then set_layout({ header, footer }).

Set \`platform: { primary, secondary, accent }\` to the token names Keystone's own pages (cart, checkout, booking,
product pages) should use for their colours, so they match your design.`;

const content = `# Content

- put_page creates or replaces a page's section list: \`sections: [{ section: "hero", id?: "home-hero", content?: { title: "…" } }]\`.
  Give instances readable ids you can refer to later; content set here is stored as agent content.
- set_content changes fields on existing instances: \`[{ instance: "home-hero", path: "title", value: "New headline" }]\`.
  Paths reach into lists: \`items.2.name\`. Header/footer instances are \`header\` and \`footer\`.
- Value shapes (shorthand strings are accepted):
  text/richtext → "<em>html</em>" or { html } · image → "https://…" or { src, alt } · bg → "https://…" or { src }
  link → "/contact" or { href, label, newTab } · list → [ { fieldId: value, … }, … ]
  Any field value may include hidden: true (removed from the page; on a bg field only the image goes) or hidden: false.
  A field the owner removed counts as an owner edit: don't bring it back unless the human asks (then set hidden: false,
  with force: true). If a removal leaves an empty card or a gap, fix the layout when asked.
- Fields the owner already edited are skipped (status "skipped_owner_edit"). Only pass force: true if the human asked for it.
- Write real, specific copy for the business (from research_business / the brief). Never lorem ipsum, never "Service 1".
- Images: use import_media for every image (stock or the business's own photos) — hotlinked images are flagged.
  search_stock_media finds photos. Images the owner has but that aren't online (attached in your chat, on their
  phone): tools can't receive attachments, so call create_upload_link, give the owner the link, then list_media.
  list_media also shows photos the owner already uploaded in the editor.
- Concurrency: the owner may be editing while you work. get_site returns versions (theme.version, sections[].version,
  pages[].layoutVersion) and get_content returns each field's rev. Pass them back as expected_version / expected_rev
  and the write is rejected (status "conflict" / error reason "stale") if someone changed it since — re-read and retry.
  Without them your write still never clobbers a concurrent one, but it won't tell you the page moved on.`;

const business = `# Business features (store, booking, blog, reviews)

Keystone runs the business logic; you design how it looks. Everything below works inside your own markup.

## Products and services — live data in your design
\`\`\`html
<div class="grid" data-ks-collection="products" data-ks-limit="6" data-ks-filter="featured">
  <article class="card" data-ks-item>
    <img data-ks-bind="image" src="https://…/sample.jpg" alt="">
    <h3 data-ks-bind="name">Sample product</h3>
    <p><s data-ks-if="on_sale" data-ks-bind="compare_price">$60</s> <span data-ks-bind="price">$49</span></p>
    <a data-ks-bind="url" href="/product/x">Details</a>
    <button data-ks-action="add-to-cart">Add to cart</button>
  </article>
  <p data-ks-empty data-ks="emptyText">New products are coming soon.</p>
</div>
\`\`\`
- \`data-ks-collection\`: products | services. The first \`data-ks-item\` child is the template; your sample text in it is
  only shown in drafts until real records exist. Real records are filled in at request time — new products appear
  without republishing.
- Options: \`data-ks-limit="6"\`, \`data-ks-filter="featured"\` (or on_sale, in_stock, "!field" to negate),
  \`data-ks-category="Roofing supplies"\`, \`data-ks-ids="id1,id2"\` (fixed picks, in order).
- Bindings: \`data-ks-bind="field"\` (img → src, a → href for url, else text), \`data-ks-bind-bg="image"\`
  (background image), \`data-ks-if="field"\` / \`data-ks-if="!field"\` (keep only when set / unset).
  get_business_data lists every field. Don't put data-ks inside items.
- \`data-ks-empty\`: shown when there are no records (bind its text with data-ks like any copy).

## Actions
- \`data-ks-action="add-to-cart"\` inside a products item: adds it (products needing a size/option go to their
  product page instead) and shows a small "Added" toast you can restyle via \`.ks-toast\` / \`--ks-toast-bg\`.
- \`data-ks-action="open-cart"\` → the cart & checkout. \`<span data-ks-cart-count>0</span>\` anywhere shows the live
  count; \`<html data-ks-cart="empty|filled">\` lets CSS hide an empty cart badge.
- \`data-ks-action="book"\` → booking; inside a services item it pre-selects that service. Plain links work too:
  \`/book\`, \`/book?service=<id>\`, \`/cart\`, \`/product/<id>\` (the url field).

## Keystone-hosted pages
/cart (cart + checkout with the owner's payment, shipping, tax and coupon settings), /book (booking with the
owner's hours, add-ons and payments), /product/<id> (gallery, variants, options) and /order-confirmation are run by
Keystone, wrapped in YOUR header and footer and coloured with the tokens you set in \`platform\`.
Agent JS can use \`ks.cart.count()\`, \`ks.cart.items()\`, \`ks.cart.add({productId,name,price_cents,currency,image})\`
and listen for \`document.addEventListener('ks:cart', …)\`.

## Blog posts — the owner writes, you design
Posts are the owner's: they write and edit them in Admin → Blog (title, text, cover image, author, tags,
publish/featured). You decide how they look — grids, lists, magazine layouts, a featured hero, anything.
Articles live at \`/blog/<slug>\`; new posts appear everywhere without republishing.

**Lists** — anywhere on any page:
\`\`\`html
<div class="stories" data-ks-collection="posts" data-ks-limit="6">
  <a class="story" data-ks-item data-ks-bind="url" href="/blog/sample">
    <img data-ks-if="image" data-ks-bind="image" src="https://…/sample.jpg" alt="">
    <p class="meta"><time data-ks-bind="date">March 3, 2026</time> · <span data-ks-bind="reading_time">4 min read</span></p>
    <h3 data-ks-bind="title">Sample post title</h3>
    <p data-ks-bind="excerpt">A short summary of the article.</p>
  </a>
  <p data-ks-empty data-ks="emptyText">New articles are on the way.</p>
</div>
\`\`\`
Fields: title, excerpt, date, date_iso, image, author, tags, tag, url, reading_time, featured, current, slug, id.
\`<time data-ks-bind="date">\` also gets a machine-readable datetime. Options: \`data-ks-limit\`, \`data-ks-offset="1"\`
(skip the newest, e.g. after a featured hero), \`data-ks-filter="featured"\`, \`data-ks-tag="Press"\`.
Newest first. Make a page that lists them (e.g. slug "blog" or "news") and link to it from the nav.

**The article page** — design it once; it's used for every post. Make a page with
\`put_page { slug: "article", template: "post", sections: [...] }\` (it stays out of the menu and isn't a URL of its own).
Its sections use \`data-ks-collection="post"\` — the article being read — with the same fields plus \`content\`:
\`\`\`html
<article class="post" data-ks-collection="post">
  <div data-ks-item>
    <p class="meta"><span data-ks-bind="tag">Press</span> · <time data-ks-bind="date">March 3, 2026</time></p>
    <h1 data-ks-bind="title">Sample article title</h1>
    <img class="cover" data-ks-if="image" data-ks-bind="image" src="https://…/sample.jpg" alt="">
    <div class="prose" data-ks-bind="content"><p>Sample paragraph.</p><h2>Sample heading</h2><p>More text.</p></div>
    <p class="byline" data-ks-if="author">By <span data-ks-bind="author">Author</span></p>
  </div>
</article>
\`\`\`
- Bind \`content\` on a div/article/section: it's the owner's formatted article (p, h2–h4, lists, quotes, links,
  images, code, tables) — style those elements inside your container (e.g. \`.prose h2\`, \`.prose img\`).
- Add other sections to the article page as you like ("more stories" with \`data-ks-filter="!current"\`, a CTA,
  a newsletter band). The page title, description, social image and BlogPosting structured data come from the post.
- On any other page, \`data-ks-collection="post"\` shows the newest post (e.g. a "latest news" spotlight).
- No article page yet? /blog/<slug> still works with Keystone's plain article layout in your header and footer.

## Reviews and FAQs → Google rich results
Mark owner-editable lists so search engines understand them:
- \`data-ks-list="reviews" data-ks-schema="reviews"\` with item fields \`author\`, \`quote\`, optional \`rating\` (1–5).
- \`data-ks-list="faq" data-ks-schema="faq"\` with item fields \`question\`, \`answer\`.
Seed reviews from research_business (real Google review snippets, quoted accurately with the reviewer's name)
— never invent reviews. Services in a services collection also become structured data automatically.

## Setting up data for a new business
get_business_data shows what exists. upsert_services / upsert_products / upsert_posts add records (import images
first). Moving a business off an old site? Import its articles with upsert_posts, keeping their original
published_at dates, and link to /blog/<slug> — not to the old site's URLs, which stop working once the domain moves.
The owner manages payments, hours, shipping and taxes in Admin; tell them what's left to configure.

## Setting up a store, start to finish
1. **Ask how they'll fulfill orders before creating any product**: do they pack and ship themselves, does a vendor
   ship (vendors are set up in Admin → Ecommerce), or should **Printful** print and ship on demand (t-shirts, mugs,
   posters…)? A mix is fine; ask per product line.
2. **Printful**: the owner connects their Printful store first (Admin → Ecommerce → Fulfillment; get_store_readiness
   gives the link). Then list_printful_products shows their Printful products (choices, prices, mockups), and
   upsert_products with \`fulfillment: { provider: "printful", printful_product_id }\` creates each Keystone product
   from it: Keystone reads the sizes, colours, retail prices and mockup images from Printful itself and links every
   variant, so leave price_cents, variants, options and images out (add a description, category, featured). Pass
   \`id\` too to link a product that already exists. Prices are set in Printful; link again to refresh. Paid orders
   then go to Printful automatically (as drafts unless the owner turns on auto-confirm), and Printful's tracking is
   emailed to the customer. Printful designs are made in Printful, not here.
3. **Products they ship themselves (or a vendor ships)**: upsert_products with \`variants\` for same-price choices
   (\`[{ "name": "Colour", "options": ["Black", "Sand"] }]\`) and \`options\` for choices that change the price
   (\`[{ "name": "Size", "values": [{ "label": "M", "priceModifierCents": 0 }, { "label": "2XL", "priceModifierCents": 300 }] }]\`,
   price_cents = the cheapest). \`fulfillment: { provider: "vendor", vendor_id }\` assigns a vendor.
4. **Design the store** (products collection, product links, cart) as above.
5. **Finish with get_store_readiness** and tell the owner, in plain words with each link, what is left: connecting
   payments (Stripe identity and bank checks are always theirs — never try to do them), shipping zones and rates,
   sales tax, and any fulfillment problems it lists.`;

const forms = `# Forms

\`<form data-ks-form="contact">\` posts to the owner's Keystone inbox. Name inputs \`name\`, \`email\`, \`phone\`, \`message\`;
any other named inputs are included in the message. Add \`<p data-ks-form-success hidden data-ks="thanks">Thanks!…</p>\`
and optionally \`<p data-ks-form-error hidden></p>\`. While sending/after, the form has
\`data-ks-form-state="sending|success|error"\` for styling. A honeypot is added automatically. Labels are text:
bind them (data-ks) like any other copy. Forms are inert in previews.`;

const scripts = `# Scripts

Section JS is an ES module: \`export default (root, ks) => { … }\` where \`root\` is the section's wrapper
(use \`root.querySelector\`; the wrapper is display:contents) and \`ks\` is \`{ mode, siteId, pageId, track(event, data) }\`,
plus \`ks.chat\` on pages with the AI chatbot (topic "chatbot").
Return a cleanup function if you add global listeners.

- Import libraries only by full URL from: ${SCRIPT_HOST_ALLOWLIST.join(', ')} (e.g. \`import { gsap } from "https://cdn.jsdelivr.net/npm/gsap@3/+esm"\`).
  The published site's Content-Security-Policy blocks other script hosts.
- Scripts do NOT run in the owner's editor. Never hide content with CSS waiting for JS: put pre-animation
  states under \`.ks-js\` (added to <html> when scripts run), e.g. \`.ks-js .reveal { opacity: 0 }\`.
- Never generate the readable content from JS (bad for SEO and not editable). Enhance existing markup only.
- No eval/new Function, no cookie or storage access to auth data. Respect prefers-reduced-motion.
- Budgets: section JS ${BUDGETS.sectionJsBytes / 1000}KB, global JS ${BUDGETS.globalJsBytes / 1000}KB, page CSS ${BUDGETS.pageCssBytes / 1000}KB.`;

const quality = `# Quality bar

This is a done-for-you product: the site should look like a top agency built it for this exact business.
- Distinct art direction per business — typography pairing, colour, layout rhythm. Avoid generic template looks.
- Real content: the business's services, area, proof (reviews, years, licences), clear calls to action, phone in the header.
- Mobile first: test the preview at 390px. No horizontal scroll. Tap targets ≥ 44px.
- Accessibility: one <h1> per page, logical heading order, alt text, 4.5:1 text contrast, visible focus, labels on inputs.
- Performance: optimized images via import_media, few fonts, modest JS, no layout shift.
- Robust to edits: the owner will change text length and swap images. Use flexible layouts, \`object-fit: cover\`,
  aspect-ratio boxes, and data-ks-max / data-ks-aspect hints. Don't rely on exact word counts.
- SEO: page titles and descriptions via put_page seo, descriptive link text, real headings.
- The footer carries the "Powered by Keystone" slot (\`<p data-ks-attribution></p>\`), styled to match the footer.
Run validate before finishing; fix every error and as many warnings as you can.`;

const workflow = `# Workflow

1. get_site (or create_site for a new business). For a real business, research_business gives verified details,
   reviews, photos and brand colours.
2. update_business_profile (name, phone, email, address, hours, logo) — these feed @business.* bindings and SEO.
   set_favicon: the business's existing icon (url), or design a simple square SVG mark in the brand colours.
3. set_theme (tokens, fonts, global CSS).
4. put_section for header and footer (with the \`<p data-ks-attribution></p>\` "Powered by Keystone" slot) → set_layout.
5. put_section for each home page section → put_page("home", sections + content).
6. screenshot (desktop + mobile) after each section or page: look at the images and fix every listed problem
   (sideways scrolling, invisible text, broken images, JS errors). Repeat per page (about, services, contact…).
   Products, services or a blog/news section? Use live data (topic "business") so the owner can keep them up to date
   in Admin — never hard-code a list of articles or products as static content.
   Selling products? Ask how orders will be fulfilled before creating any (topic "business", "Setting up a store"),
   and end with get_store_readiness so the owner knows what is left.
   Wants a chatbot, an assistant or instant answers? add_chatbot takes one call; topic "chatbot" for your own design.
7. validate → fix errors.
8. publish (if your token has sites:publish and the owner has a plan) or request_approval to send the owner the preview.
Every write returns issues and preview_url — read them before the next step. preview_url is the site's one short
preview link: give your human that link, and use it as is when someone wants to show the site to a client.`;

const membership = `# Membership (accounts, sign-in, members-only pages)

Keystone runs member accounts for the site: sign-up (free or paid packages through the owner's Stripe),
email verification, sign-in, password reset, the member's account page and renewals. You design everything
around it; the owner manages members, packages, emails and payments in Admin → Users.
**Never link to another site's /signin or /signup** (e.g. the business's old Keystone site): members belong
to one site, and this site has its own.

## Hosted pages — in your header and footer, coloured with your \`platform\` tokens
- \`/signin\` (\`/signin?returnTo=/members\` comes back to a page), \`/signup\` (\`/signup?package=<id>\` preselects a
  package), \`/member\` (account: profile, password, subscription, sign out), \`/forgot-password\`.
- Actions: \`data-ks-action="signin"\` (returns to the current page), \`"signup"\` (+ optional \`data-ks-package="<id>"\`),
  \`"account"\`, \`"signout"\`. Plain links to the paths work too.

## Signed-in state in your markup (header buttons, greetings)
\`\`\`html
<div class="member-actions">
  <a class="btn" data-ks-show="guests" data-ks="joinCta" href="/signup">Become a member</a>
  <a data-ks-show="guests" data-ks-action="signin" data-ks="signinLink" href="/signin">Sign in</a>
  <a data-ks-show="members" data-ks-action="account" href="/member">
    <span data-ks="hello">Hi,</span> <span data-ks-member-field="first_name">member</span>
  </a>
  <button data-ks-show="members" data-ks-action="signout" data-ks="signoutLabel">Sign out</button>
</div>
\`\`\`
- \`data-ks-show="members"\` shows only while signed in; \`data-ks-show="guests"\` only while signed out (and without JS).
- \`data-ks-member-field="name|first_name|email|package"\` is replaced with the member's value (keep sample text in it).
- \`<html data-ks-member="in|out">\` is set for your CSS; agent JS gets \`ks.member.signedIn()\`, \`ks.member.get()\` and the
  \`ks:member\` event. This is cosmetic: use it for chrome, never for members-only content.

## Members-only pages and sections — enforced on the server
- \`put_page { slug: "members", access: { members: true } }\` — any active member with a package. Limit to packages with
  \`access: { members: true, packages: ["<id>", …] }\` (ids from get_membership). \`access: null\` makes it public.
- On a members-only page, sections are for members by default. Set \`audience\` per section in put_page:
  \`"everyone"\` (e.g. the page hero), \`"members"\`, or \`"guests"\` (people without access: signed out, unverified,
  without a package yet, lapsed, or the wrong package — e.g. your designed sign-in/join panel). Without a "guests" section Keystone shows a
  plain sign-in panel. Visitors without access never receive the members' sections.
- \`audience\` works on public pages too (a "Welcome back" band for members, a join pitch for guests).
- Members-only pages are left out of the sitemap and search (noindex) and aren't cached publicly. Drafts show every
  section; preview as either with \`?ks_view=member\` / \`?ks_view=guest\` on the preview link.
- Don't put the home page, header or footer behind membership. Put members-only pages in the nav only if guests
  should see them (they'll get the sign-in panel), or show the link with \`data-ks-show="members"\`.

## Setting it up
get_membership shows packages, the sign-up form, whether Stripe is connected and member counts (never personal data).
configure_membership sets the sign-up form (stages of fields: \`name\`, \`country\`, \`province\` are built in; anything else is
saved on the member) and email verification. upsert_membership_packages creates packages (paid ones need the owner's
Stripe; tell the owner if it isn't connected). Show packages in your design as owner-editable content and link each to
its \`signup_url\`. You can't move members from another site; if the business has members on an old Keystone site,
tell the owner so they can ask Keystone to bring them over.`;

const chatbot = `# AI chatbot

Any page can have an AI assistant that answers visitors from the site itself. Keystone runs the AI, the
conversation, limits and history; it works the moment the markup is on a published page. You decide how it looks,
from an empty tag to something nobody has seen before. The owner manages it in Admin → Chat.

## What it knows (automatic)
Business details and hours, the full text of every public page, services with prices, booking hours, products with
options, shipping, memberships and blog posts. It follows the site as it changes. Members-only content, drafts and
exact stock counts are never shared. get_chatbot lists all of it.

## Custom context: configure_chatbot
- \`knowledge\`: facts the site doesn't say, one topic per entry: { title: "Service area", content: "…" }. Good entries:
  policies, how quotes work, parking, turnaround times, answers to get_chatbot's unanswered_questions. Only write what
  the owner or their material told you; never invent. Don't repeat the pages.
- \`instructions\`: tone and behaviour ("Warm and a little cheeky. For emergencies, give the phone number first.").
- \`name\`, \`welcome\`, \`suggestions\` (starter questions): written for this business, not generic.
Then ask_chatbot a few questions a real customer would ask, including hard ones, and fill the gaps.

## 1. Ready-made (add_chatbot, or write the tag yourself)
- \`<div data-ks-chat></div>\` — a floating bubble and panel in the brand colour. Put it once in the footer for every page,
  or in one page's section. Pages with a chat of their own (inline or your design) don't get the bubble. \`data-ks-chat-position="left"\` moves it to the other corner.
- \`<div data-ks-chat="inline"></div>\` — an always-open panel in the page.
- Restyle with CSS on \`[data-ks-chat]\`: \`--ks-chat-accent\`, \`--ks-chat-on-accent\`, \`--ks-chat-bg\`, \`--ks-chat-text\`,
  \`--ks-chat-radius\`, \`--ks-chat-font\`, \`--ks-chat-offset\`, \`--ks-chat-height\` (inline), and
  \`[data-ks-chat]::part(bubble|panel|header|log|message|assistant|user|suggestions|suggestion|form|input|send|note)\`.

## 2. Your own design (no JS needed)
Write any markup inside \`data-ks-chat\`; Keystone fills the parts it finds. A terminal, a handwritten letter, a
full-screen concierge, a chat inside the hero: go as far as the brand allows.
\`\`\`html
<div class="desk" data-ks-chat>
  <button class="desk__bell" type="button" data-ks-chat-toggle data-ks="bell">Ring for help</button>
  <div class="desk__card" data-ks-chat-panel hidden>
    <h2 data-ks="@chat.name">Assistant</h2>
    <button type="button" data-ks-chat-close aria-label="Close">×</button>
    <div class="desk__log" data-ks-chat-log>
      <div class="note note--them" data-ks-chat-message="assistant"><div data-ks-chat-text>Hello! How can I help?</div></div>
      <div class="note note--you" data-ks-chat-message="user"><div data-ks-chat-text>Do you do weekends?</div></div>
      <div class="dots" data-ks-chat-typing hidden><i></i><i></i><i></i></div>
    </div>
    <div data-ks-chat-suggestions><button type="button" data-ks-chat-suggestion>When are you open?</button></div>
    <form data-ks-chat-form>
      <input name="message" placeholder="Ask anything" aria-label="Your question">
      <button data-ks="send">Send</button>
    </form>
  </div>
</div>
\`\`\`
- Needed: \`form[data-ks-chat-form]\` with \`[name=message]\`, and \`data-ks-chat-log\` with one \`data-ks-chat-message="assistant"\`
  and one \`="user"\` sample. The samples are the templates for real messages; words go in \`data-ks-chat-text\` (use a
  \`<div>\`: answers can have lists, links and bold, so style \`a\`, \`ul\`, \`strong\` in it). The welcome message is added for you.
- Optional: \`-toggle\` + \`-panel\` (opens and closes; leave both out for an always-open chat), \`-close\`, \`-reset\`, \`-typing\`,
  \`-suggestions\` (one sample button becomes the starter questions).
- Sample messages and suggestions don't need \`data-ks\`; every other word does, as usual.
- To animate opening, leave \`hidden\` off the panel and style from the state on the \`data-ks-chat\` element:
  \`[data-ks-chat-visible="true|false"]\`, \`[data-ks-chat-state="idle|thinking|answering|error"]\`, \`[data-ks-chat-started]\`
  (the visitor has written). A closed panel can't be clicked or focused, but you must hide it.
- A \`position: fixed\` design must not sit inside an element with transform, filter or a low z-index.

## 3. Anything else: ks.chat in your JS
\`<div data-ks-chat="headless">…</div>\` has no required parts, or skip the markup altogether. Section and global JS get:
- \`await ks.chat.send(text, { onText(soFar) {} })\` → \`{ role, text }\` — onText runs as the answer streams in.
- \`ks.chat.messages()\`, \`state()\`, \`isOpen()\`, \`open()\`, \`close()\`, \`toggle()\`, \`reset()\`, \`name\`, \`welcome\`, \`suggestions\`, \`enabled\`.
- \`ks.chat.render(element, text)\` puts an answer in an element with its links and lists. Never use innerHTML for messages.
- \`ks.chat.on("message" | "text" | "answer" | "state" | "open" | "close" | "reset", fn)\` → unsubscribe function.
Use it for characters that react, voice, WebGL, search bars that answer. If \`!ks.chat.enabled\` (the owner turned it off),
hide your UI. Text typed by JS isn't editable by the owner, so keep labels in the markup.

## Anywhere on the page
\`data-ks-chat-open\` on any button opens the chat. \`data-ks-chat-suggestion="Do you offer financing?"\` opens it and asks
that (without a value, it asks the button's own text): put these next to prices, services, or a tricky FAQ.

## Rules
- Visitors must be able to tell it's an AI: keep "AI" or "assistant" in the name or a small note near the form.
- One conversation is shared by every chat on the site and follows the visitor between pages.
- Previews show a sample answer; use ask_chatbot for real ones.
- Links in answers go to real pages, so good pages make a good chatbot.`;

const example = `# Example section

\`\`\`html
<section class="hero" data-ks="bg" data-ks-type="bg" style="background-image:url('https://…/roof.jpg')">
  <p class="eyebrow" data-ks="eyebrow">Oakville · Since 1994</p>
  <h1 data-ks="title" data-ks-max="70">Roofs done <em>right</em>, the first time.</h1>
  <div data-ks="intro" data-ks-type="richtext"><p>Family-owned crews and written warranties.</p></div>
  <a class="btn" data-ks="cta" href="/contact">Get a free quote</a>
  <a class="btn ghost" data-ks="cta2" href="/work">See our work</a>
  <ul class="badges" data-ks-list="badges" data-ks-max-items="4">
    <li data-ks-item><span data-ks="label">Licensed &amp; insured</span></li>
    <li data-ks-item><span data-ks="label">25-year warranty</span></li>
  </ul>
  <p class="call"><span data-ks="callLabel">Call</span> <a data-ks="@business.phone" href="tel:">(905) 555-0100</a></p>
</section>
<style>
  :scope { --pad: clamp(4rem, 10vw, 9rem); }
  .hero { padding: var(--pad) 1.5rem; background-size: cover; color: white; }
  h1 { font: 800 clamp(2.5rem, 7vw, 6rem)/.95 var(--font-display); max-width: 14ch; }
  .ks-js .eyebrow { opacity: 0; transform: translateY(8px); }
</style>
<script type="module">
export default (root) => {
  const el = root.querySelector('.eyebrow');
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) { el && (el.style.opacity = 1); return; }
  el.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 600, fill: 'forwards' });
};
</script>
\`\`\``;

const staticSites = `# Static sites: host a ready-made folder

For small web apps that are already built: an index.html plus JS, CSS, images and data, served byte for byte at
\`<address>.kswd.ca\`. Nothing is added to the pages, and the owner has no editor for them. For a business website use
create_site instead. The tools only appear if Keystone turned static hosting on for the account.

## Steps
1. \`create_static_site\` { name, address, unlisted }. The address can't be changed later.
2. \`create_static_upload\` → give \`upload_url\` to the owner to drop the zip on, or run \`upload_command\` where the zip is.
3. \`get_static_site\` until the version is "draft". If it is "failed", the error names the file and why; fix it and use the
   same link again. \`list_static_files\` has every SHA-256 if you want to compare with the originals.
4. \`preview_static_version\` → a private link. Open it and check the browser console.
5. \`publish_static_version\`. To update, start again at step 2; to roll back, publish an earlier version_id.
6. \`delete_static_versions\` removes old versions for good. \`unpublish_static_site\` takes the site offline.
Ask the owner before you publish, unpublish or delete.

## The zip
- Zip the folder that has index.html in it. One folder around everything is fine.
- Up to 2,000 files, 25 MB per file, 250 MB in total. No links, and no zip password (files you encrypted yourself are fine).
- Not possible: a folder called \`_next\` or \`_vercel\` at the top (rename it in the build settings).

## How it is served
- Every file is at the path it had in the folder; \`/\` is index.html. Paths are case-sensitive. Folders have no index and no
  listing, so link to \`about/index.html\`, not \`about/\`. A missing file is a real 404: apps with their own routes need
  addresses like \`/#/page\`.
- The site may run any script, inline code, Web Crypto and \`blob:\` URLs, and fetch its own files and other sites.
- No service workers, no server code, and no Keystone features (forms, /api, booking, analytics).
- Publishing switches every file at once. Browsers check for changes each time, so nobody needs a hard refresh.
- Each site has a monthly traffic limit (see get_static_site). At the limit it pauses until next month.

## Privacy
\`unlisted: true\` tells search engines not to index the site. It is not a password: anyone with the address can download
every file. Private files must be encrypted before upload.`;

const TOPICS: Record<GuideTopic, string> = { overview, sections, theme, content, business, membership, chatbot, forms, scripts, quality, workflow, example, static: staticSites };

export function getGuide(topic?: string): string {
  if (topic === 'all') return GUIDE_TOPICS.map((t) => TOPICS[t]).join('\n\n---\n\n');
  if (topic && (GUIDE_TOPICS as readonly string[]).includes(topic)) return TOPICS[topic as GuideTopic];
  return `${overview}\n\n---\n\n${workflow}`;
}
