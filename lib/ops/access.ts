import { createAdminClient } from '@/lib/db/supabase-admin';
import { createClient } from '@/lib/db/supabase-server';

export interface OpsAccessContext {
  userId: string;
  userEmail: string | null;
  isAdmin: boolean;
}

/** The signed-in user, admin or not. Use `requireOpsAccess` to guard something. */
export async function getOpsAccessContext(): Promise<OpsAccessContext | null> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) return null;

    const db = createAdminClient();
    const { data: profile } = await db
      .from('users')
      .select('is_admin')
      .eq('id', user.id)
      .single();

    return {
      userId: user.id,
      userEmail: user.email?.toLowerCase() ?? null,
      isAdmin: profile?.is_admin ?? false,
    };
  } catch {
    return null;
  }
}

/** The signed-in admin, or null. The ops panel is for admins only. */
export async function requireOpsAccess(): Promise<OpsAccessContext | null> {
  const context = await getOpsAccessContext();
  return context?.isAdmin ? context : null;
}

export async function assertOpsAdmin(): Promise<boolean> {
  const context = await getOpsAccessContext();
  return Boolean(context?.isAdmin);
}

export async function getOpsAdminEmailList(): Promise<string[]> {
  const db = createAdminClient();
  const { data } = await db
    .from('users')
    .select('email')
    .eq('is_admin', true);
  return (data ?? [])
    .map((row) => row.email?.toLowerCase())
    .filter((email): email is string => Boolean(email));
}
