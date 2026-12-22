import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

// ── Password (scrypt, bawaan Node, tanpa native addon) ─────────────────────
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, saltB64, hashB64] = stored.split('$');
  if (algo !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length);
  return timingSafeEqual(expected, actual);
}

// ── Token sesi ─────────────────────────────────────────────────────────────
export function newToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

// ── Enkripsi data sensitif (AES-256-GCM) dengan key ring untuk rotasi ─────
// APP_ENCRYPTION_KEY       = kunci aktif (semua enkripsi baru)
// APP_ENCRYPTION_KEYS_OLD  = kunci lama dipisah koma (hanya untuk dekripsi selama rotasi)
function parseKey(raw: string, name: string): Buffer {
  const key = Buffer.from(raw.trim(), 'base64');
  if (key.length !== 32) throw new Error(`${name} harus 32 byte (base64)`);
  return key;
}

function encryptionKey(): Buffer {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error('APP_ENCRYPTION_KEY belum diset');
  return parseKey(raw, 'APP_ENCRYPTION_KEY');
}

function keyRing(): Buffer[] {
  const old = (process.env.APP_ENCRYPTION_KEYS_OLD ?? '').split(',').filter((k) => k.trim());
  return [encryptionKey(), ...old.map((k, i) => parseKey(k, `APP_ENCRYPTION_KEYS_OLD[${i}]`))];
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${data.toString('base64')}`;
}

function decryptWith(key: Buffer, payload: string): string {
  const [ivB64, tagB64, dataB64] = payload.split('.');
  if (!ivB64 || !tagB64 || !dataB64) throw new Error('Format ciphertext tidak valid');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

/** Dekripsi dengan kunci aktif, lalu kunci lama (tag GCM memastikan kunci yang salah selalu gagal). */
export function decrypt(payload: string): string {
  if (payload.split('.').length !== 3) throw new Error('Format ciphertext tidak valid');
  for (const key of keyRing()) {
    try {
      return decryptWith(key, payload);
    } catch {
      // coba kunci berikutnya
    }
  }
  throw new Error('Gagal dekripsi: kunci tidak cocok (cek APP_ENCRYPTION_KEY / APP_ENCRYPTION_KEYS_OLD)');
}

/** Rotasi: ciphertext baru bila payload masih memakai kunci lama; null bila sudah memakai kunci aktif. */
export function reencrypt(payload: string): string | null {
  try {
    decryptWith(encryptionKey(), payload);
    return null;
  } catch {
    return encrypt(decrypt(payload));
  }
}
