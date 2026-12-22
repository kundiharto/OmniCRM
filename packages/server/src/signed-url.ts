import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * URL publik bertanda tangan & berbatas waktu untuk lampiran.
 * Dibutuhkan channel yang hanya menerima media lewat URL (mis. Instagram) — tanpa membuka /api/files untuk publik.
 */
function key() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error('APP_ENCRYPTION_KEY belum diset');
  return createHmac('sha256', Buffer.from(raw, 'base64')).update('signed-file-url').digest();
}

function sign(fileKey: string, exp: number) {
  return createHmac('sha256', key()).update(`${fileKey}\n${exp}`).digest('base64url');
}

export function signedFileUrl(fileKey: string, ttlSeconds = 3600): string | undefined {
  const base = process.env.PUBLIC_BASE_URL?.replace(/\/$/, '');
  if (!base) return undefined;
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  return `${base}/api/public-files/${exp}/${sign(fileKey, exp)}/${fileKey.split('/').map(encodeURIComponent).join('/')}`;
}

export function verifySignedFile(fileKey: string, exp: number, sig: string): boolean {
  if (!Number.isFinite(exp) || exp < Date.now() / 1000) return false;
  const a = Buffer.from(sign(fileKey, exp));
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}
