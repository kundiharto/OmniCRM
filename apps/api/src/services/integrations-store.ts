/** Penyimpanan kredensial integrasi per workspace (Fase 31): JSON terenkripsi AES-GCM (ADR-0004); rahasia tidak pernah dikirim balik ke browser. */
import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { workspaceIntegrations } from '@omni/db';
import { decrypt, encrypt } from '@omni/server';
import { db } from '../context.ts';

export type Provider = 'rajaongkir' | 'qrisly' | 'meta_ads' | 'tiktok_ads' | 'clickerp';

export async function loadIntegration<T extends object>(workspaceId: string, provider: Provider): Promise<(T & { _token: string | null }) | null> {
  const [r] = await db.select().from(workspaceIntegrations).where(and(eq(workspaceIntegrations.workspaceId, workspaceId), eq(workspaceIntegrations.provider, provider)));
  if (!r) return null;
  try {
    return { ...(JSON.parse(decrypt(r.configEncrypted)) as T), _token: r.webhookToken };
  } catch {
    return null; // kunci enkripsi berubah / data rusak → anggap belum dikonfigurasi
  }
}

/** Simpan; field rahasia yang kosong/tidak dikirim mempertahankan nilai lama. */
export async function saveIntegration<T extends Record<string, unknown>>(workspaceId: string, provider: Provider, patch: Partial<T>, secretKeys: string[], userId: string, withToken = false): Promise<T> {
  const cur = ((await loadIntegration<T>(workspaceId, provider)) ?? {}) as Record<string, unknown>;
  delete cur._token;
  const next: Record<string, unknown> = { ...cur };
  for (const [k, v] of Object.entries(patch)) {
    if (secretKeys.includes(k) && (v === undefined || v === '' || v === null)) continue;
    if (v !== undefined) next[k] = v;
  }
  const enc = encrypt(JSON.stringify(next));
  const token = withToken ? randomBytes(18).toString('base64url') : null;
  await db
    .insert(workspaceIntegrations)
    .values({ workspaceId, provider, configEncrypted: enc, webhookToken: token, updatedBy: userId })
    .onConflictDoUpdate({ target: [workspaceIntegrations.workspaceId, workspaceIntegrations.provider], set: { configEncrypted: enc, updatedBy: userId, updatedAt: new Date() } });
  return next as T;
}

export async function removeIntegration(workspaceId: string, provider: Provider) {
  await db.delete(workspaceIntegrations).where(and(eq(workspaceIntegrations.workspaceId, workspaceId), eq(workspaceIntegrations.provider, provider)));
}

export const maskKey = (k?: string) => (k ? `••••${k.slice(-4)}` : null);

/**
 * Basis URL pengganti HANYA untuk pengembangan/uji (server tiruan): ditolak di produksi dan harus loopback.
 * Mencegah SSRF — pengguna tidak pernah dapat mengarahkan integrasi ke alamat sembarang.
 */
export function devBaseUrl(override: unknown): string | null {
  if (typeof override !== 'string' || process.env.NODE_ENV === 'production') return null;
  try {
    const u = new URL(override);
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) ? override.replace(/\/$/, '') : null;
  } catch {
    return null;
  }
}
