/** MCP tools for static sites. Listed only for accounts with static hosting turned on (see mcp-tools.ts). */
import type { ToolContext, ToolDef } from '@/lib/v2/mcp-tools';
import { OpError } from '@/lib/v2/ops';
import { PUBLISHED_ROOT } from '@/lib/env/domain';
import { publicUrl, STATIC_LIMITS } from './config';
import {
  createStaticSite, createUpload, deleteVersion, describeSite, describeVersion, listFiles, listStaticSites, listVersions,
  loadStaticSite, loadVersion, previewVersion, publishVersion, updateStaticSite, type StaticSite, type StaticVersion,
} from './store';
import { STATIC_UPLOAD_HOURS } from './upload-token';

type Args = Record<string, unknown>;
const str = (description: string) => ({ type: 'string', description });
const siteId = { site_id: str('The static site id (from create_static_site or get_static_site).') };
const versionId = (fallback: string) => ({ version_id: str(`Version id (from get_static_site). Default: ${fallback}.`) });

const site = (args: Args, ctx: ToolContext) => loadStaticSite(ctx.db, ctx.auth.userId, String(args.site_id || ''));

/** The version asked for, else the newest one that has its files. */
async function pickVersion(args: Args, ctx: ToolContext, s: StaticSite): Promise<StaticVersion> {
  const version = args.version_id
    ? await loadVersion(ctx.db, s.id, String(args.version_id))
    : (await listVersions(ctx.db, s.id)).find((v) => v.status === 'ready');
  if (!version) throw new OpError('Nothing has been uploaded yet. Use create_static_upload.', 409);
  if (version.status !== 'ready') throw new OpError(`Version ${version.number} has no files to use (status: ${version.status}). See get_static_site.`, 409);
  return version;
}

export const STATIC_TOOLS: ToolDef[] = [
  {
    name: 'create_static_site',
    title: 'Create a static site',
    description: `Host a folder of ready-made files (index.html plus anything) exactly as uploaded, at its own <address>.${PUBLISHED_ROOT}. For small web apps that are already built, not for business websites (use create_site). Read get_guide topic "static" first.`,
    scope: 'sites:write',
    feature: 'static',
    inputSchema: {
      type: 'object',
      properties: {
        name: str('A name for you and the owner; visitors never see it.'),
        address: str(`The address: "my-app" for my-app.${PUBLISHED_ROOT}. It can't be changed later.`),
        unlisted: { type: 'boolean', description: 'Tell search engines not to index it (default false). It is not a password: anyone with the address can open it.' },
      },
      required: ['name', 'address'],
    },
    run: async (args, ctx) => {
      const created = await createStaticSite(ctx.db, ctx.auth.userId, { name: String(args.name || ''), address: String(args.address || ''), unlisted: args.unlisted === true });
      return { ...describeSite(created), next: 'Use create_static_upload to get a link for the zip.' };
    },
  },
  {
    name: 'get_static_site',
    title: 'Get a static site',
    description: 'A static site\'s address, traffic and versions with their upload status (uploading, processing, failed with the reason, draft, live, earlier version). Without site_id: all your static sites.',
    scope: 'sites:read',
    feature: 'static',
    readOnly: true,
    inputSchema: { type: 'object', properties: siteId },
    run: async (args, ctx) => {
      if (!args.site_id) return { static_sites: (await listStaticSites(ctx.db, ctx.auth.userId)).map(describeSite) };
      const s = await site(args, ctx);
      return { ...describeSite(s), versions: (await listVersions(ctx.db, s.id)).map((v) => describeVersion(s, v)) };
    },
  },
  {
    name: 'create_static_upload',
    title: 'Get an upload link for a static site',
    description: 'Starts a new draft version and returns a link for its zip: the owner opens it and drops the zip there, or you run upload_command. Then check get_static_site. Visitors see nothing new until publish_static_version.',
    scope: 'sites:write',
    feature: 'static',
    inputSchema: {
      type: 'object',
      properties: {
        ...siteId,
        label: str('A short note about this version, e.g. "Added the 2024 album".'),
        hours: { type: 'number', description: `Link lifetime in hours (default ${STATIC_UPLOAD_HOURS.default}, max ${STATIC_UPLOAD_HOURS.max}).` },
      },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const s = await site(args, ctx);
      const upload = await createUpload(ctx.db, s, ctx.auth.userId, {
        label: args.label ? String(args.label) : undefined,
        hours: Number(args.hours),
        by: ctx.auth.tokenName,
      });
      return {
        version_id: upload.version.id,
        number: upload.version.number,
        upload_url: upload.url,
        upload_command: `curl -fsSL "${upload.url}?script=1" | bash -s -- site.zip`,
        expires_at: upload.expiresAt.toISOString(),
        limits: { files: STATIC_LIMITS.files, mb_per_file: STATIC_LIMITS.fileBytes / 1024 / 1024, mb_total: STATIC_LIMITS.siteBytes / 1024 / 1024 },
        note: 'Zip the folder that contains index.html. Give upload_url to the owner to open in a browser, or run upload_command where the zip is (macOS, Linux, Git Bash). If the zip is refused, fix it and use the same link again. The link stops working once its files have arrived.',
      };
    },
  },
  {
    name: 'list_static_files',
    title: 'List a static site\'s files',
    description: 'Path, size, SHA-256 and content type of every file in a version.',
    scope: 'sites:read',
    feature: 'static',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        ...siteId, ...versionId('the newest upload'),
        prefix: str('Only paths that start with this, e.g. "photos/".'),
        offset: { type: 'number' }, limit: { type: 'number', description: 'Default 500, max 2000.' },
      },
      required: ['site_id'],
    },
    run: async (args, ctx) => {
      const s = await site(args, ctx);
      const version = await pickVersion(args, ctx, s);
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
      const limit = Math.min(2000, Math.max(1, Math.floor(Number(args.limit) || 500)));
      const { total, files } = await listFiles(ctx.db, version.id, { prefix: args.prefix ? String(args.prefix) : undefined, offset, limit });
      return { version_id: version.id, number: version.number, total, ...(offset + files.length < total ? { next_offset: offset + files.length } : {}), files };
    },
  },
  {
    name: 'preview_static_version',
    title: 'Preview a static version',
    description: 'A private link that shows a version exactly as it will be when published, at a hard-to-guess address of its own. Works for 7 days or until the version is published.',
    scope: 'sites:write',
    feature: 'static',
    inputSchema: { type: 'object', properties: { ...siteId, ...versionId('the newest upload') }, required: ['site_id'] },
    run: async (args, ctx) => {
      const s = await site(args, ctx);
      const version = await pickVersion(args, ctx, s);
      if (s.is_published && s.live_version_id === version.id) return { live_url: publicUrl(s.address), note: 'This version is live already.' };
      const { url, expiresAt } = await previewVersion(ctx.db, version);
      return { preview_url: url, version_id: version.id, number: version.number, expires_at: expiresAt };
    },
  },
  {
    name: 'publish_static_version',
    title: 'Publish or roll back a static site',
    description: 'Make a version live, all files at once. To roll back, pass the version_id of an earlier version.',
    scope: 'sites:publish',
    feature: 'static',
    inputSchema: { type: 'object', properties: { ...siteId, ...versionId('the newest upload') }, required: ['site_id'] },
    run: async (args, ctx) => {
      const s = await site(args, ctx);
      const version = await pickVersion(args, ctx, s);
      await publishVersion(ctx.db, s, version);
      return { live_url: publicUrl(s.address), version_id: version.id, number: version.number, files: version.file_count, unlisted: s.unlisted };
    },
  },
  {
    name: 'unpublish_static_site',
    title: 'Take a static site offline',
    description: 'Its address stops working at once. Versions are kept; publish_static_version brings it back.',
    scope: 'sites:publish',
    feature: 'static',
    destructive: true,
    inputSchema: { type: 'object', properties: siteId, required: ['site_id'] },
    run: async (args, ctx) => {
      const s = await site(args, ctx);
      await updateStaticSite(ctx.db, s.id, { is_published: false });
      return { ok: true, published: false, url: publicUrl(s.address) };
    },
  },
  {
    name: 'delete_static_versions',
    title: 'Delete static versions for good',
    description: 'Permanently delete versions and their files. This cannot be undone. The live version can\'t be deleted (unpublish or publish another first).',
    scope: 'sites:publish',
    feature: 'static',
    destructive: true,
    inputSchema: { type: 'object', properties: { ...siteId, version_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 } }, required: ['site_id', 'version_ids'] },
    run: async (args, ctx) => {
      const s = await site(args, ctx);
      const ids = Array.isArray(args.version_ids) ? [...new Set(args.version_ids.map(String))].slice(0, 20) : [];
      if (!ids.length) throw new OpError('version_ids is required');
      const deleted: number[] = [];
      const failed: Array<{ version_id: string; error: string }> = [];
      for (const id of ids) {
        try {
          const version = await loadVersion(ctx.db, s.id, id);
          await deleteVersion(ctx.db, s, version);
          deleted.push(version.number);
        } catch (e) {
          if (!(e instanceof OpError)) throw e;
          failed.push({ version_id: id, error: e.message });
        }
      }
      if (!deleted.length) throw new OpError(failed[0].error, 409, failed);
      return { deleted_versions: deleted, ...(failed.length ? { failed } : {}) };
    },
  },
  {
    name: 'configure_static_site',
    title: 'Change a static site\'s settings',
    description: 'Set unlisted (search engines are told not to index it) or rename it. Takes effect at once.',
    scope: 'sites:write',
    feature: 'static',
    inputSchema: { type: 'object', properties: { ...siteId, unlisted: { type: 'boolean' }, name: str('New name.') }, required: ['site_id'] },
    run: async (args, ctx) => {
      const s = await site(args, ctx);
      const name = typeof args.name === 'string' ? args.name.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      const patch = { ...(typeof args.unlisted === 'boolean' ? { unlisted: args.unlisted } : {}), ...(name ? { name } : {}) };
      if (!Object.keys(patch).length) throw new OpError('Pass unlisted or name');
      await updateStaticSite(ctx.db, s.id, patch);
      return describeSite({ ...s, ...patch });
    },
  },
];
