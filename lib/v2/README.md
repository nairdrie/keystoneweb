# Agent-built sites (engine v2)

Keystone now has two site engines:

| | `blocks_v1` (classic) | `sections_v2` (agent-built) |
|---|---|---|
| Who designs | The owner, with block settings | An AI agent (or our team) through the MCP server |
| Stored as | `sites/pages.design_data` JSON blocks | `v2_themes`, `v2_sections`, `v2_page_layouts`, `v2_content` |
| Rendered by | `EditorContent` + template shells (React) | `lib/v2/render.ts` → plain HTML document (`/v2r/...`) |
| Edited in | Classic editor | Click-to-edit content editor (`app/(app)/design/v2`) |

Every existing site is `blocks_v1` (the column default) and is untouched: v2 code only runs when
`sites.engine = 'sections_v2'`.

## Setup

1. Apply `migrations/095_agent_sites_v2.sql` and `096_agent_sites_v2_concurrency.sql`.
2. Optional: set `KS_V2_PREVIEW_SECRET` (signs draft/preview links; falls back to a hash of
   `SUPABASE_SERVICE_ROLE_KEY`).
3. Create a token: **Account Settings → Agent access → Create token** (tick *Can publish* only for
   trusted internal agents).
4. Connect an agent, e.g. Claude Code:

   ```bash
   claude mcp add --transport http keystone https://keystoneweb.ca/api/mcp \
     --header "Authorization: Bearer ks_pat_…"
   ```

   Then: *"Use the keystone MCP to build a site for <business>. Read get_guide first."*

## The model

- **Design** (agent-owned): theme tokens (CSS custom properties; some marked owner-editable),
  global CSS/JS, and *sections* — annotated HTML + scoped CSS + an optional JS module.
- **Content** (owner-owned, agent-seeded): one row per field per section instance. The text in the
  agent's HTML is only the default.
- **Structure**: `pages` (existing table) + ordered section instances per page; header/footer are
  global sections.

Rules enforced in `lib/v2/ops.ts` (shared by the editor and MCP):

- Agents can't overwrite a field the owner edited unless called with `force` (only when the human asked).
- A restore point is taken before changes (at most every 10 minutes per actor type); every change is
  logged in `v2_activity`.
- All content is sanitized on write and again on render. Agent JS never runs on our servers.

The section markup contract (data-ks attributes) is documented for agents in `lib/v2/guide.ts`
(served by the `get_guide` tool). The compiler (`compile.ts`) rejects visible text or images that
the owner couldn't edit.

## Business features (store, booking, reviews)

Agents design how business data looks; Keystone runs the logic (`get_guide topic=business`):

- **Live collections in agent markup**: `data-ks-collection="products|services|posts|post"` with an item template and
  `data-ks-bind` / `data-ks-bind-bg` / `data-ks-if`, filled from the products, booking and blog tables at request time
  (`lib/v2/collections.ts`), so new products and posts show up without republishing.
- **Blog**: owners write posts in Admin → Blog (`blog_posts`); articles live at `/blog/<slug>`. The agent designs the
  lists and one article layout page (`put_page { template: "post" }`, `data-ks-collection="post"` incl. the sanitized
  `content`); without it Keystone shows a plain article in the site's header/footer (`lib/v2/articles.ts`).
- **Actions**: `data-ks-action="add-to-cart|open-cart|book"`, live `data-ks-cart-count`. The cart uses the same
  storage format as Keystone's checkout (`public/ks/runtime.js`).
- **Hosted flows in the site's design**: `/cart`, `/book[?service=id]`, `/product/<id>` and `/order-confirmation`
  run Keystone's existing cart/checkout, booking and product components wrapped in the agent's header, footer and
  tokens (`app/v2flow`, middleware rewrite). `set_theme.platform` picks their colours.
- **Structured data**: lists marked `data-ks-schema="reviews|faq"` and live services become JSON-LD.
- **Agent tools**: `get_business_data`, `upsert_services`, `upsert_products`, `upsert_posts`.
- **Admin**: the Booking and Ecommerce tabs appear for v2 sites whose design uses those features.

## Store setup over MCP, with Printful fulfillment

An agent can set up a whole store: it asks the owner how orders will be fulfilled, creates the products, and
finishes with a checklist of what only the owner can do. There is no product-import screen in Admin.

- **`upsert_products`** (`lib/v2/store-setup.ts`): name, description, price, images, category, `variants`
  (`[{name, options[]}]`, same price, 006) and `options` (`[{name, values[{label, priceModifierCents}], defaultIndex}]`,
  065), plus `fulfillment: { provider: 'self' | 'vendor' | 'printful', vendor_id?, printful_product_id? }`. New
  products get a unique `slug` (the column is NOT NULL; the old insert didn't set it) and are published at
  `/product/<id>`. Updates change only the fields passed.
- **`get_store_readiness`**: read-only checklist, each step with a deep link (`/admin/ecommerce?siteId=…&tab=…`):
  payments connected *and* turned on (same checks as `app/api/products/settings`), shipping zones (and
  "shipping required" when Printful is used), sales tax, products published, fulfillment per product
  (owner / vendor / Printful) with Printful connection problems, failed Printful orders, order emails, and whether
  the v2 design shows products. The MCP never starts or completes payment onboarding: it returns the link.
- **Printful connection** (Admin → Ecommerce → **Fulfillment**, `app/components/ecommerce/FulfillmentPanel.tsx`,
  `app/api/printful/*`): "Connect Printful" uses OAuth when `PRINTFUL_CLIENT_ID`/`PRINTFUL_CLIENT_SECRET` are set
  (a Printful public app; access tokens last ~1 hour and the refresh token rotates on each refresh), and a pasted
  private token always works. Tokens and the webhook secret are AES-256-GCM encrypted (`lib/crypto/secret-box.ts`,
  `CREDENTIALS_ENCRYPTION_KEY`) in tables with RLS on and no policies; they are never returned to the browser or MCP.
- **`list_printful_products`** + `upsert_products … fulfillment: { provider: 'printful', printful_product_id }`:
  the server reads the sync product from Printful with the site's own credentials (so only that store's products
  resolve), maps it (`lib/printful/mapping.ts`: a dimension that explains every price difference — e.g. Size for a
  pricier 2XL — becomes an option with modifiers, the rest become variants; if prices depend on the combination, one
  "Style" option carries exact prices), re-hosts the mockups through `importImageFromUrl`, and stores the
  Keystone-selection → `sync_variant_id` map in `printful_product_links`. Model-supplied variant ids, prices,
  variants and options are rejected for Printful products. Pass `id` to link an existing product.
- **Automated fulfillment** (`lib/printful/fulfillment.ts`, `queue.ts`): every place an order becomes paid (Stripe
  webhook, PayPal capture + webhook, Clover charge + webhook, Converge verify, "no payment" orders, the owner marking
  an order paid) calls `queuePrintfulFulfillment`, which runs after the response. Printful lines become one Printful
  order (`external_id` = the Keystone order id without dashes, 32 chars), a draft unless the site turned on
  auto-confirm. `printful_orders.order_id` is unique, so retries never double-order. Checkout rejects a Printful item
  whose choice matches no Printful variant, and Printful items never fall into the default vendor's split order.
- **Why not a vendor?** Vendors (061) are paid separately at checkout. With Printful the customer pays the owner as
  usual and Printful bills the owner, so Printful only changes who ships.
- **Webhooks** (`app/api/printful/webhook?site=<id>`): registered on connect through Printful's v2 webhooks
  (signed: `x-pf-webhook-signature`, hex HMAC-SHA256 of the raw body with the hex-decoded secret). The payload is
  only a trigger: the order is re-read from Printful before tracking is saved and the existing shipped email
  (`sendOrderShipped`) goes to the customer. All-Printful orders are marked shipped.
- **Failures** (no connection, unmatched choice, no address, Printful rejecting the order, Printful on hold / failed /
  cancelled) are saved on `printful_orders`, emailed to the owner, listed in Fulfillment with Retry / Confirm /
  Refresh, and reported by `get_store_readiness`.

Setup: apply `migrations/099_printful_fulfillment.sql`; set `CREDENTIALS_ENCRYPTION_KEY` (32 bytes, hex or base64:
`openssl rand -hex 32`); optionally create a Printful public app with redirect URL
`<APP_URL>/api/printful/oauth/callback` and scopes orders, sync_products, webhooks, and set `PRINTFUL_CLIENT_ID`
/ `PRINTFUL_CLIENT_SECRET`. Out of scope: live Printful shipping rates at checkout, the Mockup Generator.

## Membership (accounts, sign-in, members-only pages)

Same split as the business features: Keystone runs accounts and payments, the agent designs around them
(`get_guide topic=membership`). Members, packages and settings are the classic tables (`members`,
`membership_packages`, `membership_settings`, session cookie `ks_member_token`, host-only on the site's domain).

- **Hosted pages in the site's design**: `/signin`, `/signup[?package=id]`, `/member` (account) and `/forgot-password`
  run the existing membership components inside the agent's header/footer (`app/v2flow`, middleware rewrite). Same
  paths as classic sites, so verification and reset emails land on them.
- **Members-only pages and sections, enforced on the server**: `put_page { access: { members: true, packages? } }`
  (stored as `pages.design_data.v2Access`) and per-instance `audience: everyone|members|guests` (in the layout).
  `renderPage` drops sections the visitor shouldn't get; with no "guests" section it adds a plain sign-in panel.
  The `/v2r` route resolves the member (`lib/membership/access.ts`: active status, package, paid subscription in good
  standing) only for such pages and serves them `private, no-store`; they're noindex and left out of sitemap/llms.txt.
  Drafts show every section; `?ks_view=member|guest` previews one side.
- **Signed-in state in agent markup** (cosmetic, `public/ks/runtime.js`): `data-ks-show="members|guests"`,
  `data-ks-member-field="name|first_name|email|package"`, actions `signin|signup|account|signout`, `html[data-ks-member]`.
- **Agent tools**: `get_membership` (packages, form, settings, counts only — never members' personal data),
  `configure_membership`, `upsert_membership_packages` (paid packages on the owner's connected Stripe,
  `lib/membership/stripe-packages.ts`). The validator warns on links to another site's `/signin`.
- **Admin**: the Users tab appears for v2 sites using any of the above (`featuresIn`, `/api/v2/engine`).

## The editor on phones

Under 768px wide (or a phone held sideways) `V2Editor.tsx` renders the phone layout (`mobile-shell.tsx`,
`mobile-ui.tsx`) around the same canvas, dialogs and saving. It switches `public/ks/editor.js` to *compact* mode:

- **Nothing floats over the page.** A tap selects (`target` message) and the editor's bottom bar shows the actions.
  Text goes straight into editing, with the formatting bar docked above the keyboard.
- **The canvas is never resized** for the keyboard or a sheet (that would reflow `vh`-based designs). The editor sends
  `ks:inset` with how much is covered, and the canvas scrolls the caret or selection clear of it.
- Not offered on phones: tablet/desktop previews and hex colour fields.

On any touch screen, hover controls appear only *after* a tap: `mouseover` fires before `click`, so a control shown
from it would take that same tap.

## Archie v2 (in-editor AI)

Owners get Archie inside the v2 editor (`app/(app)/design/v2/archie.tsx`):

- **Click anything they can't edit** (shapes, svgs, backgrounds, spacing, custom HTML) → `public/ks/editor.js` outlines it
  and posts `ask` with the section instance, a CSS path inside the section, trimmed markup and style hints. A popover
  opens next to the click.
- **"Ask for a change"** opens the same popover docked under the button (no element reference). "Ask a human" still
  sends the old change request to the Keystone team.

`POST /api/v2/archie` (NDJSON stream) runs a Claude tool loop (`lib/v2/archie.ts`) over the MCP tools, locked to the
site (site_id injected, no publish / other sites / staff tools). The clicked section's code is preloaded. A restore
point is taken before Archie's first write and returned as **Undo**. Every request is saved as a run in `v2_activity`
(action `archie`: prompt, target, progress, reply, undo point), so the docked panel shows recent work after a refresh,
and runs keep going (`after()`) if the editor is closed; the editor polls a running one and reloads when it finishes.
One run at a time per site; Stop is checked between model turns. Archie sees only the last 6 runs from the past 24h,
trimmed, so the prompt never grows. Each request counts as one AI prompt against the
classic AI Builder limits (staff exempt; refunded if nothing happened). Env: `AI_BUILDER_API_KEY` (or
`ARCHIE_API_KEY`), optional `ARCHIE_MODEL` (default `claude-sonnet-5-5`).

Try it locally without Supabase: `npx tsx scripts/dev-v2-archie.ts` (port 3200; prints the editor URL and a session cookie).

## AI chatbot

An assistant for a site's visitors, on any page an agent (or `add_chatbot`, or the owner in Admin → Chat) puts it.
Code in `lib/v2/chat/`, browser side in `public/ks/chat.js`, tables in migration 103 (nothing is shared with the
classic chat block and its `chat_*` tables).

- **Markup**: `data-ks-chat` (contract in the guide, topic "chatbot"). Empty = Keystone's ready-made design in a shadow
  root; with children = the agent's own design, which `chat.js` wires up; `ks.chat` for anything else. The compiler checks
  that a custom design has the parts it needs. `markup.ts` decides which pages use it.
- **Knowledge** (`knowledge.ts`): one text document built from the live release and live business data, about 120K
  characters at most, plus the custom entries. It must only hold what a signed-out visitor can see: members-only pages and
  sections, hidden sections, drafts, archived rows and stock counts are left out. Keep it deterministic: it is the cached
  part of the prompt.
- **Settings** (`settings.ts`): name, welcome, suggestions, instructions, on/off, knowledge entries. Live at once, not part
  of releases. Owner-set values are protected from agents like page content. Public values are baked into the page config,
  so they can take a minute (page cache) to show; "off" also stops `/api/v2/chat` immediately.
- **Answers** (`answer.ts`, `POST /api/v2/chat`): streamed, model `CHATBOT_MODEL` (default Haiku), key `CHATBOT_API_KEY` or
  `AI_BUILDER_API_KEY`. The model has no tools. It marks questions the knowledge doesn't cover; the mark is stripped and
  the question shows up in Admin → Chat and `get_chatbot`.
- **Limits** (`conversations.ts`): 8 a minute and 40 an hour per visitor; per site and month 1,000 (Basic) or 3,000 (Pro),
  set with `CHATBOT_MONTHLY_BASIC` / `CHATBOT_MONTHLY_PRO`; at most a fifth of that in a day; 100 test questions a day.
  Visitors are counted by a keyed hash of their IP address; the address isn't stored.
- Previews show a sample answer (drafts run in an opaque origin and can't call the API).

## Static sites

Folders of ready-made files served byte for byte at `<address>.kswd.ca`, managed only through the MCP. Code in
`lib/static/`, `app/static-site/` and `app/api/static-upload/`; tables, SQL functions and the private `static-sites` bucket
in migration 104. They are **not** rows in `sites`, so the editor, admin, sitemap, custom domains and publishing never see
them; only the address is shared (triggers keep the two kinds from taking each other's).

- **Turning it on**: per account, Ops → Users → folder icon (or a row in `static_hosting_accounts`). Off means the tools
  disappear and the account's static sites go offline at once. Nobody but the service role can write these tables.
- **Requests**: `middleware.ts` → `serveStatic()` asks `static_resolve()` what the address serves *now* and rewrites to
  `/static-site/<version>/<file>`, which streams from the bucket. Publishing changes one row. The CDN keeps files under the
  version's URL, so a replaced version is never asked for again. `/api`, `/ks` and Keystone's own images don't exist on
  these hosts. The extra `config.matcher` entries exist so images and `/assets` reach the middleware on `*.kswd.ca`.
- **Uploads**: the zip goes to storage in 16 MB parts (our functions take 4.5 MB at most), then `lib/static/zip.ts` checks
  and unpacks it in memory: paths, links, sizes (declared and real), checksums. A version never changes once it is ready.
- **Isolation**: their code runs on its own `*.kswd.ca` origin and is never served from `keystoneweb.ca`, where the login
  cookies are. Previews get an origin each (`ksp-<key>.kswd.ca`). Service workers are refused: one would outlive a
  rollback. An address is never given to another account. Member sessions use a `__Host-` cookie, which other `kswd.ca`
  sites can't plant.
- **Traffic**: each site pauses at `STATIC_MONTHLY_GB` (default 5) per calendar month, so one site can't use up the
  hosting plan everyone shares.
- **Before offering this to customers**: get `kswd.ca` on the Public Suffix List, move the files to storage with free
  egress, and have a way to receive and act on abuse reports. Keystone can't scan these files.
- Tests: `scripts/verify-static-sites.ts` (in `test:v2`) and `npm run test:static:e2e` (400 files, real browser).

## "Powered by Keystone" (required on every site)

Enforced by the platform, so it holds for external MCP agents, Archie and our team alike:

- **Renderer** (`lib/v2/render.ts`): an element with `data-ks-attribution` (agents put `<p data-ks-attribution></p>` in the
  footer) is always filled with "Powered by <a href=https://keystoneweb.ca>Keystone</a>"; its own text/href are ignored and
  `hidden`/`aria-hidden` are dropped. Agents style it with CSS. No slot (forgotten, removed, no footer) → a plain fallback
  line is rendered after the footer, on pages and on the hosted cart/booking/product pages.
- **Runtime** (`public/ks/runtime.js`): if the slot is hidden, shrunk, off-screen or transparent after scripts run, a plain
  badge is appended (waits for scroll-reveal fades and background tabs).
- **Validator**: CSS that hides the slot and scripts that reference it are errors (publish blocked); a footer without a
  slot is a warning.
- **Agents are told** in the MCP `initialize` instructions (in every external client's system prompt), the `set_layout`
  description, `get_guide` and Archie's prompt.

## Agent screenshots

The MCP `screenshot` tool returns desktop/tablet/mobile JPEGs of a draft (scripts running) plus problems found:
sideways scrolling (and which elements cause it), broken images, text left invisible by animations, small tap
targets and JS errors. Provider: `KS_SCREENSHOT_URL` + `KS_SCREENSHOT_TOKEN` pointing at the service in
`services/screenshot` (Dockerfile included; Vercel functions can't run Chromium well), or a local Playwright
install (dev/staging).

## Stale-write protection

Every write is a compare-and-swap (migration 096 adds `v2_content.rev`; sections, layouts and the theme use
`version`). Callers that pass the version they read (`expected_version` / `expected_rev`, which the owner editor
always does) get a 409 "changed by someone else" instead of overwriting; internal races retry on fresh data, so
concurrent edits never lose each other.

## Security

- Published v2 sites are served on `*.kswd.ca` / custom domains with a CSP that only allows scripts
  from the site itself and the CDN allowlist in `policy.ts`.
- Drafts (`/v2r/draft/<signed token>`) are served with `Content-Security-Policy: sandbox`, so agent
  JS runs in an opaque origin even though drafts are served from the app host. The editor canvas is
  also a sandboxed iframe that talks to the editor only through `postMessage`.
- `/v2r/pub/<siteId>` reached directly on the app host is sandboxed the same way.

## Files

| Path | What |
|---|---|
| `lib/v2/compile.ts` | Section HTML → field schema, defaults, issues |
| `lib/v2/render.ts` | Bundle → HTML document (published / edit / preview) |
| `lib/v2/ops.ts` | All site operations (editor + agents) |
| `lib/v2/store.ts` | Persistence, snapshots, restore |
| `lib/v2/validate.ts` | Site-wide validation (blocks publish on errors) |
| `lib/v2/mcp-server.ts`, `mcp-tools.ts` | MCP JSON-RPC + tools |
| `lib/v2/publish.ts` | Shared v2 publish (publish route, Launch Service, MCP) |
| `public/ks/runtime.js` | Site runtime: agent modules, forms → inbox, page views |
| `public/ks/editor.js` | In-canvas editing (sandboxed iframe) |
| `app/v2r/[mode]/[key]/[[...path]]/route.ts` | Renderer route |
| `app/api/mcp/route.ts` | MCP endpoint |
| `app/api/v2/editor/route.ts` | Owner editor API |
| `app/(app)/design/v2/*` | Owner editor UI |
| `lib/v2/archie.ts`, `app/api/v2/archie/route.ts` | Archie v2 (in-editor AI over the MCP tools) |
| `lib/v2/store-setup.ts` | upsert_products, list_printful_products, get_store_readiness |
| `lib/printful/*`, `app/api/printful/*` | Printful client, variant mapping, fulfillment, connect/OAuth/webhook routes |

## Tests

- `npm run test:v2` — compiler/renderer unit tests + a full agent/owner flow against an in-memory DB
  (runs in `prebuild`). `scripts/verify-printful.ts` covers store setup and Printful against a mocked Printful API.
- `npm run test:v2:e2e` — real Next dev server + Chromium, with Supabase emulated over HTTP.
- `npm run test:v2:e2e:phone` — the editor as an emulated iPhone. The on-screen keyboard is simulated, so check real
  keyboard behaviour on a phone.
  Set `E2E_SCREENSHOTS=<dir>` for screenshots.

## Not yet in v2

Menu, events and translations still render only in classic sites. Member-only product prices (`tier_prices`) aren't
applied on v2 product lists yet, and owners can't toggle members-only pages in the v2 editor (agents set them).
