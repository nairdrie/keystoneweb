/**
 * Keystone MCP tools. Each tool maps onto the same operations the owner editor
 * uses (lib/v2/ops.ts), plus agent-only helpers (guide, research, media,
 * preview links, publish/approval).
 */
import { APP_URL, PUBLISHED_ROOT } from '@/lib/env/domain';
import { sendComposedEmail } from '@/lib/email';
import type { TokenIdentity, TokenScope } from './api-tokens';
import type { Actor } from './types';
import { ENGINE_V2 } from './types';
import { getGuide, GUIDE_TOPICS } from './guide';
import {
  OpError,
  opCreateSite,
  opDeletePage,
  opDeleteSection,
  opGetContent,
  opGetSite,
  opListOp,
  opListVersions,
  opPutPage,
  opPutSection,
  opRestoreVersion,
  opSetContent,
  opSetLayout,
  opSetTheme,
  opUpdateBusiness,
  opValidate,
  type OpsContext,
} from './ops';
import { loadDraftBundle, loadSiteRow, type Db } from './store';
import { draftUrl } from './preview-token';
import { checkPublishEligibility, publishV2Site, resolveSubdomain } from './publish';
import { importFavicon, importImageBuffer, importImageFromUrl, listSiteImages, searchStockPhotos } from './media';
import { createUploadToken, uploadUrl, UPLOAD_TTL_DEFAULT, UPLOAD_TTL_MAX } from './upload-token';
import { exportLegacySite } from './legacy';
import { escapeHtml, toPlainText } from './sanitize';
import { captureScreenshots, type ViewportName } from './screenshot';
import { COLLECTION_FIELDS } from './collections';
import { listPosts, opUpsertPosts, type PostInput } from './posts';
import { articleTemplate, postIndexPage } from './articles';
import { listPrintfulProducts, storeReadiness, upsertProducts } from './store-setup';
import { opAddChatbot, opAskChatbot, opGetChatbot } from './chat/ops';
import { CHAT_LIMITS, opConfigureChatbot, type ChatbotInput } from './chat/settings';
import { PREVIEW_LINK_DAYS, previewUrl } from '@/lib/previews/links';
import { MAIL_TOOLS } from '@/lib/ops/mail/mcp-tools';
import { STATIC_TOOLS } from '@/lib/static/tools';
import { staticHostingEnabled } from '@/lib/static/store';
import { opConfigureMembership, opGetMembership, opUpsertMembershipPackages, type MembershipSettingsInput, type PackageInput } from './membership';

type Json = Record<string, unknown>;

export interface ToolContext {
  db: Db;
  auth: TokenIdentity;
  /** Run something after the answer has gone out. Absent when nothing outlives the call. */
  defer?: (work: () => Promise<void>) => void;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  scope: TokenScope;
  readOnly?: boolean;
  staffOnly?: boolean;
  /** Destructive in the MCP sense (a hint for clients), beyond the ones listed in toolList(). */
  destructive?: boolean;
  /** Only for accounts with this feature turned on. */
  feature?: 'static';
  inputSchema: Json;
  run: (args: Json, ctx: ToolContext) => Promise<unknown>;
}

// ── helpers ─────────────────────────────────────────────────────────────────

const str = (description: string, extra: Json = {}) => ({ type: 'string', description, ...extra });
const siteIdProp = { site_id: str('The site id (from list_sites or create_site).') };

async function siteContext(args: Json, ctx: ToolContext, opts: { requireV2?: boolean } = { requireV2: true }) {
  const siteId = String(args.site_id || '');
  if (!/^[0-9a-f-]{36}$/i.test(siteId)) throw new OpError('site_id is required (a UUID from list_sites)');
  const site = await loadSiteRow(ctx.db, siteId);
  if (!site || site.deleted_at) throw new OpError('Site not found', 404);
  const isOwner = site.user_id === ctx.auth.userId;
  if (!isOwner && !ctx.auth.isStaff) throw new OpError('You do not have access to this site', 403);
  if (opts.requireV2 && site.engine !== ENGINE_V2) {
    throw new OpError('This is a classic (block) site. Use export_legacy_site to read its content and create_site to build the redesign.', 409);
  }
  const actor: Actor = {
    type: isOwner ? 'agent' : 'staff',
    label: `${ctx.auth.tokenName} · ${ctx.auth.email || ctx.auth.userId}`,
  };
  const ops: OpsContext = { db: ctx.db, siteId, actor };
  return { site, ops };
}

async function withPreview<T extends object>(ctx: ToolContext, siteId: string, result: T, path = '/') {
  return { ...result, preview_url: await previewUrl(ctx.db, siteId, path) };
}

const tokenSchema = {
  type: 'object',
  properties: {
    name: str('CSS custom property name without "--", e.g. "color-brand".'),
    value: str('CSS value.'),
    type: { type: 'string', enum: ['color', 'font', 'length', 'text'] },
    label: str('Owner-facing label, e.g. "Brand colour".'),
    group: str('Owner-facing group, e.g. "Colours".'),
    editable: { type: 'boolean', description: 'Show in the owner\'s Brand panel.' },
  },
  required: ['name', 'value'],
};

const businessSchema = {
  type: 'object',
  properties: {
    name: str('Business / site name.'),
    legalName: str('Legal business name (for structured data).'),
    phone: str('Phone number as it should be displayed.'),
    email: str('Public contact email.'),
    streetAddress: str('Street address.'),
    city: str('City.'),
    region: str('Province / state.'),
    postalCode: str('Postal / ZIP code.'),
    country: str('ISO country code, e.g. "CA".'),
    hours: { type: 'array', items: { type: 'string' }, description: 'Opening hours lines, e.g. "Mo-Fr 08:00-17:00".' },
    logo: str('Logo image URL (import it with import_media first).'),
    favicon: str('Favicon image URL. Prefer set_favicon, which makes any image, SVG or .ico into a proper square icon.'),
  },
};

const MAX_BASE64_BYTES = 3 * 1024 * 1024;

/** import_media's data_base64: plain base64 or a data: URL, size-capped (MCP requests are small). */
function decodeBase64Image(raw: string): Buffer {
  const body = raw.trim().replace(/^data:[^;,]*;base64,/i, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(body)) throw new OpError('data_base64 is not valid base64');
  if (body.length * 0.75 > MAX_BASE64_BYTES + 4) throw new OpError('data_base64 is over 3 MB: use create_upload_link for bigger files');
  return Buffer.from(body, 'base64');
}

// ── tools ───────────────────────────────────────────────────────────────────

export const TOOLS: ToolDef[] = [
  {
    name: 'get_guide',
    title: 'Read the Keystone authoring guide',
    description: 'How to build a Keystone site: the section markup contract (data-ks attributes), theme, content, forms, scripts, quality bar and workflow. Read this first.',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: { topic: { type: 'string', enum: [...GUIDE_TOPICS, 'all'], description: 'Omit for the overview + workflow.' } } },
    run: async (args) => ({ guide: getGuide(args.topic as string | undefined) }),
  },
  {
    name: 'list_sites',
    title: 'List sites',
    description: 'Sites you own (engine "sections_v2" = agent-built, "blocks_v1" = classic).',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: {} },
    run: async (_args, ctx) => {
      const { data } = await ctx.db
        .from('sites')
        .select('id, site_slug, engine, is_published, published_domain, custom_domain, updated_at')
        .eq('user_id', ctx.auth.userId)
        .is('deleted_at', null)
        .order('updated_at', { ascending: false })
        .limit(100);
      return { sites: data || [] };
    },
  },
  {
    name: 'get_site',
    title: 'Get a site',
    description: 'Pages, section designs (with their editable fields), theme tokens, layout and business info for a site. Set include_code to also get HTML/CSS/JS.',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: { ...siteIdProp, include_code: { type: 'boolean' } }, required: ['site_id'] },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return withPreview(ctx, ops.siteId, await opGetSite(ops, { includeCode: !!args.include_code }));
    },
  },
  {
    name: 'create_site',
    title: 'Create a site',
    description: 'Create a new agent-built site (draft) owned by you, with an empty home page. Optionally set business info.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        name: str('Business / site name.'),
        business_type: { type: 'string', enum: ['services', 'products', 'portfolio', 'nonprofit', 'other'] },
        category: str('Industry, e.g. "roofing", "salon".'),
        business: businessSchema,
        lead_id: str('Staff only: prefill business info from an ops lead.'),
      },
      required: ['name'],
    },
    run: async (args, ctx) => {
      const actor: Actor = { type: ctx.auth.isStaff ? 'staff' : 'agent', label: `${ctx.auth.tokenName} · ${ctx.auth.email || ctx.auth.userId}` };
      let business = (args.business as Json | undefined) || undefined;
      if (args.lead_id) {
        if (!ctx.auth.isStaff) throw new OpError('lead_id is for Keystone staff tokens', 403);
        const { data: lead } = await ctx.db.from('leads').select('business_name, email, phone, address, city, region, postal_code, country').eq('id', String(args.lead_id)).maybeSingle();
        if (!lead) throw new OpError('Lead not found', 404);
        business = {
          phone: lead.phone || undefined,
          email: lead.email || undefined,
          streetAddress: lead.address || undefined,
          city: lead.city || undefined,
          region: lead.region || undefined,
          postalCode: lead.postal_code || undefined,
          country: lead.country || undefined,
          ...(business || {}),
        };
      }
      const created = await opCreateSite(ctx.db, ctx.auth.userId, actor, {
        name: String(args.name || ''),
        business_type: args.business_type as never,
        category: args.category as string | undefined,
        business: business as never,
      });
      if (args.lead_id) {
        await ctx.db.from('lead_site_generations').insert({ lead_id: String(args.lead_id), site_id: created.siteId, status: 'generating' }).then(() => {}, () => {});
      }
      return withPreview(ctx, created.siteId, { site_id: created.siteId, next: 'Read get_guide, then set_theme, put_section (header/footer) and set_layout.' });
    },
  },
  {
    name: 'research_business',
    title: 'Research a business (staff)',
    description: 'Look up a real business on Google: verified phone/address/hours, rating and review snippets, Business Profile photo URLs (import them with import_media) and brand colours from photos.',
    scope: 'sites:read',
    readOnly: true,
    staffOnly: true,
    inputSchema: {
      type: 'object',
      properties: { name: str('Business name.'), city: str('City.'), region: str('Province/state.'), address: str('Street address.'), website: str('Existing website URL.'), place_id: str('Google place id if known.') },
      required: ['name'],
    },
    run: async (args) => {
      const { enrichLead } = await import('@/lib/leads/enrich');
      return enrichLead({
        businessName: String(args.name),
        city: (args.city as string) || null,
        region: (args.region as string) || null,
        address: (args.address as string) || null,
        website: (args.website as string) || null,
        placeId: (args.place_id as string) || null,
      });
    },
  },
  {
    name: 'update_business_profile',
    title: 'Update business info',
    description: 'Set the business name, phone, email, address, hours, logo and favicon. These feed @business.* / @site.* bindings, structured data and SEO.',
    scope: 'sites:write',
    inputSchema: { type: 'object', properties: { ...siteIdProp, ...(businessSchema.properties as Json) }, required: ['site_id'] },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      const { site_id: _s, ...input } = args;
      void _s;
      return opUpdateBusiness(ops, input as never);
    },
  },
  {
    name: 'set_theme',
    title: 'Set theme',
    description: 'Set design tokens (CSS custom properties; mark owner-adjustable ones editable), extra Google fonts, global CSS and global JS (ES module). Only the keys you pass are changed.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        tokens: { type: 'array', items: tokenSchema, description: 'Replaces the full token list.' },
        fonts: { type: 'array', items: { type: 'object', properties: { family: { type: 'string' }, weights: { type: 'string' } }, required: ['family'] } },
        global_css: str('Global CSS (not scoped).'),
        global_js: str('ES module: export default (ks) => { ... }'),
        platform: {
          type: 'object',
          description: 'Which colour tokens Keystone\'s own pages (cart, checkout, booking, product pages) use: { primary, secondary, accent } → token name.',
          properties: { primary: { type: 'string' }, secondary: { type: 'string' }, accent: { type: 'string' } },
        },
        expected_version: { type: 'number', description: 'Theme version you last read (get_site.theme.version). Rejected if someone changed it since.' },
      },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return withPreview(ctx, ops.siteId, await opSetTheme(ops, args as never));
    },
  },
  {
    name: 'put_section',
    title: 'Create or replace a section design',
    description: 'Create or replace a section template (annotated HTML; trailing <style> and <script type="module"> are extracted). Returns the editable fields it exposes and any issues. Keep field ids stable across revisions so owner content survives.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        key: str('Section key, e.g. "hero", "services-grid" (lower-case, dashes).'),
        name: str('Owner-facing name, e.g. "Hero — split photo".'),
        html: str('Annotated HTML. May end with <style> and <script type="module"> blocks.'),
        css: str('Optional CSS (scoped to the section automatically).'),
        js: str('Optional ES module: export default (root, ks) => { ... }'),
        expected_version: { type: 'number', description: 'Section version you last read (get_site sections[].version; 0 = must not exist yet). Rejected if it changed since.' },
      },
      required: ['site_id', 'key', 'html'],
    },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return withPreview(ctx, ops.siteId, await opPutSection(ops, args as never));
    },
  },
  {
    name: 'delete_section',
    title: 'Delete a section design',
    description: 'Delete a section design. Fails if it is used on a page or in the layout unless force is true.',
    scope: 'sites:write',
    inputSchema: { type: 'object', properties: { ...siteIdProp, key: { type: 'string' }, force: { type: 'boolean' } }, required: ['site_id', 'key'] },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opDeleteSection(ops, String(args.key), !!args.force);
    },
  },
  {
    name: 'set_layout',
    title: 'Set header and footer',
    description: 'Choose the section designs used as the global header and footer (null removes). Optionally set their content (instances "header" / "footer"). The footer must contain an empty <p data-ks-attribution></p> slot for the required "Powered by Keystone" link (Keystone fills it); without one Keystone adds a plain line below the footer.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        header: { type: ['string', 'null'] },
        footer: { type: ['string', 'null'] },
        header_content: { type: 'object', description: 'path → value for the header instance' },
        footer_content: { type: 'object', description: 'path → value for the footer instance' },
      },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return withPreview(ctx, ops.siteId, await opSetLayout(ops, args as never));
    },
  },
  {
    name: 'put_page',
    title: 'Create or update a page',
    description: 'Create a page or update it. If `sections` is given it replaces the page\'s section list (instances keep content by id). Content per instance is path → value. Use slug "home" for the home page.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        slug: str('"home" or lower-case-dashes.'),
        title: { type: 'string' },
        nav_label: { type: 'string' },
        show_in_nav: { type: 'boolean' },
        nav_order: { type: 'number' },
        seo: { type: 'object', properties: { title: { type: 'string' }, description: { type: 'string' }, ogImage: { type: 'string' } } },
        template: {
          type: 'string',
          enum: ['post', 'none'],
          description: '"post" makes this page the article layout used for every blog post at /blog/<slug> (see get_guide topic "business"). "none" turns that off.',
        },
        access: {
          type: ['object', 'null'],
          description: 'Members-only page (Keystone membership, get_guide topic "membership"): { "members": true } for any active member, or add "packages": [package ids] to limit it. null makes the page public again. Enforced on the server; the page leaves the sitemap.',
          properties: { members: { type: 'boolean' }, packages: { type: 'array', items: { type: 'string' } } },
        },
        sections: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              section: str('Section design key.'),
              id: str('Stable instance id, e.g. "home-hero". Reuse it to keep content.'),
              hidden: { type: 'boolean' },
              audience: {
                type: 'string',
                enum: ['everyone', 'members', 'guests'],
                description: 'Who receives this section (server-side). Default: everyone on public pages, members on members-only pages. "guests" = visitors without access (e.g. a sign-in panel).',
              },
              content: { type: 'object', description: 'path → value, e.g. { "title": "…", "items": [ { "name": "…" } ] }' },
            },
            required: ['section'],
          },
        },
        force: { type: 'boolean', description: 'Overwrite fields the owner edited. Only when the human asked.' },
        expected_version: { type: 'number', description: 'Page layoutVersion you last read (get_site pages[].layoutVersion). Rejected if the owner or anyone changed the page since.' },
      },
      required: ['site_id', 'slug'],
    },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      const slug = String(args.slug);
      const input = {
        ...args,
        ...(args.template !== undefined ? { template: args.template === 'post' ? 'post' : null } : {}),
        ...(args.access !== undefined ? { access: args.access && typeof args.access === 'object' ? args.access : null } : {}),
      };
      return withPreview(ctx, ops.siteId, await opPutPage(ops, input as never, { force: !!args.force }), slug === 'home' ? '/' : `/${slug}`);
    },
  },
  {
    name: 'delete_page',
    title: 'Delete a page',
    description: 'Delete a page (not the home page).',
    scope: 'sites:write',
    inputSchema: { type: 'object', properties: { ...siteIdProp, slug: { type: 'string' } }, required: ['site_id', 'slug'] },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opDeletePage(ops, String(args.slug));
    },
  },
  {
    name: 'get_content',
    title: 'Get content',
    description: 'Current field values (and whether the owner edited them) for a page, an instance, or the whole site.',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: { ...siteIdProp, page: str('Page slug'), instance: str('Instance id') }, required: ['site_id'] },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opGetContent(ops, { page: args.page as string | undefined, instance: args.instance as string | undefined });
    },
  },
  {
    name: 'set_content',
    title: 'Set content',
    description: 'Change field values on section instances. Paths reach into lists ("items.2.name"). Owner-edited fields are skipped unless force is true (only when the human asked).',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        changes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              instance: { type: 'string' },
              path: { type: 'string' },
              value: {},
              expected_rev: { type: 'number', description: 'Field rev you last read (get_content; 0 = template default). That change is rejected ("conflict") if the field changed since.' },
            },
            required: ['instance', 'path', 'value'],
          },
        },
        force: { type: 'boolean' },
      },
      required: ['site_id', 'changes'],
    },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return withPreview(ctx, ops.siteId, await opSetContent(ops, args.changes as never, { force: !!args.force }));
    },
  },
  {
    name: 'edit_list',
    title: 'Add/remove/move list items',
    description: 'Structural list edits on an instance: add (with template defaults), duplicate, remove, move.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        instance: { type: 'string' },
        path: str('List path, e.g. "items" or "items.0.tags".'),
        op: { type: 'string', enum: ['add', 'duplicate', 'remove', 'move'] },
        index: { type: 'number' },
        to: { type: 'number' },
        expected_rev: { type: 'number', description: 'Field rev you last read; rejected if it changed since.' },
      },
      required: ['site_id', 'instance', 'path', 'op'],
    },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opListOp(ops, { instance: String(args.instance), path: String(args.path), op: args.op, index: args.index, to: args.to, expected_rev: args.expected_rev } as never);
    },
  },
  {
    name: 'search_stock_media',
    title: 'Search stock photos',
    description: 'Search Unsplash. Import the ones you use with import_media (pass unsplash_download_location).',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, per_page: { type: 'number' } }, required: ['query'] },
    run: async (args) => ({ results: await searchStockPhotos(String(args.query), Number(args.per_page) || 12) }),
  },
  {
    name: 'import_media',
    title: 'Import an image',
    description: 'Add an image to the site\'s media library: re-encoded, resized to ≤2400px, moderated. Use the returned URL in your HTML/content. Pass url (https) for an image already online, or data_base64 (the file\'s bytes, base64, ≤3 MB decoded) if your client gives you the file itself. Most chat apps do not pass attached images to tools: if you only see the owner\'s image in the conversation and have neither, use create_upload_link.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        url: str('https URL of the image. Give url or data_base64.'),
        data_base64: str('The image file itself, base64-encoded (a data: URL is also accepted). Max 3 MB decoded; larger files go through create_upload_link.'),
        name: str('File name, e.g. "storefront.jpg".'),
        unsplash_download_location: { type: 'string' },
      },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const { site } = await siteContext(args, ctx);
      const ownerUserId = site.user_id || ctx.auth.userId;
      if (typeof args.data_base64 === 'string' && args.data_base64) {
        return importImageBuffer(ctx.db, { siteId: site.id, ownerUserId, data: decodeBase64Image(args.data_base64), name: args.name as string | undefined });
      }
      if (!args.url) throw new OpError('Pass url (https) or data_base64');
      return importImageFromUrl(ctx.db, {
        siteId: site.id,
        ownerUserId,
        url: String(args.url),
        name: args.name as string | undefined,
        unsplashDownloadLocation: args.unsplash_download_location as string | undefined,
      });
    },
  },
  {
    name: 'create_upload_link',
    title: 'Get an image upload link',
    description: 'For images that are not online yet — a photo or logo the owner attached in this chat, or has on their phone/computer. Tool calls cannot carry attachments, so give the owner the returned upload_page_url to open and drop their images into; or, if you can run shell commands and have the file, POST it yourself (see curl_example). Uploads are re-encoded, resized and moderated like import_media and land in the site\'s media library; then call list_media (pass since = created_at) to get their URLs.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: { ...siteIdProp, hours: { type: 'number', description: `Link lifetime in hours (default ${UPLOAD_TTL_DEFAULT / 3600}, max ${UPLOAD_TTL_MAX / 3600}).` } },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const { site } = await siteContext(args, ctx, { requireV2: false });
      const ownerUserId = site.user_id || ctx.auth.userId;
      const hours = Number(args.hours);
      const ttl = Number.isFinite(hours) && hours > 0 ? hours * 3600 : UPLOAD_TTL_DEFAULT;
      const createdAt = new Date().toISOString();
      const { token, expiresAt } = await createUploadToken(site.id, ownerUserId, ttl);
      const url = uploadUrl(APP_URL, token);
      return {
        upload_page_url: url,
        api_upload_url: url,
        curl_example: `curl -sS -F "file=@photo.jpg" -F "file=@logo.png" "${url}"`,
        created_at: createdAt,
        expires_at: expiresAt.toISOString(),
        max_files_per_request: 10,
        max_request_bytes: 4_000_000,
        note: 'Share upload_page_url with the owner (it works on phones too) and ask them to tell you when they are done, then call list_media with since = created_at. A POST to api_upload_url returns the image URLs directly; keep each request under ~4 MB (send files one at a time, or shrink large photos first).',
      };
    },
  },
  {
    name: 'list_media',
    title: 'List the site\'s images',
    description: 'Images in the site\'s media library, newest first: ones the owner uploaded (in the editor or through create_upload_link) and ones imported with import_media. Use the returned URLs directly in content and HTML; no need to import them again.',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        since: str('Only images added after this ISO date-time (e.g. create_upload_link\'s created_at).'),
        limit: { type: 'number', description: 'Max results (default 30, max 100).' },
      },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const { site } = await siteContext(args, ctx, { requireV2: false });
      const images = await listSiteImages(ctx.db, site.id, { since: args.since ? String(args.since) : undefined, limit: Number(args.limit) || undefined });
      return { images, count: images.length };
    },
  },
  {
    name: 'set_favicon',
    title: 'Set the favicon',
    description: "Set the icon shown in the browser tab, bookmarks and search results. Pass exactly one source: url (an https PNG/JPG/WebP/GIF/SVG/ICO, e.g. the business's old /favicon.ico), svg (SVG markup you design — a simple mark or initial in the brand colours reads best at 16px), or image_base64 (the bytes of a local image file). The image is made square (padded with transparency, never cropped) and saved as a 512px PNG. use_logo: true removes the custom favicon so the site logo is used instead. Takes effect in the draft right away and on the live site at the next publish.",
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        url: str('https URL of an image or .ico to import.'),
        svg: str('SVG markup (self-contained: no external images, fonts or links). Use a square viewBox.'),
        image_base64: str('Base64 file bytes (a data: URI is fine), max 2MB.'),
        name: str('File name hint, e.g. "favicon".'),
        use_logo: { type: 'boolean', description: 'Remove the custom favicon and fall back to the site logo.' },
      },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const { ops, site } = await siteContext(args, ctx);
      if (args.use_logo === true) {
        await opUpdateBusiness(ops, { favicon: null });
        return { ok: true, favicon: null, note: 'The site logo is used as the favicon.' };
      }
      const icon = await importFavicon(ctx.db, {
        siteId: site.id,
        ownerUserId: site.user_id || ctx.auth.userId,
        url: args.url as string | undefined,
        svg: args.svg as string | undefined,
        base64: args.image_base64 as string | undefined,
        name: args.name as string | undefined,
      });
      await opUpdateBusiness(ops, { favicon: icon.url });
      return { ok: true, favicon: icon.url, width: icon.width, height: icon.height, format: icon.format };
    },
  },
  {
    name: 'preview',
    title: 'Get a preview link',
    description: `The site's preview link, short enough to send to a client: anyone who has it sees the current draft without an account (scripts run, forms are inert). It is the same link every time and works for ${PREVIEW_LINK_DAYS} days from the last time you asked for it. Every write returns it as preview_url. Open it at desktop and ~390px mobile width to review your work.`,
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: { ...siteIdProp, path: str('Page path, e.g. "/" or "/about"') }, required: ['site_id'] },
    run: async (args, ctx) => {
      const { site } = await siteContext(args, ctx);
      return { preview_url: await previewUrl(ctx.db, site, String(args.path || '/')) };
    },
  },
  {
    name: 'screenshot',
    title: 'Screenshot the draft',
    description: 'See your work: real-browser screenshots of a draft page at desktop / tablet / mobile size (scripts run, like a visitor sees it), plus problems found — horizontal scrolling, broken images, text stuck invisible by animations, small tap targets and JavaScript errors. Use after every meaningful change and fix what you see.',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        path: str('Page path, e.g. "/" or "/about", or a flow: "/cart", "/book" (published sites only).'),
        viewports: { type: 'array', items: { type: 'string', enum: ['desktop', 'tablet', 'mobile'] }, description: 'Default ["desktop","mobile"].' },
        full_page: { type: 'boolean', description: 'Whole page (default) or just the first screen.' },
      },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const { ops, site } = await siteContext(args, ctx);
      const path = String(args.path || '/');
      const isFlow = /^\/(cart|book|order-confirmation)$|^\/product\//.test(path.split('?')[0]);
      let url: string;
      if (isFlow) {
        // Keystone's hosted flows only exist on the live site.
        const host = site.custom_domain || (site.published_domain ? `${site.published_domain}.${PUBLISHED_ROOT}` : null);
        if (!site.is_published || !host) throw new OpError('Cart, booking and product pages can only be captured once the site is published.', 409);
        url = `https://${host}${path}`;
      } else {
        url = await draftUrl(APP_URL, ops.siteId, 'preview', 600, path);
      }
      const viewports = (Array.isArray(args.viewports) && args.viewports.length ? args.viewports : ['desktop', 'mobile']) as ViewportName[];
      const shots = await captureScreenshots(url, viewports, args.full_page !== false);
      const problems = shots.flatMap((s) => {
        const d = s.diagnostics;
        return [
          d.overflowX ? `${s.viewport}: page scrolls sideways by ${d.overflowX}px — caused by ${d.overflowElements.join(', ') || 'unknown elements'}` : '',
          d.brokenImages.length ? `${s.viewport}: broken images: ${d.brokenImages.join(', ')}` : '',
          d.invisibleText.length ? `${s.viewport}: text still invisible after scrolling (animation never revealed it?): ${d.invisibleText.join(', ')}` : '',
          d.smallTapTargets ? `${s.viewport}: ${d.smallTapTargets} links/buttons smaller than 32px` : '',
          d.consoleErrors.length ? `${s.viewport}: JavaScript errors: ${d.consoleErrors.join(' | ')}` : '',
        ].filter(Boolean);
      });
      return {
        path,
        problems,
        shots: shots.map((s) => ({ viewport: s.viewport, width: s.width, height: s.height, truncated: s.truncated, pageHeight: s.diagnostics.pageHeight })),
        __images: shots.map((s) => ({ label: `${s.viewport} (${s.width}px wide${s.truncated ? ', truncated' : ''})`, data: s.data, mimeType: s.mimeType })),
      };
    },
  },
  {
    name: 'get_business_data',
    title: 'Get products, services & blog posts',
    description: 'The site\'s live products, bookable services and blog posts (what data-ks-collection sections will show), with the fields you can bind, plus which page is the article layout. Owners manage these in Keystone Admin; use upsert_products / upsert_services / upsert_posts to add them for a new business or import them from an old site.',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: siteIdProp, required: ['site_id'] },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      const [products, services, settings, posts, bundle] = await Promise.all([
        ctx.db.from('products').select('id, name, price_cents, currency, category, status, is_active, is_featured, images, variants, options, vendor_id, fulfillment_provider').eq('site_id', ops.siteId).eq('is_archived', false).order('sort_order').limit(200),
        ctx.db.from('booking_services').select('id, name, price_cents, duration_minutes, status, is_active, is_featured').eq('site_id', ops.siteId).eq('is_archived', false).order('sort_order').limit(200),
        ctx.db.from('booking_settings').select('site_id').eq('site_id', ops.siteId).maybeSingle(),
        listPosts(ops),
        loadDraftBundle(ctx.db, ops.siteId),
      ]);
      const layout = bundle ? articleTemplate(bundle) : null;
      const index = bundle ? postIndexPage(bundle) : null;
      return {
        products: products.data || [],
        services: services.data || [],
        bookingConfigured: !!settings.data,
        posts,
        blog: {
          articleUrls: '/blog/<slug>',
          articleLayoutPage: layout?.slug || null,
          postsListPage: index?.slug || null,
          note: layout ? undefined : 'No article layout yet: /blog/<slug> uses Keystone\'s plain article page. Design one with put_page { template: "post" }.',
        },
        bindableFields: COLLECTION_FIELDS,
      };
    },
  },
  {
    name: 'upsert_services',
    title: 'Add or update bookable services',
    description: 'Create or update the services customers can book (name, description, duration, price). Pass id to update. New services are published. Payment methods, hours and staff are configured by the owner in Admin → Booking.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        services: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: str('Existing service id to update.'),
              name: { type: 'string' },
              description: { type: 'string' },
              duration_minutes: { type: 'number' },
              price_cents: { type: 'number', description: '0 = free / quote on site.' },
              featured: { type: 'boolean' },
              sort_order: { type: 'number' },
            },
            required: ['name'],
          },
        },
      },
      required: ['site_id', 'services'],
    },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      const list = Array.isArray(args.services) ? (args.services as Json[]).slice(0, 50) : [];
      if (!list.length) throw new OpError('services is required');
      // A settings row (with its default weekly hours) makes the site bookable.
      await ctx.db.from('booking_settings').upsert({ site_id: ops.siteId }, { onConflict: 'site_id', ignoreDuplicates: true });
      const results = [];
      for (const [i, svc] of list.entries()) {
        const row = {
          site_id: ops.siteId,
          name: toPlainText(String(svc.name || '')).slice(0, 120),
          description: toPlainText(String(svc.description || '')).slice(0, 2000) || null,
          duration_minutes: Math.max(5, Math.min(24 * 60, Math.round(Number(svc.duration_minutes) || 60))),
          price_cents: Math.max(0, Math.round(Number(svc.price_cents) || 0)),
          is_featured: !!svc.featured,
          sort_order: Number.isFinite(Number(svc.sort_order)) ? Number(svc.sort_order) : i,
          is_active: true,
          status: 'published',
        };
        if (!row.name) throw new OpError(`services[${i}].name is required`);
        if (svc.id) {
          const { data, error } = await ctx.db.from('booking_services').update(row).eq('id', String(svc.id)).eq('site_id', ops.siteId).select('id').maybeSingle();
          if (error || !data) throw new OpError(`Could not update service ${svc.id}: ${error?.message || 'not found'}`);
          results.push({ id: data.id, updated: true });
        } else {
          const { data, error } = await ctx.db.from('booking_services').insert(row).select('id').single();
          if (error) throw new OpError(`Could not create service "${row.name}": ${error.message}`, 500);
          results.push({ id: data.id, created: true });
        }
      }
      return { services: results };
    },
  },
  {
    name: 'upsert_products',
    title: 'Add or update products',
    description: 'Create or update store products: name, description, price, images, category, variants (same-price choices such as colour), options (required choices that can add to the price, such as a 2XL that costs $3 more) and fulfillment (who ships it). New products are published at /product/<id>. Pass id to update: only the fields you pass change. Import images with import_media first. Before creating products, ask the owner how they will fulfill orders (they ship themselves, a vendor ships, or Printful prints and ships); for Printful, the owner connects it first (get_store_readiness gives the link), then create each product from list_printful_products with fulfillment { provider: "printful", printful_product_id }: Keystone reads its variants, prices and mockups from Printful (leave price_cents, variants, options and images out). Shipping zones, taxes and payments are the owner\'s, in Admin → Ecommerce; finish with get_store_readiness.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        products: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: str('Existing product id to update (omit to create).'),
              name: str('Required for new products (Printful products default to their Printful name).'),
              description: { type: 'string' },
              price_cents: { type: 'number', description: 'Base price: the cheapest choice. Required for new non-Printful products.' },
              compare_at_cents: { type: 'number', description: 'Original price, to show a sale.' },
              currency: str('ISO code, default CAD.'),
              images: { type: 'array', items: { type: 'string' } },
              category: { type: 'string' },
              featured: { type: 'boolean' },
              inventory_count: { type: ['number', 'null'], description: 'Omit (or null) for untracked stock.' },
              weight_grams: { type: 'number', description: 'Needed when the owner uses carrier-calculated shipping.' },
              sort_order: { type: 'number' },
              slug: str('Optional URL-safe handle (default: from the name). Made unique per site; the product page is /product/<id>.'),
              variants: {
                type: 'array',
                description: 'Same-price choices the shopper picks, e.g. [{ "name": "Colour", "options": ["Black", "White"] }].',
                items: { type: 'object', properties: { name: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, required: ['name', 'options'] },
              },
              options: {
                type: 'array',
                description: 'Required choices that can change the price, e.g. [{ "name": "Size", "values": [{ "label": "M", "priceModifierCents": 0 }, { "label": "2XL", "priceModifierCents": 300 }], "defaultIndex": 0 }]. Modifiers are added to price_cents and cannot be negative.',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    values: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, priceModifierCents: { type: 'number' } }, required: ['label'] } },
                    defaultIndex: { type: 'number' },
                  },
                  required: ['name', 'values'],
                },
              },
              fulfillment: {
                type: 'object',
                description: 'Who fulfills it. "self": the owner ships (default). "vendor": one of the site\'s vendors (vendor_id). "printful": Printful prints and ships it automatically when an order is paid (printful_product_id from list_printful_products; needs the owner\'s Printful connection). Linking an existing product to Printful replaces its price, variants and options with Printful\'s.',
                properties: {
                  provider: { type: 'string', enum: ['self', 'vendor', 'printful'] },
                  vendor_id: { type: 'string' },
                  printful_product_id: { type: 'number' },
                },
                required: ['provider'],
              },
            },
          },
        },
      },
      required: ['site_id', 'products'],
    },
    run: async (args, ctx) => {
      const { site } = await siteContext(args, ctx);
      const list = Array.isArray(args.products) ? (args.products as Json[]).slice(0, 100) : [];
      if (!list.length) throw new OpError('products is required');
      return upsertProducts(ctx.db, site, ctx.auth.userId, list);
    },
  },
  {
    name: 'list_printful_products',
    title: 'List Printful products',
    description: 'The products in the site\'s connected Printful store (the owner designs them in Printful): Printful product id, name, choices (colours, sizes), retail price range and mockup image URLs, and which Keystone product each is already linked to. Use the ids with upsert_products fulfillment { provider: "printful", printful_product_id }. Needs the owner\'s Printful connection (Admin → Ecommerce → Fulfillment).',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        offset: { type: 'number' },
        limit: { type: 'number', description: 'Default 20 (max 20 with details, 100 without).' },
        details: { type: 'boolean', description: 'Default true: include choices, prices and mockups (one Printful request per product).' },
      },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const { site } = await siteContext(args, ctx, { requireV2: false });
      return listPrintfulProducts(ctx.db, site.id, { offset: Number(args.offset) || 0, limit: Number(args.limit) || 20, details: args.details !== false });
    },
  },
  {
    name: 'get_store_readiness',
    title: 'Check what the store still needs',
    description: 'A checklist of what the store needs before it can sell, each step with its status and a link into Keystone Admin: payments connected and on, shipping zones, sales tax, products published, fulfillment for every product (owner / vendor / Printful) with Printful connection and order problems, order emails, and whether the design shows the products. Use it after setting up products and tell the owner the remaining steps with their links. Payment onboarding is always the owner\'s: give them the link, never try to complete it.',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: siteIdProp, required: ['site_id'] },
    run: async (args, ctx) => {
      const { site } = await siteContext(args, ctx, { requireV2: false });
      return storeReadiness(ctx.db, site.id);
    },
  },
  {
    name: 'upsert_posts',
    title: 'Add or update blog posts',
    description: 'Create or update blog posts: the same posts the owner writes in Admin → Blog. Use it to seed a new blog or import articles from the business\'s old site (keep their original dates with published_at). Pass id to update; only update posts the owner asked you to change — they are the owner\'s writing. Posts appear at /blog/<slug> and in every data-ks-collection="posts" list without republishing. Import images with import_media first.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        posts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: str('Existing post id to update (omit to create).'),
              title: { type: 'string' },
              slug: str('URL slug (default: from the title). Changing it changes the post\'s URL.'),
              excerpt: str('One or two sentence summary for lists and search results.'),
              content: str('The article as HTML: p, h2–h4, ul/ol, blockquote, a, strong/em, img, figure, pre/code, table. Scripts and styles are removed.'),
              cover_image: str('Image URL (from import_media).'),
              author: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
              published_at: str('Publish date, YYYY-MM-DD or ISO. Use the original date for imported articles.'),
              publish: { type: 'boolean', description: 'Default true for new posts. false keeps it as a draft in Admin → Blog.' },
              featured: { type: 'boolean', description: 'One featured post per site (data-ks-filter="featured").' },
            },
          },
        },
      },
      required: ['site_id', 'posts'],
    },
    run: async (args, ctx) => {
      const { ops, site } = await siteContext(args, ctx);
      return opUpsertPosts(ops, site.user_id || ctx.auth.userId, (Array.isArray(args.posts) ? args.posts : []) as PostInput[]);
    },
  },
  {
    name: 'get_membership',
    title: 'Get membership setup',
    description: 'Keystone membership for the site: packages (ids for put_page access and /signup?package=<id> links), sign-up form, settings, whether Stripe is connected, member counts (never personal data), which pages and sections are members-only, and the hosted /signin, /signup, /member and /forgot-password pages. See get_guide topic "membership".',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: siteIdProp, required: ['site_id'] },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opGetMembership(ops);
    },
  },
  {
    name: 'configure_membership',
    title: 'Set up membership sign-up',
    description: 'Turn on Keystone membership and set the sign-up form (stages of fields; email and password are always included), email verification, the owner\'s notification email, privacy policy link and marketing opt-in text. Only change settings the owner asked for once they run it; members, emails and payments are theirs in Admin → Users.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        require_email_verification: { type: 'boolean', description: 'Members confirm their email before they get access (default true).' },
        notification_email: str('Where the owner is told about new members.'),
        privacy_policy_url: str('https:// or /path, linked from the sign-up form.'),
        marketing_opt_in_label: str('Checkbox text for email updates, e.g. "Send me CAPN news and events".'),
        signup_form: {
          type: 'array',
          description: 'Replaces the sign-up form. Stages are steps of the form.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              fields: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    key: str('"email", "password", "name", "country", "province" are built in; anything else is saved as a custom field.'),
                    label: { type: 'string' },
                    type: { type: 'string', enum: ['text', 'email', 'password', 'tel', 'number', 'date', 'url', 'textarea', 'select', 'multiselect', 'checkbox'] },
                    required: { type: 'boolean' },
                    options: { type: 'array', items: { type: 'string' }, description: 'For select / multiselect.' },
                  },
                },
              },
            },
          },
        },
      },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opConfigureMembership(ops, args as MembershipSettingsInput);
    },
  },
  {
    name: 'upsert_membership_packages',
    title: 'Add or update membership packages',
    description: 'Create or update the membership packages people join (e.g. Regular, Student, Associate): name, description, price, billing (month / year / one_time / free), trial days, feature bullets. Paid packages are created on the owner\'s connected Stripe account (free ones need no Stripe). A package\'s price can\'t change later: create a new one and set active: false on the old. Pass id to update.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        packages: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: str('Existing package id to update.'),
              name: { type: 'string' },
              description: { type: 'string' },
              price_cents: { type: 'number', description: '0 = free.' },
              currency: str('ISO code, default CAD.'),
              billing_interval: { type: 'string', enum: ['month', 'year', 'one_time', 'free'] },
              trial_days: { type: 'number' },
              features: { type: 'array', items: { type: 'string' } },
              active: { type: 'boolean', description: 'false hides it from sign-up (existing members keep it).' },
              sort_order: { type: 'number' },
            },
          },
        },
      },
      required: ['site_id', 'packages'],
    },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opUpsertMembershipPackages(ops, (Array.isArray(args.packages) ? args.packages : []) as PackageInput[]);
    },
  },
  {
    name: 'get_chatbot',
    title: 'See the AI chatbot',
    description: 'The site\'s AI chatbot: which pages have it (draft and live), its settings and custom knowledge, everything it knows (each page, services, products, …, and what didn\'t fit), questions from visitors it could not answer, and answers used this month. See get_guide topic "chatbot".',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: siteIdProp, required: ['site_id'] },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opGetChatbot(ops);
    },
  },
  {
    name: 'add_chatbot',
    title: 'Add the AI chatbot',
    description: 'Put Keystone\'s ready-made AI chatbot on the draft. It answers visitors from the whole site and needs no setup. Default: a floating bubble on every page (added to the footer). Give pages for chosen pages only; style "inline" is a chat panel within the page. Want your own design? Write the markup yourself with put_section instead (get_guide topic "chatbot").',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        style: { type: 'string', enum: ['bubble', 'inline'], description: 'Default bubble.' },
        pages: { type: 'array', items: { type: 'string' }, description: 'Page slugs. Omit for every page (bubble only).' },
        position: { type: 'string', enum: ['right', 'left'], description: 'Bubble corner. Default right.' },
      },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return withPreview(ctx, ops.siteId, await opAddChatbot(ops, args as { style?: string; pages?: string[]; position?: string }));
    },
  },
  {
    name: 'configure_chatbot',
    title: 'Set up the AI chatbot',
    description: 'Give the chatbot custom context and a personality. It already reads every public page, the business details, services, products, memberships and blog posts, so add knowledge only for what the site does not say (policies, service area, how quotes work, answers to unanswered_questions). Changes apply to the live chatbot right away, without publishing. Only write facts the owner or their material gave you. Values the owner set are skipped unless force: true (only if the human asked).',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        enabled: { type: 'boolean', description: 'false takes the chatbot off the live site.' },
        name: str(`The assistant's name (max ${CHAT_LIMITS.name}). Default "<Site> assistant".`),
        welcome: str(`First message visitors see (max ${CHAT_LIMITS.welcome}).`),
        suggestions: { type: 'array', items: { type: 'string' }, description: `Up to ${CHAT_LIMITS.suggestions} starter questions shown as buttons. Replaces the list.` },
        instructions: str(`How it should behave: tone, what to promote, when to send people to the phone or booking page, what to avoid (max ${CHAT_LIMITS.instructions}). Never shown to visitors. Put facts in knowledge.`),
        knowledge: {
          type: 'array',
          description: `Facts to add, one topic per entry (${CHAT_LIMITS.knowledgeEntries} entries, ${CHAT_LIMITS.knowledgeTotal / 1000}K characters in all). An entry with an existing id or title is updated.`,
          items: { type: 'object', properties: { id: str('Existing entry to change.'), title: str('Topic, e.g. "Refund policy".'), content: str(`Plain text (max ${CHAT_LIMITS.knowledgeContent}).`) } },
        },
        remove_knowledge: { type: 'array', items: { type: 'string' }, description: 'Ids of entries to delete.' },
        force: { type: 'boolean', description: 'Also change what the owner set themselves. Only when the human asked for it.' },
      },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opConfigureChatbot(ops, args as ChatbotInput, { force: !!args.force });
    },
  },
  {
    name: 'ask_chatbot',
    title: 'Try the AI chatbot',
    description: 'Ask the chatbot a question as a visitor would and get its real answer, to check what it knows and how it sounds. answered: false means the site does not cover the question: add it with configure_chatbot. Limit 100 test questions a day per site.',
    scope: 'sites:write',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteIdProp,
        question: { type: 'string' },
        conversation_id: str('From an earlier answer, to ask a follow-up.'),
        source: { type: 'string', enum: ['draft', 'live'], description: 'Answer from the draft or the live site. Default: live if published.' },
      },
      required: ['site_id', 'question'],
    },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opAskChatbot(ops, args as { question: string; conversation_id?: string; source?: string });
    },
  },
  {
    name: 'validate',
    title: 'Validate the site',
    description: 'Check the whole draft: editability (unbound text/images), markup safety, broken links, headings, alt text, budgets, missing SEO. Errors block publishing.',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: siteIdProp, required: ['site_id'] },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opValidate(ops);
    },
  },
  {
    name: 'publish',
    title: 'Publish',
    description: 'Make the current draft live (requires the sites:publish scope and an owner subscription). Blocked while validate reports errors.',
    scope: 'sites:publish',
    inputSchema: { type: 'object', properties: { ...siteIdProp, subdomain: str('Optional <subdomain>.kswd.ca for the first publish.') }, required: ['site_id'] },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      await checkPublishEligibility(ctx.db, ops.siteId);
      const subdomain = await resolveSubdomain(ctx.db, ops.siteId, args.subdomain as string | undefined);
      return publishV2Site(ctx.db, { siteId: ops.siteId, subdomain, actor: ops.actor });
    },
  },
  {
    name: 'request_approval',
    title: 'Ask the owner to approve',
    description: 'Email the site owner the preview link and a link to the editor so they can review and publish.',
    scope: 'sites:write',
    inputSchema: { type: 'object', properties: { ...siteIdProp, message: str('Short note to the owner.') }, required: ['site_id'] },
    run: async (args, ctx) => {
      const { site, ops } = await siteContext(args, ctx);
      const { data: owner } = await ctx.db.from('users').select('email').eq('id', site.user_id).maybeSingle();
      if (!owner?.email) throw new OpError('The site owner has no email address', 400);
      const preview = await previewUrl(ctx.db, site);
      const editor = `${APP_URL}/design?siteId=${ops.siteId}`;
      const note = args.message ? `<p>${escapeHtml(String(args.message)).slice(0, 2000)}</p>` : '';
      const sent = await sendComposedEmail({
        from: 'Keystone Web <hello@keystoneweb.ca>',
        replyTo: 'hello@keystoneweb.ca',
        to: [owner.email],
        subject: 'Your new website is ready to review',
        html: `<p>Hi,</p><p>Your new website is ready for you to look over.</p>${note}<p><a href="${preview}">Preview your site</a></p><p>When you're happy, open the <a href="${editor}">editor</a> to change any words or photos, then press Publish.</p><p>— Keystone</p>`,
        plainText: `Your new website is ready to review.\n\nPreview: ${preview}\nEditor: ${editor}`,
      });
      if (!sent.success) throw new OpError('The email could not be sent', 502);
      return { sent_to: owner.email, preview_url: preview };
    },
  },
  {
    name: 'list_versions',
    title: 'List versions',
    description: 'Restore points and published releases, newest first.',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: siteIdProp, required: ['site_id'] },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opListVersions(ops);
    },
  },
  {
    name: 'restore_version',
    title: 'Restore a version',
    description: 'Make an earlier version the current draft (the current draft is saved as a restore point first). Does not publish.',
    scope: 'sites:write',
    inputSchema: { type: 'object', properties: { ...siteIdProp, version_id: { type: 'string' } }, required: ['site_id', 'version_id'] },
    run: async (args, ctx) => {
      const { ops } = await siteContext(args, ctx);
      return opRestoreVersion(ops, String(args.version_id));
    },
  },
  {
    name: 'export_legacy_site',
    title: 'Export a classic site\'s content',
    description: 'Read a classic (block engine) site\'s pages, text, images, links and business data, to rebuild it as a new agent-built site. The classic site is not changed.',
    scope: 'sites:read',
    readOnly: true,
    inputSchema: { type: 'object', properties: siteIdProp, required: ['site_id'] },
    run: async (args, ctx) => {
      const { site } = await siteContext(args, ctx, { requireV2: false });
      return exportLegacySite(ctx.db, site.id);
    },
  },
];

const ALL_TOOLS: ToolDef[] = [...TOOLS, ...MAIL_TOOLS, ...STATIC_TOOLS];

export async function toolList({ db, auth }: ToolContext) {
  const staticHosting = await staticHostingEnabled(db, auth.userId);
  return ALL_TOOLS.filter((t) => (!t.staffOnly || auth.isStaff) && (!t.feature || staticHosting)).map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { readOnlyHint: !!t.readOnly, destructiveHint: !!t.destructive || ['delete_page', 'delete_section', 'restore_version', 'publish'].includes(t.name) },
  }));
}

export async function callTool(name: string, args: Json, ctx: ToolContext): Promise<{ result?: unknown; error?: string; details?: unknown }> {
  const tool = ALL_TOOLS.find((t) => t.name === name);
  if (!tool || (tool.staffOnly && !ctx.auth.isStaff)) return { error: `Unknown tool "${name}"` };
  if (!ctx.auth.scopes.includes(tool.scope)) {
    return {
      error: tool.scope === 'ops:mail'
        ? 'This connection may not use Keystone email yet. Ask your user to disconnect Keystone in their AI app, connect it again, and tick "Also allow Keystone email".'
        : `This token lacks the ${tool.scope} scope`,
    };
  }
  try {
    if (tool.feature && !(await staticHostingEnabled(ctx.db, ctx.auth.userId))) {
      return { error: 'Static hosting is not turned on for this account. Keystone turns it on per account.' };
    }
    return { result: await tool.run(args || {}, ctx) };
  } catch (e) {
    if (e instanceof OpError) return { error: e.message, details: e.details };
    console.error(`[mcp] ${name} failed`, e);
    return { error: e instanceof Error ? e.message : 'Tool failed' };
  }
}
