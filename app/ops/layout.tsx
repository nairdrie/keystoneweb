import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { createAdminClient } from '@/lib/db/supabase-admin';
import { APP_URL, parseHost } from '@/lib/env/domain';
import { requireOpsAccess } from '@/lib/ops/access';
import { mailboxFilter } from '@/lib/ops/mail/identity';
import OpsHeader from './OpsHeader';
import '../(app)/globals.css';

export const metadata = { title: 'Keystone Ops' };

export default async function OpsLayout({ children }: { children: React.ReactNode }) {
  const requestHeaders = await headers();
  const host = requestHeaders.get('host') || '';
  const usePathPrefix = parseHost(host).kind !== 'ops';

  const access = await requireOpsAccess();

  if (!access) {
    redirect(APP_URL);
  }

  const { userId, userEmail } = access;

  // Unread conversations in the inboxes this person can see
  const db = createAdminClient();
  const { count } = await db
    .from('support_requests')
    .select('id', { count: 'exact', head: true })
    .is('thread_id', null)
    .is('trashed_at', null)
    .not('last_inbound_at', 'is', null)
    .in('status', ['open', 'in_progress'])
    .eq('is_read', false)
    .or(mailboxFilter({ userId }));

  // Fetch pending moderation count
  const { count: moderationCount } = await db
    .from('moderation_events')
    .select('id', { count: 'exact', head: true })
    .is('reviewed_at', null);

  // Fetch new launch request count
  const { count: newLaunchCount } = await db
    .from('launch_requests')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'new');

  // Fetch new leads count
  const { count: newLeadsCount } = await db
    .from('leads')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'new');

  return (
    <html lang="en">
      <body className="antialiased">
        <div className="min-h-screen bg-gray-950 text-gray-100">
          <OpsHeader
            userEmail={userEmail ?? undefined}
            openSupportCount={count ?? 0}
            pendingModerationCount={moderationCount ?? 0}
            newLaunchCount={newLaunchCount ?? 0}
            newLeadsCount={newLeadsCount ?? 0}
            usePathPrefix={usePathPrefix}
          />

          <main className="w-full px-4 py-8 sm:px-6 lg:px-8">
            {children}
          </main>
        </div>
      </body>
    </html>
  );
}
