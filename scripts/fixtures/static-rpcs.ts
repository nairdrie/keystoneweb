/** The SQL functions of migration 104, for the in-memory database. Test-only; keep in step with the migration. */
import type { FakeSupabase } from './fake-supabase';

type Args = Record<string, string | number | null>;
const month = () => new Date().toISOString().slice(0, 7);

export const STATIC_RPCS: Record<string, (db: FakeSupabase, args: Args) => unknown> = {
  static_resolve(db, { p_address, p_preview, p_path }) {
    const isStatic = p_preview !== null || db.table('static_sites').some((s) => s.address === p_address);
    for (const v of db.table('static_versions')) {
      const s = db.table('static_sites').find((r) => r.id === v.site_id);
      if (!s || v.status !== 'ready') continue;
      const wanted = p_preview !== null
        ? v.preview_key === p_preview && String(v.preview_expires_at) > new Date().toISOString()
        : s.address === p_address && s.is_published && s.live_version_id === v.id;
      const user = db.table('users').find((u) => u.id === s.user_id);
      if (!wanted || !user || user.is_banned || !db.table('static_hosting_accounts').some((a) => a.user_id === s.user_id)) continue;
      const f = db.table('static_files').find((r) => r.version_id === v.id && r.path === p_path);
      return {
        static: true, site: s.id, version: v.id, unlisted: s.unlisted, used: s.usage_month === month() ? s.usage_bytes : 0,
        file: f ? { sha256: f.sha256, size: f.size, type: f.content_type, key: f.object_key } : null,
      };
    }
    return { static: isStatic };
  },
  static_count_bytes(db, { p_site, p_bytes }) {
    const s = db.table('static_sites').find((r) => r.id === p_site);
    if (s) Object.assign(s, { usage_bytes: (s.usage_month === month() ? Number(s.usage_bytes) : 0) + Number(p_bytes), usage_month: month() });
    return null;
  },
};
