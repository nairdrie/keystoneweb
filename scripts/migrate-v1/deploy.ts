/**
 * Step 3: the only script here that writes to a database, one stage at a time.
 *
 *   npx tsx scripts/migrate-v1/deploy.ts copy     <sourceId> <ownerId>   exact v1 copy, published at <domain>-migrated
 *   npx tsx scripts/migrate-v1/deploy.ts build    <siteId>               v2 draft + release, while v1 stays live
 *   npx tsx scripts/migrate-v1/deploy.ts live     <siteId>               switch the engine (one update)
 *   npx tsx scripts/migrate-v1/deploy.ts rollback <siteId>               switch back to v1
 *
 * Without --yes it only says what it would do. build/live/rollback refuse any site that isn't
 * a "-migrated" copy: migrating a real site needs that guard changed on purpose.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createAdminClient } from '../../lib/db/supabase-admin';
import { checkPublishEligibility } from '../../lib/v2/publish';
import { opDeleteSection, opPublishRelease, opPutPage, opPutSection, opSetLayout, opSetTheme, opValidate, type OpsContext } from '../../lib/v2/ops';
import { ensureTheme } from '../../lib/v2/store';
import { checkPlan, type Plan } from './convert';
import { readSite, ROOT } from './export';

const SUFFIX = '-migrated';
const db = createAdminClient();
const [stage, id, owner] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const YES = process.argv.includes('--yes');
const say = (s: string) => console.log(`${YES ? '' : '[dry run] '}${s}`);
const must = <T extends { error: { message: string } | null }>(r: T): T => { if (r.error) throw new Error(r.error.message); return r; };
const backupFile = (siteId: string) => `${ROOT}/v1-export/backup/${siteId}.json`;

async function guarded(siteId: string) {
  const v1 = await readSite(db, siteId);
  const domain = String(v1.site.published_domain || '');
  if (!domain.endsWith(SUFFIX) || v1.site.custom_domain || v1.site.deleted_at) throw new Error(`Refusing: "${domain || siteId}" is not a ${SUFFIX} copy`);
  return { ...v1, domain };
}

async function copy() {
  const { site, pages, counts } = await readSite(db, id);
  const withData = Object.entries(counts).filter(([, n]) => n);
  if (site.engine !== 'blocks_v1' || !site.is_published) throw new Error('Source must be a published v1 site');
  if (withData.length) throw new Error(`Source has rows this copy doesn't carry over yet: ${withData.map(([t, n]) => `${t} ${n}`).join(', ')}`);
  const domain = `${site.published_domain}${SUFFIX}`;
  const { data: taken } = must(await db.from('sites').select('id').eq('published_domain', domain));
  if (taken?.length) throw new Error(`${domain} already exists (${taken[0].id})`);

  const newId = randomUUID();
  const ids = new Map(pages.map((p) => [String(p.id), randomUUID() as string]));
  // Menus, buttons and forms refer to pages by id, at any depth.
  const remap = <T,>(value: T): T => JSON.parse([...ids].reduce((s, [from, to]) => s.replaceAll(from, to), JSON.stringify(value ?? null)));
  const live = remap(site.published_data);
  say(`copy "${site.site_slug}" → "${site.site_slug} (migrated)", ${pages.length} pages, v1, published at ${domain}. Not copied: custom domain, inbox, submissions, booking settings.`);
  if (!YES) return;

  must(await db.from('sites').insert({
    id: newId, user_id: owner, site_slug: `${site.site_slug} (migrated)`, engine: 'blocks_v1',
    selected_template_id: site.selected_template_id, business_type: site.business_type, category: site.category,
    design_data: live, published_data: live, business_profile: site.business_profile,
    translations: site.translations, translations_config: site.translations_config, shop_enabled: site.shop_enabled,
  }));
  try {
    must(await db.from('pages').insert(pages.map((p) => {
      // The one change: a public duplicate of a real business mustn't compete with it in search.
      const data = { ...remap(p.published_data as Record<string, unknown>), robotsNoindex: true };
      return { id: ids.get(String(p.id)), site_id: newId, slug: p.slug, title: p.title, display_name: p.display_name, is_visible_in_nav: p.is_visible_in_nav, nav_order: p.nav_order, translations: p.translations, design_data: data, published_data: data };
    })));
    await checkPublishEligibility(db, newId);
    must(await db.from('sites').update({ is_published: true, published_domain: domain, published_at: new Date().toISOString() }).eq('id', newId));
  } catch (e) {
    throw new Error(`Copy ${newId} was created but is not published: ${(e as Error).message}`);
  }
  console.log(`copied: ${newId} at ${domain}`);
}

async function build() {
  const { site, pages, domain } = await guarded(id);
  if (site.engine !== 'blocks_v1') throw new Error('Already on v2. Roll back before building again.');
  const plan = JSON.parse(fs.readFileSync(`${ROOT}/v1-export/plan/${id}.json`, 'utf8')) as Plan;
  const check = checkPlan(plan);
  if (check.errors.length) throw new Error(`Plan has errors:\n${check.errors.join('\n')}`);
  const missing = pages.filter((p) => !plan.pages.some((q) => q.slug === p.slug));
  if (missing.length || plan.pages.length !== pages.length) throw new Error('Plan and site have different pages. Export, capture and convert again.');
  say(`build v2 for ${domain}: ${plan.sections.length} sections, ${plan.pages.length} pages, ${check.fields} fields. v1 stays live.`);
  if (!YES) return;

  if (!fs.existsSync(backupFile(id))) {
    fs.mkdirSync(`${ROOT}/v1-export/backup`, { recursive: true });
    fs.writeFileSync(backupFile(id), JSON.stringify({ design_data: site.design_data, pages: pages.map(({ id: pid, title, display_name, is_visible_in_nav, nav_order, design_data }) => ({ id: pid, title, display_name, is_visible_in_nav, nav_order, design_data })) }));
  }
  const ctx: OpsContext = { db, siteId: id, actor: { type: 'staff', label: 'v1 migration' } };
  await ensureTheme(db, id);
  // v2 takes the name, logo and favicon from the draft; make that what v1 has live.
  const pub = site.published_data as Record<string, unknown>;
  must(await db.from('sites').update({ design_data: { ...(site.design_data as object), ...pub, siteTitle: plan.siteTitle, faviconLogo: pub.faviconLogo || pub.siteLogo || null } }).eq('id', id)); // v1 falls back to the logo
  await opSetTheme(ctx, plan.theme);
  const wanted = [plan.header, plan.footer, ...plan.sections];
  for (const s of wanted) await opPutSection(ctx, s);
  await opSetLayout(ctx, { header: plan.header.key, footer: plan.footer.key });
  for (const p of plan.pages) {
    await opPutPage(ctx, { slug: p.slug, title: p.title, nav_label: p.navLabel, show_in_nav: p.inNav, nav_order: p.navOrder, seo: p.seo, sections: p.sections });
  }
  const { data: stored } = must(await db.from('v2_sections').select('key').eq('site_id', id));
  for (const { key } of stored || []) if (!wanted.some((s) => s.key === key)) await opDeleteSection(ctx, key, true);
  const report = await opValidate(ctx);
  for (const i of [...report.errors, ...report.warnings]) console.log(`  ${i.level}: ${[i.page, i.section].filter(Boolean).join('/')} ${i.message.slice(0, 160)}`);
  const { releaseId } = await opPublishRelease(ctx, { label: 'Migrated from v1' });
  console.log(`release ${releaseId} is ready; v1 is still live`);
}

async function live() {
  const { site, domain } = await guarded(id);
  if (site.engine !== 'blocks_v1' || !site.v2_release_id) throw new Error('Needs a v1 site with a built release');
  say(`switch ${domain} to v2 (release ${site.v2_release_id})`);
  if (!YES) return;
  const { data } = must(await db.from('sites').update({ engine: 'sections_v2', v2_release_id: site.v2_release_id }).eq('id', id).eq('engine', 'blocks_v1').select('engine, v2_release_id, is_published, published_domain'));
  if (data?.length !== 1) throw new Error('Nothing was switched');
  console.log(`live: ${data[0].published_domain} on ${data[0].engine}`);
}

async function rollback() {
  const { site, domain } = await guarded(id);
  const backup = JSON.parse(fs.readFileSync(backupFile(id), 'utf8'));
  say(`switch ${domain} (${site.engine}) back to v1 and restore its page names, menu and draft`);
  if (!YES) return;
  must(await db.from('sites').update({ engine: 'blocks_v1', design_data: backup.design_data }).eq('id', id));
  for (const { id: pid, ...row } of backup.pages) must(await db.from('pages').update(row).eq('id', pid).eq('site_id', id));
  console.log('rolled back to v1');
}

const stages: Record<string, () => Promise<void>> = { copy, build, live, rollback };
if (!stages[stage] || !id || (stage === 'copy' && !owner)) { console.error('usage: deploy.ts copy <sourceId> <ownerId> | build|live|rollback <siteId> [--yes]'); process.exit(1); }
console.log(`database: ${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname}`);
stages[stage]().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
