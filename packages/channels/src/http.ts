import { createHmac, timingSafeEqual } from 'node:crypto';
import { ChannelError } from './types.ts';

/** fetch dengan timeout + pemetaan error ke ChannelError (retryable untuk 429/5xx/jaringan). */
export async function httpJson<T = any>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(init.timeoutMs ?? 20_000) });
  } catch (err) {
    throw new ChannelError(`Gagal terhubung: ${(err as Error).message}`, true);
  }
  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 200) };
  }
  if (!res.ok) {
    const msg = data?.error?.message ?? data?.description ?? `HTTP ${res.status}`;
    throw new ChannelError(String(msg).slice(0, 300), res.status === 429 || res.status >= 500, res.status);
  }
  return data as T;
}

export async function httpBuffer(url: string, init: RequestInit & { timeoutMs?: number } = {}) {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 60_000) });
  } catch (err) {
    throw new ChannelError(`Gagal mengunduh media: ${(err as Error).message}`, true);
  }
  if (!res.ok) throw new ChannelError(`Unduh media gagal: HTTP ${res.status}`, res.status >= 500, res.status);
  const max = 100 * 1024 * 1024;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > max) throw new ChannelError('Media terlalu besar', false);
  return { data: buf, mime: res.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream' };
}

export function header(h: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const v = h[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

/** Verifikasi X-Hub-Signature-256 (Meta: WhatsApp Cloud, Messenger, Instagram) atas body mentah. */
export function verifyMetaSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined, appSecret: string) {
  if (!rawBody || !signatureHeader?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const given = Buffer.from(signatureHeader.slice(7), 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function safeEqual(a: string | undefined, b: string | undefined) {
  if (!a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Base URL Graph API — dapat dioverride lewat environment untuk pengujian (tidak dapat diisi pengguna). */
export const graphBase = () => process.env.META_GRAPH_BASE_URL ?? 'https://graph.facebook.com';
