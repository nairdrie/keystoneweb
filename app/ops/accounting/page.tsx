import { createAdminClient } from '@/lib/db/supabase-admin';
import { redirect } from 'next/navigation';
import { APP_URL } from '@/lib/env/domain';
import { requireOpsAccess } from '@/lib/ops/access';
import AccountingDashboard from './AccountingDashboard';

export default async function AccountingPage() {
  const access = await requireOpsAccess();
  if (!access) {
    redirect(APP_URL);
  }

  // Pre-fetch categories for the form
  const db = createAdminClient();
  const { data: categories } = await db
    .from('accounting_categories')
    .select('*')
    .order('name', { ascending: true });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-white">Accounting</h1>
      <AccountingDashboard categories={categories ?? []} />
    </div>
  );
}
