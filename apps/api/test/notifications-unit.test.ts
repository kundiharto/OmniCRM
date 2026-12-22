/** Uji unit notifikasi (ADR-0030): enkripsi Web Push, VAPID, jam tenang, resolusi preferensi. Tanpa jaringan/DB. */
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from 'node:crypto';
import { describe, test } from 'node:test';
import { encryptPushPayload, generateVapidKeys, vapidAuthorization } from '@omni/server';
import { DEFAULT_NOTIFICATION_PREFS, isQuietTime, nextDeliverableAt, resolveChannels } from '@omni/shared';

const b = (s: string) => Buffer.from(s, 'base64url');

describe('Web Push', () => {
  // Vektor uji RFC 8291 Lampiran A
  const ua = { private: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94', public: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4' };
  const auth = 'BTBZMqHH6r4Tts7J_aSIgg';

  test('enkripsi aes128gcm cocok dengan vektor RFC 8291', () => {
    const out = encryptPushPayload(Buffer.from('When I grow up, I want to be a watermelon'), ua.public, auth, { salt: b('DGv6ra1nlYgDCS1FRnbzlw'), senderPrivate: b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw') });
    assert.equal(
      out.toString('base64url'),
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
  });

  test('penerima bisa mendekripsi payload acak', () => {
    const out = encryptPushPayload(Buffer.from('{"title":"halo"}'), ua.public, auth);
    const salt = out.subarray(0, 16);
    const sender = out.subarray(21, 86);
    const data = out.subarray(86);
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(b(ua.private));
    const h = (s: Buffer, ikm: Buffer, info: Buffer, n: number) => Buffer.from(hkdfSync('sha256', ikm, s, info, n));
    const ikm = h(b(auth), ecdh.computeSecret(sender), Buffer.concat([Buffer.from('WebPush: info\0'), b(ua.public), sender]), 32);
    const d = createDecipheriv('aes-128-gcm', h(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), h(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12));
    d.setAuthTag(data.subarray(-16));
    const plain = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
    assert.equal(plain.subarray(0, -1).toString(), '{"title":"halo"}');
  });

  test('header VAPID ditandatangani ES256 & dapat diverifikasi', () => {
    const k = generateVapidKeys();
    const header = vapidAuthorization('https://push.example.test/abc', k, 'mailto:a@example.test');
    const [, jwt, pub] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    const [h, c, sig] = jwt!.split('.');
    const raw = b(pub!);
    const key = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
    assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, b(sig!)));
    assert.equal(JSON.parse(b(c!).toString()).aud, 'https://push.example.test');
  });
});

describe('Jadwal & preferensi', () => {
  const quiet = { enabled: true, from: '21:00', to: '07:00' };
  const at = (utc: string) => new Date(`2026-12-08T${utc}:00Z`);

  test('jam tenang melewati tengah malam mengikuti zona waktu', () => {
    assert.equal(isQuietTime(quiet, 'Asia/Jakarta', at('15:00')), true); // 22.00 WIB
    assert.equal(isQuietTime(quiet, 'Asia/Jakarta', at('03:00')), false); // 10.00 WIB
    assert.equal(isQuietTime(quiet, 'Asia/Jayapura', at('13:00')), true); // 22.00 WIT
    assert.equal(isQuietTime({ ...quiet, enabled: false }, 'Asia/Jakarta', at('15:00')), false);
  });

  test('waktu kirim berikutnya: akhir jam tenang & jam kerja', () => {
    const p = { ...DEFAULT_NOTIFICATION_PREFS, quiet };
    assert.equal(nextDeliverableAt(p, 'Asia/Jakarta', null, at('15:00')).toISOString(), '2026-12-09T00:00:00.000Z'); // 07.00 WIB
    const hours = { timezone: 'Asia/Jakarta', days: { '3': ['09:00', '17:00'] as [string, string] } }; // Rabu saja
    assert.equal(nextDeliverableAt({ quiet, workHoursOnly: true }, 'Asia/Jakarta', hours, at('15:00')).toISOString(), '2026-12-09T02:00:00.000Z'); // Rabu 09.00 WIB
  });

  test('preferensi: katalog ← workspace ← user', () => {
    assert.deepEqual(resolveChannels('message.mine', {}, {}), { inapp: true, push: true, email: false });
    assert.deepEqual(resolveChannels('message.mine', { 'message.mine': { push: false, email: true } }, {}), { inapp: true, push: false, email: true });
    assert.deepEqual(resolveChannels('message.mine', { 'message.mine': { push: false } }, { 'message.mine': { push: true, inapp: false } }), { inapp: false, push: true, email: false });
  });
});
