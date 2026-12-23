/**
 * Fase 31 (ADR-0039) lewat API HTTP + server tiruan loopback: RajaOngkir, Qrisly (QRIS), CAPI Meta/TikTok, ROAS,
 * Function Calling AI (mock:tools). Tanpa jaringan nyata, tanpa pesan ke pelanggan nyata (channel Simulator). Data uji dibersihkan.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { and, desc, eq } from 'drizzle-orm';
import { adConversions, aiSources, automationRuns, channelMembers, channels, contacts, conversations, createDb, messages, orders, payments, products, users, workspaces } from '@omni/db';
import { hashPassword } from '@omni/server';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
const sha = (v: string) => createHash('sha256').update(v.trim().toLowerCase()).digest('hex');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const KEY = `kunci-rahasia-${tag}-ABCD`;
let ws = '', sim = '', userId = '', cookie = '', mock: Server, mockUrl = '';
const seen = { ro: [] as { path: string; key?: string; form?: URLSearchParams }[], meta: [] as any[], tiktok: [] as { token?: string; body: any }[], qrisKey: [] as string[] };
const qris = { next: 9000, status: new Map<string, string>(), failAds: false };

const readBody = (req: IncomingMessage) => new Promise<Buffer>((r) => { const c: Buffer[] = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
function startMock() {
  mock = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    const raw = await readBody(req);
    const send = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const p = url.pathname;
    if (p === '/destination/domestic-destination') {
      seen.ro.push({ path: p, key: req.headers.key as string });
      const s = (url.searchParams.get('search') ?? '').toLowerCase();
      if (s.includes('errortest')) return send(500, { meta: { code: 500, status: 'error', message: 'gangguan uji' }, data: null });
      if (!/jakarta|kemayoran|bandung/.test(s)) return send(200, { meta: { code: 404, status: 'error', message: 'Domestic Destinations Data not found' }, data: null });
      return send(200, { meta: { code: 200, status: 'success', message: 'ok' }, data: [{ id: 5001, label: 'KEMAYORAN, JAKARTA PUSAT, DKI JAKARTA, 10610', province_name: 'DKI JAKARTA', city_name: 'JAKARTA PUSAT', district_name: 'KEMAYORAN', subdistrict_name: 'KEMAYORAN', zip_code: '10610' }] });
    }
    if (p === '/calculate/domestic-cost') {
      const form = new URLSearchParams(raw.toString());
      seen.ro.push({ path: p, key: req.headers.key as string, form });
      const cs = (form.get('courier') ?? '').split(':');
      const data = (c: string) => c === 'jne' ? [{ name: 'JNE', code: 'jne', service: 'REG', description: 'Reguler', cost: 20000, etd: '2-3 day' }, { name: 'JNE', code: 'jne', service: 'YES', description: 'Yes', cost: 40000, etd: '1 day' }] : c === 'jnt' ? [{ name: 'J&T', code: 'jnt', service: 'EZ', description: 'EZ', cost: 18000, etd: '2-4 day' }] : [];
      return send(200, { meta: { code: 200, status: 'success', message: 'ok' }, data: cs.flatMap(data) });
    }
    if (p === '/api/v1/qrisly/upload-qris') { seen.qrisKey.push(String(req.headers['x-api-key'])); return send(200, { success: true, data: { qris_id: 'qid-1', provider: 'DANA', name: 'Toko Uji', merchant_name: 'Toko Uji Merchant' } }); }
    if (p === '/api/v1/qrisly/generate-qris') {
      seen.qrisKey.push(String(req.headers['x-api-key']));
      const b = JSON.parse(raw.toString());
      const id = String(qris.next++);
      qris.status.set(id, 'unpaid');
      return send(200, { success: true, data: { history_id: Number(id), qris_string: `00020101021226${id}5303360540${b.amount}6304ABCD`, original_amount: b.amount, final_amount: b.amount + 3, payment_status: 'unpaid', expiry_time: '2099-01-01 10:00:00' } });
    }
    const m = /^\/api\/v1\/qrisly\/payment-status\/(\d+)$/.exec(p);
    if (m) return send(200, { meta: { code: 200, status: 'success', message: 'ok' }, data: { history_id: Number(m[1]), payment_status: qris.status.get(m[1]!) ?? 'unpaid', amount: 1, paid_at: qris.status.get(m[1]!) === 'paid' ? '2026-12-13 10:00:00' : null } });
    if (/^\/v21\.0\/\d+\/events$/.test(p)) { if (qris.failAds) return send(400, { error: { message: `Invalid token ${url.searchParams.get('access_token')}` } }); seen.meta.push({ q: Object.fromEntries(url.searchParams), body: JSON.parse(raw.toString()) }); return send(200, { events_received: 1 }); }
    if (p === '/open_api/v1.3/event/track/') { if (qris.failAds) return send(200, { code: 40001, message: 'bad token' }); seen.tiktok.push({ token: req.headers['access-token'] as string, body: JSON.parse(raw.toString()) }); return send(200, { code: 0, message: 'OK' }); }
    send(404, { error: 'tidak ada' });
  });
  return new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => { mockUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`; r(); }));
}

async function call(method: string, path: string, body?: unknown, opts: { auth?: boolean; raw?: BodyInit; headers?: Record<string, string> } = {}) {
  const res = await fetch(`${BASE}${path.startsWith('/hooks') ? '' : '/api'}${path}`, { method, headers: { ...(opts.auth === false ? {} : { cookie }), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers }, body: opts.raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const buf = Buffer.from(await res.arrayBuffer());
  let data: any = {};
  try { data = JSON.parse(buf.toString()); } catch { data = { _buf: buf }; }
  return { status: res.status, data, headers: res.headers, text: buf.toString('utf8') };
}
async function ok(method: string, path: string, body?: unknown, opts = {}) { const r = await call(method, path, body, opts); assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${r.text.slice(0, 300)}`); return r.data; }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 9000): Promise<T> { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v as T; if (Date.now() > end) throw new Error('timeout menunggu kondisi'); await sleep(200); } }
const phoneN = (n: number) => `62857${String(Date.now() % 100_000).padStart(5, '0')}${n}`;
const inbound = (phone: string, text: string) => ok('POST', '/simulator/inbound', { channelId: sim, phone, name: 'Pelanggan Uji', text });
const convOf = (phone: string) => until(async () => (await db.select({ id: conversations.id, contactId: conversations.contactId }).from(conversations).innerJoin(contacts, eq(contacts.id, conversations.contactId)).where(and(eq(conversations.workspaceId, ws), eq(contacts.phone, phone))))[0]);
const setCfg = (values: Record<string, unknown>) => ok('PATCH', '/settings/config', { values });

let productId = '', orderId = '', orderContact = '', orderConv = '', orderPhone = '', paymentId = '';

before(async () => {
  await startMock();
  const [w] = await db.insert(workspaces).values({ name: `__uji-wave3-${tag}` }).returning();
  ws = w!.id;
  const email = `w3-${tag}@example.test`;
  const [u] = await db.insert(users).values({ workspaceId: ws, name: 'Penguji', email, role: 'admin', passwordHash: await hashPassword(password) }).returning();
  userId = u!.id;
  const [c] = await db.insert(channels).values({ workspaceId: ws, type: 'simulator', name: 'Simulator uji', connStatus: 'connected', settings: {} }).returning();
  sim = c!.id;
  await db.insert(channelMembers).values({ channelId: sim, userId });
  await db.insert(aiSources).values({ workspaceId: ws, sourceType: 'custom_endpoint', adapterKind: 'mock', connectorKind: 'custom_endpoint', name: 'Mock', modelId: 'mock:tools', purposes: ['copilot', 'autopilot', 'extract', 'summarize'] });
  const [p] = await db.insert(products).values({ workspaceId: ws, name: 'Produk Uji', price: 100000, stock: 10, weightGrams: 400 }).returning();
  productId = p!.id;
  cookie = (await call('POST', '/auth/login', { email, password }, { auth: false })).headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
});
after(async () => {
  mock?.close();
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await client.end();
});

describe('RajaOngkir: pengaturan, tujuan, ongkir pesanan', () => {
  test('belum dikonfigurasi → ditolak; simpan; kunci tidak pernah dikembalikan', async () => {
    assert.equal((await ok('GET', '/integrations/commerce')).rajaongkir.configured, false);
    assert.equal((await call('GET', '/shipping/destinations?q=jakarta')).status, 400);
    assert.equal((await call('PUT', '/integrations/rajaongkir', { couriers: ['kurir-ngawur'] })).status, 400);
    await ok('PUT', '/integrations/rajaongkir', { apiKey: KEY, originId: 5001, originLabel: 'KEMAYORAN, JAKARTA PUSAT', couriers: ['jne', 'jnt'], defaultWeightGram: 300, baseUrl: mockUrl });
    const g = await call('GET', '/integrations/commerce');
    assert.equal(g.data.rajaongkir.configured, true);
    assert.match(g.data.rajaongkir.apiKey, /^••••/);
    assert.ok(!g.text.includes(KEY), 'kunci bocor ke klien');
    await ok('PUT', '/integrations/rajaongkir', { defaultWeightGram: 350 }); // tanpa kunci → kunci lama dipertahankan
    assert.equal((await ok('GET', '/integrations/commerce')).rajaongkir.configured, true);
    const t = await ok('POST', '/integrations/rajaongkir/test');
    assert.equal(t.ok, true);
    assert.equal(seen.ro.at(-1)!.key !== undefined || seen.ro.some((r) => r.key === KEY), true);
  });
  test('cari tujuan & hitung ongkir; harga dari klien tidak dipercaya', async () => {
    const d = await ok('GET', '/shipping/destinations?q=jakarta');
    assert.equal(d[0].id, 5001);
    assert.equal((await call('GET', '/shipping/destinations?q=ab')).status, 400);
    assert.equal((await ok('GET', '/shipping/destinations?q=zzzzz')).length, 0);
    // pesanan: 2 × produk (400 g) = 800 g
    orderPhone = phoneN(1);
    await inbound(orderPhone, 'Halo mau beli');
    const cv = await convOf(orderPhone);
    orderConv = cv.id; orderContact = cv.contactId;
    const o = await ok('POST', '/orders', { contactId: orderContact, conversationId: orderConv, items: [{ productId, qty: 2 }], status: 'confirmed' });
    orderId = o.id;
    assert.equal(o.subtotal, 200000);
    const so = await ok('GET', `/orders/${orderId}/shipping-options?destinationId=5001`);
    assert.equal(so.weightGram, 800);
    assert.deepEqual(so.options.map((x: any) => `${x.courier}:${x.service}:${x.cost}`), ['jnt:EZ:18000', 'jne:REG:20000', 'jne:YES:40000']); // urut termurah
    assert.equal(seen.ro.filter((r) => r.form).at(-1)!.form!.get('weight'), '800');
    assert.equal((await call('POST', `/orders/${orderId}/shipping`, { destinationId: 5001, destinationLabel: 'x', courier: 'jne', service: 'GRATIS' })).status, 400);
    const applied = await ok('POST', `/orders/${orderId}/shipping`, { destinationId: 5001, destinationLabel: 'KEMAYORAN', courier: 'jne', service: 'REG', cost: 1 });
    assert.equal(applied.shipping, 20000); // bukan "1"
    assert.equal(applied.total, 220000);
    assert.equal(applied.shippingInfo.courier, 'jne');
  });
});

describe('Qrisly: QRIS pembayaran pesanan', () => {
  test('pengaturan, unggah gambar QRIS, webhook URL', async () => {
    assert.equal((await call('POST', `/orders/${orderId}/payment`)).status, 400); // belum dikonfigurasi
    await ok('PUT', '/integrations/qrisly', { apiKey: `qrisly-${KEY}`, env: 'sandbox', baseUrl: mockUrl });
    const g = await call('GET', '/integrations/commerce');
    assert.equal(g.data.qrisly.qrisReady, false);
    assert.match(g.data.qrisly.webhookUrl, /\/hooks\/qrisly\/[A-Za-z0-9_-]{16,}/);
    assert.ok(!g.text.includes(`qrisly-${KEY}`));
    const bad = new FormData(); bad.append('name', 'x'); bad.append('file', new Blob([Buffer.from('bukan gambar')], { type: 'image/png' }), 'x.png');
    assert.equal((await call('POST', '/integrations/qrisly/upload', undefined, { raw: bad })).status, 400);
    const good = new FormData(); good.append('name', 'Toko Uji'); good.append('file', new Blob([PNG], { type: 'image/png' }), 'qris.png');
    const up = await ok('POST', '/integrations/qrisly/upload', undefined, { raw: good });
    assert.equal(up.merchantName, 'Toko Uji Merchant');
    assert.equal((await ok('GET', '/integrations/commerce')).qrisly.qrisReady, true);
  });
  test('buat QR (idempoten), gambar PNG, kirim ke chat', async () => {
    const p = await ok('POST', `/orders/${orderId}/payment`);
    paymentId = p.id;
    assert.equal(p.originalAmount, 220000);
    assert.equal(p.amount, 220003); // kode unik dari penyedia
    assert.equal(p.reused, false);
    assert.equal((await ok('POST', `/orders/${orderId}/payment`)).reused, true);
    const png = await call('GET', `/payments/${paymentId}/qr.png`);
    assert.equal(png.status, 200);
    assert.equal(png.headers.get('content-type'), 'image/png');
    assert.equal(png.data._buf.subarray(1, 4).toString(), 'PNG');
    await ok('POST', `/payments/${paymentId}/send`);
    const msg = await until(async () => (await db.select().from(messages).where(and(eq(messages.conversationId, orderConv), eq(messages.direction, 'out')))).find((m) => m.attachments.length));
    assert.equal(msg.attachments[0]!.mime, 'image/png');
    assert.match(msg.body!, /Rp220\.003/);
    assert.ok(seen.qrisKey.every((k) => k === `qrisly-${KEY}`));
  });
  test('webhook tidak dipercaya: status diverifikasi ke penyedia; lunas → pesanan paid, stok turun, konversi iklan terkirim', async () => {
    // siapkan iklan (Meta & TikTok) sebelum lunas
    await ok('PUT', '/integrations/meta-ads', { accessToken: `meta-${KEY}`, datasetId: '123456789', enabled: true, testEventCode: 'TEST123', baseUrl: mockUrl });
    await ok('PUT', '/integrations/tiktok-ads', { accessToken: `tt-${KEY}`, eventSourceId: 'crm-77', enabled: true, baseUrl: mockUrl });
    const hook = (await ok('GET', '/integrations/commerce')).qrisly.webhookUrl as string;
    const path = new URL(hook).pathname;
    const [pay] = await db.select().from(payments).where(eq(payments.id, paymentId));
    // webhook BOHONG (mengaku paid) sementara penyedia bilang unpaid
    await ok('POST', path, { event: 'payment.success', data: { qris_history_id: pay!.externalId, status: 'paid' } }, { auth: false });
    assert.equal((await db.select().from(payments).where(eq(payments.id, paymentId)))[0]!.status, 'unpaid');
    assert.equal((await db.select().from(orders).where(eq(orders.id, orderId)))[0]!.status, 'confirmed');
    assert.equal((await call('POST', '/hooks/qrisly/tokensalahtokensalah', {}, { auth: false })).status, 404);
    // penyedia benar-benar lunas
    qris.status.set(pay!.externalId, 'paid');
    await ok('POST', path, { event: 'payment.success', data: { qris_history_id: pay!.externalId } }, { auth: false });
    const p2 = (await db.select().from(payments).where(eq(payments.id, paymentId)))[0]!;
    assert.equal(p2.status, 'paid');
    assert.ok(p2.paidAt);
    const o = (await db.select().from(orders).where(eq(orders.id, orderId)))[0]!;
    assert.equal(o.status, 'paid');
    assert.equal((await db.select().from(products).where(eq(products.id, productId)))[0]!.stock, 8);
    await ok('POST', path, { data: { qris_history_id: pay!.externalId } }, { auth: false }); // webhook ulang → tidak ganda
    assert.equal((await db.select().from(products).where(eq(products.id, productId)))[0]!.stock, 8);
    // konversi iklan (kirim asinkron)
    await until(async () => seen.meta.length >= 1 && seen.tiktok.length >= 1);
    const m = seen.meta[0];
    assert.equal(m.body.data[0].event_name, 'Purchase');
    assert.equal(m.body.data[0].event_id, `purchase:${orderId}`);
    assert.equal(m.body.data[0].custom_data.value, 220000);
    assert.equal(m.body.test_event_code, 'TEST123');
    assert.equal(m.q.access_token, `meta-${KEY}`);
    const [c] = await db.select().from(contacts).where(eq(contacts.id, orderContact));
    assert.deepEqual(m.body.data[0].user_data.ph, [sha(c!.phone!)]);
    assert.ok(!JSON.stringify(m.body).includes(c!.phone!), 'nomor telepon tidak boleh keluar mentah');
    assert.equal(seen.tiktok[0]!.token, `tt-${KEY}`);
    assert.equal(seen.tiktok[0]!.body.data[0].event, 'CompletePayment');
    assert.equal(seen.tiktok[0]!.body.event_source_id, 'crm-77');
    // Catatan ditulis setelah platform menjawab, jadi bisa sedikit lebih lambat dari permintaannya
    const readLogs = () => db.select().from(adConversions).where(eq(adConversions.workspaceId, ws));
    await until(async () => (await readLogs()).length >= 2);
    assert.deepEqual((await readLogs()).map((l) => l.status).sort(), ['sent', 'sent']);
  });
});

describe('Integrasi iklan opsional, ROAS', () => {
  test('uji kirim; kegagalan tidak membocorkan token; konfigurasi tersembunyi', async () => {
    const g = await call('GET', '/integrations/ads');
    assert.equal(g.data.meta.enabled, true);
    assert.ok(!g.text.includes(KEY));
    assert.equal((await ok('POST', '/integrations/ads/test', { platform: 'meta' })).ok, true);
    assert.equal(seen.meta.at(-1).body.data[0].event_name, 'Lead');
    qris.failAds = true;
    const bad = await ok('POST', '/integrations/ads/test', { platform: 'meta' });
    assert.equal(bad.ok, false);
    assert.ok(!bad.message.includes(KEY), 'token bocor di pesan galat');
    assert.equal((await ok('POST', '/integrations/ads/test', { platform: 'tiktok' })).ok, false);
    qris.failAds = false;
    assert.equal((await call('PUT', '/integrations/meta-ads', { datasetId: 'bukan-angka' })).status, 400);
    assert.equal((await call('PUT', '/integrations/meta-ads', { baseUrl: 'https://jahat.example' })).status, 200); // diabaikan di runtime (bukan loopback)
  });
  test('biaya iklan: manual + impor CSV (baris salah dilaporkan) + ROAS per platform', async () => {
    const today = new Date().toISOString().slice(0, 10);
    await ok('POST', '/ads/spend', { day: today, platform: 'meta', campaign: 'Promo Des', amount: 50000 });
    await ok('POST', '/ads/spend', { day: today, platform: 'meta', campaign: 'Promo Des', amount: 55000 }); // upsert
    const imp = await ok('POST', '/ads/spend/import', { csv: `tanggal,platform,kampanye,jumlah\n${today},tiktok,Video A,"30000"\n2026-13-45,meta,x,1000\n${today},facebookk,x,1000\n${today};meta;Brand;Rp 20.000\nngawur` });
    assert.equal(imp.imported, 2);
    assert.equal(imp.errorCount, 3);
    // kontak berasal dari iklan CTWA + sudah beli (orderContact) → omzet atribusi Meta
    await db.update(contacts).set({ firstTouch: { type: 'ctwa', sourceId: 'ad1', headline: 'Promo Des', at: new Date().toISOString() } }).where(eq(contacts.id, orderContact));
    const r = await ok('GET', '/analytics/roas?days=7');
    const meta = r.rows.find((x: any) => x.platform === 'meta');
    assert.equal(meta.spend, 75000); // 55.000 (upsert) + 20.000
    assert.equal(meta.revenue, 220000);
    assert.equal(meta.roas, 2.93);
    assert.equal(meta.buyers, 1);
    assert.equal(r.rows.find((x: any) => x.platform === 'tiktok').roas, 0);
    assert.equal(r.totalSpend, 105000);
    assert.equal(r.attributedRevenue, 220000);
    const list = await ok('GET', '/ads/spend?days=7');
    assert.equal(list.length, 3);
    await ok('DELETE', `/ads/spend/${list[0].id}`);
    assert.equal((await ok('GET', '/ads/spend?days=7')).length, 2);
    assert.ok((await ok('GET', '/ads/conversions')).length >= 3);
  });
});

describe('Function Calling AI (mock:tools)', () => {
  let conv = '', phone = '';
  const lastAiText = async () => (await db.select().from(messages).where(and(eq(messages.conversationId, conv), eq(messages.direction, 'out'), eq(messages.senderType, 'ai'))).orderBy(desc(messages.createdAt)))[0];
  const aiCount = async () => (await db.select().from(messages).where(and(eq(messages.conversationId, conv), eq(messages.direction, 'out'), eq(messages.senderType, 'ai')))).length;
  // Percakapan uji panjang: sisipkan balasan staf agar hitungan "balasan AI beruntun" mulai dari nol
  const staffReply = async () => { await db.insert(messages).values({ workspaceId: ws, conversationId: conv, channelId: sim, direction: 'out', senderType: 'user', kind: 'text', body: 'Balasan staf (uji)', deliveryStatus: 'sent' } as never); };
  async function say(text: string, expectNew = true) {
    const before = await aiCount();
    await inbound(phone, text);
    if (expectNew) await until(async () => (await aiCount()) > before).catch(async (e) => { const runs = await db.select().from(automationRuns).where(eq(automationRuns.conversationId, conv)).orderBy(desc(automationRuns.createdAt)).limit(2); throw new Error(`${e.message} :: ${JSON.stringify(runs.map((r) => [r.handler, r.outcome, r.detail]))}`); });
    else await sleep(2500);
  }
  test('mati secara bawaan: permintaan alat dari model diabaikan & percakapan diserahkan ke staf', async () => {
    phone = phoneN(2);
    await inbound(phone, 'Halo kak');
    conv = (await convOf(phone)).id;
    await db.update(conversations).set({ aiMode: 'auto' }).where(eq(conversations.id, conv));
    await say('ongkir ke jakarta', false);
    assert.ok(!/tujuan_id/.test((await lastAiText())?.body ?? '')); // tidak ada balasan berisi hasil alat (paling banyak kalimat jembatan)
    const why = (await db.select().from(messages).where(and(eq(messages.conversationId, conv), eq(messages.isPrivateNote, true))).orderBy(desc(messages.createdAt))).find((m) => /Diserahkan ke manusia/.test(m.body ?? ''));
    assert.match(why!.body!, /Pelanggan menanyakan ongkir, tetapi alat AI .*belum diaktifkan/); // alasan sebenarnya, BUKAN "harga/stok tanpa data"
    assert.ok(!/harga\/stok/.test(why!.body!));
    assert.equal((await db.select().from(conversations).where(eq(conversations.id, conv)))[0]!.aiMode, 'copilot');
    await db.update(conversations).set({ aiMode: 'auto' }).where(eq(conversations.id, conv));
  });
  test('cek ongkir dari hasil alat → balasan memuat pilihan kurir', async () => {
    await setCfg({ 'aitools.enabled': true });
    await say('ongkir ke jakarta 2 kg');
    const t = await until(async () => { const l = await lastAiText(); return /tujuan_id=5001/.test(l?.body ?? '') ? l : null; });
    assert.match(t.body!, /JNE REG/);
    assert.match(t.body!, /Rp20\.000/);
    // catatan run ditulis sesaat setelah pesan tersimpan
    const run = await until(async () => { const r = (await db.select().from(automationRuns).where(eq(automationRuns.conversationId, conv)).orderBy(desc(automationRuns.createdAt)))[0]; return (r?.detail as any)?.tools ? r : null; });
    assert.deepEqual((run.detail as any).tools, [{ name: 'cek_ongkir', ok: true }]);
  });
  test('kasus nyata: 3 kg ke alamat lengkap Jakarta Pusat tanpa produk → langsung hitung ongkir, tanpa handover', async () => {
    await db.update(conversations).set({ aiMode: 'auto' }).where(eq(conversations.id, conv));
    const n = seen.ro.length;
    await say('Cek ongkir bisa nggak ya? Kalau aku berat produk anda 3 kg, kirim ke tempatku Jalan Medan Merdeka Selatan No. 8-9, Jakarta Pusat berapa biayanya');
    const t = await until(async () => { const l = await lastAiText(); return /tujuan_id=5001/.test(l?.body ?? '') && /3000 gram/.test(l?.body ?? '') ? l : null; });
    assert.match(t.body!, /JNE REG[^]*Rp20\.000/);
    assert.equal(seen.ro.slice(n).filter((r) => r.path === '/calculate/domestic-cost').pop()!.form!.get('weight'), '3000');
    assert.equal((await db.select().from(conversations).where(eq(conversations.id, conv)))[0]!.aiMode, 'auto');
  });
  test('data kurang → satu pertanyaan klarifikasi, bukan handover (tanpa berat / tanpa tujuan)', async () => {
    await say('ongkir ke jakarta');
    let t = await until(async () => { const l = await lastAiText(); return /berat paket belum diketahui/.test(l?.body ?? '') ? l : null; });
    assert.match(t.body!, /SATU hal/);
    await say('berapa ongkir kirim paket 2 kg');
    t = await until(async () => { const l = await lastAiText(); return /Tujuan belum diketahui/.test(l?.body ?? '') ? l : null; });
    assert.match(t.body!, /SATU hal/);
    assert.equal((await db.select().from(conversations).where(eq(conversations.id, conv)))[0]!.aiMode, 'auto');
  });
  test('dengan produk: berat dihitung dari katalog (3 × 400 g)', async () => {
    await say('ongkir 3 Produk Uji ke jakarta');
    await until(async () => /tujuan_id=5001\), berat 1200 gram/.test((await lastAiText())?.body ?? '')).catch(async (e) => { throw new Error(`${e.message} :: ${(await lastAiText())?.body}`); });
  });
  test('produk sudah dibahas, ongkir ditanya belakangan tanpa kata "ongkir" → dihitung dari berat produk (1 unit = 400 g)', async () => {
    await staffReply();
    await say('harga Produk Uji berapa?');
    await say('Kalau kirim ke tempatku Jalan Mawar No. 5, Jakarta Pusat berapa biayanya ya totalnya? Aku butuh 1 unit aja');
    await until(async () => /tujuan_id=5001\), berat 400 gram/.test((await lastAiText())?.body ?? '')).catch(async (e) => { throw new Error(`${e.message} :: ${(await lastAiText())?.body}`); });
    assert.equal((await db.select().from(conversations).where(eq(conversations.id, conv)))[0]!.aiMode, 'auto');
  });
  test('regresi: harga/stok sungguhan tanpa data tetap diserahkan; produk yang ada tetap dijawab', async () => {
    await staffReply();
    await say('berapa harga celana ajaib xyz?', false);
    const notes = await db.select().from(messages).where(and(eq(messages.conversationId, conv), eq(messages.isPrivateNote, true))).orderBy(desc(messages.createdAt));
    assert.match(notes.find((m) => /Diserahkan ke manusia/.test(m.body ?? ''))!.body!, /harga\/stok produk tanpa data pendukung/);
    assert.equal((await db.select().from(conversations).where(eq(conversations.id, conv)))[0]!.aiMode, 'copilot');
    await db.update(conversations).set({ aiMode: 'auto' }).where(eq(conversations.id, conv));
    await say('harga Produk Uji berapa?'); // ada di katalog → dijawab AI
    assert.equal((await db.select().from(conversations).where(eq(conversations.id, conv)))[0]!.aiMode, 'auto');
  });
  test('alat ongkir gagal / dimatikan → handover dengan alasan sebenarnya', async () => {
    await staffReply();
    await say('ongkir ke errortest 1 kg', false);
    let notes = await db.select().from(messages).where(and(eq(messages.conversationId, conv), eq(messages.isPrivateNote, true))).orderBy(desc(messages.createdAt));
    assert.match(notes.find((m) => /Diserahkan ke manusia/.test(m.body ?? ''))!.body!, /Alat cek ongkir gagal/);
    await db.update(conversations).set({ aiMode: 'auto' }).where(eq(conversations.id, conv));
    await setCfg({ 'aitools.shipping': false });
    await staffReply();
    // produk cocok di katalog tidak boleh menutupi alasan sebenarnya (alat ongkir mati)
    await say('Kalau kirim ke tempatku Jalan Mawar No. 5, Jakarta Pusat berapa biayanya ya totalnya? Aku butuh 1 unit Produk Uji', false);
    await db.update(conversations).set({ aiMode: 'auto' }).where(eq(conversations.id, conv));
    await say('ongkir ke jakarta 1 kg', false);
    notes = await db.select().from(messages).where(and(eq(messages.conversationId, conv), eq(messages.isPrivateNote, true))).orderBy(desc(messages.createdAt));
    assert.match(notes.find((m) => /Diserahkan ke manusia/.test(m.body ?? ''))!.body!, /alat cek ongkir dimatikan/);
    await db.update(conversations).set({ aiMode: 'auto' }).where(eq(conversations.id, conv));
    await setCfg({ 'aitools.shipping': true });
  });
  test('buat pesanan: terkunci sampai diizinkan; harga dari katalog; batas nilai; ongkir diterapkan ulang oleh server', async () => {
    const countOrders = async () => (await db.select().from(orders).where(eq(orders.conversationId, conv))).length;
    await say('pesan 1 Produk Uji', false); // createOrder masih mati → alat tak tersedia
    assert.equal(await countOrders(), 0);
    await setCfg({ 'aitools.createOrder': true, 'aitools.maxOrderValue': 50000 });
    await say('pesan 1 Produk Uji', false); // Rp100.000 > batas Rp50.000 → serah ke manusia, tanpa pesanan
    assert.equal(await countOrders(), 0);
    assert.equal((await db.select().from(conversations).where(eq(conversations.id, conv)))[0]!.aiMode, 'copilot');
    await db.update(conversations).set({ aiMode: 'auto' }).where(eq(conversations.id, conv));
    await setCfg({ 'aitools.maxOrderValue': 5000000 });
    await say('pesan 3 Produk Uji, tujuan_id=5001 kurir=jne layanan=REG');
    const o = await until(async () => (await db.select().from(orders).where(eq(orders.conversationId, conv)))[0]);
    assert.equal(o.subtotal, 300000); // 3 × Rp100.000 dari katalog
    assert.equal(o.shipping, 20000);
    assert.equal(o.total, 320000);
    assert.equal(o.status, 'confirmed');
    assert.equal(o.shippingInfo?.weightGram, 1200); // 3 × 400 g
    assert.equal(o.notes, 'Dibuat otomatis oleh AI dari percakapan');
    assert.equal(await countOrders(), 1);
  });
  test('kirim QRIS lewat AI hanya bila diizinkan; sekali per pesanan aktif', async () => {
    await say('kirim qris', false);
    assert.equal((await db.select().from(payments).where(eq(payments.workspaceId, ws))).filter((p) => p.conversationId === conv).length, 0); // belum diizinkan
    await setCfg({ 'aitools.sendPayment': true });
    await say('kirim qris');
    const p = await until(async () => (await db.select().from(payments).where(eq(payments.conversationId, conv)))[0]);
    assert.equal(p.originalAmount, 320000);
    const qrMsg = await until(async () => (await db.select().from(messages).where(and(eq(messages.conversationId, conv), eq(messages.senderType, 'ai')))).find((m) => m.attachments.length));
    assert.equal(qrMsg.attachments[0]!.mime, 'image/png');
  });
});

describe('Alat HTTP kustom (admin)', () => {
  test('daftar, validasi, tanpa kebocoran header, tidak bisa menembak alamat internal', async () => {
    assert.equal((await call('POST', '/ai/tools', { name: 'Salah Nama', description: 'cek stok gudang pusat', url: 'https://api.example.test/x' })).status, 400);
    assert.equal((await call('POST', '/ai/tools', { name: 'cek_stok', description: 'pendek', url: 'https://api.example.test/x' })).status, 400);
    const t = await ok('POST', '/ai/tools', { name: 'cek_stok', description: 'Cek stok gudang pusat berdasarkan SKU', method: 'GET', url: `${mockUrl}/stok/{sku}`, params: [{ name: 'sku', type: 'string', required: true, description: 'kode' }], headers: { Authorization: 'Bearer rahasia-gudang-123' } });
    assert.equal(t.hasHeaders, true);
    const list = await call('GET', '/ai/tools');
    assert.ok(!list.text.includes('rahasia-gudang-123'));
    assert.equal((await call('POST', '/ai/tools', { name: 'cek_stok', description: 'Cek stok gudang pusat berdasarkan SKU', url: 'https://x.example.test' })).status, 409);
    const r = await ok('POST', `/ai/tools/${t.id}/test`, { args: { sku: 'A1' } }); // loopback diblokir kebijakan egress → galat terkendali, bukan 500
    assert.equal(r.ok, false);
    assert.equal((await ok('POST', `/ai/tools/${t.id}/test`, { args: {} })).ok, false); // argumen wajib
    await ok('DELETE', `/ai/tools/${t.id}`);
    assert.equal((await ok('GET', '/ai/tools')).length, 0);
  });
});
