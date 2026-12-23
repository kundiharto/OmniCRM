/**
 * Bukti user bertindak untuk kunci integrasi (ADR-0050): JWT HS256 pendek umur di header X-Omni-User-Assertion,
 * ditandatangani sistem luar dengan rahasia khusus kunci itu. ID user polos tidak pernah dipercaya.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { eq, and } from 'drizzle-orm';
import { users } from '@omni/db';
import { ALL_PERMISSIONS } from '@omni/shared';
import { loadUserAccess, type AuthUser } from '../auth.ts';
import { db } from '../context.ts';

export const ASSERTION_HEADER = 'x-omni-user-assertion';
export const ASSERTION_AUDIENCE = 'omnicrm-api-v1';
/** Umur maksimal token & toleransi selisih jam antarserver (detik) */
export const ASSERTION_MAX_TTL = 300;
const SKEW = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AssertionFault = 'malformed' | 'algorithm' | 'signature' | 'claims' | 'issuer' | 'audience' | 'expired' | 'lifetime' | 'unknown_user';
export type AssertionResult = { ok: true; sub: string } | { ok: false; reason: AssertionFault };

/** Tanda tangan diperiksa sebelum isi klaim dibaca, dan algoritma dikunci ke HS256 (menolak `none`/RS256). */
export function verifyAssertion(token: string, secret: string, clientId: string, now = Math.floor(Date.now() / 1000)): AssertionResult {
  const no = (reason: AssertionFault): AssertionResult => ({ ok: false, reason });
  const parts = token.split('.');
  if (token.length > 4096 || parts.length !== 3 || parts.some((p) => !/^[\w-]+$/.test(p))) return no('malformed');
  const [h, p, s] = parts as [string, string, string];
  const json = (x: string): Record<string, unknown> | null => {
    try {
      const v = JSON.parse(Buffer.from(x, 'base64url').toString('utf8'));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  };
  if (json(h)?.alg !== 'HS256') return no('algorithm');
  const want = createHmac('sha256', secret).update(`${h}.${p}`).digest();
  const got = Buffer.from(s, 'base64url');
  if (want.length !== got.length || !timingSafeEqual(want, got)) return no('signature');
  const c = json(p);
  if (!c || typeof c.sub !== 'string' || !UUID.test(c.sub) || !Number.isInteger(c.iat) || !Number.isInteger(c.exp)) return no('claims');
  const iat = c.iat as number;
  const exp = c.exp as number;
  if (c.iss !== clientId) return no('issuer');
  if (![c.aud].flat().includes(ASSERTION_AUDIENCE)) return no('audience');
  if (exp <= iat || exp - iat > ASSERTION_MAX_TTL) return no('lifetime');
  if (iat > now + SKEW || exp < now - SKEW) return no('expired');
  return { ok: true, sub: c.sub.toLowerCase() };
}

export async function loadActingUser(userId: string, workspaceId: string): Promise<{ user: AuthUser; active: boolean } | null> {
  const [row] = await db.select({ active: users.active }).from(users).where(and(eq(users.id, userId), eq(users.workspaceId, workspaceId)));
  const user = row && (await loadUserAccess(userId, workspaceId));
  return user ? { user: { ...user, pending: null }, active: row.active } : null;
}

/**
 * Kunci integrasi bisa mewakili user mana pun, jadi pembuatnya harus sudah berhak penuh. Tanpa syarat ini, staf dengan
 * izin Developer saja bisa menaikkan haknya sendiri. Diperiksa saat dibuat, saat diganti, dan pada tiap permintaan.
 */
export const mayRepresentUsers = (u: AuthUser) => u.channelAccess === 'all' && u.dataScope === 'workspace' && ALL_PERMISSIONS.every((p) => u.permissions.has(p));
