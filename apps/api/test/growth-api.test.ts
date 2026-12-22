/**
 * Fase 29 (ADR-0037) lewat API HTTP: Mulai Cepat, Jam Kerja AI, 👎 + Evaluasi, tahapan customer, CSAT, sumber & UTM.
 * Memakai channel Simulator + adapter AI mock — tanpa pengiriman ke pelanggan nyata. Data uji dibersihkan di akhir.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { aiSources, channelMembers, channels, contacts, conversations, createDb, csatResponses, kbDocuments, messages, orders, users, workspaces } from '@omni/db';
import { hashPassword } from '@omni/server';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
let ws = '';
let sim = '';
let userId = '';
let cookie = '';

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as any, headers: res.headers };
}
async function ok(method: string, path: string, body?: unknown) {
  const r = await call(method, path, body);
  assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
  return r.data;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error('timeout menunggu kondisi');
    await sleep(200);
  }
}
const phoneN = (n: number) => `62855${String(Date.now() % 100_000).padStart(5, '0')}${n}`;
const inbound = (phone: string, text: string) => ok('POST', '/simulator/inbound', { channelId: sim, phone, name: 'Pelanggan Uji', text });
const convOf = async (phone: string) => until(async () => {
  const [c] = await db.select({ id: conversations.id }).from(conversations).innerJoin(contacts, eq(contacts.id, conversations.contactId)).where(and(eq(conversations.workspaceId, ws), eq(contacts.phone, phone)));
  return c?.id;
});
const setCfg = (values: Record<string, unknown>) => ok('PATCH', '/settings/config', { values });

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-growth-${tag}` }).returning();
  ws = w!.id;
  const email = `gr-${tag}@example.test`;
  const [u] = await db.insert(users).values({ workspaceId: ws, name: 'Penguji', email, role: 'admin', passwordHash: await hashPassword(password) }).returning();
  userId = u!.id;
  const [c] = await db.insert(channels).values({ workspaceId: ws, type: 'simulator', name: 'Simulator uji', connStatus: 'connected', settings: {} }).returning();
  sim = c!.id;
  await db.insert(channelMembers).values({ channelId: sim, userId });
  await db.insert(aiSources).values({ workspaceId: ws, sourceType: 'custom_endpoint', adapterKind: 'mock', connectorKind: 'custom_endpoint', name: 'Mock', modelId: 'mock', purposes: ['copilot', 'autopilot', 'extract', 'summarize'] });
  const login = await call('POST', '/auth/login', { email, password });
  cookie = login.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
});

after(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws)); // semua data uji ikut terhapus (cascade)
  await client.end();
});

describe('Mulai Cepat & Paket Industri', () => {
  test('10 paket tersedia; status kesiapan awal belum siap', async () => {
    const packs = await ok('GET', '/quickstart/packs');
    assert.equal(packs.length, 10);
    const st = await ok('GET', '/quickstart/status');
    assert.equal(st.items.find((i: any) => i.key === 'profile').done, false);
    assert.equal(st.canApply, true);
  });
  test('terapkan paket (draft) lalu terbitkan; idempoten; resep nonaktif', async () => {
    const r1 = await ok('POST', '/quickstart/apply', { packId: 'ritel', businessName: 'Toko Uji', sop: 'Jam buka 09.00–17.00. Ongkir dihitung per kota.' });
    assert.equal(r1.profile, 'draft');
    assert.ok(r1.kbCreated >= 5 && r1.quickRepliesCreated >= 2);
    const draft = await ok('GET', '/ai/assistant-profile');
    assert.match(draft.draft.persona, /Toko Uji/);
    assert.equal(draft.published, null);
    const r2 = await ok('POST', '/quickstart/apply', { packId: 'ritel', businessName: 'Toko Uji', publish: true });
    assert.equal(r2.profile, 'published');
    assert.ok(r2.kbSkipped >= 4); // dokumen paket tidak digandakan
    assert.equal(r2.quickRepliesCreated, 0);
    const kb = await db.select({ status: kbDocuments.status }).from(kbDocuments).where(eq(kbDocuments.workspaceId, ws));
    assert.equal(kb.length, 5); // 4 paket + 1 SOP; tidak ganda
    const rules = await ok('GET', '/auto/rules');
    assert.ok(rules.length >= 1 && rules.every((x: any) => x.active === false), 'resep dibuat nonaktif');
    assert.equal((await call('POST', '/quickstart/apply', { packId: 'tidak-ada', businessName: 'X' })).status, 404);
    assert.equal((await ok('GET', '/quickstart/status')).items.find((i: any) => i.key === 'profile').done, true);
  });
});

describe('Jam Kerja AI', () => {
  test('di luar jam kerja tim: percakapan Co-Pilot diambil alih AI + catatan; mati secara bawaan', async () => {
    // bawaan mati → mode tidak berubah
    const p0 = phoneN(1);
    await inbound(p0, 'Halo kak');
    const c0 = await convOf(p0);
    await sleep(1200);
    assert.equal((await db.select().from(conversations).where(eq(conversations.id, c0)))[0]!.aiMode, 'copilot');
    // jadwal: tim bertugas 2 jam lagi (sekarang = di luar jam kerja)
    const h = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Jakarta' }).format(new Date()));
    await setCfg({ 'jamai.mode': 'outside', 'jamai.startHour': (h + 2) % 24, 'jamai.endHour': (h + 4) % 24, 'jamai.days': 'every_day' });
    const p1 = phoneN(2);
    await inbound(p1, 'Selamat malam, mau tanya produk');
    const c1 = await convOf(p1);
    const note = await until(async () => (await db.select().from(messages).where(and(eq(messages.conversationId, c1), eq(messages.isPrivateNote, true)))).find((m) => /Jam Kerja AI/.test(m.body ?? '')), 10_000);
    assert.match(note.body!, /AI mengambil alih/);
    await setCfg({ 'jamai.mode': 'off' });
  });
});

describe('Umpan balik 👎 & Evaluasi', () => {
  test('👎 pada balasan AI → antrean → jadikan pengetahuan (draft); 👍 tidak masuk antrean', async () => {
    const phone = phoneN(3);
    await inbound(phone, 'Berapa lama garansi produk?');
    const convId = await convOf(phone);
    const [ai] = await db.insert(messages).values({ workspaceId: ws, channelId: sim, conversationId: convId, direction: 'out', senderType: 'ai', kind: 'text', body: 'Garansi 10 tahun ya kak', deliveryStatus: 'sent' } as any).returning();
    const [human] = await db.insert(messages).values({ workspaceId: ws, channelId: sim, conversationId: convId, direction: 'out', senderType: 'user', senderId: userId, kind: 'text', body: 'balasan manusia', deliveryStatus: 'sent' } as any).returning();
    assert.equal((await call('POST', `/messages/${human!.id}/ai-feedback`, { rating: 'down' })).status, 400); // hanya balasan AI
    const f = await ok('POST', `/messages/${ai!.id}/ai-feedback`, { rating: 'down', reason: 'salah_fakta', correction: 'Garansi 1 tahun.' });
    assert.equal(f.status, 'open');
    assert.match(f.customerText, /garansi/i);
    await ok('POST', `/messages/${ai!.id}/ai-feedback`, { rating: 'down', reason: 'salah_fakta', correction: 'Garansi 1 tahun.' }); // idempoten per pengguna
    const open = await ok('GET', '/ai/evaluations?status=open');
    assert.equal(open.length, 1);
    assert.equal(open[0].reasonLabel, 'Fakta salah');
    assert.equal((await ok('GET', `/conversations/${convId}/ai-feedback`))[0].rating, 'down');
    const sum = await ok('GET', '/ai/evaluations/summary');
    assert.equal(sum.down, 1);
    const ap = await ok('POST', `/ai/evaluations/${open[0].id}/apply`, {});
    const [doc] = await db.select().from(kbDocuments).where(eq(kbDocuments.id, ap.kbDocumentId));
    assert.equal(doc!.status, 'draft');
    assert.match(doc!.body, /Garansi 1 tahun/);
    assert.equal((await ok('GET', '/ai/evaluations?status=open')).length, 0);
    assert.equal((await ok('GET', '/ai/evaluations?status=applied')).length, 1);
    await ok('POST', `/messages/${ai!.id}/ai-feedback`, { rating: 'up' });
    assert.equal((await ok('GET', '/ai/evaluations?status=open')).length, 0);
  });
});

describe('Tahapan customer', () => {
  test('visitor/lead → buyer mengikuti pesanan dibayar; dormant', async () => {
    const phone = phoneN(4);
    await inbound(phone, 'Halo, tertarik');
    const convId = await convOf(phone);
    const [c] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.workspaceId, ws), eq(contacts.phone, phone)));
    const s1 = await ok('GET', `/contacts/${c!.id}/stage`);
    assert.equal(s1.stage, 'lead');
    assert.equal(s1.dormant, false);
    assert.equal(s1.next.key, 'offer');
    await db.insert(orders).values({ workspaceId: ws, number: `U-${tag}`, contactId: c!.id, conversationId: convId, status: 'paid', total: 100000, subtotal: 100000 });
    assert.equal((await ok('GET', `/contacts/${c!.id}/stage`)).stage, 'buyer');
    const funnel = await ok('GET', '/analytics/stages');
    assert.ok(funnel.buyer.count >= 1 && funnel.lead.count + funnel.buyer.count >= 2);
    assert.equal((await call('GET', '/contacts/not-a-uuid/stage')).status, 404);
  });
});

describe('CSAT', () => {
  test('mati secara bawaan; aktif → survei saat selesai, skor tercatat, percakapan tetap selesai, sekali per percakapan', async () => {
    const p0 = phoneN(5);
    await inbound(p0, 'Halo ada yang bisa bantu?');
    const c0 = await convOf(p0);
    await ok('PATCH', `/conversations/${c0}`, { status: 'resolved' });
    await sleep(800);
    assert.equal((await db.select().from(csatResponses).where(eq(csatResponses.conversationId, c0))).length, 0); // bawaan mati

    await setCfg({ 'csat.enabled': true });
    const phone = phoneN(6);
    await inbound(phone, 'Mau tanya jam buka');
    const convId = await convOf(phone);
    await ok('PATCH', `/conversations/${convId}`, { status: 'resolved' });
    const row = await until(async () => (await db.select().from(csatResponses).where(eq(csatResponses.conversationId, convId)))[0]);
    assert.equal(row.status, 'sent');
    const prompt = await until(async () => (await db.select().from(messages).where(and(eq(messages.conversationId, convId), eq(messages.direction, 'out')))).find((m) => /1.*5/.test(m.body ?? '')));
    assert.match(prompt.body!, /puas/i);
    await ok('PATCH', `/conversations/${convId}`, { status: 'resolved' }); // tidak mengirim ulang
    await inbound(phone, '5 - cepat dan ramah');
    const done = await until(async () => (await db.select().from(csatResponses).where(eq(csatResponses.conversationId, convId)))[0]?.status === 'answered' && (await db.select().from(csatResponses).where(eq(csatResponses.conversationId, convId)))[0]);
    assert.equal(done.score, 5);
    assert.equal(done.comment, 'cepat dan ramah');
    await sleep(500);
    assert.equal((await db.select().from(conversations).where(eq(conversations.id, convId)))[0]!.status, 'resolved'); // jawaban survei tidak membuka kembali
    assert.equal((await db.select().from(csatResponses).where(eq(csatResponses.conversationId, convId))).length, 1);
    const rep = await ok('GET', '/analytics/csat?days=7');
    assert.equal(rep.answered, 1);
    assert.equal(rep.avg, 5);
    assert.equal(rep.distribution.find((d: any) => d.score === 5).count, 1);
    await setCfg({ 'csat.enabled': false });
  });
});

describe('Sumber kontak, tautan UTM & referral CTWA', () => {
  test('tautan bersumber menyimpan UTM → sentuhan pertama kontak; laporan sumber', async () => {
    const link = await ok('POST', '/wa-links', { label: 'IG uji', code: `ig-${tag}`, phone: '6281200000000', text: 'Halo', utm: { source: 'instagram', medium: 'bio', campaign: 'uji' } });
    assert.equal(link.utm.campaign, 'uji');
    const phone = phoneN(7);
    await inbound(phone, `Halo mau tanya #ref:ig-${tag}`);
    const [c] = await until(async () => { const r = await db.select().from(contacts).where(and(eq(contacts.workspaceId, ws), eq(contacts.phone, phone))); return r[0]?.firstTouch ? r : null; });
    assert.equal(c!.firstTouch!.type, 'link');
    assert.equal(c!.firstTouch!.sourceId, `ig-${tag}`);
    assert.equal(c!.firstTouch!.utm?.source, 'instagram');
    const phone2 = phoneN(8);
    await inbound(phone2, 'Halo organik');
    const [o] = await until(async () => { const r = await db.select().from(contacts).where(and(eq(contacts.workspaceId, ws), eq(contacts.phone, phone2))); return r[0]?.firstTouch ? r : null; });
    assert.equal(o!.firstTouch!.type, 'organic');
    const src = await ok('GET', '/analytics/sources?days=7');
    assert.ok(src.rows.some((r: any) => r.type === 'link' && r.label === 'uji'));
    assert.ok(src.rows.some((r: any) => r.type === 'organic'));
    assert.equal((await call('POST', '/wa-links', { label: 'x', code: `ig-${tag}`, phone: '6281200000000', text: '' })).status, 409);
  });
});
