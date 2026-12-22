import { createHmac, timingSafeEqual } from 'node:crypto';

/** Tautan kelola booking (ubah/batal mandiri): tanpa disimpan, dibatalkan dengan menaikkan token_version. */
function mac(payload: string) {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error('APP_ENCRYPTION_KEY belum diset');
  const key = createHmac('sha256', Buffer.from(raw, 'base64')).update('booking-manage').digest();
  return createHmac('sha256', key).update(payload).digest('base64url').slice(0, 32);
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const manageToken = (b: { id: string; tokenVersion: number }) => `${b.id}.${b.tokenVersion}.${mac(`${b.id}.${b.tokenVersion}`)}`;

export function readManageToken(token: string) {
  const [id, version, sig, extra] = String(token).split('.');
  if (extra !== undefined || !id || !UUID.test(id) || !/^\d+$/.test(version ?? '') || !sig) return null;
  const a = Buffer.from(mac(`${id}.${version}`));
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b) ? { id, version: Number(version) } : null;
}

/** Alamat dasar aplikasi web untuk tautan yang dikirim ke pelanggan. */
export const webBaseUrl = () => (process.env.APP_WEB_URL || process.env.PUBLIC_BASE_URL || 'http://localhost:5173').replace(/\/$/, '');
export const manageUrl = (b: { id: string; tokenVersion: number }) => `${webBaseUrl()}/book/m/${manageToken(b)}`;
