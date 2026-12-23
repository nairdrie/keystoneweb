import { redirect } from 'next/navigation';
import { APP_URL } from '@/lib/env/domain';
import { createAdminClient } from '@/lib/db/supabase-admin';
import { requireOpsAccess } from '@/lib/ops/access';
import { getMailIdentity } from '@/lib/ops/mail/identity';
import OpsEmailClient from './OpsEmailClient';

export default async function OpsSupportPage() {
  const access = await requireOpsAccess();
  if (!access) redirect(APP_URL);

  const identity = await getMailIdentity(createAdminClient(), access);
  return <OpsEmailClient identity={identity} loginEmail={access.userEmail} />;
}
