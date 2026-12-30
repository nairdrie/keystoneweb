import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/db/supabase-admin';
import {
  verifyMemberTokenAny,
  hashToken,
  readMemberToken, clearMemberCookie,
} from '@/lib/membership/auth';

export async function POST(request: NextRequest) {
  try {
    const token = readMemberToken(request.cookies);
    if (token) {
      const payload = await verifyMemberTokenAny(token);
      if (payload) {
        const supabase = createAdminClient();
        await supabase
          .from('member_sessions')
          .delete()
          .eq('token_hash', hashToken(token));
      }
    }

    const response = NextResponse.json({ success: true });
    clearMemberCookie(response);

    return response;
  } catch (error: any) {
    console.error('Membership signout error:', error);
    // Always clear cookie even on error
    const response = NextResponse.json({ success: true });
    clearMemberCookie(response);
    return response;
  }
}
