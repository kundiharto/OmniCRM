/**
 * Web Push tanpa dependensi (ADR-0030): enkripsi payload aes128gcm (RFC 8188/8291) + VAPID ES256 (RFC 8292).
 * Pengiriman HTTP tidak dilakukan di sini — endpoint dipilih browser/pengguna, jadi wajib lewat egress layer.
 */
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';

const b64u = (b: Buffer) => b.toString('base64url');
const from = (s: string) => Buffer.from(s, 'base64url');
const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, len: number) => Buffer.from(hkdfSync('sha256', ikm, salt, info, len));

export interface VapidKeys {
  /** Titik P-256 tak terkompresi (65 byte), base64url — dipakai browser sebagai applicationServerKey */
  publicKey: string;
  /** Skalar privat 32 byte, base64url */
  privateKey: string;
}

export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const priv = ecdh.getPrivateKey();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(Buffer.concat([Buffer.alloc(32 - priv.length), priv])) };
}

export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()) {
  const pub = from(keys.publicKey);
  const key = createPrivateKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
  });
  const head = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const signature = sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64u(signature)}, k=${keys.publicKey}`;
}

/** `salt` & `senderPrivate` hanya diisi oleh uji (vektor RFC 8291); produksi selalu acak. */
export function encryptPushPayload(payload: Buffer, p256dh: string, auth: string, opts: { salt?: Buffer; senderPrivate?: Buffer } = {}) {
  const receiver = from(p256dh);
  const secret = from(auth);
  if (receiver.length !== 65 || secret.length !== 16) throw new Error('Kunci langganan push tidak valid');
  const ecdh = createECDH('prime256v1');
  if (opts.senderPrivate) ecdh.setPrivateKey(opts.senderPrivate);
  else ecdh.generateKeys();
  const sender = ecdh.getPublicKey();
  const salt = opts.salt ?? randomBytes(16);
  const ikm = hkdf(secret, ecdh.computeSecret(receiver), Buffer.concat([Buffer.from('WebPush: info\0'), receiver, sender]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02 = penanda record terakhir (RFC 8188)
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(sender.length, 20);
  return Buffer.concat([header, sender, body]);
}
