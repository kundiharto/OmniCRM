/**
 * Keamanan panel ERP di chat (ADR-0051) lewat HTTP terhadap server ClickERP TIRUAN. Tidak menyentuh ClickERP nyata dan tidak
 * mengirim pesan. Perlu API berjalan dengan ERP_PANEL_PRIVATE_HOSTS=127.0.0.1.
 */
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, test } from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import { auditLogs, channelMembers, channels, contactIdentities, contacts, conversations, createDb, roles, users, workspaceIntegrations, workspaces } from '@omni/db';
import { hashPassword } from '@omni/server';
import { ALL_PERMISSIONS } from '@omni/shared';
import { redis } from '../src/context.ts';
import { CACHE_TTL_MS, MemoryCache, PANEL_PATH, erpLink, parseDocuments, shapeDocuments, signPanelAssertion } from '../src/services/clickerp-panel.ts';
import { ClickErpMock } from './helpers/clickerp-mock.ts';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
const erp = new ClickErpMock();
let erpUrl = '';
type Who = { id: string; cookie: string };
const none: Who = { id: '', cookie: '' };
let ws = '', ws2 = '', inbox = '', hidden = '';
let admin = none, cs = none, sales = none, sales2 = none, unmapped = none, plain = none, dev = none, foreign = none;
let single = '', twin = '', stranger = '', blank = '', secretConv = '', singleContact = '';

async function call(method: string, path: string, who: Who, body?: unknown) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { cookie: who.cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as any, headers: res.headers };
}
const panel = (who: Who, conv = single, q = '?refresh=1') => call('GET', `/conversations/${conv}/erp${q}`, who);
const draft = (who: Who, over: Record<string, unknown> = {}, conv = single) => call('POST', `/conversations/${conv}/erp/drafts`, who, { kind: 'quotation', partnerId: 101, note: 'Kaos polos 50 pcs', requestId: randomUUID(), ...over });
const noLeak = (text: string) => assert.doesNotMatch(text, /RAHASIA|77770|margin|cost|purchase|standard_price|internal_note|credit/i);
const login = async (email: string) => (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })).headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');

before(async () => {
  const [w, w2] = await db.insert(workspaces).values([{ name: `__uji-panel-${tag}` }, { name: `__uji-panel2-${tag}` }]).returning();
  ws = w!.id; ws2 = w2!.id;
  const passwordHash = await hashPassword(password);
  const [devRole] = await db.insert(roles).values({ workspaceId: ws, name: 'Developer terbatas', baseRole: 'agent', level: 10, permissions: ['inbox.view', 'contacts.view', 'developers.manage'], dataScope: 'workspace', includeUnassigned: true, channelAccess: 'assigned', channelIds: [], maskedFields: [] }).returning();
  const mk = async (workspaceId: string, name: string, role: 'admin' | 'agent', roleId?: string): Promise<Who> => {
    const email = `${name}-${tag}@example.test`;
    const [u] = await db.insert(users).values({ workspaceId, name, email, role, roleId, active: true, passwordHash }).returning();
    return { id: u!.id, cookie: await login(email) };
  };
  admin = await mk(ws, 'admin', 'admin'); cs = await mk(ws, 'cs', 'agent'); sales = await mk(ws, 'sales', 'agent'); sales2 = await mk(ws, 'sales2', 'agent');
  unmapped = await mk(ws, 'belum', 'agent'); plain = await mk(ws, 'polos', 'agent'); dev = await mk(ws, 'dev', 'agent', devRole!.id); foreign = await mk(ws2, 'asing', 'admin');
  const ch = await db.insert(channels).values([{ workspaceId: ws, type: 'simulator' as const, name: 'Penjualan', aiDefaultMode: 'off' as const, settings: {} }, { workspaceId: ws, type: 'simulator' as const, name: 'Direksi', aiDefaultMode: 'off' as const, settings: {} }]).returning();
  inbox = ch[0]!.id; hidden = ch[1]!.id;
  await db.insert(channelMembers).values([cs, sales, sales2, unmapped, plain, dev].map((u) => ({ channelId: inbox, userId: u.id })));
  const conv = async (channelId: string, c: Partial<typeof contacts.$inferInsert>) => {
    const [k] = await db.insert(contacts).values({ workspaceId: ws, name: 'Budi', ...c }).returning();
    const ident = randomUUID();
    const [i] = await db.insert(contactIdentities).values({ workspaceId: ws, contactId: k!.id, channelId, identifier: ident, replyAddress: ident }).returning();
    const [v] = await db.insert(conversations).values({ workspaceId: ws, channelId, contactId: k!.id, identityId: i!.id, aiMode: 'off' }).returning();
    return [v!.id, k!.id] as const;
  };
  [single, singleContact] = await conv(inbox, { phone: '6281200000101' });
  [twin] = await conv(inbox, { phone: '6281200000200' });
  [stranger] = await conv(inbox, { phone: '6281200000999' });
  [blank] = await conv(inbox, {});
  [secretConv] = await conv(hidden, { phone: '6281200000101' });

  erpUrl = await erp.start();
  erp.partners = [
    { id: 101, name: 'Budi Santoso', company: 'PT Maju Jaya', phones: ['+6281200000101'] },
    { id: 201, name: 'Sari Dewi', company: 'CV Sinar', phones: ['+6281200000200'] }, { id: 202, name: 'Toko Sinar', company: null, phones: ['+6281200000200'] },
  ];
  erp.sales = [{ number: 'S00041', partner: 101, owner: sales.id, total: 5_000_000, status: 'sent' }, { number: 'S-MILIK-SALES-LAIN', partner: 101, owner: sales2.id, total: 9_000_000, status: 'sent' }];
  erp.users.set(cs.id, 'cs').set(sales.id, 'cs_sales').set(sales2.id, 'cs_sales').set(plain.id, 'other');

  assert.deepEqual((await panel(cs)).json, { state: 'problem', problem: 'disabled' });
  const saved = await call('PUT', '/integrations/clickerp', admin, { baseUrl: erpUrl, appUrl: 'https://erp.contoh.co.id' });
  assert.equal(saved.status, 200, saved.text);
  assert.match(saved.json.secret, /^omni_panel_[\w-]{43}$/);
  erp.clientId = saved.json.clientId; erp.secret = saved.json.secret;
});
beforeEach(() => erp.reset());
after(async () => {
  await erp.stop();
  for (const id of [ws, ws2]) if (id) await db.delete(workspaces).where(eq(workspaces.id, id));
  await client.end();
  redis.disconnect();
  setTimeout(() => process.exit(), 300).unref();
});

describe('peran ClickERP menentukan isi', () => {
  test('CS murni: ringkasan saja, tanpa daftar Sales, tombol draf, margin, atau biaya, walau ClickERP keliru mengirimnya', async () => {
    for (const mode of ['normal', 'leaky'] as const) {
      erp.mode = mode;
      const r = await panel(cs);
      assert.equal(r.json.state, 'ready', r.text);
      assert.deepEqual([r.json.views, r.json.actions, r.json.quotations, r.json.inquiries], [['summary'], [], [], []]);
      for (const row of r.json.summary) assert.deepEqual(Object.keys(row).sort(), ['currency', 'dueDate', 'number', 'residual', 'status', 'total', 'type']);
      assert.deepEqual(r.json.summary[0], { number: 'INV/101/0001', type: 'invoice', total: 12_500_000, residual: 4_000_000, currency: 'IDR', dueDate: '2026-12-10', status: 'partial' });
      assert.deepEqual(r.json.summary.map((s: any) => [s.number, s.type]), [['INV/101/0001', 'invoice'], ['S00041', 'quotation'], ['S-MILIK-SALES-LAIN', 'quotation']]);
      noLeak(r.text);
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
  });
  test('CS merangkap Sales: hanya penawaran miliknya, tanpa dokumen Sales lain dan tanpa margin', async () => {
    erp.mode = 'leaky';
    const r = await panel(sales);
    assert.deepEqual(r.json.quotations.map((q: any) => q.number), ['S00041']);
    assert.deepEqual(r.json.actions, ['inquiry', 'quotation']);
    assert.equal(r.json.quotations[0].url, 'https://erp.contoh.co.id/odoo/sales/S00041');
    assert.deepEqual(r.json.summary.map((s: any) => s.number), ['INV/101/0001']);
    assert.doesNotMatch(r.text, /SALES-LAIN/);
    noLeak(r.text);
  });
  test('user belum dipetakan atau dinonaktifkan → unmapped; tanpa hak dokumen → no_access', async () => {
    assert.deepEqual((await panel(unmapped)).json, { state: 'problem', problem: 'unmapped' });
    erp.users.set(unmapped.id, 'inactive');
    assert.deepEqual((await panel(unmapped)).json, { state: 'problem', problem: 'unmapped' });
    erp.users.delete(unmapped.id);
    assert.deepEqual((await panel(plain)).json, { state: 'problem', problem: 'no_access' });
    assert.equal(erp.count('documents'), 1, 'user tanpa pemetaan tidak pernah sampai ke dokumen');
  });
  test('identitas selalu dari sesi: parameter user dari klien tidak berpengaruh', async () => {
    await panel(cs, single, `?refresh=1&userId=${sales.id}&sub=${sales.id}`);
    assert.deepEqual([...new Set(erp.calls.map((c) => c.sub))], [cs.id]);
    assert.equal((await draft(cs, { userId: sales.id })).status, 400);
  });
  test('inbox bukan haknya, workspace lain, dan tanpa login ditolak sebelum memanggil ClickERP', async () => {
    assert.equal((await panel(cs, secretConv)).status, 403);
    assert.equal((await draft(cs, {}, secretConv)).status, 403);
    assert.equal((await panel(foreign)).status, 404);
    assert.equal((await panel(none)).status, 401);
    assert.equal(erp.calls.length, 0);
  });
});

describe('kontak ambigu', () => {
  test('dua kecocokan → pemilih; transaksi belum dimuat sampai dipilih', async () => {
    const r = await panel(sales, twin);
    assert.equal(r.json.state, 'ambiguous');
    assert.deepEqual(r.json.candidates, [{ id: 201, name: 'Sari Dewi', company: 'CV Sinar' }, { id: 202, name: 'Toko Sinar', company: null }]);
    assert.equal(erp.count('documents'), 0);
    const picked = await panel(sales, twin, '?partnerId=202');
    assert.deepEqual([picked.json.state, picked.json.contact.id, picked.json.canChangeContact], ['ready', 202, true]);
    assert.equal(picked.json.summary[0].number, 'INV/202/0001');
  });
  test('record di luar kandidat tidak bisa diminta, juga untuk draf', async () => {
    assert.equal((await panel(sales, twin, '?partnerId=101')).json.state, 'ambiguous');
    assert.equal((await draft(sales, { partnerId: 101 }, twin)).status, 409);
    assert.deepEqual([erp.count('documents'), erp.drafts.length], [0, 0]);
    // Kontak tunggal: ID lain dari browser diabaikan
    assert.equal((await panel(sales, single, '?refresh=1&partnerId=202')).json.contact.id, 101);
  });
  test('tidak ada kecocokan, dan kontak tanpa nomor maupun email', async () => {
    assert.equal((await panel(sales, stranger)).json.problem, 'no_match');
    const n = erp.calls.length;
    assert.equal((await panel(sales, blank)).json.problem, 'no_identity');
    assert.equal(erp.calls.length, n);
  });
});

describe('bukti user', () => {
  const path = `${PANEL_PATH}/documents`;
  const body = JSON.stringify({ partner_id: 101, limit: 20 });
  const send = async (token: string, raw = body, p = path) => { const r = await fetch(`${erpUrl}${p}`, { method: 'POST', body: raw, headers: { 'x-omni-user-assertion': token } }); return r.status; };
  const cfg = () => ({ clientId: erp.clientId, secret: erp.secret });
  test('palsu, kedaluwarsa, dipakai ulang, atau dipindah ke permintaan lain → 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    assert.equal(await send(signPanelAssertion(cfg(), cs.id, path, body)), 200);
    const once = signPanelAssertion(cfg(), cs.id, path, body);
    assert.deepEqual([await send(once), await send(once)], [200, 401], 'dipakai ulang');
    assert.equal(await send(signPanelAssertion({ ...cfg(), secret: 'lain' }, cs.id, path, body)), 401, 'rahasia salah');
    assert.equal(await send(signPanelAssertion({ ...cfg(), clientId: randomUUID() }, cs.id, path, body)), 401, 'penerbit salah');
    assert.equal(await send(signPanelAssertion(cfg(), cs.id, path, body, now - 300)), 401, 'kedaluwarsa');
    assert.equal(await send(signPanelAssertion(cfg(), cs.id, path, body), JSON.stringify({ partner_id: 202, limit: 20 })), 401, 'isi diganti');
    assert.equal(await send(signPanelAssertion(cfg(), cs.id, path, body), body, `${PANEL_PATH}/drafts`), 401, 'jalur diganti');
    const [h, , s] = signPanelAssertion(cfg(), cs.id, path, body).split('.');
    const forged = Buffer.from(JSON.stringify({ iss: erp.clientId, aud: 'clickerp-omni-panel', sub: sales.id, iat: now, exp: now + 60, jti: randomUUID() })).toString('base64url');
    assert.equal(await send(`${h}.${forged}.${s}`), 401, 'user diganti');
    assert.equal(await send(`${Buffer.from('{"alg":"none"}').toString('base64url')}.${forged}.x`), 401, 'tanpa algoritma');
    const head = `${h}.${forged}`;
    assert.equal(await send(`${head}.${createHmac('sha256', erp.secret).update(head).digest('base64url')}`), 401, 'tanpa ikatan permintaan');
  });
  test('rahasia tidak cocok → misconfigured, bukan data', async () => {
    const real = erp.secret;
    erp.secret = 'diganti-di-clickerp';
    try { assert.deepEqual((await panel(cs)).json, { state: 'problem', problem: 'misconfigured' }); } finally { erp.secret = real; }
  });
});

describe('cache & zero-copy', () => {
  test('cache tidak pernah dipakai user lain', async () => {
    const mine = await panel(sales);
    assert.match(mine.text, /S00041/);
    const n = erp.calls.length;
    assert.equal((await panel(sales, single, '')).json.fetchedAt, mine.json.fetchedAt);
    assert.equal(erp.calls.length, n, 'user yang sama memakai cache');
    // sales2 berperan sama dan membuka chat yang sama, tetapi belum pernah membuka panel
    const other = await panel(sales2, single, '');
    assert.deepEqual(erp.calls.slice(n).map((c) => [c.op, c.sub]), [['contacts/resolve', sales2.id], ['documents', sales2.id]]);
    assert.doesNotMatch(other.text, /S00041/);
    const summaryOnly = await panel(cs, single, '');
    assert.deepEqual([summaryOnly.json.views, summaryOnly.json.quotations], [['summary'], []]);
  });
  test('isi cache hilang setelah TTL dan jumlahnya dibatasi', () => {
    assert.ok(CACHE_TTL_MS <= 30_000);
    const c = new MemoryCache(1000, 3);
    c.set('a|1', 'x', 0);
    assert.equal(c.get('a|1', 999), 'x');
    assert.equal(c.get('a|1', 1000), undefined);
    assert.equal(c.size, 0);
    for (let i = 0; i < 10; i++) c.set(`k${i}`, i, 0);
    assert.equal(c.size, 3);
  });
  test('tidak ada tabel yang menyimpan isi transaksi', async () => {
    await panel(sales);
    await draft(sales, { note: 'CATATAN-UNIK-ZEROCOPY' });
    const tables = await db.execute<{ t: string }>(sql`select table_name as t from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`);
    const hits: string[] = [];
    for (const { t } of tables) {
      const [r] = await db.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(t)} x where x::text like '%INV/101/0001%' or x::text like '%S00041%' or x::text like '%INQ/101%' or x::text like '%UNIK-ZEROCOPY%' or x::text like '%PT Maju Jaya%'`);
      if (r!.n) hits.push(t);
    }
    assert.deepEqual(hits, []);
  });
});

describe('ClickERP bermasalah', () => {
  test('lambat → berhenti di 5 detik; percakapan lain tidak ikut menunggu; chat tetap jalan', async () => {
    erp.mode = 'slow';
    const t = Date.now();
    const waiting = panel(cs);
    const chatAt = Date.now();
    assert.equal((await call('GET', `/conversations/${single}/messages`, cs)).status, 200);
    assert.ok(Date.now() - chatAt < 2000, 'chat tidak menunggu ClickERP');
    assert.deepEqual((await waiting).json, { state: 'problem', problem: 'unavailable' });
    assert.ok(Date.now() - t < 6200);
    const again = Date.now();
    assert.equal((await panel(cs, stranger, '')).json.problem, 'unavailable');
    assert.ok(Date.now() - again < 1000, 'tidak menunggu lagi');
    erp.mode = 'normal';
    assert.equal((await panel(cs)).json.state, 'ready', '"Coba lagi" langsung memeriksa ulang');
  });
  test('galat, jawaban rusak, modul belum ada, pengalihan, dan kontak tertukar tidak membocorkan apa pun', async () => {
    for (const [mode, problem] of [['broken', 'unavailable'], ['garbage', 'misconfigured'], ['no_module', 'misconfigured'], ['moved', 'misconfigured'], ['wrong_partner', 'misconfigured']] as const) {
      erp.mode = mode;
      const r = await panel(cs);
      assert.deepEqual(r.json, { state: 'problem', problem }, mode);
    }
  });
});

describe('draf', () => {
  test('klik ganda → satu draf, satu catatan audit tanpa isi transaksi', async () => {
    const requestId = randomUUID();
    const body = { requestId, note: 'Kaos 50 pcs' };
    const [a, b] = await Promise.all([draft(sales, body), draft(sales, body)]);
    const c = await draft(sales, body);
    assert.equal(a.json.status, 'created', a.text);
    assert.deepEqual([b.json, c.json], [a.json, a.json]);
    assert.equal(erp.drafts.length, 1);
    assert.deepEqual([erp.drafts[0]!.sub, erp.drafts[0]!.partner, erp.drafts[0]!.note], [sales.id, 101, 'Kaos 50 pcs']);
    assert.match(erp.drafts[0]!.conversationUrl!, new RegExp(`/inbox/${single}$`));
    noLeak(a.text);
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.workspaceId, ws), eq(auditLogs.action, 'erp.draft_created'), eq(auditLogs.actorId, sales.id)));
    assert.equal(logs.filter((l) => l.targetId === single).length >= 1, true);
    for (const l of logs) assert.deepEqual(l.meta, { kind: 'quotation' });
    assert.equal((await draft(sales, { requestId, note: 'isi lain' })).status, 409);
    assert.equal(erp.drafts.length, 1);
  });
  test('jawaban hilang di jalan → uncertain; ulangi dengan kunci sama tidak menggandakan', async () => {
    const requestId = randomUUID();
    erp.mode = 'lost_reply';
    assert.deepEqual((await draft(sales, { requestId, kind: 'inquiry' })).json, { status: 'uncertain' });
    erp.mode = 'normal';
    const r = await draft(sales, { requestId, kind: 'inquiry' });
    assert.equal(r.json.status, 'created');
    assert.equal(erp.drafts.length, 1);
  });
  test('CS murni dan user belum dipetakan ditolak ClickERP, bukan sekadar tombol yang disembunyikan', async () => {
    const a = await draft(cs);
    const b = await draft(unmapped);
    assert.deepEqual([a.status, b.status, erp.drafts.length], [403, 403, 0]);
    assert.match(b.json.error, /admin mapping/);
    noLeak(a.text + b.text);
  });
  test('draf baru langsung muncul di daftar', async () => {
    await panel(sales);
    const r = await draft(sales);
    assert.ok((await panel(sales, single, '')).json.quotations.some((q: any) => q.number === r.json.number));
  });
});

describe('pengaturan', () => {
  test('rahasia terenkripsi, tidak pernah ditampilkan ulang, dan hanya admin penuh yang bisa mengatur', async () => {
    const view = await call('GET', '/integrations/clickerp', admin);
    assert.equal(view.json.configured, true);
    assert.ok(!view.text.includes(erp.secret));
    const [row] = await db.select().from(workspaceIntegrations).where(eq(workspaceIntegrations.workspaceId, ws));
    assert.ok(!row!.configEncrypted.includes(erp.secret) && !row!.configEncrypted.includes('127.0.0.1'));
    assert.deepEqual([(await call('GET', '/integrations/clickerp', cs)).status, (await call('GET', '/integrations/clickerp', dev)).json.canManage], [403, false]);
    for (const [m, p, b] of [['PUT', '', { baseUrl: erpUrl }], ['POST', '/rotate', {}], ['DELETE', '', undefined]] as const) assert.equal((await call(m, `/integrations/clickerp${p}`, dev, b)).status, 403, m);
  });
  test('alamat berbahaya ditolak', async () => {
    for (const baseUrl of ['http://169.254.169.254', 'http://10.0.0.5', 'https://192.168.1.4', 'http://erp.contoh.co.id', 'ftp://erp.contoh.co.id', 'https://a:b@erp.contoh.co.id', `${erpUrl}/web?x=1`, 'bukan-url']) {
      assert.equal((await call('PUT', '/integrations/clickerp', admin, { baseUrl })).status, 400, baseUrl);
    }
  });
  test('uji koneksi: terpetakan, belum terpetakan, dan gagal', async () => {
    assert.deepEqual((await call('POST', '/integrations/clickerp/test', admin, {})).json, { ok: true, mapped: false });
    erp.users.set(admin.id, 'cs_sales');
    assert.deepEqual((await call('POST', '/integrations/clickerp/test', admin, {})).json, { ok: true, mapped: true, userName: 'Pengguna cs_sales', views: ['summary', 'sales'], actions: ['inquiry', 'quotation'] });
    erp.mode = 'no_module';
    assert.deepEqual((await call('POST', '/integrations/clickerp/test', admin, {})).json, { ok: false, problem: 'misconfigured' });
  });
  test('alamat sama → rahasia tetap; ganti alamat atau rotasi → rahasia baru, cache lama tidak terpakai', async () => {
    const put = (b: unknown) => call('PUT', '/integrations/clickerp', admin, b);
    assert.equal((await put({ baseUrl: erpUrl, appUrl: 'https://erp.contoh.co.id' })).json.secret, undefined);
    await panel(sales);
    const n = erp.count('documents');
    const rotated = await call('POST', '/integrations/clickerp/rotate', admin, {});
    assert.notEqual(rotated.json.secret, erp.secret);
    assert.equal((await panel(sales, single, '')).json.problem, 'misconfigured');
    assert.equal(erp.count('documents'), n);
    const moved = await put({ baseUrl: 'https://erp-lain.contoh.co.id' });
    assert.ok(moved.json.secret && moved.json.secret !== rotated.json.secret);
    const back = await put({ baseUrl: erpUrl, enabled: false });
    assert.equal((await panel(sales)).json.problem, 'disabled');
    assert.equal((await draft(sales)).status, 409);
    erp.secret = back.json.secret;
    assert.equal((await put({ baseUrl: erpUrl })).json.secret, undefined);
    assert.equal((await panel(sales)).json.state, 'ready');
  });
});

describe('penyaring (tanpa jaringan)', () => {
  test('tautan hanya ke server ClickERP', () => {
    const cfg = { baseUrl: 'https://erp.contoh.co.id', appUrl: '' };
    assert.equal(erpLink(cfg, '/odoo/sales/1'), 'https://erp.contoh.co.id/odoo/sales/1');
    for (const p of [null, 'javascript:alert(1)', '//jahat.example', '/\\jahat.example', 'https://jahat.example/x', '\t//jahat.example']) assert.equal(erpLink(cfg, p), null, String(p));
  });
  test('status asing menjadi kode netral; tampilan & aksi asing diabaikan', () => {
    const out = shapeDocuments({ baseUrl: 'https://erp.contoh.co.id', appUrl: '' }, parseDocuments({ partner_id: 1, views: ['summary', 'gaji'], actions: ['hapus', 'quotation'], summary: [{ number: 'INV/1', type: 'invoice', total: 1, currency: 'IDR', status: 'margin 40%' }] }));
    assert.deepEqual([out.views, out.actions, out.summary[0]!.status], [['summary'], [], 'unknown']);
  });
  test('daftar izin bawaan tidak berubah: panel memakai izin inbox & kontak yang ada', () => assert.ok(!ALL_PERMISSIONS.some((p) => /erp/.test(p))));
});
