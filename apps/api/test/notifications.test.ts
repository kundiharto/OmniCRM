/**
 * Uji notifikasi pintar (ADR-0030) terhadap API dev yang sedang berjalan.
 * Membuat workspace sementara (channel Simulator; email hanya ke SMTP tiruan lokal) lalu menghapusnya —
 * tidak ada kiriman ke pelanggan nyata.
 *   npm run test:notifications
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import { io, type Socket } from 'socket.io-client';
import { aiRequests, appSettings, channelMembers, channels, contacts, conversations, createDb, leadStatuses, notifications, orchestrationSettings, pushSubscriptions, roles, sessions, users, workspaces } from '@omni/db';
import { defaultPermissions, WS, type NotificationEvent } from '@omni/shared';
import { encrypt, hashPassword } from '@omni/server';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;

interface Actor {
  id: string;
  cookie: string;
  email: string;
  events: NotificationEvent[];
  socket?: Socket;
}
let ws = '';
let sim = '';
let admin: Actor;
let sales: Actor; // cakupan data "milik sendiri"
let other: Actor; // cakupan "milik sendiri", tanpa antrean belum diambil
let junior: Actor; // nomor disamarkan
let smtp: Server;
const mails: { to: string[]; data: string }[] = [];

async function call(a: Actor, method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { cookie: a.cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as any, headers: res.headers };
}
async function ok(a: Actor, method: string, path: string, body?: unknown) {
  const r = await call(a, method, path, body);
  assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
  return r.data;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) assert.fail(`Menunggu terlalu lama: ${what}`);
    await sleep(150);
  }
}
/** Proses outbox & pemindai sekarang (outbox sengaja menunggu 1 detik). */
async function tick() {
  await sleep(1100);
  await ok(admin, 'POST', '/dev/notifications/tick', {});
}
const list = async (a: Actor, q = '') => (await ok(a, 'GET', `/notifications${q}`)).items as any[];
const of = async (a: Actor, type: string) => (await list(a)).filter((n) => n.type === type);
const found = (a: Actor, type: string) => until(`${type} untuk ${a.email}`, async () => (await of(a, type))[0]);
const readAll = (a: Actor) => ok(a, 'POST', '/notifications/read', { all: true });
const prefs = (a: Actor, body: object) => ok(a, 'PUT', '/notifications/preferences', body);

let phoneSeq = 0;
const newPhone = () => `62800${String(Date.now()).slice(-6)}${String(++phoneSeq).padStart(2, '0')}`;
async function inbound(phone: string, text: string, name?: string) {
  await ok(admin, 'POST', '/simulator/inbound', { channelId: sim, phone, text, ...(name ? { name } : {}) });
  const [row] = await db.select({ id: conversations.id, contactId: conversations.contactId }).from(conversations).innerJoin(contacts, eq(contacts.id, conversations.contactId)).where(and(eq(conversations.workspaceId, ws), eq(contacts.phone, phone)));
  return row!;
}

async function actor(name: string, base: 'admin' | 'agent', role?: Partial<typeof roles.$inferInsert>, extra: Partial<typeof users.$inferInsert> = {}): Promise<Actor> {
  const email = `notif-${name}-${tag}@example.test`;
  let roleId: string | undefined;
  if (role) {
    const [r] = await db.insert(roles).values({ workspaceId: ws, name: `${name}-${tag}`, baseRole: 'agent', permissions: defaultPermissions('agent'), channelAccess: 'assigned', ...role }).returning();
    roleId = r!.id;
  }
  const [u] = await db.insert(users).values({ workspaceId: ws, name: `${name}${tag}`, email, role: base, roleId, passwordHash: await hashPassword(password), ...extra }).returning();
  await db.insert(channelMembers).values({ channelId: sim, userId: u!.id });
  const a: Actor = { id: u!.id, cookie: '', email, events: [] };
  const login = await call(a, 'POST', '/auth/login', { email, password });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  a.cookie = login.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
  return a;
}

async function connect(a: Actor) {
  const s = io(BASE, { path: '/socket.io', transports: ['websocket'], extraHeaders: { cookie: a.cookie }, auth: { visible: true } });
  s.on(WS.notification, (e: NotificationEvent) => a.events.push(e));
  await new Promise<void>((res, rej) => (s.once('connect', () => res()), s.once('connect_error', rej)));
  await sleep(200);
  a.socket = s;
}

function startSmtp() {
  return new Promise<number>((resolve) => {
    smtp = createServer((sock) => {
      let buf = '';
      let inData = false;
      let to: string[] = [];
      let data = '';
      sock.write('220 uji\r\n');
      sock.on('data', (chunk) => {
        buf += chunk.toString();
        let i;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (inData) {
            if (line === '.') (mails.push({ to, data }), (inData = false), (to = []), (data = ''), sock.write('250 ok\r\n'));
            else data += `${line}\n`;
          } else if (/^EHLO|^HELO/i.test(line)) sock.write('250-uji\r\n250 AUTH PLAIN\r\n');
          else if (/^AUTH/i.test(line)) sock.write('235 ok\r\n');
          else if (/^RCPT TO:/i.test(line)) (to.push(/<(.*)>/.exec(line)![1]!), sock.write('250 ok\r\n'));
          else if (/^DATA/i.test(line)) ((inData = true), sock.write('354 lanjut\r\n'));
          else if (/^QUIT/i.test(line)) sock.end('221 bye\r\n');
          else sock.write('250 ok\r\n');
        }
      });
      sock.on('error', () => undefined);
    });
    smtp.listen(0, '127.0.0.1', () => resolve((smtp.address() as { port: number }).port));
  });
}

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-notif-${tag}` }).returning();
  ws = w!.id;
  // Uji ini bukan tentang kebijakan kontak baru (ADR-0040): pakai perilaku "otomatis" agar kontak langsung dibuat
  await db.insert(appSettings).values({ workspaceId: ws, key: 'contacts.newFromChat', value: 'auto' });
  const [c] = await db.insert(channels).values({ workspaceId: ws, type: 'simulator', name: 'Simulator uji', connStatus: 'connected', settings: { autoAssign: false } }).returning();
  sim = c!.id;
  admin = await actor('admin', 'admin');
  sales = await actor('sales', 'agent', { dataScope: 'own' }, { managerId: admin.id });
  other = await actor('lain', 'agent', { dataScope: 'own', includeUnassigned: false });
  junior = await actor('junior', 'agent', { maskedFields: ['phone', 'email', 'deal_value'] });
});

after(async () => {
  for (const a of [admin, sales, other, junior]) a?.socket?.disconnect();
  smtp?.close();
  if (ws) {
    await db.execute(sql`delete from orders where workspace_id = ${ws}`);
    await db.delete(aiRequests).where(eq(aiRequests.workspaceId, ws));
    await db.delete(workspaces).where(eq(workspaces.id, ws));
    await db.execute(sql`delete from notification_events where workspace_id = ${ws}`);
    await db.execute(sql`delete from auto_events where workspace_id = ${ws}`);
  }
  await client.end();
  // Koneksi milik modul server yang diimpor oleh uji
  const ctx = await import('../src/context.ts');
  ctx.redis.disconnect();
  ctx.bullConnection.disconnect();
  await ctx.pgClient.end();
});

describe('Pesan, penugasan & cakupan data', () => {
  const phone = newPhone();
  let conv = '';

  test('pesan beruntun digabung jadi satu notifikasi dengan hitungan', async () => {
    await connect(sales);
    conv = (await inbound(phone, 'Halo, ada stok?', 'Bu Dewi')).id;
    await found(admin, 'message.unassigned');
    await inbound(phone, 'Warna biru');
    await inbound(phone, 'Ukuran L');
    const n = await until('hitungan 3', async () => (await of(admin, 'message.unassigned')).find((x) => x.count === 3));
    assert.equal((await of(admin, 'message.unassigned')).length, 1);
    assert.equal(n.link, `/inbox/${conv}`);
    assert.match(n.title, /Bu Dewi/);
    assert.equal(n.body, 'Ukuran L');
    assert.equal((await of(sales, 'message.unassigned')).length, 1, 'antrean terlihat bagi peran includeUnassigned');
    assert.ok(sales.events.some((e) => e.notification.type === 'message.unassigned'), 'realtime lewat Socket.IO');
  });

  test('peran tanpa antrean belum diambil tidak diberi tahu', async () => {
    assert.equal((await list(other)).length, 0);
  });

  test('ditugaskan oleh orang lain → diberi tahu; pelaku tidak', async () => {
    await readAll(sales);
    await ok(admin, 'PATCH', `/conversations/${conv}`, { assigneeId: sales.id });
    await tick();
    assert.ok(!(await list(junior, '?filter=unread')).some((x) => x.type === 'message.unassigned' && x.conversationId === conv), '"belum ditugaskan" hilang setelah diambil');
    const n = await found(sales, 'conversation.assigned');
    assert.match(n.title, /ditugaskan kepada Anda/);
    assert.equal((await of(admin, 'conversation.assigned')).length, 0);
  });

  test('mengambil sendiri tidak membuat notifikasi', async () => {
    const mine = (await inbound(newPhone(), 'Saya mau pesan')).id;
    await ok(sales, 'PATCH', `/conversations/${mine}`, { assigneeId: sales.id });
    await tick();
    assert.equal((await of(sales, 'conversation.assigned')).filter((n) => n.conversationId === mine).length, 0);
  });

  test('pesan di percakapan milik orang lain tidak sampai ke luar cakupan', async () => {
    await readAll(admin);
    await inbound(phone, 'Masih ada?');
    await found(sales, 'message.mine');
    assert.equal((await of(admin, 'message.unassigned')).filter((n) => !n.readAt && n.conversationId === conv).length, 0);
    assert.equal((await list(other)).length, 0);
  });

  test('mention hanya bagi yang boleh melihat percakapan', async () => {
    await ok(admin, 'POST', `/conversations/${conv}/messages`, { body: `@sales${tag} @lain${tag} tolong cek`, isPrivateNote: true });
    const m = await found(sales, 'mention');
    assert.equal(m.priority, 'urgent');
    assert.equal((await of(other, 'mention')).length, 0);
  });

  test('membuka percakapan menandai terbaca & tidak ada notifikasi saat sedang dilihat', async () => {
    sales.socket!.emit(WS.view, conv);
    await until('terbaca setelah dibuka', async () => (await list(sales, '?filter=unread')).every((n) => n.conversationId !== conv));
    await inbound(phone, 'Saya tunggu');
    await sleep(600);
    assert.equal((await list(sales, '?filter=unread')).filter((n) => n.type === 'message.mine').length, 0);
    // Tab disembunyikan → dianggap tidak melihat
    sales.socket!.emit(WS.visibility, false);
    await sleep(300);
    await inbound(phone, 'Halo?');
    await found(sales, 'message.mine').then(() => until('belum dibaca', async () => (await list(sales, '?filter=unread')).some((n) => n.type === 'message.mine')));
    sales.socket!.emit(WS.leave);
    await sleep(200);
  });

  test('bisukan percakapan, mention tetap tembus; lalu buka bisuan', async () => {
    await readAll(sales);
    await ok(sales, 'POST', '/notifications/mutes', { kind: 'conversation', targetId: conv });
    assert.equal((await ok(sales, 'GET', '/notifications/mutes')).length, 1);
    await inbound(phone, 'Pesan saat dibisukan');
    await ok(admin, 'POST', `/conversations/${conv}/messages`, { body: `@sales${tag} mendesak`, isPrivateNote: true });
    await until('mention tembus', async () => (await list(sales, '?filter=unread')).some((n) => n.type === 'mention'));
    assert.equal((await list(sales, '?filter=unread')).filter((n) => n.type === 'message.mine').length, 0);
    await ok(sales, 'DELETE', `/notifications/mutes?kind=conversation&targetId=${conv}`);
    const forbidden = await call(other, 'POST', '/notifications/mutes', { kind: 'conversation', targetId: conv });
    assert.equal(forbidden.status, 403);
  });

  test('preferensi mematikan jenis; jam tenang membisukan yang tidak mendesak', async () => {
    await readAll(sales);
    await prefs(sales, { matrix: { 'message.mine': { inapp: false, push: false, email: false } } });
    await inbound(phone, 'Tidak boleh muncul');
    await sleep(600);
    assert.equal((await list(sales, '?filter=unread')).length, 0);
    await prefs(sales, { matrix: {}, quiet: { enabled: true, from: '00:00', to: '23:59' } });
    sales.events.length = 0;
    await inbound(phone, 'Saat jam tenang');
    await until('tercatat', async () => sales.events.length > 0);
    assert.equal(sales.events[0]!.alert, false);
    assert.equal(sales.events[0]!.sound, false);
    await ok(admin, 'POST', `/conversations/${conv}/messages`, { body: `@sales${tag} darurat`, isPrivateNote: true });
    await until('mendesak tetap berbunyi', async () => sales.events.some((e) => e.notification.type === 'mention' && e.alert));
    await prefs(sales, { quiet: { enabled: false, from: '21:00', to: '07:00' } });
  });

  test('daftar: filter jenis, tandai dibaca/belum, tunda', async () => {
    const unread = await list(sales, '?filter=unread');
    assert.ok(unread.length >= 2);
    assert.equal((await list(sales, '?filter=unread&group=task')).length, 0);
    const first = unread[0]!;
    await ok(sales, 'POST', '/notifications/read', { ids: [first.id] });
    assert.ok(!(await list(sales, '?filter=unread')).some((n) => n.id === first.id));
    await ok(sales, 'POST', `/notifications/${first.id}/unread`, {});
    await ok(sales, 'POST', `/notifications/${first.id}/snooze`, { minutes: 60 });
    assert.ok(!(await list(sales)).some((n) => n.id === first.id));
    assert.ok((await list(sales, '?filter=snoozed')).some((n) => n.id === first.id));
    await ok(sales, 'POST', `/notifications/${first.id}/snooze`, { minutes: 0 });
    // Milik orang lain tidak bisa disentuh
    assert.equal((await ok(other, 'POST', '/notifications/read', { ids: [first.id] })).updated, 0);
    await readAll(sales);
    assert.equal((await ok(sales, 'GET', '/notifications/unread-count')).unread, 0);
  });

  test('dialihkan keluar cakupan → notifikasi lama tidak lagi terlihat', async () => {
    await inbound(phone, 'Pesan sebelum dialihkan');
    await found(sales, 'message.mine');
    await ok(admin, 'PATCH', `/conversations/${conv}`, { assigneeId: admin.id });
    await tick();
    assert.equal((await list(sales)).filter((n) => n.conversationId === conv).length, 0);
    await found(sales, 'conversation.reassigned');
  });

  test('peran dengan penyamaran tidak melihat nomor pelanggan', async () => {
    const p = newPhone();
    await inbound(p, `Hubungi saya di ${p}`);
    const n = await found(junior, 'message.unassigned');
    assert.ok(!JSON.stringify(n).includes(p), 'nomor tidak bocor');
  });

  test('anti-banjir: setelah 20 per 10 menit menjadi senyap', async () => {
    await connect(junior);
    for (let i = 0; i < 24; i++) await ok(admin, 'POST', '/tasks', { title: `Banjir ${i}`, assigneeId: junior.id });
    await tick();
    await until('24 kejadian', async () => junior.events.filter((e) => e.notification.type === 'task.assigned').length === 24);
    assert.ok(junior.events.filter((e) => e.alert).length <= 20);
    assert.ok(junior.events.slice(-3).every((e) => !e.alert));
    await readAll(junior);
  });
});

describe('SLA, eskalasi & penjualan', () => {
  let conv = '';
  let contactId = '';

  test('SLA hampir & lewat batas, lalu eskalasi ke atasan', async () => {
    await db.insert(orchestrationSettings).values({ workspaceId: ws, data: { stickyDays: 0, intentRouting: false, reassignAfterMinutes: 0, sla: { normal: [60, 60], high: [30, 30], urgent: [15, 15] }, vipTags: [], handoverSummary: false, approvalGate: { juniorAll: false, maxDiscountPct: null, patterns: [] } } }).onConflictDoNothing();
    ({ id: conv, contactId } = await inbound(newPhone(), 'Tolong dibantu', 'Pak Budi'));
    await ok(admin, 'PATCH', `/conversations/${conv}`, { assigneeId: sales.id });
    await db.update(conversations).set({ slaDueAt: new Date(Date.now() + 2 * 60_000) }).where(eq(conversations.id, conv));
    await tick();
    await found(sales, 'sla.warning');
    await db.update(conversations).set({ slaDueAt: new Date(Date.now() - 60_000) }).where(eq(conversations.id, conv));
    await tick();
    const breach = await found(sales, 'sla.breached');
    assert.equal(breach.priority, 'urgent');
    await db.update(notifications).set({ escalateAt: new Date(Date.now() - 1000) }).where(eq(notifications.id, breach.id));
    await tick();
    const esc = await found(admin, 'escalation');
    assert.match(esc.title, /Belum ditindaklanjuti sales/);
  });

  test('membalas menyelesaikan notifikasi SLA & eskalasinya', async () => {
    await ok(sales, 'POST', `/conversations/${conv}/messages`, { body: 'Siap, kami bantu' });
    await until('SLA terbaca', async () => !(await list(sales, '?filter=unread')).some((n) => n.type.startsWith('sla.')));
    await until('eskalasi terbaca', async () => !(await list(admin, '?filter=unread')).some((n) => n.type === 'escalation'));
  });

  test('pesanan baru & dibayar, prospek panas, deal pindah tahap', async () => {
    await db.update(contacts).set({ ownerUserId: sales.id }).where(eq(contacts.id, contactId));
    const order = await ok(admin, 'POST', '/orders', { contactId, items: [{ name: 'Paket', price: 150000, qty: 1 }], status: 'confirmed' });
    await tick();
    const created = await found(sales, 'order.new');
    assert.equal(created.link, `/contacts?id=${contactId}`);
    await ok(admin, 'PATCH', `/orders/${order.id}`, { status: 'paid' });
    await tick();
    await found(sales, 'order.paid');

    const [hot] = await db.insert(leadStatuses).values({ workspaceId: ws, name: 'Hot', position: 1 }).returning();
    await ok(admin, 'PATCH', `/contacts/${contactId}`, { leadStatusId: hot!.id });
    await tick();
    await found(sales, 'lead.hot');

    const pipeline = await ok(admin, 'POST', '/pipelines', { name: 'Uji', stages: [{ name: 'Baru' }, { name: 'Penawaran' }] });
    const stages = (await ok(admin, 'GET', '/pipelines')).find((p: any) => p.id === pipeline.id).stages;
    const deal = await ok(admin, 'POST', '/deals', { contactId, stageId: stages[0].id });
    await ok(sales, 'PATCH', `/deals/${deal.id}`, { ownerId: sales.id });
    await ok(admin, 'PATCH', `/deals/${deal.id}`, { stageId: stages[1].id });
    await tick();
    await found(sales, 'deal.stage');
  });

  test('tugas: diberikan, jatuh tempo/terlambat, selesai → terbaca', async () => {
    const task = await ok(admin, 'POST', '/tasks', { title: 'Telepon Pak Budi', assigneeId: sales.id, dueAt: new Date(Date.now() - 2 * 3600_000).toISOString() });
    await tick();
    await found(sales, 'task.assigned');
    const late = await found(sales, 'task.overdue');
    assert.equal(late.link, `/tasks?id=${task.id}`);
    await ok(sales, 'PATCH', `/tasks/${task.id}`, { status: 'done' });
    assert.ok(!(await list(sales, '?filter=unread')).some((n) => n.type.startsWith('task.')));
  });
});

describe('Sistem, Aksi Otomatis, pengaturan & pengiriman luar', () => {
  test('channel terputus → admin; tersambung lagi → terbaca; agent tanpa izin tidak', async () => {
    await db.update(channels).set({ connStatus: 'logged_out' }).where(eq(channels.id, sim));
    await tick();
    const n = await found(admin, 'channel.disconnected');
    assert.equal(n.link, `/settings/channels?focus=${sim}`);
    assert.equal((await of(sales, 'channel.disconnected')).length, 0);
    await db.update(channels).set({ connStatus: 'connected' }).where(eq(channels.id, sim));
    await tick();
    assert.ok(!(await list(admin, '?filter=unread')).some((x) => x.type === 'channel.disconnected'));
  });

  test('lonjakan biaya AI → admin', async () => {
    await db.insert(aiRequests).values({ workspaceId: ws, requestKey: `uji-${tag}`, purpose: 'uji', status: 'ok', costMicroUsd: 5_000_000 });
    await tick();
    await found(admin, 'ai.spike');
  });

  test('aksi `notify` memakai mesin baru: prioritas, jenis, dedup & cakupan data', async () => {
    const { contactId } = await inbound(newPhone(), 'Untuk aturan', 'Bu Sari');
    await db.update(contacts).set({ ownerUserId: sales.id }).where(eq(contacts.id, contactId));
    const rule = await ok(admin, 'POST', '/auto/rules', {
      name: 'Uji notify',
      model: 'contacts',
      trigger: 'manual',
      actions: [
        { id: 'a1', type: 'notify', params: { to: `user:${sales.id}`, title: 'Cek {{record.name}}', body: 'dari aturan', priority: 'urgent' } },
        { id: 'a2', type: 'notify', params: { to: `user:${other.id}`, title: 'Di luar cakupan' } },
      ],
    });
    await ok(admin, 'POST', `/auto/rules/${rule.id}/run`, { recordIds: [contactId] });
    const n = await found(sales, 'automation');
    assert.equal(n.title, 'Cek Bu Sari');
    assert.equal(n.priority, 'urgent');
    assert.equal(n.link, `/contacts?id=${contactId}`);
    await ok(admin, 'POST', `/auto/rules/${rule.id}/run`, { recordIds: [contactId] });
    await until('dedup', async () => (await of(sales, 'automation')).some((x) => x.count === 2));
    assert.equal((await of(sales, 'automation')).length, 1);
    assert.equal((await of(other, 'automation')).length, 0);
  });

  test('tabel notifikasi tidak menjadi model Aksi Otomatis', async () => {
    const meta = JSON.stringify((await ok(admin, 'GET', '/auto/meta')).models.map((m: any) => m.key));
    assert.ok(meta.includes('"contacts"'));
    assert.ok(!/notification|push_subscriptions/.test(meta), meta);
  });

  test('anonimisasi/hapus permanen data sumber ikut menghapus notifikasinya', async () => {
    const a = await inbound(newPhone(), 'Data pribadi saya', 'Nama Rahasia');
    const b = await inbound(newPhone(), 'Satu lagi', 'Rahasia Dua');
    await until('tercatat', async () => (await db.select().from(notifications).where(eq(notifications.contactId, b.contactId))).length > 0);
    await db.update(contacts).set({ anonymizedAt: new Date() }).where(eq(contacts.id, a.contactId));
    assert.equal((await db.select().from(notifications).where(eq(notifications.contactId, a.contactId))).length, 0);
    await db.delete(conversations).where(eq(conversations.id, b.id));
    assert.equal((await db.select().from(notifications).where(eq(notifications.conversationId, b.id))).length, 0);
  });

  test('pengaturan workspace hanya untuk yang berizin & menolak nilai salah', async () => {
    assert.equal((await call(sales, 'GET', '/notifications/workspace')).status, 403);
    assert.equal((await call(sales, 'PUT', '/notifications/workspace', { retentionDays: 30 })).status, 403);
    assert.equal((await call(admin, 'PUT', '/notifications/workspace', { emailChannelId: sim })).status, 400);
    assert.equal((await call(sales, 'PUT', '/notifications/preferences', { timezone: 'Mars/Base' })).status, 400);
    const r = await ok(admin, 'PUT', '/notifications/workspace', { defaults: { 'deal.stage': { inapp: false } } });
    assert.equal(r.settings.defaults['deal.stage'].inapp, false);
    const mine = await ok(sales, 'GET', '/notifications/preferences');
    assert.equal(mine.types.find((t: any) => t.key === 'deal.stage').effective.inapp, false);
    assert.ok(!mine.types.some((t: any) => t.key === 'channel.disconnected'), 'jenis tanpa izin disembunyikan');
  });

  test('langganan push: tujuan privat ditolak, ikut hilang saat keluar', async () => {
    const keys = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
    for (const endpoint of ['http://push.example.test/x', 'https://127.0.0.1/x', 'https://localhost/x', 'https://[::1]/x']) {
      assert.equal((await call(junior, 'POST', '/notifications/push/subscribe', { endpoint, keys })).status, 400, endpoint);
    }
    await ok(junior, 'POST', '/notifications/push/subscribe', { endpoint: `https://push.invalid/${tag}`, keys });
    const info = await ok(junior, 'GET', '/notifications/push');
    assert.equal(info.devices, 1);
    assert.equal(Buffer.from(info.publicKey, 'base64url').length, 65);
    await ok(junior, 'POST', '/auth/logout', {});
    assert.equal((await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, junior.id))).length, 0);
  });

  test('pengirim push: payload terenkripsi + VAPID; langganan mati (410) dihapus', async () => {
    // Layanan push tiruan di localhost — hanya diizinkan di proses uji ini, bukan di server
    process.env.PUSH_EGRESS_MODE = 'open';
    const received: { headers: Record<string, unknown>; bytes: number; path: string }[] = [];
    const mock = createHttpServer((req, res) => {
      let bytes = 0;
      req.on('data', (c: Buffer) => (bytes += c.length));
      req.on('end', () => (received.push({ headers: req.headers, bytes, path: req.url! }), res.writeHead(req.url === '/mati' ? 410 : 201).end()));
    });
    await new Promise<void>((r) => mock.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(mock.address() as { port: number }).port}`;
    const [session] = await db.select().from(sessions).where(eq(sessions.userId, sales.id));
    const keys = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
    await db.insert(pushSubscriptions).values(['/hidup', '/mati'].map((p) => ({ userId: sales.id, sessionId: session!.id, endpoint: base + p, ...keys })));
    const { sendPush } = await import('../src/services/notification-delivery.ts');
    const sent = await sendPush(ws, sales.id, { title: 'Uji', body: 'Isi rahasia', link: '/inbox', tag: 't', urgent: true });
    assert.equal(sent, 1);
    const live = received.find((r) => r.path === '/hidup')!;
    assert.equal(live.headers['content-encoding'], 'aes128gcm');
    assert.equal(live.headers.urgency, 'high');
    assert.match(String(live.headers.authorization), /^vapid t=.+, k=.+/);
    assert.ok(live.bytes > 86);
    const left = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, sales.id));
    assert.deepEqual(left.map((l) => l.endpoint), [`${base}/hidup`]);
    mock.close();
  });

  test('retensi menghapus notifikasi lama, menyisakan yang baru', async () => {
    const old = new Date(Date.now() - 100 * 86400_000);
    const row = { workspaceId: ws, userId: other.id, type: 'automation', title: 'lama' };
    await db.insert(notifications).values([
      { ...row, groupKey: 'r1', readAt: old, updatedAt: old },
      { ...row, groupKey: 'r2', updatedAt: old }, // belum dibaca: masa simpan dua kali lipat
      { ...row, groupKey: 'r3', readAt: new Date() },
    ]);
    const { redis } = await import('../src/context.ts');
    await redis.del('ops:purge:lock');
    const { purgeOldData } = await import('../src/services/ops.ts');
    await purgeOldData();
    const left = await db.select({ k: notifications.groupKey }).from(notifications).where(eq(notifications.userId, other.id));
    assert.deepEqual(left.map((l) => l.k).sort(), ['r2', 'r3']);
  });

  test('email hanya ke staf lewat channel Email workspace; ringkasan', async () => {
    const port = await startSmtp();
    const [mailChannel] = await db
      .insert(channels)
      .values({
        workspaceId: ws,
        type: 'email',
        name: 'Email uji',
        configEncrypted: encrypt(JSON.stringify({ fromAddress: 'sistem@example.test', fromName: 'Uji', imapHost: '127.0.0.1', imapPort: 1, imapSecure: false, imapUser: 'x', imapPassword: 'x', smtpHost: '127.0.0.1', smtpPort: port, smtpSecure: false, smtpUser: 'x', smtpPassword: 'x' })),
      })
      .returning();
    await ok(admin, 'PUT', '/notifications/workspace', { emailChannelId: mailChannel!.id });
    await prefs(sales, { matrix: { 'task.assigned': { email: true } }, digest: 'daily', digestHour: 0 });
    await ok(admin, 'POST', '/tasks', { title: 'Lewat email', assigneeId: sales.id });
    await tick();
    await until('tugas tercatat', async () => (await of(sales, 'task.assigned')).some((n) => n.title.includes('Lewat email')));
    await db.update(notifications).set({ emailDueAt: new Date(Date.now() - 1000) }).where(and(eq(notifications.userId, sales.id), eq(notifications.type, 'task.assigned'), sql`email_due_at is not null`));
    await tick();
    await until('email tugas', async () => mails.some((m) => m.data.includes('Lewat email')));
    await until('email ringkasan', async () => mails.some((m) => /Ringkasan harian/.test(m.data)));
    await found(sales, 'digest');
    assert.ok(mails.every((m) => m.to.every((t) => t.endsWith(`-${tag}@example.test`))), 'penerima hanya staf uji');
    await ok(admin, 'PUT', '/notifications/workspace', { emailChannelId: null });
    assert.match((await ok(sales, 'GET', '/notifications/digest/preview')).head, /percakapan menunggu balasan/);
  });
});
