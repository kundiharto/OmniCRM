/**
 * Panggilan WhatsApp (ADR-0047) lewat API: catat, tolak/balas otomatis, jeda, STOP, pengecualian, cakupan akses.
 * Workspace sementara + channel Simulator — tidak menyentuh WhatsApp. Membutuhkan API yang berjalan (API_PORT, bawaan 3001).
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { channelMembers, channels, conversations, createDb, contacts, messages, notifications, callEvents, users, workspaces } from '@omni/db';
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
const inbound = async (text: string, num = phone()) => (await ok('POST', '/simulator/inbound', { channelId: sim, phone: num, name: 'Pelanggan uji', text }), num);

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-panggilan-${tag}` }).returning();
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ring = (num: string, o: Record<string, unknown> = {}) => ok('POST', '/simulator/call', { channelId: sim, phone: num, ...o }).then((r) => r.callId as string);
const callRow = async (callId: string) => (await db.select().from(callEvents).where(and(eq(callEvents.workspaceId, ws), eq(callEvents.callId, callId))))[0]!;
const thread = (conversationId: string) => db.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(messages.createdAt);
const DEFAULTS = { 'calls.action': 'none', 'calls.reply': 'off', 'calls.record': true, 'calls.notify': true, 'calls.allowList': '' };

describe('panggilan', () => {
  test('bawaan: hanya dicatat; timeout → tak terjawab, satu baris thread, satu belum dibaca, notifikasi', async () => {
    const id = await ring(phone(), { isVideo: true });
    let c = await callRow(id);
    assert.equal(c.outcome, 'ringing');
    assert.equal(c.autoRejected, false);
    for (const status of ['timeout', 'timeout', 'terminate']) await ok('POST', '/simulator/call', { channelId: sim, phone: '6281234567890', callId: id, status });
    c = await callRow(id);
    assert.equal(c.outcome, 'missed');
    const t = await thread(c.conversationId!);
    assert.equal(t.length, 1);
    assert.equal(t[0]!.kind, 'event');
    assert.equal(t[0]!.externalId, null);
    assert.equal(t[0]!.body, '📞 Panggilan video tak terjawab');
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, c.conversationId!));
    assert.equal(conv!.unreadCount, 1);
    assert.equal(conv!.lastMessagePreview, t[0]!.body);
    await sleep(500);
    assert.ok((await db.select().from(notifications).where(eq(notifications.workspaceId, ws))).some((n) => n.type === 'call.missed'));
  });

  test('event bersamaan & terbalik: tetap satu baris, hasil benar', async () => {
    const num = phone();
    const callId = `balap-${tag}`;
    await Promise.all((['terminate', 'offer', 'offer', 'terminate'] as const).map((status) => ok('POST', '/simulator/call', { channelId: sim, phone: num, callId, status })));
    const c = await callRow(callId);
    assert.equal(c.outcome, 'cancelled');
    assert.equal((await thread(c.conversationId!)).length, 1);
  });

  test('dijawab di HP → bukan tak terjawab, tanpa belum dibaca', async () => {
    const num = phone();
    const id = await ring(num);
    for (const status of ['accept', 'terminate']) await ok('POST', '/simulator/call', { channelId: sim, phone: num, callId: id, status });
    const c = await callRow(id);
    assert.equal(c.outcome, 'answered');
    assert.ok(c.endedAt);
    assert.equal((await db.select().from(conversations).where(eq(conversations.id, c.conversationId!)))[0]!.unreadCount, 0);
  });

  test('tolak semua + balas: ditolak, dibalas sekali per jeda', async () => {
    await cfg({ ...DEFAULTS, 'calls.action': 'always', 'calls.reply': 'rejected', 'calls.replyText': 'Silakan chat.', 'calls.replyTextOutside': 'Silakan chat.' });
    const num = phone();
    const a = await callRow(await ring(num));
    const b = await callRow(await ring(num));
    assert.deepEqual([a.outcome, a.autoRejected, a.replySent], ['rejected_auto', true, true]);
    assert.deepEqual([b.outcome, b.replySent], ['rejected_auto', false]);
    const out = (await thread(a.conversationId!)).filter((m) => m.direction === 'out');
    assert.deepEqual(out.map((m) => m.body), ['Silakan chat.']);
  });

  test('pengecualian, STOP, grup, dan panggilan lama', async () => {
    const vip = phone();
    await cfg({ 'calls.allowList': `0${vip.slice(2)}` });
    const v = await callRow(await ring(vip));
    assert.deepEqual([v.outcome, v.replySent], ['ringing', false]);

    const stop = phone();
    await inbound('halo', stop);
    await db.update(contacts).set({ consentStatus: 'opted_out' }).where(and(eq(contacts.workspaceId, ws), eq(contacts.phone, stop)));
    const s = await callRow(await ring(stop));
    assert.deepEqual([s.outcome, s.replySent], ['rejected_auto', false]);

    const g = await callRow(await ring(phone(), { isGroup: true }));
    assert.deepEqual([g.outcome, g.conversationId, g.contactId], ['ringing', null, null]);

    const old = await callRow(await ring(phone(), { ageSec: 600 }));
    assert.deepEqual([old.outcome, old.autoRejected], ['ringing', false]);
  });

  test('pencatatan mati: penelepon baru tidak dibuatkan kontak', async () => {
    await cfg({ ...DEFAULTS, 'calls.record': false });
    const num = phone();
    const c = await callRow(await ring(num));
    assert.equal(c.conversationId, null);
    assert.equal((await db.select().from(contacts).where(and(eq(contacts.workspaceId, ws), eq(contacts.phone, num)))).length, 0);
    await cfg(DEFAULTS);
  });
});

describe('riwayat & akses', () => {
  test('daftar, filter tindak lanjut, tandai selesai', async () => {
    const l = await ok('GET', '/calls?followUp=1');
    assert.ok(l.calls.length > 0 && l.calls.every((c: any) => ['missed', 'cancelled', 'rejected_auto'].includes(c.outcome) && !c.isGroup));
    assert.equal(l.stats.pending, l.calls.length);
    await ok('POST', `/calls/${l.calls[0].id}/handled`, { handled: true });
    assert.equal((await ok('GET', '/calls?followUp=1')).stats.pending, l.stats.pending - 1);
    assert.equal((await call('POST', '/calls/00000000-0000-4000-8000-000000000000/handled', { handled: true })).status, 404);
  });
  test('tanpa akses channel: tidak melihat apa pun; tanpa sesi: 401; agen tidak boleh mengubah pengaturan', async () => {
    await db.delete(channelMembers).where(eq(channelMembers.channelId, sim));
    assert.equal((await ok('GET', '/calls', undefined, agent)).calls.length, 0);
    assert.equal((await call('GET', '/calls', undefined, '')).status, 401);
    assert.notEqual((await call('PATCH', '/settings/config', { values: { 'calls.action': 'always' } }, agent)).status, 200);
  });
});
