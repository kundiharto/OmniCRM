/** Fase 31 (ADR-0039): adapter TikTok DM & komentar Instagram — penguraian webhook, tanda tangan, bentuk permintaan (server tiruan loopback). */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { getAdapter, verifyTiktokSignature, type ChannelRuntime } from '../../../packages/channels/src/index.ts';

let srv: Server;
const calls: { path: string; headers: Record<string, any>; body: any; raw: string }[] = [];
let respond: (path: string) => any = () => ({ code: 0, data: {} });

before(async () => {
  srv = createServer((req, res) => {
    const c: Buffer[] = [];
    req.on('data', (d) => c.push(d));
    req.on('end', () => {
      const raw = Buffer.concat(c).toString('utf8');
      let body: any = raw;
      try { body = JSON.parse(raw); } catch { /* multipart / kosong */ }
      calls.push({ path: req.url!, headers: req.headers, body, raw });
      const r = respond(req.url!);
      res.writeHead(200, { 'content-type': r?._buf ? 'image/png' : 'application/json' });
      res.end(r?._buf ?? JSON.stringify(r));
    });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  process.env.TIKTOK_API_BASE_URL = base;
  process.env.META_GRAPH_BASE_URL = base;
});
after(() => srv.close());

const store = { get: async (_k: string) => Buffer.from('PNGDATA'), put: async () => ({ key: 'k', size: 1 }), stream: async () => { throw new Error('x'); } };
const rt = <C>(config: C): ChannelRuntime<C> => ({ channelId: 'c', workspaceId: 'w', config, storage: store as never, log: console as never });

describe('TikTok DM', () => {
  const tt = getAdapter('tiktok')!;
  const cfg = { businessId: 'biz-open-id-1', accessToken: 'tok-aaaaaaaaaaaaaaaaaaaa', appSecret: 'secret-12345678', apiVersion: 'v1.3' };
  const body = Buffer.from(JSON.stringify({ event: 'im_receive_msg' }));
  const sign = (b: Buffer, t: number, secret = cfg.appSecret) => `t=${t},s=${createHmac('sha256', secret).update(`${t}.${b.toString('utf8')}`).digest('hex')}`;

  test('tanda tangan: sah, salah rahasia, body diubah, kedaluwarsa, header rusak', () => {
    const now = Math.floor(Date.now() / 1000);
    assert.equal(verifyTiktokSignature(body, sign(body, now), cfg.appSecret, now), true);
    assert.equal(verifyTiktokSignature(body, sign(body, now, 'lain-lain-123'), cfg.appSecret, now), false);
    assert.equal(verifyTiktokSignature(Buffer.from('{"event":"x"}'), sign(body, now), cfg.appSecret, now), false);
    assert.equal(verifyTiktokSignature(body, sign(body, now - 120), cfg.appSecret, now), false);
    assert.equal(verifyTiktokSignature(body, 'ngawur', cfg.appSecret, now), false);
    assert.equal(verifyTiktokSignature(body, undefined, cfg.appSecret, now), false);
    assert.equal(verifyTiktokSignature(undefined, sign(body, now), cfg.appSecret, now), false);
  });

  const ev = (over: Record<string, any> = {}, content: Record<string, any> = {}) => ({ event: 'im_receive_msg', user_openid: cfg.businessId, content: JSON.stringify({ conversation_id: 'conv-1', message_id: 'm-1', type: 'text', text: { body: 'Halo kak' }, from: 'budi_tt', from_user: { id: 'user-9' }, to_user: { id: cfg.businessId }, timestamp: 1_800_000_000_000, ...content }), ...over });

  test('parse pesan masuk: teks, gambar, kutipan; gema & pesan sendiri diabaikan', async () => {
    const r = await tt.parseWebhook!(ev(), rt(cfg));
    assert.equal(r.inbound.length, 1);
    assert.deepEqual([r.inbound[0]!.identifier, r.inbound[0]!.replyAddress, r.inbound[0]!.text, r.inbound[0]!.displayName, r.inbound[0]!.externalId, r.inbound[0]!.timestamp], ['user-9', 'conv-1', 'Halo kak', 'budi_tt', 'm-1', 1_800_000_000_000]);
    const img = await tt.parseWebhook!(ev({}, { type: 'image', text: undefined, image: { media_id: 'media-5' } }), rt(cfg));
    assert.deepEqual(img.inbound[0]!.media, [{ kind: 'image', ref: 'conv-1|m-1|media-5' }]);
    assert.equal((await tt.parseWebhook!(ev({ event: 'im_send_msg' }), rt(cfg))).inbound.length, 0);
    assert.equal((await tt.parseWebhook!(ev({ event: 'im_mark_read_msg' }), rt(cfg))).inbound.length, 0);
    assert.equal((await tt.parseWebhook!(ev({ user_openid: 'bisnis-lain' }), rt(cfg))).inbound.length, 0);
    assert.equal((await tt.parseWebhook!(ev({}, { from_user: { id: cfg.businessId } }), rt(cfg))).inbound.length, 0);
    assert.equal((await tt.parseWebhook!({ event: 'im_receive_msg', content: '{rusak' }, rt(cfg))).inbound.length, 0);
    assert.equal((await tt.parseWebhook!({}, rt(cfg))).inbound.length, 0);
    assert.equal((await tt.parseWebhook!(ev({}, { referenced_message_info: { referenced_message_id: 'm-0' } }), rt(cfg))).inbound[0]!.quotedExternalId, 'm-0');
  });

  test('kirim teks: bentuk permintaan, ID pesan, kutipan; kode galat → ChannelError tak diulang', async () => {
    calls.length = 0;
    respond = () => ({ code: 0, data: { message: { message_id: 'out-1' } } });
    const r = await tt.send({ messageId: 'x', channelId: 'c', to: 'conv-1', text: 'Terima kasih', quoted: { externalId: 'm-1', fromMe: false } }, rt(cfg));
    assert.equal(r.externalId, 'out-1');
    assert.equal(calls[0]!.path, '/open_api/v1.3/business/message/send/');
    assert.equal(calls[0]!.headers['access-token'], cfg.accessToken);
    assert.deepEqual(calls[0]!.body, { business_id: cfg.businessId, recipient_type: 'CONVERSATION', recipient: 'conv-1', message_type: 'TEXT', text: { body: 'Terima kasih' }, referenced_message_info: { referenced_message_id: 'm-1' } });
    respond = () => ({ code: 40001, message: 'access token invalid' });
    await assert.rejects(() => tt.send({ messageId: 'x', channelId: 'c', to: 'conv-1', text: 'hai' }, rt(cfg)), (e: any) => e.retryable === false && /40001/.test(e.message));
    await assert.rejects(() => tt.send({ messageId: 'x', channelId: 'c', to: 'conv-1' }, rt(cfg)), /kosong/i);
  });

  test('kirim gambar: unggah media lalu kirim IMAGE; format non-JPG/PNG ditolak; unduh media masuk', async () => {
    calls.length = 0;
    respond = (p) => (p.includes('media/upload') ? { code: 0, data: { media_id: 'mid-7' } } : { code: 0, data: { message: { message_id: 'out-2' } } });
    const r = await tt.send({ messageId: 'x', channelId: 'c', to: 'conv-1', attachments: [{ kind: 'image', key: 'k', mime: 'image/png', name: 'qris.png', size: 7 }] }, rt(cfg));
    assert.equal(r.externalId, 'out-2');
    assert.ok(calls[0]!.path.endsWith('media/upload/'));
    assert.match(calls[0]!.raw, /business_id/);
    assert.deepEqual(calls[1]!.body.image, { media_id: 'mid-7' });
    assert.equal(calls[1]!.body.message_type, 'IMAGE');
    await assert.rejects(() => tt.send({ messageId: 'x', channelId: 'c', to: 'conv-1', attachments: [{ kind: 'image', key: 'k', mime: 'image/webp', size: 1 }] }, rt(cfg)), /JPG\/PNG/);
    calls.length = 0;
    respond = (p) => (p.includes('media/download') ? { code: 0, data: { download_url: `${process.env.TIKTOK_API_BASE_URL}/file.png` } } : { _buf: Buffer.from('IMG') });
    const f = await tt.downloadMedia!({ kind: 'image', ref: 'conv-1|m-1|media-5' }, rt(cfg));
    assert.equal(f.data.toString(), 'IMG');
    assert.deepEqual(calls[0]!.body, { business_id: cfg.businessId, conversation_id: 'conv-1', message_id: 'm-1', media_id: 'media-5', media_type: 'IMAGE' });
  });

  test('konfigurasi: kolom wajib divalidasi, rahasia ditandai', () => {
    assert.equal(tt.configSchema.safeParse({ businessId: 'x' }).success, false);
    assert.equal(tt.configSchema.safeParse(cfg).success, true);
    assert.deepEqual(tt.secretFields.sort(), ['accessToken', 'appSecret']);
  });
});

describe('Instagram: komentar → percakapan, balasan = private reply', () => {
  const ig = getAdapter('instagram')!;
  const cfg = { igAccountId: '17841', pageAccessToken: 'p'.repeat(30), appSecret: 'secret-12345678', verifyToken: 'v'.repeat(16), graphVersion: 'v25.0' };
  const hook = (value: Record<string, any>) => ({ object: 'instagram', entry: [{ id: cfg.igAccountId, time: 1_800_000_000, changes: [{ field: 'comments', value }] }] });
  test('komentar menjadi pesan masuk bertanda; komentar sendiri & balasan berantai diabaikan', async () => {
    const r = await ig.parseWebhook!(hook({ id: 'c1', text: 'Harga kak?', from: { id: '555', username: 'sari' }, media: { id: 'media-1' } }), rt(cfg));
    assert.equal(r.inbound.length, 1);
    const d = r.inbound[0]!;
    assert.deepEqual([d.externalId, d.identifier, d.displayName, d.text], ['cmt:c1', '555', 'sari', '💬 Komentar: Harga kak?']);
    assert.equal((d.conversationMeta as any).igComment.id, 'c1');
    assert.equal((d.conversationMeta as any).igComment.replied, false);
    assert.equal((await ig.parseWebhook!(hook({ id: 'c2', text: 'x', from: { id: cfg.igAccountId } }), rt(cfg))).inbound.length, 0);
    assert.equal((await ig.parseWebhook!(hook({ id: 'c3', text: 'x', from: { id: '9' }, parent_id: 'c1' }), rt(cfg))).inbound.length, 0);
    assert.equal((await ig.parseWebhook!({ object: 'instagram', entry: [{ changes: [{ field: 'mentions', value: {} }] }] }, rt(cfg))).inbound.length, 0);
  });
  test('private reply memakai recipient.comment_id; tanpa itu → DM biasa', async () => {
    calls.length = 0;
    respond = () => ({ message_id: 'ig-m-1' });
    const r = await ig.send({ messageId: 'x', channelId: 'c', to: '555', text: 'Halo kak, harganya Rp100.000', igCommentId: 'c1' }, rt(cfg));
    assert.equal(r.externalId, 'ig-m-1');
    assert.deepEqual(calls[0]!.body.recipient, { comment_id: 'c1' });
    assert.equal(calls[0]!.body.message.text, 'Halo kak, harganya Rp100.000');
    calls.length = 0;
    await ig.send({ messageId: 'x', channelId: 'c', to: '555', text: 'lanjut' }, rt(cfg));
    assert.deepEqual(calls[0]!.body.recipient, { id: '555' });
  });
});
