/**
 * Fase 30 (ADR-0038) lewat API HTTP: Live Chat Website, Tracker + funnel, Tiket, Agen spesialis, impor berkas KB.
 * Simulator + AI mock; tanpa pengiriman ke pelanggan nyata. Data uji dibersihkan di akhir.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { aiSources, appSettings, channelMembers, channels, contacts, conversations, createDb, kbDocuments, messages, orders, ticketEvents, tickets, trackerEvents, users, workspaces } from '@omni/db';
import { hashPassword } from '@omni/server';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
let ws = '';
let sim = '';
let userId = '';
let cookie = '';

async function call(method: string, path: string, body?: unknown, opts: { auth?: boolean; headers?: Record<string, string>; raw?: BodyInit } = {}) {
  const res = await fetch(`${BASE}${path.startsWith('/livechat') || (path.startsWith('/tracker/') && path !== '/tracker/config') ? '' : '/api'}${path}`, {
    method,
    headers: { ...(opts.auth === false ? {} : { cookie }), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers },
    body: opts.raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let data: any = {};
  try { data = JSON.parse(text); } catch { data = { _text: text }; }
  return { status: res.status, data, headers: res.headers };
}
async function ok(method: string, path: string, body?: unknown, opts = {}) {
  const r = await call(method, path, body, opts);
  assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
  return r.data;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v as T; if (Date.now() > end) throw new Error('timeout menunggu kondisi'); await sleep(200); }
}
const phoneN = (n: number) => `62856${String(Date.now() % 100_000).padStart(5, '0')}${n}`;
const inbound = (phone: string, text: string) => ok('POST', '/simulator/inbound', { channelId: sim, phone, name: 'Pelanggan Uji', text });
const convOf = (phone: string) => until(async () => {
  const [c] = await db.select({ id: conversations.id }).from(conversations).innerJoin(contacts, eq(contacts.id, conversations.contactId)).where(and(eq(conversations.workspaceId, ws), eq(contacts.phone, phone)));
  return c?.id;
});

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-wave2-${tag}` }).returning();
  ws = w!.id;
  // Uji ini bukan tentang kebijakan kontak baru (ADR-0040): pakai perilaku "otomatis" agar kontak langsung dibuat
  await db.insert(appSettings).values({ workspaceId: ws, key: 'contacts.newFromChat', value: 'auto' });
  const email = `w2-${tag}@example.test`;
  const [u] = await db.insert(users).values({ workspaceId: ws, name: 'Penguji', email, role: 'admin', passwordHash: await hashPassword(password) }).returning();
  userId = u!.id;
  const [c] = await db.insert(channels).values({ workspaceId: ws, type: 'simulator', name: 'Simulator uji', connStatus: 'connected', settings: {} }).returning();
  sim = c!.id;
  await db.insert(channelMembers).values({ channelId: sim, userId });
  await db.insert(aiSources).values({ workspaceId: ws, sourceType: 'custom_endpoint', adapterKind: 'mock', connectorKind: 'custom_endpoint', name: 'Mock', modelId: 'mock', purposes: ['copilot', 'autopilot', 'extract', 'summarize'] });
  const login = await call('POST', '/auth/login', { email, password }, { auth: false });
  cookie = login.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
});
after(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await client.end();
});

describe('Live Chat Website', () => {
  let chId = '';
  let vid = '';
  let token = '';
  test('buat channel web, snippet & widget.js, konfigurasi tersimpan', async () => {
    const ch = await ok('POST', '/channels', { type: 'web', name: 'Web uji' });
    chId = ch.id;
    assert.equal(ch.connStatus, 'connected');
    const cfg = await ok('GET', `/channels/${chId}/livechat`);
    assert.match(cfg.snippet, new RegExp(`/livechat/${chId}/widget\\.js`));
    assert.equal(cfg.config.position, 'right');
    await ok('PATCH', `/channels/${chId}`, { settings: { livechat: { title: 'Halo Uji', color: '#112233', requireName: true } } });
    assert.equal((await ok('GET', `/channels/${chId}/livechat`)).config.title, 'Halo Uji');
    const js = await call('GET', `/livechat/${chId}/widget.js`, undefined, { auth: false });
    assert.match(js.data._text, /omni-livechat/);
    assert.match(js.data._text, new RegExp(chId));
    assert.equal(js.headers.get('access-control-allow-origin'), '*');
    assert.equal((await call('GET', '/livechat/00000000-0000-0000-0000-000000000000/widget.js', undefined, { auth: false })).data._text.includes('tidak ditemukan'), true);
    assert.equal((await call('GET', `/channels/${sim}/livechat`)).status, 404); // bukan channel web
  });
  test('sesi anonim → kirim pesan → kontak & percakapan terbentuk; token palsu ditolak', async () => {
    vid = randomUUID();
    // jejak tracker anonim sebelum chat
    await db.insert(trackerEvents).values({ workspaceId: ws, visitorId: vid, event: 'pageview', path: '/promo', source: 'ads' });
    const s = await ok('POST', `/livechat/${chId}/session`, { visitorId: vid }, { auth: false });
    assert.equal(s.visitorId, vid);
    assert.equal(s.config.title, 'Halo Uji');
    assert.deepEqual(s.messages, []);
    token = s.token;
    assert.equal((await call('POST', `/livechat/${chId}/messages`, { token: `${vid}.salah`, text: 'hai' }, { auth: false })).status, 401);
    assert.equal((await call('POST', `/livechat/${chId}/messages`, { token, text: '   ' }, { auth: false })).status, 400);
    await ok('POST', `/livechat/${chId}/messages`, { token, text: 'Halo, ada promo?', name: 'Budi Web', email: 'budi@example.test', pageUrl: 'https://toko.test/promo' }, { auth: false });
    const [c] = await until(async () => { const r = await db.select().from(contacts).where(and(eq(contacts.workspaceId, ws), eq(contacts.name, 'Budi Web'))); return r[0] ? r : null; });
    assert.equal(c!.email, 'budi@example.test');
    const trk = await db.select().from(trackerEvents).where(and(eq(trackerEvents.workspaceId, ws), eq(trackerEvents.visitorId, vid)));
    assert.equal(trk[0]!.contactId, c!.id); // jejak tracker tertaut ke kontak
    const cid = await until(async () => (await db.select({ id: conversations.id }).from(conversations).where(eq(conversations.contactId, c!.id)))[0]?.id);
    // balasan staf muncul lewat polling; catatan privat tidak
    await db.insert(messages).values({ workspaceId: ws, channelId: chId, conversationId: cid, direction: 'out', senderType: 'user', senderId: userId, kind: 'text', body: 'Ada diskon 10%', deliveryStatus: 'sent' } as any);
    await db.insert(messages).values({ workspaceId: ws, channelId: chId, conversationId: cid, direction: 'out', senderType: 'user', senderId: userId, kind: 'text', body: 'RAHASIA internal', isPrivateNote: true, deliveryStatus: 'sent' } as any);
    const p = await ok('GET', `/livechat/${chId}/messages?token=${encodeURIComponent(token)}`, undefined, { auth: false });
    assert.deepEqual(p.messages.map((m: any) => m.text), ['Ada diskon 10%']);
    assert.equal(p.messages[0].from, 'staff');
    const after = await ok('GET', `/livechat/${chId}/messages?token=${encodeURIComponent(token)}&after=${encodeURIComponent(p.messages[0].at)}`, undefined, { auth: false });
    assert.equal(after.messages.length, 0);
    const again = await ok('POST', `/livechat/${chId}/session`, { visitorId: vid }, { auth: false }); // riwayat dipulihkan
    assert.ok(again.messages.length >= 2);
    assert.ok(!JSON.stringify(again).includes('RAHASIA'));
    assert.equal((await call('GET', `/livechat/${chId}/messages?token=bad`, undefined, { auth: false })).status, 401);
  });
  test('batas origin: origin asing ditolak, origin terdaftar lolos; preflight', async () => {
    await ok('PATCH', `/channels/${chId}`, { settings: { livechat: { allowedOrigins: ['https://toko.test'] } } });
    assert.equal((await call('POST', `/livechat/${chId}/session`, {}, { auth: false, headers: { origin: 'https://jahat.test' } })).status, 403);
    const good = await call('POST', `/livechat/${chId}/session`, {}, { auth: false, headers: { origin: 'https://toko.test' } });
    assert.equal(good.status, 200);
    assert.equal(good.headers.get('access-control-allow-origin'), 'https://toko.test');
    const pre = await call('OPTIONS', `/livechat/${chId}/messages`, undefined, { auth: false, headers: { origin: 'https://toko.test' } });
    assert.equal(pre.status, 204);
  });
});

describe('Tracker & funnel', () => {
  test('kunci, skrip, event terklasifikasi, event kustom tervalidasi, funnel', async () => {
    const cfg = await ok('GET', '/tracker/config');
    assert.match(cfg.snippet, /\/tracker\/[A-Za-z0-9_-]{20}\.js/);
    assert.equal((await ok('GET', '/tracker/config')).key, cfg.key); // stabil
    const js = await call('GET', `/tracker/${cfg.key}.js`, undefined, { auth: false });
    assert.match(js.data._text, /omni_vid/);
    assert.match(js.data._text, /data-omni-cta/);
    assert.match((await call('GET', '/tracker/ABCDEFGHIJKLMNOPQRST.js', undefined, { auth: false })).data._text, /tidak ditemukan/);
    const v1 = randomUUID();
    const v2 = randomUUID();
    const send = (body: unknown, key = cfg.key) => call('POST', `/tracker/${key}/e`, undefined, { auth: false, headers: { 'content-type': 'text/plain' }, raw: JSON.stringify(body) });
    assert.equal((await send({ vid: v1, event: 'pageview', url: 'https://toko.test/promo?utm_source=ig&utm_medium=cpc&utm_campaign=des' })).status, 200);
    assert.equal((await send({ vid: v1, event: 'cta_click', url: 'https://toko.test/promo', props: { label: 'Beli' } })).status, 200);
    assert.equal((await send({ vid: v2, event: 'pageview', url: 'https://toko.test/', referrer: 'https://chatgpt.com/' })).status, 200);
    assert.equal((await send({ vid: v1, event: 'order_completed', props: { nilai: 150000, vip: true } })).status, 200);
    assert.equal((await send({ vid: v1, event: 'Salah Nama' })).status, 400);
    assert.equal((await send({ vid: v1, event: 'x_event', props: Object.fromEntries(Array.from({ length: 11 }, (_, i) => ['p' + i, i])) })).status, 400);
    assert.equal((await send({ vid: 'bukan-uuid', event: 'pageview' })).status, 400);
    assert.equal((await send({ vid: v1, event: 'pageview' }, 'ABCDEFGHIJKLMNOPQRST')).status, 404);
    const rows = await db.select().from(trackerEvents).where(and(eq(trackerEvents.workspaceId, ws), eq(trackerEvents.visitorId, v1)));
    assert.equal(rows.find((r) => r.event === 'pageview')!.source, 'ads');
    assert.equal(rows.find((r) => r.event === 'pageview')!.utm.campaign, 'des');
    assert.equal((await db.select().from(trackerEvents).where(and(eq(trackerEvents.workspaceId, ws), eq(trackerEvents.visitorId, v2))))[0]!.source, 'ai');
    // v1 menjadi pembeli: tautkan ke kontak dgn pesanan dibayar
    const phone = phoneN(1);
    await inbound(phone, 'halo');
    await convOf(phone);
    const [c] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.workspaceId, ws), eq(contacts.phone, phone)));
    await db.update(trackerEvents).set({ contactId: c!.id }).where(and(eq(trackerEvents.workspaceId, ws), eq(trackerEvents.visitorId, v1)));
    await db.insert(orders).values({ workspaceId: ws, number: `T-${tag}`, contactId: c!.id, status: 'paid', total: 150000, subtotal: 150000 });
    const f = await ok('GET', '/analytics/funnel?days=7');
    const n = Object.fromEntries(f.steps.map((s: any) => [s.key, s.n]));
    assert.ok(n.visitors >= 3, JSON.stringify(n)); // v1, v2, + pengunjung live chat
    assert.ok(n.engaged >= 1 && n.chatted >= 2 && n.buyers >= 1, JSON.stringify(n));
    assert.ok(f.bySource.some((s: any) => s.source === 'ai'));
    assert.ok(f.events.some((e: any) => e.event === 'order_completed'));
    assert.ok(f.topPages.some((p: any) => p.path === '/promo'));
  });
});

describe('Tiket & komplain', () => {
  test('komplain → tiket otomatis (sekali per percakapan), eskalasi prioritas, riwayat', async () => {
    const phone = phoneN(2);
    await inbound(phone, 'Halo kak, mau tanya jam buka');
    const convId = await convOf(phone);
    await sleep(800);
    assert.equal((await db.select().from(tickets).where(eq(tickets.conversationId, convId))).length, 0); // bukan komplain
    await inbound(phone, 'Barang saya belum sampai, saya kecewa');
    const t = await until(async () => (await db.select().from(tickets).where(eq(tickets.conversationId, convId)))[0]);
    assert.equal(t.priority, 'high');
    assert.equal(t.source, 'auto');
    assert.equal(t.status, 'open');
    assert.ok(t.dueAt && t.dueAt.getTime() > Date.now());
    await inbound(phone, 'Kalau begini saya minta refund dan lapor');
    await until(async () => (await db.select().from(tickets).where(eq(tickets.id, t.id)))[0]!.priority === 'urgent');
    assert.equal((await db.select().from(tickets).where(eq(tickets.conversationId, convId))).length, 1); // tidak ganda
    const detail = await ok('GET', `/tickets/${t.id}`);
    assert.match(detail.number, /^TKT-\d{4}$/);
    assert.ok(detail.events.some((e: any) => e.type === 'priority'));
    // tertaut di percakapan
    assert.equal((await ok('GET', `/conversations/${convId}/tickets`)).length, 1);
  });
  test('ubah status/penanggung jawab, komentar, selesai → tiket baru bisa dibuat lagi', async () => {
    const [t] = await db.select().from(tickets).where(eq(tickets.workspaceId, ws));
    const p = await ok('PATCH', `/tickets/${t!.id}`, { status: 'in_progress', assigneeId: userId });
    assert.equal(p.status, 'in_progress');
    await ok('POST', `/tickets/${t!.id}/comments`, { text: 'Sudah dihubungi kurir' });
    const done = await ok('PATCH', `/tickets/${t!.id}`, { status: 'resolved' });
    assert.ok(done.resolvedAt);
    assert.equal((await call('PATCH', `/tickets/${t!.id}`, {})).status, 400);
    assert.equal((await call('PATCH', `/tickets/${t!.id}`, { assigneeId: randomUUID() })).status, 400);
    const ev = (await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t!.id))).map((e) => e.type);
    assert.deepEqual([...new Set(ev)].sort(), ['assign', 'comment', 'created', 'priority', 'status'].sort());
    const s = await ok('GET', '/tickets/summary');
    assert.ok(s.resolved >= 1);
    const list = await ok('GET', '/tickets?status=resolved');
    assert.equal(list[0].id, t!.id);
    assert.equal((await ok('GET', '/tickets?status=active')).some((x: any) => x.id === t!.id), false);
    // komplain baru di percakapan yang sama setelah tiket selesai → tiket baru
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, t!.conversationId!));
    const [ct] = await db.select().from(contacts).where(eq(contacts.id, conv!.contactId));
    await inbound(ct!.phone!, 'Barang rusak lagi!');
    await until(async () => (await db.select().from(tickets).where(eq(tickets.conversationId, conv!.id))).length === 2);
  });
  test('tiket manual; pengaturan otomatis dapat dimatikan', async () => {
    const m = await ok('POST', '/tickets', { title: 'Permintaan faktur', category: 'permintaan', priority: 'normal' });
    assert.equal(m.source, 'manual');
    assert.equal(m.assigneeId, userId);
    assert.equal((await call('POST', '/tickets', { title: 'x' })).status, 400);
    await ok('PATCH', '/settings/config', { values: { 'ticket.autoCreate': false } });
    const phone = phoneN(3);
    await inbound(phone, 'Ini penipuan!');
    const convId = await convOf(phone);
    await sleep(1200);
    assert.equal((await db.select().from(tickets).where(eq(tickets.conversationId, convId))).length, 0);
    await ok('PATCH', '/settings/config', { values: { 'ticket.autoCreate': true } });
    assert.equal((await call('GET', '/tickets/not-a-uuid')).status, 404);
  });
});

describe('Agen AI spesialis', () => {
  test('CRUD, validasi pemicu & referensi, pencocokan', async () => {
    assert.equal((await call('POST', '/ai/agents', { name: 'Tanpa pemicu' })).status, 400);
    assert.equal((await call('POST', '/ai/agents', { name: 'Doc ngawur', keywords: ['harga'], kbDocumentIds: [randomUUID()] })).status, 400);
    const [doc] = await db.insert(kbDocuments).values({ workspaceId: ws, kind: 'faq', title: 'Harga', body: 'Paket A Rp 100.000', status: 'published', publishedBody: 'Paket A Rp 100.000' }).returning();
    const a = await ok('POST', '/ai/agents', { name: 'Sales Uji', role: 'sales', persona: 'Penjual ramah', keywords: ['harga', 'stok'], kbDocumentIds: [doc!.id], priority: 10 });
    const b = await ok('POST', '/ai/agents', { name: 'Support Uji', role: 'support', intents: ['komplain_teknis'], priority: 20 });
    assert.equal((await ok('POST', '/ai/agents/match', { text: 'berapa HARGA?' })).agent.name, 'Sales Uji');
    assert.equal((await ok('POST', '/ai/agents/match', { text: 'tolong', intent: 'komplain_teknis' })).agent.name, 'Support Uji');
    assert.equal((await ok('POST', '/ai/agents/match', { text: 'selamat pagi' })).fallback, true);
    await ok('PUT', `/ai/agents/${a.id}`, { ...a, active: false });
    assert.equal((await ok('POST', '/ai/agents/match', { text: 'berapa harga' })).fallback, true);
    assert.equal((await ok('GET', '/ai/agents')).length, 2);
    await ok('DELETE', `/ai/agents/${b.id}`);
    assert.equal((await ok('GET', '/ai/agents')).length, 1);
    assert.equal((await ok('GET', '/ai/agents/meta')).intents.includes('produk'), true);
  });
});

describe('Impor berkas pengetahuan', () => {
  const upload = (name: string, data: Buffer) => { const f = new FormData(); f.append('file', new Blob([data]), name); return call('POST', '/ai/kb/import-file', undefined, { raw: f }); };
  test('TXT → dokumen draft; format asing & kosong ditolak', async () => {
    const r = await upload('Kebijakan Retur.txt', Buffer.from('Retur diterima maksimal 7 hari setelah barang diterima dengan kondisi utuh.'));
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.kind, 'file');
    assert.equal(r.data.status, 'draft');
    assert.equal(r.data.title, 'Kebijakan Retur');
    const [d] = await db.select().from(kbDocuments).where(eq(kbDocuments.id, r.data.id));
    assert.match(d!.body, /Retur diterima/);
    assert.equal((await upload('virus.exe', Buffer.from('MZ....'))).status, 400);
    assert.equal((await upload('kosong.txt', Buffer.from('hi'))).status, 400);
    assert.equal((await call('POST', '/ai/kb/import-file', undefined, { raw: new FormData() })).status >= 400, true);
  });
});
