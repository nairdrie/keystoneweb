/** Signed, expiring upload links for one version of one static site (/api/static-upload/<token>). */
import { createHash } from 'crypto';
import { SignJWT, jwtVerify } from 'jose';

export const STATIC_UPLOAD_HOURS = { default: 2, max: 24 } as const;

function key(): Uint8Array {
  const secret = process.env.KS_V2_PREVIEW_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error('Missing KS_V2_PREVIEW_SECRET (or SUPABASE_SERVICE_ROLE_KEY) for upload links');
  return createHash('sha256').update(`${secret}:ks-static-upload`).digest();
}

export interface StaticUploadGrant { siteId: string; versionId: string; userId: string; expiresAt: Date }

export async function createStaticUploadToken(grant: Omit<StaticUploadGrant, 'expiresAt'>, hours: number): Promise<{ token: string; expiresAt: Date }> {
  const exp = Math.floor(Date.now() / 1000 + hours * 3600);
  const token = await new SignJWT({ sid: grant.siteId, vid: grant.versionId, uid: grant.userId, k: 'static-upload' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(key());
  return { token, expiresAt: new Date(exp * 1000) };
}

export async function verifyStaticUploadToken(token: string): Promise<StaticUploadGrant | null> {
  try {
    const { payload } = await jwtVerify(token, key(), { algorithms: ['HS256'] });
    if (payload.k !== 'static-upload' || typeof payload.sid !== 'string' || typeof payload.vid !== 'string' || typeof payload.uid !== 'string' || !payload.exp) return null;
    return { siteId: payload.sid, versionId: payload.vid, userId: payload.uid, expiresAt: new Date(payload.exp * 1000) };
  } catch {
    return null;
  }
}
