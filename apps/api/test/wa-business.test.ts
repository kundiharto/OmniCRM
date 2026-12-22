/**
 * WhatsApp Business (ADR-0048): pembatasan nomor, sinkron label ↔ tag, rute label/katalog/pesanan.
 * Memanggil layanan langsung dengan operasi WhatsApp tiruan; workspace sementara, tidak menyentuh WhatsApp.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { channelMembers, channels, contactIdentities, contacts, contactTags, conversations, createDb, messages, notifications, orderItems, orders, products, tags, users, waLabelChats, waLabels, workspaces } from '@omni/db';
import { createRedis, hashPassword } from '@omni/server';
import { setIo } from '../src/context.ts';
import { orderFromMessage } from '../src/routes/wa-business.ts';
import { applyLabelChat, applyLabelEdit, applyLimits, massSendBlock, reconcileLabels } from '../src/services/wa-business.ts';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const redis = createRedis();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
let ws = '', wa = '', admin = '', agent = '', contact = '', conv = '';
const NUM = '6285700000001';
let ops: { jid: string; labelId: string; labeled: boolean }[] = [];
const op = async (_: string, a: (typeof ops)[number]) => void ops.push(a);
const ch = async () => (await db.select().from(channels).where(eq(channels.id, wa)))[0]!;
const sync = async (mode: 'in' | 'both') => ((ops = []), reconcileLabels(await ch(), mode, op));
const tagNames = async () => (await db.select({ n: tags.name }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(eq(contactTags.contactId, contact))).map((r) => r.n).sort();
let clock = Date.now() - 1e6;
const label = (labelId: string, labeled: boolean, identifier = NUM, at = ++clock) => applyLabelChat({ channelId: wa, labelId, identifier, labeled, at });

async function call(method: string, path: string, body?: unknown, as = admin) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { cookie: as, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json().catch(() => null)) as any, headers: res.headers };
}

before(async () => {
  const room = { to: () => room, except: () => room, emit: () => true, sockets: { adapter: { rooms: new Map() }, sockets: new Map() } };
  setIo(room as never);
  ws = (await db.insert(workspaces).values({ name: `__uji-wabiz-${tag}` }).returning())[0]!.id;
  const passwordHash = await hashPassword(password);
  const mk = async (name: string, role: 'admin' | 'agent') => {
    const [u] = await db.insert(users).values({ workspaceId: ws, name, email: `${name}-${tag}@example.test`, role, passwordHash }).returning();
    return u!.id;
  };
  const ids = [await mk('admin', 'admin'), await mk('agen', 'agent')];
  // active=false: gateway sungguhan (bila ada) & penjadwal tidak pernah menyentuh channel uji ini
  wa = (await db.insert(channels).values({ workspaceId: ws, type: 'wa_baileys', name: 'WA uji', connStatus: 'connected', active: false }).returning())[0]!.id;
  await db.insert(channelMembers).values(ids.map((userId) => ({ channelId: wa, userId })));
  contact = (await db.insert(contacts).values({ workspaceId: ws, name: 'Pelanggan uji', phone: NUM }).returning())[0]!.id;
  const [i] = await db.insert(contactIdentities).values({ workspaceId: ws, contactId: contact, channelId: wa, identifier: NUM, replyAddress: `${NUM}@s.whatsapp.net` }).returning();
  conv = (await db.insert(conversations).values({ workspaceId: ws, channelId: wa, contactId: contact, identityId: i!.id }).returning())[0]!.id;
  const login = async (n: string) => {
    const r = await call('POST', '/auth/login', { email: `${n}-${tag}@example.test`, password }, '');
    assert.equal(r.status, 200);
    return r.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
  };
  admin = await login('admin');
  agent = await login('agen');
});
after(async () => {
  if (ws) {
    await db.delete(orders).where(eq(orders.workspaceId, ws));
    await db.delete(workspaces).where(eq(workspaces.id, ws));
  }
  await redis.del(`wa:catalog:${wa}`, `wa:label:reread:${wa}`);
  await client.end();
  setTimeout(() => process.exit(), 300).unref(); // koneksi milik context.ts API
});

describe('pembatasan nomor', () => {
  test('kuota & timelock digabung; kampanye ditahan; satu notifikasi per kenaikan tingkat', async () => {
    assert.equal(await massSendBlock(await ch()), null);
    await applyLimits({ channelId: wa, cap: { status: 'FIRST_WARNING', used: 8, total: 10, endsAt: null } });
    assert.equal(await massSendBlock(await ch()), null);
    await Promise.all([applyLimits({ channelId: wa, cap: { status: 'CAPPED', used: 10, total: 10, endsAt: null } }), applyLimits({ channelId: wa, lock: { active: false, until: null, type: null } })]);
    const c = await ch();
    assert.equal(c.waLimits?.cap?.status, 'CAPPED');
    assert.equal(c.waLimits?.lock?.active, false);
    assert.match((await massSendBlock(c))!, /habis/);
    // notifikasi dikirim di latar: tunggu sampai muncul, bukan jeda tetap
    const limited = () => db.select().from(notifications).where(and(eq(notifications.workspaceId, ws), eq(notifications.type, 'channel.limited')));
    let n = await limited();
    for (let i = 0; i < 50 && !n.length; i++) {
      await new Promise((r) => setTimeout(r, 100));
      n = await limited();
    }
    assert.ok(n.length >= 1);
    await applyLimits({ channelId: wa, cap: { status: 'NONE', used: 0, total: 10, endsAt: null } });
    assert.equal(await massSendBlock(await ch()), null);
  });
});

describe('label ↔ tag', () => {
  test('dari HP: tag dibuat/dipasangkan (tanpa beda huruf), dipasang & dilepas', async () => {
    await db.insert(tags).values({ workspaceId: ws, name: 'VIP' });
    await applyLabelEdit({ channelId: wa, labelId: '1', name: 'vip', deleted: false });
    await applyLabelEdit({ channelId: wa, labelId: '2', name: 'Lunas', deleted: false });
    await label('1', true);
    await label('2', true);
    await sync('in');
    assert.deepEqual(await tagNames(), ['Lunas', 'VIP']);
    await label('2', false);
    await sync('in');
    assert.deepEqual(await tagNames(), ['VIP']);
    assert.equal(ops.length, 0);
  });
  test('event lama yang terlambat diabaikan', async () => {
    await label('1', false, NUM, 1000);
    await sync('in');
    assert.deepEqual(await tagNames(), ['VIP']);
  });
  test('chat berlabel tanpa kontak: tidak dilepas dari HP, tidak membuat kontak', async () => {
    await label('1', true, '6285799999999');
    await sync('both');
    assert.equal(ops.length, 0);
    assert.equal((await db.select().from(contacts).where(eq(contacts.workspaceId, ws))).length, 1);
  });
  test('dua arah: tag dilepas/dipasang di CRM diteruskan sekali', async () => {
    await db.delete(contactTags).where(eq(contactTags.contactId, contact));
    await sync('both');
    assert.deepEqual(ops, [{ jid: `${NUM}@s.whatsapp.net`, labelId: '1', labeled: false }]);
    await sync('both');
    assert.equal(ops.length, 0);
    const [lunas] = await db.select().from(tags).where(and(eq(tags.workspaceId, ws), eq(tags.name, 'Lunas')));
    await db.insert(contactTags).values({ contactId: contact, tagId: lunas!.id });
    await sync('both');
    assert.deepEqual(ops, [{ jid: `${NUM}@s.whatsapp.net`, labelId: '2', labeled: true }]);
    await sync('both');
    assert.equal(ops.length, 0);
  });
  test('tag dihapus di CRM → dibuat lagi dari label, label di HP tidak ikut terlepas', async () => {
    await db.delete(tags).where(and(eq(tags.workspaceId, ws), eq(tags.name, 'Lunas')));
    await sync('both');
    assert.equal(ops.length, 0);
    assert.deepEqual(await tagNames(), ['Lunas']);
  });
  test('label dihapus di HP: tag kontak tetap', async () => {
    await applyLabelEdit({ channelId: wa, labelId: '2', name: null, deleted: true });
    await sync('both');
    assert.deepEqual(await tagNames(), ['Lunas']);
    assert.equal((await db.select().from(waLabelChats).where(and(eq(waLabelChats.channelId, wa), eq(waLabelChats.labelId, '2')))).length, 0);
  });
  test('rute: pasangkan manual, tag ganda ditolak, agen ditolak', async () => {
    await applyLabelEdit({ channelId: wa, labelId: '3', name: 'Baru', deleted: false });
    const l = await call('GET', `/channels/${wa}/labels`);
    assert.equal(l.status, 200);
    assert.deepEqual(l.data.labels.map((x: any) => x.name), ['Baru', 'vip']);
    const vip = l.data.labels.find((x: any) => x.name === 'vip');
    assert.equal((await call('PATCH', `/channels/${wa}/labels/3`, { tagId: vip.tagId })).status, 409);
    assert.equal((await call('PATCH', `/channels/${wa}/labels/1`, { tagId: null })).status, 200);
    await sync('in');
    assert.equal((await db.select().from(waLabels).where(and(eq(waLabels.channelId, wa), eq(waLabels.labelId, '1'))))[0]!.tagId, null); // tidak dipasangkan otomatis lagi
    assert.equal((await call('GET', `/channels/${wa}/labels`, undefined, agent)).status, 403);
  });
});

describe('katalog & pesanan', () => {
  const item = (id: string, name: string, rawPrice: number, retailerId: string | null = null) => ({ id, name, description: 'Deskripsi', rawPrice, currency: 'IDR', retailerId, url: null, imageUrl: null, hidden: false });
  test('impor: buat, hubungkan lewat SKU tanpa menimpa, lalu timpa bila diminta', async () => {
    await db.insert(products).values({ workspaceId: ws, name: 'Teh lama', sku: 'TEH', price: 5000 });
    await redis.set(`wa:catalog:${wa}`, JSON.stringify({ truncated: false, items: [item('p1', 'Kopi', 25_000_000), item('p2', 'Teh', 9_000_000, 'TEH')] }), 'EX', 60);
    const pre = await call('GET', `/channels/${wa}/catalog`);
    assert.deepEqual(pre.data.items.map((i: any) => i.product?.name ?? null), [null, 'Teh lama']);
    const a = await call('POST', `/channels/${wa}/catalog/import`, { ids: ['p1', 'p2'], divisor: 1000 });
    assert.deepEqual(a.data, { created: 1, updated: 0, linked: 1, failed: [] });
    const get = async (id: string) => (await db.select().from(products).where(and(eq(products.workspaceId, ws), eq(products.waProductId, id))))[0]!;
    assert.equal((await get('p1')).price, 25_000);
    assert.equal((await get('p2')).price, 5000);
    await call('POST', `/channels/${wa}/catalog/import`, { ids: ['p1', 'p2'], divisor: 1000, updateExisting: true });
    assert.equal((await get('p2')).price, 9000);
    assert.equal((await db.select().from(products).where(eq(products.workspaceId, ws))).length, 2);
    assert.equal((await call('POST', `/channels/${wa}/catalog/import`, { ids: ['p1'], divisor: 1000 }, agent)).status, 403);
  });
  test('pesanan: draft dengan produk terhubung & harga pasti; klik ganda dan harga meragukan ditolak', async () => {
    const mk = async () => (await db.insert(messages).values({ workspaceId: ws, conversationId: conv, channelId: wa, direction: 'in', senderType: 'contact', body: 'x', meta: { waOrder: { orderId: 'O9', token: 'T', itemCount: 3, total: 77_000, currency: 'IDR' } } }).returning())[0]!;
    const [me] = await db.select().from(users).where(eq(users.workspaceId, ws));
    const details = (total: number) => async () => ({ total, currency: 'IDR', products: [{ id: 'p1', name: 'Kopi', quantity: 2, price: 25_000_000 }, { id: 'zz', name: 'Gelas', quantity: 1, price: 27_000_000 }] });
    const m = await mk();
    const r = await Promise.allSettled([orderFromMessage(me!, m, details(77_000_000)), orderFromMessage(me!, m, details(77_000_000))]);
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1, String(r.map((x) => (x.status === 'rejected' ? x.reason : 'ok'))));
    const rows = await db.select().from(orders).where(eq(orders.workspaceId, ws));
    assert.deepEqual(rows.map((o) => [o.status, o.total, o.contactId]), [['draft', 77_000, contact]]);
    const lines = await db.select().from(orderItems).where(eq(orderItems.orderId, rows[0]!.id));
    assert.deepEqual(lines.map((l) => [l.name, l.qty, l.price, !!l.productId]).sort(), [['Gelas', 1, 27_000, false], ['Kopi', 2, 25_000, true]]);
    await assert.rejects(orderFromMessage(me!, await mk(), details(123)), /tidak bisa dipastikan/);
    await db.delete(orders).where(eq(orders.workspaceId, ws));
  });
  test('pesanan: ditolak bila bukan pesanan / sudah dibuat', async () => {
    const mk = async (meta: Record<string, unknown>) => (await db.insert(messages).values({ workspaceId: ws, conversationId: conv, channelId: wa, direction: 'in', senderType: 'contact', body: 'x', meta }).returning())[0]!.id;
    assert.equal((await call('POST', `/messages/${await mk({})}/wa-order`)).status, 400);
    assert.equal((await call('POST', `/messages/${await mk({ waOrder: { orderId: 'O', token: 'T', crmOrderId: 'x', crmOrderNumber: 'ORD-1' } })}/wa-order`)).status, 409);
    assert.equal((await db.select().from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId)).where(eq(orders.workspaceId, ws))).length, 0);
  });
});
