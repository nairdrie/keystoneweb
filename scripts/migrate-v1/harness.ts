/**
 * Local v1/v2 render harness for the engine migration: fake Supabase + `next dev`, seeded
 * from v1-export/sites/<id>.json (published data). Never talks to the real database: every
 * Supabase variable is overridden for the child process.
 *
 *   npx tsx scripts/migrate-v1/harness.ts <siteId> [port]      # serves http://<domain>.kswd.ca (map the host to 127.0.0.1:port)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { startFakeResend } from '../fixtures/fake-resend';
import { startFakeSupabase } from '../fixtures/fake-supabase-server';

const SITE = process.argv[2];
const PORT = Number(process.argv[3]) || 3300;
const SUPA = PORT + 1000;
const ROOT = path.resolve(__dirname, '../..');

async function main() {
  const { site, pages } = JSON.parse(fs.readFileSync(`${ROOT}/v1-export/sites/${SITE}.json`, 'utf8'));
  const mail = await startFakeResend(PORT + 2000);
  let logged = 0;
  setInterval(() => { for (; logged < mail.sent.length; logged++) console.log(`[mail] to ${mail.sent[logged].to}: ${mail.sent[logged].subject}`); }, 500);
  const tmplFile = `${ROOT}/v1-export/template_${site.selected_template_id}.json`;
  const fake = await startFakeSupabase(SUPA);
  const { db } = fake;
  db.table('sites').push({ ...site, is_published: true, deleted_at: null, engine: 'blocks_v1', custom_domain: null, published_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' });
  db.table('pages').push(...pages);
  db.table('users').push({ id: site.user_id, email: 'site-owner@example.test' });
  db.table('user_subscriptions').push({ user_id: site.user_id, subscription_status: 'active', subscription_plan: 'Keystone Pro' });
  if (fs.existsSync(tmplFile)) db.table('template_metadata').push(JSON.parse(fs.readFileSync(tmplFile, 'utf8')));
  const child = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${SUPA}`,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
      SUPABASE_SERVICE_ROLE_KEY: 'service',
      RESEND_API_KEY: 're_dummy',
      RESEND_BASE_URL: `http://127.0.0.1:${PORT + 2000}`,
      NEXT_TELEMETRY_DISABLED: '1',
    },
  });
  child.on('exit', (code) => process.exit(code ?? 0));
  console.log(`harness: http://${site.published_domain}.kswd.ca → 127.0.0.1:${PORT}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
