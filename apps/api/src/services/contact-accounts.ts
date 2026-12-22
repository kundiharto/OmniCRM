/** Akun sinkron kontak (ADR-0040): OAuth Google, kredensial CardDAV, penyedia tiruan. Rahasia terenkripsi; tidak pernah dikirim ke browser. */
import { eq } from 'drizzle-orm';
import { contactSyncAccounts } from '@omni/db';
import { decrypt, encrypt } from '@omni/server';
import { HttpError, db, redis } from '../context.ts';
import { webBaseUrl } from './booking-token.ts';
import { http, simulatorAllowed } from './calendar-sync.ts';
import { CalendarAuthError, CalendarError } from './calendar-providers/types.ts';
import { carddavProvider, type CarddavCredentials } from './contact-providers/carddav.ts';
import { googleContacts } from './contact-providers/google.ts';
import { simulatorContacts } from './contact-providers/simulator.ts';
import type { ContactProvider } from './contact-providers/types.ts';

export type Account = typeof contactSyncAccounts.$inferSelect;
export { simulatorAllowed };

export const GOOGLE_CONTACTS_SCOPE = 'openid email https://www.googleapis.com/auth/contacts';
const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';

export const googleClient = () => {
  const id = process.env.GOOGLE_CLIENT_ID;
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  return id && secret ? { id, secret } : null;
};
export const googleRedirectUri = () => `${webBaseUrl()}/api/contact-sync/google/callback`;

export function googleAuthorizeUrl(state: string) {
  const c = googleClient();
  if (!c) throw new HttpError(409, 'Isi GOOGLE_CLIENT_ID dan GOOGLE_CLIENT_SECRET di .env server lebih dulu (aktifkan People API di Google Cloud)');
  const q = new URLSearchParams({ client_id: c.id, redirect_uri: googleRedirectUri(), response_type: 'code', scope: GOOGLE_CONTACTS_SCOPE, state, access_type: 'offline', prompt: 'consent' });
  return `${AUTHORIZE}?${q}`;
}

interface OauthCreds {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

async function tokenRequest(params: Record<string, string>) {
  const c = googleClient();
  if (!c) throw new CalendarAuthError('Kredensial OAuth server belum diisi');
  const res = await http(TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, ...params }).toString() });
  // Isi respons token tidak pernah dicatat ke log
  if (res.status !== 200) throw new CalendarAuthError(`Otorisasi ditolak Google (${res.status}). Hubungkan ulang.`);
  return JSON.parse(res.text) as { access_token: string; refresh_token?: string; expires_in?: number; id_token?: string };
}

export async function exchangeGoogleCode(code: string) {
  const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: googleRedirectUri() });
  if (!t.refresh_token) throw new CalendarAuthError('Google tidak memberi refresh token. Cabut akses lama lalu hubungkan lagi.');
  let email: string | null = null;
  try {
    email = (JSON.parse(Buffer.from(t.id_token!.split('.')[1]!, 'base64url').toString()) as { email?: string }).email ?? null;
  } catch {
    /* tanpa id_token */
  }
  return { credentials: { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000 } satisfies OauthCreds, email };
}

export const saveCredentials = (creds: unknown) => encrypt(JSON.stringify(creds));

export function providerFor(acc: Account): ContactProvider {
  if (acc.provider === 'simulator') {
    if (!simulatorAllowed()) throw new CalendarError('Simulator tidak tersedia');
    return simulatorContacts(redis, acc.id);
  }
  let creds = JSON.parse(decrypt(acc.credentialsEnc)) as unknown;
  if (acc.provider === 'apple') return carddavProvider(creds as CarddavCredentials, http);
  if (acc.provider === 'google') {
    let c = creds as OauthCreds;
    return googleContacts(async () => {
      if (c.expiresAt > Date.now() + 60_000) return c.accessToken;
      const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: c.refreshToken });
      c = { accessToken: t.access_token, refreshToken: t.refresh_token ?? c.refreshToken, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000 };
      creds = c;
      await db.update(contactSyncAccounts).set({ credentialsEnc: encrypt(JSON.stringify(c)) }).where(eq(contactSyncAccounts.id, acc.id));
      return c.accessToken;
    }, http);
  }
  throw new CalendarError('Penyedia kontak tidak didukung');
}

export const describeError = (err: unknown) =>
  (err instanceof CalendarAuthError || err instanceof CalendarError || err instanceof HttpError ? err.message : (err as { code?: string })?.code === 'STALE' || (err as { code?: string })?.code === 'GONE' ? (err as Error).message : 'Gagal menghubungi penyedia kontak').slice(0, 300);

/** Tampilan aman (tanpa rahasia). */
export const safeAccount = (a: Account, links = 0) => ({ id: a.id, provider: a.provider, label: a.label, accountEmail: a.accountEmail, status: a.status, lastError: a.lastError, mode: a.mode, scope: a.scope, fieldPolicy: a.fieldPolicy, lastSyncAt: a.lastSyncAt, consentAttestedAt: a.consentAttestedAt, linkCount: links });
