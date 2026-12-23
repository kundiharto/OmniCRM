/**
 * API publik /api/v1 + webhook v1 + serah terima AI (ADR-0049) lewat HTTP. Workspace sementara, channel simulator/custom,
 * AI mock; tidak ada pengiriman ke pelanggan nyata. Perlu WEBHOOK_EGRESS_MODE=open untuk uji pengiriman webhook ke localhost.
 */
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { aiSources, apiKeys, appSettings, assignmentLog, channelMembers, channels, contacts, conversations, createDb, messages, pipelineStages, pipelines, users, webhookDeliveries, webhooks, workspaces } from '@omni/db';
import { hashPassword, newToken, sha256 } from '@omni/server';
import { API_V1_SCOPE_KEYS } from '@omni/shared';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
interface W { ws: string; user: string; email: string; sim: string; custom: string; stages: string[]; key: string; cookie: string }
let A: W;
let B: W;
let hook: Server;
let hookUrl = '';
const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
let failNext = 0;
let seq = 0;
const phone = () => `+62857${String(Date.now() % 1_000_000).padStart(6, '0')}${String(seq++).padStart(2, '0')}`;

async function makeKey(w: { ws: string; user: string }, scopes: string[] = [...API_V1_SCOPE_KEYS], extra: Partial<typeof apiKeys.$inferInsert> = {}) {
  const key = `omni_live_${newToken(24)}`;
  const [row] = await db.insert(apiKeys).values({ workspaceId: w.ws, name: 'Uji', prefix: key.slice(0, 16), hash: sha256(key), scopes, rateLimitPerMinute: 1200, createdBy: w.user, ...extra }).returning();
  return { key, id: row!.id };
}
async function api(method: string, path: string, body?: unknown, o: { key?: string | null; headers?: Record<string, string> } = {}) {
  const key = o.key === undefined ? A.key : o.key;
  const res = await fetch(`${BASE}/api/v1${path}`, { method, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(path === '/messages' ? { 'idempotency-key': `uji-${newToken(9)}` } : {}), ...o.headers }, body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined });
  return { status: res.status, headers: res.headers, json: (await res.json()) as any };
}
async function good(method: string, path: string, body?: unknown, o = {}) {
  const r = await api(method, path, body, o);
  assert.ok(r.status >= 200 && r.status < 300, `${method} ${path} → ${r.status} ${JSON.stringify(r.json).slice(0, 400)}`);
  assert.ok(r.json.meta.request_id);
  assert.equal(r.headers.get('x-request-id'), r.json.meta.request_id);
  return r.json.data;
}
const ui = (w: W, method: string, path: string, body?: unknown) => fetch(`${BASE}/api${path}`, { method, headers: { cookie: w.cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v as T; if (Date.now() > end) throw new Error('timeout menunggu kondisi'); await sleep(150); }
}
const eventOf = (event: string, match: (d: any) => boolean = () => true) => until(() => received.map((r) => ({ ...r, json: JSON.parse(r.body) })).find((r) => r.json.event === event && match(r.json.data)));

async function setup(name: string): Promise<W> {
  const [w] = await db.insert(workspaces).values({ name: `__uji-v1-${name}-${tag}` }).returning();
  const ws = w!.id;
  await db.insert(appSettings).values({ workspaceId: ws, key: 'contacts.newFromChat', value: 'auto' });
  const email = `v1-${name}-${tag}@example.test`;
  const [u] = await db.insert(users).values({ workspaceId: ws, name: `Rina ${name}`, email, role: 'admin', passwordHash: await hashPassword(password) }).returning();
  const [sim, custom] = await db.insert(channels).values([{ workspaceId: ws, type: 'simulator' as const, name: 'Simulator uji', connStatus: 'connected' as const, settings: {} }, { workspaceId: ws, type: 'custom' as const, name: 'Aplikasi uji', connStatus: 'connected' as const, settings: {} }]).returning();
  await db.insert(channelMembers).values([sim!, custom!].map((c) => ({ channelId: c.id, userId: u!.id })));
  await db.insert(aiSources).values({ workspaceId: ws, sourceType: 'custom_endpoint', adapterKind: 'mock', connectorKind: 'custom_endpoint', name: 'Mock', modelId: 'mock', purposes: ['copilot', 'autopilot', 'extract', 'summarize'] });
  const [p] = await db.insert(pipelines).values({ workspaceId: ws, name: 'Penjualan', isDefault: true }).returning();
  const st = await db.insert(pipelineStages).values((['open', 'open', 'won'] as const).map((kind, i) => ({ workspaceId: ws, pipelineId: p!.id, name: ['Baru', 'Negosiasi', 'Menang'][i]!, kind, position: i }))).returning();
  const login = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  return { ws, user: u!.id, email, sim: sim!.id, custom: custom!.id, stages: st.map((s) => s.id), key: (await makeKey({ ws, user: u!.id })).key, cookie: login.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ') };
}

before(async () => {
  [A, B] = await Promise.all([setup('a'), setup('b')]);
  hook = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (failNext > 0) { failNext--; res.writeHead(503).end('sibuk'); return; }
      received.push({ headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => hook.listen(0, '127.0.0.1', r));
  hookUrl = `http://127.0.0.1:${(hook.address() as AddressInfo).port}/omni`;
});
after(async () => {
  hook?.close();
  for (const w of [A, B]) if (w) await db.delete(workspaces).where(eq(workspaces.id, w.ws));
  await client.end();
});

describe('autentikasi, scope, dan format respons', () => {
  test('health tanpa kunci; tanpa kunci/kunci palsu/dicabut/kedaluwarsa → 401', async () => {
    assert.equal((await api('GET', '/health', undefined, { key: null })).status, 200);
    const none = await api('GET', '/me', undefined, { key: null });
    assert.equal(none.status, 401);
    assert.equal(none.json.error.code, 'unauthorized');
    assert.ok(none.json.request_id);
    assert.equal((await api('GET', '/me', undefined, { key: 'omni_live_palsu' })).status, 401);
    for (const extra of [{ revokedAt: new Date() }, { expiresAt: new Date(Date.now() - 1000) }]) assert.equal((await api('GET', '/me', undefined, { key: (await makeKey(A, ['contacts:read'], extra)).key })).status, 401);
  });
  test('Bearer & X-API-Key diterima; sesi login staf tidak berlaku di /api/v1', async () => {
    assert.equal((await good('GET', '/me')).workspace_id, A.ws);
    assert.equal((await api('GET', '/me', undefined, { key: null, headers: { 'x-api-key': A.key } })).status, 200);
    assert.equal((await api('GET', '/me', undefined, { key: null, headers: { cookie: A.cookie } })).status, 401);
  });
  test('scope kurang → 403; IP di luar daftar → 403', async () => {
    const { key } = await makeKey(A, ['contacts:read']);
    assert.equal((await api('GET', '/contacts', undefined, { key })).status, 200);
    const r = await api('POST', '/contacts', { name: 'X', phone_e164: phone() }, { key });
    assert.equal(r.status, 403);
    assert.deepEqual([r.json.error.code, r.json.error.details.required_scope], ['insufficient_scope', 'contacts:write']);
    assert.equal((await api('GET', '/me', undefined, { key: (await makeKey(A, [], { ipAllowlist: ['203.0.113.9'] })).key })).status, 403);
  });
  test('izin peran pembuat kunci tetap berlaku walau scope lengkap', async () => {
    const [agent] = await db.insert(users).values({ workspaceId: A.ws, name: 'Agen', email: `ag-${tag}@example.test`, role: 'agent', passwordHash: await hashPassword(password) }).returning();
    const { key } = await makeKey({ ws: A.ws, user: agent!.id });
    assert.equal((await api('GET', '/audit-logs', undefined, { key })).status, 403);
    assert.equal((await api('GET', '/webhooks', undefined, { key })).status, 403);
    assert.equal((await good('GET', '/channels', undefined, { key })).length, 0, 'agen tanpa akses channel tidak melihat channel');
  });
  test('field tak dikenal → 422, JSON rusak → 400, ID salah format → 404, endpoint tak ada → 404', async () => {
    const r = await api('POST', '/contacts', { nama: 'X', phone_e164: '0812' });
    assert.equal(r.status, 422);
    assert.ok(r.json.error.details.some((d: any) => /nama/.test(d.message)));
    assert.ok(r.json.error.details.some((d: any) => d.path === 'phone_e164'));
    assert.equal((await api('POST', '/contacts', '{rusak')).status, 400);
    assert.equal((await api('GET', '/contacts/bukan-uuid')).status, 404);
    assert.equal((await api('GET', '/tidak-ada')).json.error.code, 'not_found');
    assert.equal((await api('GET', '/contacts?halaman=2')).status, 422);
  });
  test('batas permintaan → 429 + Retry-After', async () => {
    const { key } = await makeKey(A, ['contacts:read'], { rateLimitPerMinute: 10 });
    // Bila menit berganti di tengah uji, putaran berikutnya tetap melewati batas
    let last = await api('GET', '/me', undefined, { key });
    for (let i = 0; i < 25 && last.status !== 429; i++) last = await api('GET', '/me', undefined, { key });
    assert.equal(last.status, 429);
    assert.equal(last.json.error.code, 'rate_limited');
    assert.ok(Number(last.headers.get('retry-after')) >= 1);
    assert.equal(last.headers.get('x-ratelimit-limit'), '10');
    assert.equal(last.headers.get('x-ratelimit-remaining'), '0');
  });
});

describe('isolasi antar-workspace', () => {
  test('data workspace B tidak terbaca/terubah dengan kunci A', async () => {
    const c = await good('POST', '/contacts', { name: 'Milik B', phone_e164: phone(), external_id: 'B-1' }, { key: B.key });
    const inb = await good('POST', `/channels/custom/${B.custom}/inbound`, { external_id: 'x-1', from: { identifier: 'b1' }, text: 'halo' }, { key: B.key });
    const d = await good('POST', '/deals', { contact_id: c.id, stage_id: B.stages[0] }, { key: B.key });
    for (const [m, p, b] of [['GET', `/contacts/${c.id}`], ['PATCH', `/contacts/${c.id}`, { name: 'Z' }], ['DELETE', `/contacts/${c.id}`, {}], ['GET', `/contacts/${c.id}/timeline`], ['GET', `/conversations/${inb.conversation_id}`], ['GET', `/conversations/${inb.conversation_id}/messages`], ['GET', `/messages/${inb.message_id}`], ['POST', `/conversations/${inb.conversation_id}/handover`, {}], ['GET', `/deals/${d.id}`], ['POST', `/deals/${d.id}/move-stage`, { stage_id: A.stages[0] }], ['GET', `/channels/${B.sim}`], ['POST', `/channels/custom/${B.custom}/inbound`, { external_id: 'x-2', from: { identifier: 'b1' }, text: 'halo' }], ['POST', '/messages', { conversation_id: inb.conversation_id, text: 'halo' }], ['POST', '/deals', { contact_id: c.id, stage_id: A.stages[0] }]] as [string, string, unknown?][]) {
      const r = await api(m, p, b);
      assert.ok([403, 404].includes(r.status), `${m} ${p} → ${r.status}`);
    }
    assert.equal((await good('GET', '/contacts?external_id=B-1')).length, 0);
    assert.equal((await good('GET', `/contacts/${c.id}`, undefined, { key: B.key })).name, 'Milik B');
  });
});

describe('kontak, deal, tiket, pesanan', () => {
  let contact: any;
  test('buat, bentrok 409, upsert, saring, ubah, tag', async () => {
    const p = phone();
    contact = await good('POST', '/contacts', { external_id: 'CUST-1', name: 'Budi Santoso', phone_e164: p, tags: ['Reseller'], address: { region_code: '32.73.02', postal_code: '40135' } });
    assert.equal(contact.phone_e164, p);
    assert.deepEqual(contact.tags, ['Reseller']);
    assert.equal(contact.address.region_code, '32.73.02');
    assert.match(contact.deep_link, new RegExp(contact.id));
    const dup = await api('POST', '/contacts', { phone_e164: p });
    assert.deepEqual([dup.status, dup.json.error.details.contact_id], [409, contact.id]);
    const up = await good('POST', '/contacts/upsert', { phone_e164: p, company: 'Toko Maju' });
    assert.deepEqual([up.created, up.contact.id, up.contact.company, up.contact.name], [false, contact.id, 'Toko Maju', 'Budi Santoso']);
    assert.equal((await good('POST', '/contacts/upsert', { external_id: 'CUST-2', name: 'Siti' })).created, true);
    const list = await api('GET', '/contacts?external_id=CUST-1');
    assert.deepEqual([list.json.data.length, list.json.meta.pagination.total, list.json.meta.pagination.has_more], [1, 1, false]);
    assert.equal((await good('GET', '/contacts?tag=reseller')).length, 1);
    assert.equal((await good('PATCH', `/contacts/${contact.id}`, { salutation: 'Bapak', tags: [] })).tags.length, 0);
    assert.ok(Array.isArray(await good('GET', `/contacts/${contact.id}/timeline`)));
    await good('POST', `/contacts/${contact.id}/relationships`, { relation: 'pasangan', name: 'Siti' });
    assert.equal((await good('GET', `/contacts/${contact.id}/relationships`))[0].name, 'Siti');
  });
  test('Idempotency-Key: ulang = hasil sama tanpa duplikat; isi beda = 409', async () => {
    const headers = { 'idempotency-key': `uji-${tag}-kontak` };
    const body = { external_id: 'IDEM-1', name: 'Sekali' };
    const [a, b] = [await api('POST', '/contacts', body, { headers }), await api('POST', '/contacts', body, { headers })];
    assert.deepEqual([a.status, b.status, a.json.data.id], [201, 201, b.json.data.id]);
    assert.equal(b.headers.get('idempotent-replay'), 'true');
    assert.equal((await api('POST', '/contacts', { ...body, name: 'Lain' }, { headers })).status, 409);
    // Kesalahan isi tidak mengunci kunci: perbaikan boleh memakai kunci yang sama
    const h2 = { 'idempotency-key': `uji-${tag}-perbaiki` };
    assert.equal((await api('POST', '/contacts', { name: 'Tanpa pengenal' }, { headers: h2 })).status, 422);
    assert.equal((await api('POST', '/contacts', { external_id: 'IDEM-2' }, { headers: h2 })).status, 201);
    // Dua permintaan bersamaan hanya membuat satu data
    const h3 = { 'idempotency-key': `uji-${tag}-balapan` };
    const race = await Promise.all([1, 2, 3].map(() => api('POST', '/orders', { contact_id: contact.id, items: [{ name: 'Kopi', price: 1000, quantity: 1 }] }, { headers: h3 })));
    assert.ok(race.some((r) => r.status === 201));
    assert.equal((await api('GET', `/orders?contact_id=${contact.id}`)).json.meta.pagination.total, 1);
  });
  test('deal: buat, external_id unik, pindah tahap menang', async () => {
    const d = await good('POST', '/deals', { contact_id: contact.id, stage_id: A.stages[0], title: '50 seragam', value: 7_500_000, external_id: 'OPP-1' });
    assert.deepEqual([d.status, d.external_id, d.value], ['open', 'OPP-1', 7_500_000]);
    assert.equal((await api('POST', '/deals', { contact_id: contact.id, stage_id: A.stages[0], external_id: 'OPP-1' })).status, 409);
    assert.equal((await good('POST', `/deals/${d.id}/move-stage`, { stage_id: A.stages[2] })).status, 'won');
    assert.equal((await good('PATCH', `/deals/${d.id}`, { value: 8_000_000 })).value, 8_000_000);
    assert.equal((await good('GET', '/deals?external_id=OPP-1')).length, 1);
    const [p] = await good('GET', '/pipelines');
    assert.equal(p.stages.length, 3);
    assert.equal((await good('GET', `/pipelines/${p.id}/stages`))[2].kind, 'won');
  });
  test('tiket & pesanan: alur lengkap, konfirmasi bayar aman diulang', async () => {
    const t = await good('POST', '/tickets', { title: 'Barang rusak', category: 'komplain', contact_id: contact.id, external_id: 'HD-1' });
    assert.match(t.number, /^TKT-/);
    assert.equal((await good('PATCH', `/tickets/${t.id}`, { status: 'in_progress', priority: 'urgent' })).priority, 'urgent');
    assert.equal((await good('POST', `/tickets/${t.id}/resolve`)).status, 'resolved');
    assert.equal((await good('POST', `/tickets/${t.id}/resolve`)).status, 'resolved');
    const o = await good('POST', '/orders', { contact_id: contact.id, items: [{ name: 'Kopi Arabika 1 kg', price: 150_000, quantity: 2 }], shipping: 18_000, status: 'confirmed', external_id: 'SO-1' });
    assert.deepEqual([o.subtotal, o.total, o.items[0].quantity, o.external_id], [300_000, 318_000, 2, 'SO-1']);
    assert.equal((await good('POST', `/orders/${o.id}/confirm-payment`)).status, 'paid');
    assert.equal((await good('POST', `/orders/${o.id}/confirm-payment`)).status, 'paid');
    const o2 = await good('POST', '/orders', { contact_id: contact.id, items: [{ name: 'Teh', price: 1000, quantity: 1 }], status: 'confirmed' });
    assert.equal((await good('PATCH', `/orders/${o2.id}`, { status: 'cancelled' })).status, 'cancelled');
    assert.equal((await api('POST', `/orders/${o2.id}/confirm-payment`)).status, 409);
  });
  test('hapus kontak = pindah ke Sampah', async () => {
    const c = await good('POST', '/contacts', { external_id: 'HAPUS-1', name: 'Hapus' });
    await good('DELETE', `/contacts/${c.id}`, { reason: 'Permintaan pelanggan' });
    assert.equal((await api('GET', `/contacts/${c.id}`)).status, 404);
    assert.ok((await db.select().from(contacts).where(eq(contacts.id, c.id)))[0]?.deletedAt);
  });
});

describe('channel, pesan, dan percakapan', () => {
  let conv = '';
  test('channel custom: masuk, tidak dobel, balas ke nomor & percakapan', async () => {
    const body = { external_id: 'MSG-1', from: { identifier: 'user-1', name: 'Budi', phone_e164: phone() }, text: 'Halo, kopi masih ada?' };
    const r = await good('POST', `/channels/custom/${A.custom}/inbound`, body);
    assert.deepEqual([r.accepted, r.duplicate], [true, false]);
    conv = r.conversation_id;
    const again = await good('POST', `/channels/custom/${A.custom}/inbound`, body);
    assert.deepEqual([again.duplicate, again.message_id], [true, r.message_id]);
    assert.equal((await api('POST', `/channels/custom/${A.sim}/inbound`, body)).status, 422);
    const m = await good('POST', '/messages', { conversation_id: conv, text: 'Masih, Kak.', reply_to_message_id: r.message_id });
    assert.deepEqual([m.direction, m.reply_to_message_id], ['out', r.message_id]);
    const sent = await until(async () => { const x = await good('GET', `/messages/${m.id}`); return x.status === 'sent' && x; });
    assert.match(sent.external_message_id, /^custom-/);
    assert.equal((await good('GET', `/conversations/${conv}/messages`)).length, 2);
    const p = phone();
    const n = await good('POST', '/messages', { channel_id: A.sim, phone_e164: p, contact_name: 'Baru', text: 'Halo' });
    assert.equal((await good('GET', `/contacts?phone_e164=${encodeURIComponent(p)}`))[0].name, 'Baru');
    assert.ok(n.conversation_id);
    const it = await good('POST', '/messages', { conversation_id: conv, text: 'Lanjut?', interactive: { options: [{ id: 'y', title: 'Ya' }, { id: 't', title: 'Tidak' }] } });
    assert.ok(/Ya/.test(JSON.stringify(it)));
    const loc = await good('POST', '/messages', { conversation_id: conv, location: { latitude: -6.9, longitude: 107.6, name: 'Gudang' } });
    assert.equal(loc.location.name, 'Gudang');
  });
  test('aturan pesan: isi kosong, promosi tanpa opt-in, tanpa tujuan', async () => {
    assert.equal((await api('POST', '/messages', { conversation_id: conv })).status, 422);
    assert.equal((await api('POST', '/messages', { text: 'halo' })).status, 422);
    assert.equal((await api('POST', '/messages', { channel_id: A.sim, phone_e164: phone(), text: 'Promo', category: 'marketing' })).status, 422);
  });
  test('percakapan: saring, ubah, label, tugaskan, catatan internal terpisah dari pesan', async () => {
    const u = await good('PATCH', `/conversations/${conv}`, { status: 'pending', priority: 'high', labels: ['VIP'] });
    assert.deepEqual([u.status, u.priority, u.labels], ['pending', 'high', ['VIP']]);
    assert.equal((await good('GET', '/conversations?label=vip'))[0].id, conv);
    assert.equal((await good('POST', `/conversations/${conv}/assign`, { assignee_id: A.user })).assignee.id, A.user);
    assert.ok((await good('GET', `/conversations?assignee_id=${A.user}`)).some((c: any) => c.id === conv));
    const before = (await good('GET', `/conversations/${conv}/messages`)).length;
    const note = await good('POST', `/conversations/${conv}/notes`, { text: 'Hubungi jam 3' });
    assert.ok((await good('GET', `/conversations/${conv}/notes`)).some((n: any) => n.id === note.id));
    assert.equal((await good('GET', `/conversations/${conv}/messages`)).length, before);
    assert.equal((await api('GET', `/messages/${note.id}`)).status, 404, 'catatan internal tidak terbaca sebagai pesan');
    assert.equal((await good('POST', `/conversations/${conv}/ai-mode`, { ai_mode: 'off' })).ai_mode, 'off');
    assert.equal((await good('POST', `/conversations/${conv}/resolve`)).status, 'resolved');
  });
});

describe('serah terima AI ke manusia', () => {
  let conv = '';
  let rec: any;
  test('rekam, pil, dan kartu internal; tidak pernah masuk antrean keluar', async () => {
    const r = await good('POST', `/channels/custom/${A.custom}/inbound`, { external_id: 'HO-1', from: { identifier: 'user-ho', name: 'Hana' }, text: 'Ongkir 3 kg ke Coblong Bandung berapa ya?' });
    conv = r.conversation_id;
    await db.update(conversations).set({ aiMode: 'auto', assigneeId: null }).where(eq(conversations.id, conv));
    rec = await good('POST', `/conversations/${conv}/handover`, { reason_code: 'out_of_kb', reason_label: 'Pertanyaan harga/stok tanpa data pendukung di katalog/pengetahuan', to_agent_id: A.user, metadata: { produk: 'Kopi' } });
    assert.deepEqual([rec.reason_code, rec.to_agent_id, rec.to_agent_name, rec.active, rec.metadata.produk], ['out_of_kb', A.user, 'Rina a', true, 'Kopi']);
    const card = await until(async () => (await db.select().from(messages).where(eq(messages.conversationId, conv))).find((m) => (m.meta as any).handoverSummary));
    const rows = (await db.select().from(messages).where(eq(messages.conversationId, conv))).filter((m) => m.senderType === 'system');
    const pill = rows.find((m) => (m.meta as any).handoverEvent)!;
    assert.equal(pill.body, '🤖→👤 Diserahkan ke manusia: Pertanyaan harga/stok tanpa data pendukung di katalog/pengetahuan');
    assert.match((card.meta as any).handoverSummary.title, /^🤝 Handover ke Rina a \(/);
    for (const m of [pill, card]) {
      assert.deepEqual([m.isPrivateNote, m.externalId, (m.meta as any).visibility, (m.meta as any).isSystemEvent], [true, null, 'internal', true]);
      assert.equal((await api('GET', `/messages/${m.id}`)).status, 404);
    }
    assert.ok(!JSON.stringify(await good('GET', `/conversations/${conv}/messages`)).includes('Diserahkan ke manusia'));
  });
  test('AI berhenti membalas sampai dilepas; serah terima ganda ditolak', async () => {
    assert.equal((await good('GET', `/conversations/${conv}`)).ai_mode, 'copilot');
    assert.equal((await api('POST', `/conversations/${conv}/handover`, {})).status, 409);
    await good('POST', `/channels/custom/${A.custom}/inbound`, { external_id: 'HO-2', from: { identifier: 'user-ho' }, text: 'Halo, masih di sana?' });
    await sleep(2500);
    assert.equal((await db.select().from(messages).where(and(eq(messages.conversationId, conv), eq(messages.senderType, 'ai'), eq(messages.isPrivateNote, false)))).length, 0);
    assert.equal((await good('GET', `/ai/handovers?conversation_id=${conv}&active=true`)).length, 1);
    await good('POST', `/conversations/${conv}/ai-mode`, { ai_mode: 'auto' });
    const [h] = await good('GET', `/ai/handovers?conversation_id=${conv}`);
    assert.deepEqual([h.id, h.active], [rec.id, false]);
    assert.equal((await good('GET', '/analytics/handovers?days=7')).by_reason[0].reason_code, 'out_of_kb');
  });
  test('sentimen cadangan "tidak diketahui" bila AI tidak tersedia', async () => {
    const r = await good('POST', `/channels/custom/${B.custom}/inbound`, { external_id: 'HO-9', from: { identifier: 'u9' }, text: 'Saya mau komplain barang rusak' }, { key: B.key });
    await db.update(aiSources).set({ enabled: false }).where(eq(aiSources.workspaceId, B.ws));
    await good('POST', `/conversations/${r.conversation_id}/handover`, { reason_code: 'complaint_detected' }, { key: B.key });
    const card = await until(async () => (await db.select().from(messages).where(eq(messages.conversationId, r.conversation_id))).find((m) => (m.meta as any).handoverSummary), 25_000);
    const s = (card.meta as any).handoverSummary;
    assert.deepEqual([s.sentiment, s.by, s.need], ['tidak_diketahui', 'rules', 'Saya mau komplain barang rusak']);
    assert.match(card.body!, /Sentimen: tidak diketahui/);
    const [h] = await db.select().from(assignmentLog).where(eq(assignmentLog.conversationId, r.conversation_id));
    assert.equal(h!.sentiment, 'tidak_diketahui');
  });
});

describe('webhook v1', () => {
  let h: any;
  test('URL internal ditolak formatnya; rahasia hanya sekali', async () => {
    assert.equal((await api('POST', '/webhooks', { url: 'ftp://contoh.co.id', events: ['*'] })).status, 422);
    assert.equal((await api('POST', '/webhooks', { url: hookUrl, events: ['tidak.ada'] })).status, 422);
    h = await good('POST', '/webhooks', { url: hookUrl, events: ['*'], description: 'Uji' });
    assert.match(h.secret, /^whsec_/);
    assert.equal((await good('GET', '/webhooks'))[0].secret, undefined);
  });
  test('ping: envelope, header, dan tanda tangan HMAC benar', async () => {
    await good('POST', `/webhooks/${h.id}/test`);
    const r = await eventOf('ping');
    assert.equal(r.json.workspace_id, A.ws);
    assert.match(r.json.id, /^evt_/);
    assert.equal(r.headers['x-omnicrm-event'], 'ping');
    assert.ok(r.headers['x-omnicrm-delivery-id']);
    const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(r.headers['x-omnicrm-signature']))!;
    assert.equal(createHmac('sha256', h.secret).update(`${m[1]}.${r.body}`).digest('hex'), m[2]);
  });
  test('event dari API, UI, dan database sampai dengan bentuk yang sama', async () => {
    const c = await good('POST', '/contacts', { external_id: 'WH-1', name: 'Webhook', phone_e164: phone() });
    assert.equal((await eventOf('contact.created', (d) => d.contact.id === c.id)).json.data.contact.phone_e164, c.phone_e164);
    await ui(A, 'PATCH', `/contacts/${c.id}`, { name: 'Webhook Baru' });
    await eventOf('contact.updated', (d) => d.contact.name === 'Webhook Baru');
    const d = await good('POST', '/deals', { contact_id: c.id, stage_id: A.stages[0] });
    await good('POST', `/deals/${d.id}/move-stage`, { stage_id: A.stages[2] });
    for (const e of ['deal.created', 'deal.stage_changed', 'deal.won']) await eventOf(e, (x) => x.deal.id === d.id);
    const o = await good('POST', '/orders', { contact_id: c.id, items: [{ name: 'Kopi', price: 1000, quantity: 1 }], status: 'confirmed' });
    await good('POST', `/orders/${o.id}/confirm-payment`);
    await eventOf('order.created', (x) => x.order.id === o.id);
    assert.equal((await eventOf('order.paid', (x) => x.order.id === o.id)).json.data.order.items.length, 1);
    const t = await good('POST', '/tickets', { title: 'Uji tiket' });
    await good('POST', `/tickets/${t.id}/resolve`);
    await eventOf('ticket.created', (x) => x.ticket.id === t.id);
    await eventOf('ticket.resolved', (x) => x.ticket.id === t.id);
  });
  test('pesan & serah terima: catatan internal tidak ikut keluar', async () => {
    const r = await good('POST', `/channels/custom/${A.custom}/inbound`, { external_id: 'WH-M1', from: { identifier: 'wh-user', name: 'Wati' }, text: 'Apakah ada garansi?' });
    await eventOf('conversation.created', (d) => d.conversation.id === r.conversation_id);
    const inn = await eventOf('message.received', (d) => d.message.id === r.message_id);
    assert.equal(inn.json.data.contact.channel_identifier, 'wh-user');
    const m = await good('POST', '/messages', { conversation_id: r.conversation_id, text: 'Ada, 12 bulan.' });
    assert.equal((await eventOf('message.sent', (d) => d.message.id === m.id)).json.data.message.text, 'Ada, 12 bulan.');
    await good('POST', `/conversations/${r.conversation_id}/handover`, { reason_code: 'out_of_kb', to_agent_id: A.user });
    const ho = (await eventOf('conversation.handover_to_human', (d) => d.handover.conversation_id === r.conversation_id)).json.data;
    for (const k of ['reason_code', 'reason_label', 'from_actor_type', 'to_agent_name', 'need_summary', 'last_status_summary', 'sentiment', 'metadata', 'created_at']) assert.ok(k in ho.handover, k);
    await eventOf('ai.out_of_kb', (d) => d.handover.conversation_id === r.conversation_id);
    assert.ok(!received.some((x) => /"event":"message\./.test(x.body) && /Diserahkan ke manusia|Handover ke/.test(x.body)));
  });
  test('gagal → dicoba ulang, tercatat; kirim ulang memakai id event yang sama', { timeout: 40_000 }, async () => {
    failNext = 1;
    // Ping hanya sekali; pakai event nyata agar mekanisme coba ulang berjalan
    const only = await good('POST', '/webhooks', { url: `${hookUrl}/ulang`, events: ['ticket.created'] });
    await good('PATCH', `/webhooks/${h.id}`, { active: false });
    await good('POST', '/tickets', { title: 'Coba ulang' });
    const first = await until(async () => (await good('GET', `/webhooks/${only.id}/deliveries`))[0]?.response_status === 503 && (await good('GET', `/webhooks/${only.id}/deliveries`))[0]);
    assert.deepEqual([first.status, first.attempts, first.response_body], ['pending', 1, 'sibuk']);
    const done = await until(async () => { const [d] = await good('GET', `/webhooks/${only.id}/deliveries?status=delivered`); return d; }, 25_000);
    assert.deepEqual([done.attempts, done.response_status, done.response_body], [2, 200, '{"ok":true}']);
    assert.ok(done.latency_ms >= 0);
    const again = await good('POST', `/webhooks/deliveries/${done.id}/replay`);
    assert.equal(again.replay_of, done.id);
    await until(() => received.filter((r) => JSON.parse(r.body).id === done.payload.id).length === 2);
    assert.equal((await api('POST', `/webhooks/deliveries/${done.id}/replay`, undefined, { key: B.key })).status, 404);
  });
  test('webhook lama tetap memakai format lama dan tidak menerima event v1', async () => {
    const [legacy] = await db.insert(webhooks).values({ workspaceId: A.ws, url: hookUrl, events: ['*'], secretEnc: 'x', active: true }).returning();
    await good('POST', '/tickets', { title: 'Hanya v1' });
    await good('POST', `/channels/custom/${A.custom}/inbound`, { external_id: 'LEG-1', from: { identifier: 'leg' }, text: 'Tes format lama' });
    const rows = await until(async () => { const r = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, legacy!.id)); return r.length && r; });
    await sleep(1500);
    assert.ok(rows.every((r) => !r.event.startsWith('ticket.') && 'createdAt' in r.payload));
    assert.equal((await api('PATCH', `/webhooks/${legacy!.id}`, { active: false })).status, 404);
    await db.delete(webhooks).where(eq(webhooks.id, legacy!.id));
  });
});

describe('AI, analitik, event, broadcast', () => {
  test('pengetahuan & agen, evaluasi, playground', async () => {
    const k = await good('POST', '/ai/kb', { title: 'Jam buka', body: 'Buka pukul 08.00–17.00 WIB.', publish: true });
    assert.equal(k.status, 'published');
    assert.equal((await good('PATCH', `/ai/kb/${k.id}`, { body: 'Buka 24 jam.' })).status, 'draft');
    assert.ok((await good('POST', '/ai/kb/reindex', {})).queued >= 1);
    assert.equal((await good('GET', '/ai/kb?q=jam')).length, 1);
    await good('DELETE', `/ai/kb/${k.id}`);
    assert.deepEqual(await good('GET', '/ai/agents'), []);
    const res = await ui(A, 'POST', '/ai/agents', { name: 'Sales', keywords: ['harga'] });
    const ag = (await res.json()) as { id: string };
    const upd = await good('PATCH', `/ai/agents/${ag.id}`, { tone: 'santai' });
    assert.deepEqual([upd.tone, upd.keywords], ['santai', ['harga']]);
    assert.deepEqual(await good('GET', '/ai/evaluations'), []);
    assert.equal(typeof (await good('POST', '/ai/playground', { text: 'Buka jam berapa?' })).available, 'boolean');
  });
  test('event, tautan, analitik, alur, audit', async () => {
    const c = await good('POST', '/contacts/upsert', { external_id: 'EV-1', name: 'Ev' });
    assert.equal((await good('POST', '/events', { event: 'checkout_selesai', external_id: 'EV-1', properties: { nilai: 1000 } })).contact_id, c.contact.id);
    assert.equal((await api('POST', '/events', { event: 'X Y', external_id: 'EV-1' })).status, 422);
    const l = await good('POST', '/tracking-links', { label: 'Bio', code: `bio-${tag}`, phone_e164: '+628123456789' });
    assert.match(l.url, /wa\.me/);
    assert.equal((await good('GET', '/tracking-links')).length, 1);
    assert.equal((await good('GET', '/analytics/overview?days=7')).days, 7);
    for (const p of ['/analytics/funnel', '/analytics/agents', '/workflows', '/audit-logs', '/templates', '/contact-fields']) assert.ok(await good('GET', p), p);
  });
  test('broadcast: draft → jadwal → batal', async () => {
    const b = await good('POST', '/broadcasts', { name: 'Promo', channel_id: A.sim, text: 'Halo {{nama}}', audience: { type: 'recipients', recipients: [{ phone_e164: phone(), name: 'Budi' }], consent_attestation: true } });
    assert.deepEqual([b.status, b.recipients], ['draft', 1]);
    assert.equal((await good('POST', `/broadcasts/${b.id}/schedule`, { scheduled_at: new Date(Date.now() + 86_400_000).toISOString() })).status, 'scheduled');
    assert.equal((await good('GET', `/broadcasts/${b.id}/stats`)).total, 1);
    assert.equal((await good('GET', `/broadcasts/${b.id}/recipients`))[0].name, 'Budi');
    assert.equal((await good('POST', `/broadcasts/${b.id}/cancel`)).status, 'cancelled');
    assert.equal((await api('POST', `/broadcasts/${b.id}/cancel`)).status, 409);
  });
});
