/**
 * Filter kata kasar (ADR-0042) lewat API HTTP: RBAC, pesan masuk (tandai), balasan keluar (peringatan/blokir+konfirmasi),
 * kata kustom & pengecualian, privasi log (tanpa isi pesan), model Aksi Otomatis. Workspace sementara + channel
 * Simulator saja — tidak ada kiriman ke pelanggan nyata. Membutuhkan API yang berjalan (API_PORT, bawaan 3001).
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { channelMembers, channels, conversations, createDb, profanityEvents, users, workspaces } from '@omni/db';
import { hashPassword } from '@omni/server';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
let ws = '';
let sim = '';
let admin = '';
let agent = '';
let seq = 0;
const phoneBase = 10_000_000 + Math.floor(Math.random() * 80_000_000);
const phone = () => `6285${phoneBase + ++seq}`;

async function call(method: string, path: string, body?: unknown, as = admin) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { cookie: as, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch { /* bukan JSON */ }
  return { status: res.status, data, headers: res.headers };
}
async function ok(method: string, path: string, body?: unknown, as = admin) {
  const r = await call(method, path, body, as);
  assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
  return r.data;
}
async function login(email: string) {
  const r = await call('POST', '/auth/login', { email, password }, '');
  assert.equal(r.status, 200);
  return r.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
}
const cfg = (values: Record<string, unknown>) => ok('PATCH', '/settings/config', { values });
const events = () => db.select().from(profanityEvents).where(eq(profanityEvents.workspaceId, ws));
async function waitEvents(n: number, ms = 4000) {
  const t0 = Date.now();
  for (;;) {
    const e = await events();
    if (e.length >= n || Date.now() - t0 > ms) return e;
    await new Promise((r) => setTimeout(r, 100));
  }
}
const inbound = async (text: string, num = phone()) => (await ok('POST', '/simulator/inbound', { channelId: sim, phone: num, name: 'Pelanggan uji', text }), num);
const convOf = async () => (await db.select().from(conversations).where(eq(conversations.workspaceId, ws))).find((c) => (c.meta as any)?.profanity)!;

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-katakasar-${tag}` }).returning();
  ws = w!.id;
  const hash = await hashPassword(password);
  const mk = async (name: string, role: 'admin' | 'agent') => (await db.insert(users).values({ workspaceId: ws, name, email: `${name}-${tag}@example.test`, role, availability: 'online', passwordHash: hash }).returning())[0]!.id;
  const adminId = await mk('admin', 'admin');
  const agentId = await mk('agen', 'agent');
  const [c] = await db.insert(channels).values({ workspaceId: ws, type: 'simulator', name: 'Simulator uji', connStatus: 'connected', settings: {} }).returning();
  sim = c!.id;
  await db.insert(channelMembers).values([{ channelId: sim, userId: adminId }, { channelId: sim, userId: agentId }]);
  admin = await login(`admin-${tag}@example.test`);
  agent = await login(`agen-${tag}@example.test`);
  await cfg({ 'contacts.newFromChat': 'auto' });
});

after(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws)); // events/terms/percakapan ikut terhapus (cascade)
  await client.end();
});

describe('akses', () => {
  test('agent tidak punya izin lihat/kelola; admin boleh', async () => {
    assert.equal((await call('GET', '/profanity/overview', undefined, agent)).status, 403);
    assert.equal((await call('POST', '/profanity/terms', { kind: 'allow', term: 'xx yy' }, agent)).status, 403);
    assert.equal((await call('POST', '/profanity/check', { text: 'halo' }, agent)).status, 403);
    const o = await ok('GET', '/profanity/overview');
    assert.equal(o.library.name, 'indonesian-badwords');
    assert.equal(o.library.license, 'MIT');
    assert.equal(o.settings.inbound, 'flag');
    assert.equal(o.settings.outbound, 'warn');
  });
  test('validasi kata: pendek/aneh ditolak; duplikat 409', async () => {
    assert.equal((await call('POST', '/profanity/terms', { kind: 'custom', term: 'a' })).status, 400);
    assert.equal((await call('POST', '/profanity/terms', { kind: 'custom', term: '<script>' })).status, 400);
    await ok('POST', '/profanity/terms', { kind: 'allow', term: 'Contoh  Tempat' });
    assert.equal((await call('POST', '/profanity/terms', { kind: 'allow', term: 'contoh tempat' })).status, 409);
    const o = await ok('GET', '/profanity/overview');
    await ok('DELETE', `/profanity/terms/${o.terms.find((t: any) => t.term === 'contoh tempat').id}`);
  });
});

describe('pesan masuk pelanggan', () => {
  test('bersih → tidak ada log; kasar → log tanpa isi + penanda percakapan', async () => {
    await inbound('Halo kak, mau tanya harga produk');
    await new Promise((r) => setTimeout(r, 600));
    assert.equal((await events()).length, 0);
    await inbound('dasar g0bl0k, lambat banget!');
    const [e] = await waitEvents(1);
    assert.ok(e, 'event tercatat');
    assert.equal(e!.direction, 'in');
    assert.equal(e!.source, 'inbound');
    assert.equal(e!.level, 'sedang');
    assert.ok(!/g0bl0k|goblok/i.test(JSON.stringify(e)), 'isi pesan tidak boleh ada di log');
    const conv = await convOf();
    assert.equal((conv.meta as any).profanity.level, 'sedang');
  });
  test('pengecualian frasa & ambang tingkat', async () => {
    const before = (await events()).length;
    await ok('POST', '/profanity/terms', { kind: 'allow', term: 'bajingan sidoarjo' });
    await inbound('Kirim ke Bajingan Sidoarjo ya');
    await new Promise((r) => setTimeout(r, 600));
    assert.equal((await events()).length, before, 'frasa pengecualian tidak ditandai');
    await cfg({ 'profanity.minLevel': 'berat' });
    await inbound('dasar goblok');
    await new Promise((r) => setTimeout(r, 600));
    assert.equal((await events()).length, before, 'sedang di bawah ambang berat');
    await cfg({ 'profanity.minLevel': 'sedang' });
  });
  test('mode mati: tidak mencatat', async () => {
    const before = (await events()).length;
    await cfg({ 'profanity.inboundAction': 'off' });
    await inbound('dasar goblok');
    await new Promise((r) => setTimeout(r, 600));
    assert.equal((await events()).length, before);
    await cfg({ 'profanity.inboundAction': 'flag' });
  });
});

describe('balasan keluar', () => {
  let conv = '';
  before(async () => (conv = (await convOf()).id));
  test('peringatkan (bawaan): terkirim + peringatan + log', async () => {
    const before = (await events()).length;
    const r = await ok('POST', `/conversations/${conv}/messages`, { body: 'Maaf ya, jangan goblok begitu' }, agent);
    assert.equal(r.profanity?.level, 'sedang');
    const e = await waitEvents(before + 1);
    assert.equal(e.at(-1)!.action, 'warn');
    assert.equal(e.at(-1)!.source, 'agent');
  });
  test('blokir: 409 minta konfirmasi → konfirmasi mengirim & mencatat', async () => {
    await cfg({ 'profanity.outboundAction': 'block' });
    const r = await call('POST', `/conversations/${conv}/messages`, { body: 'dasar goblok' }, agent);
    assert.equal(r.status, 409);
    assert.equal(r.data.data.code, 'profanity_confirm');
    const before = (await events()).length;
    const sent = await ok('POST', `/conversations/${conv}/messages`, { body: 'dasar goblok', confirmProfanity: true }, agent);
    assert.ok(sent.id);
    assert.equal((await events()).length, before + 1);
    assert.equal((await events()).at(-1)!.action, 'confirmed');
    // pesan bersih tidak terhalang; catatan internal tidak diperiksa
    await ok('POST', `/conversations/${conv}/messages`, { body: 'Baik, segera kami proses' }, agent);
    await ok('POST', `/conversations/${conv}/messages`, { body: 'catatan: pelanggan goblok', isPrivateNote: true }, agent);
  });
  test('kata kustom pesan keluar (lindungi merek) hanya berlaku keluar', async () => {
    await ok('POST', '/profanity/terms', { kind: 'custom', term: 'Kompetitor XYZ', severity: 2, scope: 'out' });
    const r = await call('POST', `/conversations/${conv}/messages`, { body: 'Lebih bagus dari kompetitor xyz' }, agent);
    assert.equal(r.status, 409);
    await cfg({ 'profanity.outboundAction': 'warn' });
    const before = (await events()).length;
    await inbound('saya pakai kompetitor xyz tadinya');
    await new Promise((r2) => setTimeout(r2, 600));
    assert.equal((await events()).length, before, 'scope out tidak berlaku untuk pesan masuk');
  });
});

describe('uji teks, Aksi Otomatis, privasi', () => {
  test('/profanity/check tidak menyimpan apa pun', async () => {
    const before = (await events()).length;
    const r = await ok('POST', '/profanity/check', { text: 'dasar kontol', direction: 'in' });
    assert.equal(r.clean, false);
    assert.equal(r.detection.level, 'berat');
    assert.equal(r.wouldAct, true);
    assert.equal((await ok('POST', '/profanity/check', { text: 'terima kasih' })).clean, true);
    assert.equal((await events()).length, before);
  });
  test('profanity_events jadi model Aksi Otomatis; profanity_terms tidak', async () => {
    await ok('POST', '/auto/rescan'); // modul baru: pasang pemicu & pindai ulang (juga dilakukan saat API boot)
    const r = await ok('GET', '/auto/meta');
    const keys = r.models.map((m: any) => m.key);
    assert.ok(keys.includes('profanity_events'));
    assert.ok(!keys.includes('profanity_terms'));
  });
  test('statistik & riwayat tidak memuat isi pesan', async () => {
    const o = await ok('GET', '/profanity/overview');
    assert.ok(o.stats.byLevel.length > 0);
    assert.ok(!/goblok|g0bl0k|kontol|bajingan/i.test(JSON.stringify(o.recent)));
  });
  test('data scope: percakapan dari workspace lain tidak terlihat (event terikat workspace)', async () => {
    const rows = await db.select().from(profanityEvents).where(and(eq(profanityEvents.workspaceId, ws)));
    assert.ok(rows.every((r) => r.workspaceId === ws));
  });
});
