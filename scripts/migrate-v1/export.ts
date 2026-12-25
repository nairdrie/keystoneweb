/**
 * Read one v1 site (never writes). Columns are listed by hand so payment fields on `sites` are never read.
 *
 *   npx tsx scripts/migrate-v1/export.ts <siteId>   → v1-export/sites/<siteId>.json (gitignored)
 */
import fs from 'node:fs';
import path from 'node:path';
import { createAdminClient } from '../../lib/db/supabase-admin';

export const SITE_COLUMNS = 'id, user_id, site_slug, selected_template_id, business_type, category, design_data, published_data, business_profile, translations, translations_config, engine, is_published, published_domain, custom_domain, shop_enabled, marketing_enabled, v2_release_id, deleted_at';
export const ROOT = path.resolve(__dirname, '../..');

/** Anything here means the site has data the page converter doesn't cover. */
const DATA_TABLES = ['products', 'menu_items', 'blog_posts', 'events', 'booking_services', 'membership_packages', 'members', 'site_redirects'];

export async function readSite(db: ReturnType<typeof createAdminClient>, id: string) {
  const { data: site, error } = await db.from('sites').select(SITE_COLUMNS).eq('id', id).single();
  if (error) throw new Error(`site ${id}: ${error.message}`);
  const { data: pages, error: pageErr } = await db.from('pages').select('*').eq('site_id', id).order('nav_order');
  if (pageErr) throw new Error(`pages: ${pageErr.message}`);
  const counts: Record<string, number> = {};
  await Promise.all(DATA_TABLES.map(async (t) => {
    const { count, error: e } = await db.from(t).select('*', { count: 'exact', head: true }).eq('site_id', id);
    if (e) throw new Error(`${t}: ${e.message || 'count failed'}`);
    counts[t] = count || 0;
  }));
  return { site: site as Record<string, unknown>, pages: pages as Array<Record<string, unknown>>, counts };
}

if (require.main === module) {
  (async () => {
    const id = process.argv[2];
    const out = await readSite(createAdminClient(), id);
    fs.mkdirSync(`${ROOT}/v1-export/sites`, { recursive: true });
    fs.writeFileSync(`${ROOT}/v1-export/sites/${id}.json`, JSON.stringify(out, null, 1));
    console.log(`exported ${out.site.site_slug} (${out.site.engine}, ${out.site.published_domain}): ${out.pages.length} pages; rows: ${Object.entries(out.counts).map(([t, n]) => `${t} ${n}`).join(', ')}`);
  })().catch((e) => { console.error(e.message); process.exit(1); });
}
