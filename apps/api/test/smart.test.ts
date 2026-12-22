/**
 * Uji Smart Contact & Smart Task (ADR-0031) terhadap API dev yang sedang berjalan.
 * Memakai workspace sementara dengan channel Simulator saja — tidak ada kiriman ke pelanggan nyata.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import {
  channelMembers,
  channels,
  contactIdentities,
  contactInsights,
  contactRelationships,
  contacts,
  conversations,
  createDb,
  deals,
  leadStatuses,
  messages,
  orders,
  pipelineStages,
  pipelines,
  roles,
  tasks,
  users,
  workspaces,
} from '@omni/db';
import { hashPassword } from '@omni/server';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
const day = 86400_000;
let ws = '';
let sim = '';
let admin = '';
let cookie = '';
let agentCookie = '';
let warm = '';
let cold = '';

async function call(method: string, path: string, body?: unknown, as = cookie) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { cookie: as, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* bukan JSON */
  }
  return { status: res.status, data, headers: res.headers };
}
async function ok(method: string, path: string, body?: unknown, as = cookie) {
  const r = await call(method, path, body, as);
  assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
  return r.data;
}
let seq = 0;
const phone = () => `628${String(Date.now() % 10_000_000).padStart(7, '0')}${++seq}`;
const newContact = async (extra: object = {}) => (await ok('POST', '/contacts', { name: `Kontak ${tag} ${seq + 1}`, phone: phone(), ...extra })).id as string;
const row = async (id: string) => (await db.select().from(contacts).where(eq(contacts.id, id)))[0]!;
const insight = async (id: string) => (await db.select().from(contactInsights).where(eq(contactInsights.contactId, id)))[0];
const task = async (id: string) => (await db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const age = async (id: string, days: number) => {
  await db.update(contacts).set({ createdAt: new Date(Date.now() - days * day) }).where(eq(contacts.id, id));
};
const dayMonth = (offset: number) => {
  const [, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(Date.now() + offset * day)).split('-').map(Number);
  return { dobDay: d!, dobMonth: m! };
};
async function login(email: string) {
  const r = await call('POST', '/auth/login', { email, password }, '');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
}
async function conversationFor(contactId: string) {
  const [i] = await db.insert(contactIdentities).values({ workspaceId: ws, contactId, channelId: sim, identifier: `uji-${randomBytes(6).toString('hex')}`, replyAddress: 'uji' }).returning();
  const [c] = await db.insert(conversations).values({ workspaceId: ws, contactId, channelId: sim, identityId: i!.id }).returning();
  return c!.id;
}

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-smart-${tag}` }).returning();
  ws = w!.id;
  const hash = await hashPassword(password);
  const mk = async (name: string, role: 'admin' | 'agent') =>
    (await db.insert(users).values({ workspaceId: ws, name, email: `${name}-${tag}@example.test`, role, availability: 'online', passwordHash: hash }).returning())[0]!.id;
  admin = await mk('admin', 'admin');
  await mk('agen', 'agent');
  const [c] = await db.insert(channels).values({ workspaceId: ws, type: 'simulator', name: 'Simulator uji', connStatus: 'connected', settings: {} }).returning();
  sim = c!.id;
  await db.insert(channelMembers).values({ channelId: sim, userId: admin });
  cookie = await login(`admin-${tag}@example.test`);
  agentCookie = await login(`agen-${tag}@example.test`);
  const statuses = await ok('GET', '/lead-statuses');
  warm = statuses.find((s: any) => s.name === 'Warm').id;
  cold = statuses.find((s: any) => s.name === 'Cold').id;
});

after(async () => {
  if (ws) {
    await db.execute(sql`delete from deals where workspace_id = ${ws}`);
    await db.execute(sql`delete from orders where workspace_id = ${ws}`);
    await db.delete(workspaces).where(eq(workspaces.id, ws));
  }
  await client.end();
});

describe('kontak: identitas & saluran', () => {
  test('wajib nama + satu saluran; nomor tidak valid ditolak, bukan dibuang', async () => {
    assert.equal((await call('POST', '/contacts', { name: 'Tanpa saluran' })).status, 400);
    assert.equal((await call('POST', '/contacts', { name: 'Nomor rusak', phone: '12' })).status, 400);
  });
  test('nomor dinormalkan saat buat dan saat ubah', async () => {
    const id = await newContact({ phone: '81299990001' });
    assert.equal((await row(id)).phone, '6281299990001');
    await ok('PATCH', `/contacts/${id}`, { phone: '0812-9999-0002' });
    assert.equal((await row(id)).phone, '6281299990002');
    assert.equal((await call('PATCH', `/contacts/${id}`, { phone: 'abc' })).status, 400);
    const dup = await ok('GET', '/contacts/check-duplicate?phone=081299990002');
    assert.deepEqual(dup.map((d: any) => d.id), [id]);
  });
  test('tanggal lahir parsial tersinkron dengan field profil', async () => {
    const id = await newContact();
    await ok('PATCH', `/contacts/${id}`, { dobDay: 5, dobMonth: 3 });
    assert.equal((await row(id)).customAttrs.tanggal_lahir, undefined);
    await ok('PATCH', `/contacts/${id}`, { dobYear: 1990 });
    assert.equal((await row(id)).customAttrs.tanggal_lahir, '1990-03-05');
    await db.update(contacts).set({ customAttrs: { tanggal_lahir: '1985-07-21' } }).where(eq(contacts.id, id));
    const r = await row(id);
    assert.deepEqual([r.dobDay, r.dobMonth, r.dobYear], [21, 7, 1985]);
    assert.equal((await call('PATCH', `/contacts/${id}`, { dobDay: 31, dobMonth: 2 })).status, 400);
  });
  test('detail memuat data pintar tanpa membocorkan NIK', async () => {
    const id = await newContact({ salutation: 'Pak' });
    await ok('PUT', `/contacts/${id}/nik`, { nik: '3273 0212 3456 7890' });
    assert.ok((await row(id)).nikEnc && !(await row(id)).nikEnc!.includes('3273021234567890'));
    const d = await ok('GET', `/contacts/${id}`);
    assert.equal(d.nikEnc, undefined);
    assert.equal(d.smart.hasNik, true);
    assert.equal(d.smart.salutation, 'Pak');
    assert.ok(d.smart.completeness.percent > 0);
    assert.equal((await ok('GET', `/contacts/${id}/nik`)).nik, '3273021234567890');
    assert.equal((await call('GET', `/contacts/${id}/nik`, undefined, agentCookie)).status, 403);
  });
  test('catatan tersemat, multi-alamat, zona waktu, saluran cadangan', async () => {
    const id = await newContact({ email: `a-${tag}@contoh.test` });
    await ok('POST', `/contacts/${id}/notes`, { body: 'Jangan telepon pagi', isPinned: true });
    await ok('POST', `/contacts/${id}/addresses`, { label: 'Gudang', address: { regionCode: '51' } });
    await ok('PUT', `/contacts/${id}/address`, { regionCode: '51' });
    await ok('PATCH', `/contacts/${id}/channel-status`, { waStatus: 'none' });
    const d = await ok('GET', `/contacts/${id}`);
    assert.equal(d.smart.pinnedNotes[0].body, 'Jangan telepon pagi');
    assert.equal(d.smart.timezone.label, 'WITA');
    assert.equal(d.smart.preferredChannel, 'email');
    assert.equal((await ok('GET', `/contacts/${id}/addresses`))[0].label, 'Gudang');
  });
});

describe('kontak: tab pintar', () => {
  test('perlu follow-up: prospek aktif diam > 14 hari; pesan masuk me-reset', async () => {
    const id = await newContact();
    const idle = await newContact();
    await ok('PATCH', `/contacts/${id}`, { leadStatusId: warm });
    await ok('PATCH', `/contacts/${idle}`, { leadStatusId: cold });
    await age(id, 20);
    await age(idle, 20);
    const list = async () => (await ok('GET', '/contacts?tab=follow_up')).items.map((c: any) => c.id);
    assert.ok((await list()).includes(id));
    assert.ok(!(await list()).includes(idle));
    const conv = await conversationFor(id);
    await db.insert(messages).values({ workspaceId: ws, conversationId: conv, channelId: sim, direction: 'out', senderType: 'system', body: 'blast', meta: { campaignId: 'x' } });
    assert.ok((await list()).includes(id), 'blast tidak dihitung interaksi');
    await db.insert(messages).values({ workspaceId: ws, conversationId: conv, channelId: sim, direction: 'in', senderType: 'contact', body: 'halo' });
    assert.ok(!(await list()).includes(id));
    assert.ok((await insight(id))!.lastInteractionAt);
  });
  test('ulang tahun H-7 hanya untuk VIP/aktif; baru masuk; area sama', async () => {
    const vip = await newContact();
    const plain = await newContact();
    await ok('PATCH', `/contacts/${vip}`, { isVip: true, ...dayMonth(7) });
    await ok('PATCH', `/contacts/${plain}`, dayMonth(3));
    const occ = (await ok('GET', '/contacts?tab=occasion')).items.map((c: any) => c.id);
    assert.ok(occ.includes(vip) && !occ.includes(plain));
    assert.ok((await ok('GET', '/contacts?tab=new')).items.some((c: any) => c.id === plain));
    await ok('PUT', `/contacts/${vip}/address`, { regionCode: '32.73' });
    await ok('PUT', `/contacts/${plain}/address`, { regionCode: '32.73.02' });
    assert.ok((await ok('GET', `/contacts?sameAreaAs=${vip}`)).items.some((c: any) => c.id === plain));
    const counts = await ok('GET', '/contacts/smart-counts');
    assert.ok(counts.occasion >= 1 && counts.new >= 2);
  });
  test('baris daftar memuat isyarat aksi: follow-up, momen, kelengkapan, saluran, lencana', async () => {
    const id = await newContact({ name: `Baris${tag}`, email: `baris-${tag}@contoh.test` });
    await ok('PATCH', `/contacts/${id}`, { leadStatusId: warm, isVip: true, ...dayMonth(2) });
    await ok('PATCH', `/contacts/${id}/channel-status`, { waStatus: 'none' });
    await age(id, 30);
    const item = (await ok('GET', `/contacts?q=Baris${tag}`)).items[0];
    assert.equal(item.needsFollowUp, true);
    assert.equal(item.birthdayInDays, 2);
    assert.equal(item.preferredChannel, 'email');
    assert.deepEqual(item.badges, ['vip']);
    assert.ok(item.completeness > 0 && item.completeness < 100);
  });
  test('input cepat memperingatkan duplikat sebelum membuat', async () => {
    const a = await ok('POST', '/contacts/quick', { line: `Budi Uji - PT Maju Jaya 081377700011 #distributor` });
    assert.equal(a.created, true);
    const d = await ok('GET', `/contacts/${a.contact.id}`);
    assert.equal(d.company, 'PT Maju Jaya');
    assert.deepEqual(d.tags.map((t: any) => t.name), ['distributor']);
    const b = await ok('POST', '/contacts/quick', { line: 'Budi Lain 081377700011' });
    assert.equal(b.created, false);
    assert.equal(b.duplicates[0].id, a.contact.id);
  });
  test('domain email non-publik mengelompokkan perusahaan', async () => {
    const dom = `maju-${tag}.co.id`;
    const a = await newContact({ email: `a@${dom}` });
    const b = await newContact({ email: `b@${dom}`, company: 'PT Maju' });
    const g1 = await newContact({ email: `c-${tag}@gmail.com` });
    await ok('POST', '/smart-crm/run');
    const [ra, rb] = [await row(a), await row(b)];
    assert.ok(ra.companyId && ra.companyId === rb.companyId);
    assert.equal((await row(g1)).companyId, null);
    await ok('PATCH', `/companies/${ra.companyId}`, { npwp: '012345678901000' });
    assert.equal((await ok('GET', `/contacts/${a}`)).smart.company.npwp, '01.234.567.8-901.000');
  });
});

describe('gabung kontak', () => {
  test('pesanan, deal, relasi, catatan, alamat ikut pindah dan dapat dibatalkan', async () => {
    const keep = await newContact();
    const src = await newContact();
    const [p] = await db.insert(pipelines).values({ workspaceId: ws, name: 'P', isDefault: false }).returning();
    const [s] = await db.insert(pipelineStages).values({ workspaceId: ws, pipelineId: p!.id, name: 'Awal', position: 1 }).returning();
    const [o] = await db.insert(orders).values({ workspaceId: ws, number: `M-${tag}`, contactId: src }).returning();
    const [d] = await db.insert(deals).values({ workspaceId: ws, pipelineId: p!.id, stageId: s!.id, contactId: src }).returning();
    const [rel] = await db.insert(contactRelationships).values({ workspaceId: ws, contactId: src, name: 'Anak', relation: 'anak' }).returning();
    await ok('POST', `/contacts/${src}/notes`, { body: 'penting', isPinned: true });
    const { mergeLogId } = await ok('POST', `/contacts/${keep}/merge`, { sourceId: src });
    const where = async () => [
      (await db.select().from(orders).where(eq(orders.id, o!.id)))[0]!.contactId,
      (await db.select().from(deals).where(eq(deals.id, d!.id)))[0]!.contactId,
      (await db.select().from(contactRelationships).where(eq(contactRelationships.id, rel!.id)))[0]!.contactId,
    ];
    assert.deepEqual(await where(), [keep, keep, keep]);
    assert.equal((await ok('GET', `/contacts/${keep}/notes`)).length, 1);
    await ok('POST', `/contacts/merge-log/${mergeLogId}/undo`);
    assert.deepEqual(await where(), [src, src, src]);
    assert.equal((await ok('GET', `/contacts/${src}/notes`)).length, 1);
  });
});

describe('smart task', () => {
  test('input satu baris menautkan kontak, tag, prioritas, jadwal', async () => {
    const id = await newContact({ name: `Andi${tag}` });
    const r = await ok('POST', '/tasks/quick', { line: `Kirim revisi penawaran @Andi${tag} #sales !tinggi besok 10:00`, utcOffsetMinutes: 420 });
    assert.equal(r.task.contactId, id);
    assert.equal(r.task.title, 'Kirim revisi penawaran');
    assert.equal(r.task.priority, 'high');
    assert.deepEqual(r.task.tags, ['sales']);
    assert.ok(r.task.dueAt);
  });
  test('input cepat dapat didelegasikan; kartu tugas tahu saluran yang valid', async () => {
    const id = await newContact({ email: `kartu-${tag}@contoh.test` });
    await ok('PATCH', `/contacts/${id}/channel-status`, { waStatus: 'none' });
    const [agen] = await db.select({ id: users.id }).from(users).where(eq(users.email, `agen-${tag}@example.test`));
    const r = await ok('POST', '/tasks/quick', { line: 'Kirim email konfirmasi', contactId: id, assigneeId: agen!.id });
    assert.equal(r.task.assigneeId, agen!.id);
    const item = (await ok('GET', '/tasks?scope=all&sort=smart')).find((x: any) => x.id === r.task.id);
    assert.equal(item.contactPreferredChannel, 'email');
  });
  test('menyelesaikan tugas komunikasi memperbarui interaksi terakhir', async () => {
    const id = await newContact();
    const admin_ = await ok('POST', '/tasks', { title: 'Arsip', contactId: id, type: 'admin' });
    await ok('PATCH', `/tasks/${admin_.id}`, { status: 'done' });
    assert.equal((await insight(id))?.lastInteractionAt ?? null, null);
    const t = await ok('POST', '/tasks', { title: 'Telepon', contactId: id, type: 'call' });
    await ok('PATCH', `/tasks/${t.id}`, { status: 'done' });
    assert.ok((await insight(id))!.lastInteractionAt);
  });
  test('snooze dihitung hanya saat dijadwalkan mundur', async () => {
    const at = (n: number) => new Date(Date.now() + n * day).toISOString();
    const t = await ok('POST', '/tasks', { title: 'Tunda', dueAt: at(1) });
    await ok('PATCH', `/tasks/${t.id}`, { dueAt: at(0.5) });
    assert.equal((await task(t.id)).snoozeCount, 0);
    for (const n of [2, 3, 4, 5]) await ok('PATCH', `/tasks/${t.id}`, { dueAt: at(n) });
    const r = await task(t.id);
    assert.equal(r.snoozeCount, 4);
    assert.ok(r.originalDueAt);
    assert.ok((await ok('GET', '/tasks?tab=attention')).some((x: any) => x.id === t.id));
  });
  test('menunggu balasan turun dari fokus lalu naik bila lewat batas', async () => {
    const id = await newContact();
    const t = await ok('POST', '/tasks', { title: 'Tunggu PO', contactId: id, dueAt: new Date().toISOString() });
    await ok('PATCH', `/tasks/${t.id}`, { waiting: { contactId: id, until: new Date(Date.now() + day).toISOString() } });
    const has = async (tab: string) => (await ok('GET', `/tasks?tab=${tab}`)).some((x: any) => x.id === t.id);
    assert.ok(await has('waiting'));
    assert.ok(!(await has('focus')));
    await db.update(tasks).set({ waitingUntil: new Date(Date.now() - 1000) }).where(eq(tasks.id, t.id));
    assert.ok(await has('focus'));
    await ok('PATCH', `/tasks/${t.id}`, { waiting: null });
    assert.equal((await task(t.id)).waitingSince, null);
  });
  test('tugas berantai tersembunyi sampai pendahulunya selesai; lingkaran ditolak', async () => {
    const a = await ok('POST', '/tasks', { title: 'A', dueAt: new Date().toISOString() });
    const b = await ok('POST', '/tasks', { title: 'B', dueAt: new Date().toISOString(), blockedByTaskId: a.id });
    const focus = async () => (await ok('GET', '/tasks?tab=focus')).map((x: any) => x.id);
    assert.ok(!(await focus()).includes(b.id));
    assert.equal((await call('PATCH', `/tasks/${a.id}`, { blockedByTaskId: b.id })).status, 400);
    await ok('PATCH', `/tasks/${a.id}`, { status: 'done' });
    assert.ok((await focus()).includes(b.id));
  });
  test('pengulangan setelah selesai membuat tepat satu tugas baru', async () => {
    const t = await ok('POST', '/tasks', { title: 'Cek berkala', recurrence: { mode: 'after_completion', every: 7, unit: 'day' } });
    await ok('PATCH', `/tasks/${t.id}`, { status: 'done' });
    await ok('PATCH', `/tasks/${t.id}`, { status: 'open' });
    await ok('PATCH', `/tasks/${t.id}`, { status: 'done' });
    const next = await db.select().from(tasks).where(eq(tasks.dedupeKey, `recur:${t.id}`));
    assert.equal(next.length, 0 + 1);
    assert.ok(next[0]!.dueAt!.getTime() > Date.now() + 6 * day);
  });
  test('daftar tugas memberi skor VIP lebih tinggi dan pratinjau catatan tersemat', async () => {
    const vip = await newContact();
    const biasa = await newContact();
    await ok('PATCH', `/contacts/${vip}`, { isVip: true });
    await ok('POST', `/contacts/${vip}/notes`, { body: 'Minta faktur dulu', isPinned: true });
    const due = new Date(Date.now() + 3600_000).toISOString();
    const a = await ok('POST', '/tasks', { title: 'Biasa', contactId: biasa, dueAt: due });
    const b = await ok('POST', '/tasks', { title: 'VIP', contactId: vip, dueAt: due });
    const list = await ok('GET', '/tasks?sort=smart');
    const at = (id: string) => list.findIndex((x: any) => x.id === id);
    assert.ok(at(b.id) < at(a.id));
    assert.equal(list[at(b.id)].pinnedNote, 'Minta faktur dulu');
  });
  test('penerima tugas di luar cakupan tidak mendapat pratinjau atau data kontak', async () => {
    const secret = await newContact({ email: `rahasia-${tag}@contoh.test` });
    await ok('PATCH', `/contacts/${secret}`, { ownerUserId: admin });
    await ok('POST', `/contacts/${secret}/notes`, { body: 'Rahasia pemilik', isPinned: true });
    const [role] = await db.insert(roles).values({ workspaceId: ws, name: 'Sempit', dataScope: 'own', includeUnassigned: false }).returning();
    const [agen] = await db.update(users).set({ roleId: role!.id }).where(eq(users.email, `agen-${tag}@example.test`)).returning();
    const t = await ok('POST', '/tasks', { title: 'Delegasi', contactId: secret, assigneeId: agen!.id });
    const mine = (await ok('GET', '/tasks?sort=smart', undefined, agentCookie)).find((x: any) => x.id === t.id);
    assert.equal(mine.pinnedNote, null);
    assert.equal(mine.contactEmail, null);
    for (const path of [`/contacts/${secret}/notes`, `/contacts/${secret}/timeline`, `/contacts/${secret}/best-time`]) {
      assert.equal((await call('GET', path, undefined, agentCookie)).status, 403, path);
    }
    const quick = await ok('POST', '/tasks/quick', { line: `Cek @rahasia-tidak-ada`, dryRun: true }, agentCookie);
    assert.deepEqual(quick.candidates, []);
    assert.deepEqual(await ok('GET', `/contacts/check-duplicate?email=rahasia-${tag}@contoh.test`, undefined, agentCookie), []);
    await db.update(users).set({ roleId: null }).where(eq(users.id, agen!.id));
  });
});

describe('otomatisasi dua arah', () => {
  test('saran follow-up: dibuat sekali, bisa diabaikan', async () => {
    const id = await newContact();
    await ok('PATCH', `/contacts/${id}`, { leadStatusId: warm });
    await age(id, 30);
    assert.ok((await ok('GET', '/smart-crm/suggestions')).some((s: any) => s.contactId === id));
    await ok('POST', `/smart-crm/suggestions/${id}`, { action: 'dismiss' });
    assert.ok(!(await ok('GET', '/smart-crm/suggestions')).some((s: any) => s.contactId === id));
  });
  test('VIP H-7, jatuh tempo, dan penawaran diam membuat tugas sekali saja', async () => {
    const dom = `tagih-${tag}.co.id`;
    const boss = await newContact({ email: `boss@${dom}` });
    const fin = await newContact({ email: `fin@${dom}` });
    await ok('PATCH', `/contacts/${boss}`, { isVip: true, ownerUserId: admin, ...dayMonth(5) });
    await ok('PATCH', `/contacts/${fin}`, { decisionRole: 'finance' });
    await ok('POST', '/smart-crm/run');
    const [o] = await db.insert(orders).values({ workspaceId: ws, number: `T-${tag}`, contactId: boss, status: 'confirmed', total: 500_000, dueDate: new Date(Date.now() - 2 * day).toISOString().slice(0, 10) }).returning();
    const [p] = await db.insert(pipelines).values({ workspaceId: ws, name: 'Q', isDefault: false }).returning();
    const [s] = await db.insert(pipelineStages).values({ workspaceId: ws, pipelineId: p!.id, name: 'Penawaran dikirim', position: 1 }).returning();
    const [q] = await db.insert(deals).values({ workspaceId: ws, pipelineId: p!.id, stageId: s!.id, contactId: boss, updatedAt: new Date(Date.now() - 5 * day) }).returning();
    await ok('POST', '/smart-crm/run');
    await ok('POST', '/smart-crm/run');
    const bySource = async (id: string) => db.select().from(tasks).where(eq(tasks.sourceId, id));
    const [order, quote, bday] = [await bySource(o!.id), await bySource(q!.id), (await bySource(boss)).filter((t) => t.sourceKind === 'occasion')];
    assert.equal(order.length, 1);
    assert.equal(order[0]!.contactId, fin, 'diarahkan ke Finance satu perusahaan');
    assert.equal(order[0]!.assigneeId, admin);
    assert.equal(quote.length, 1);
    assert.equal(bday.length, 1);
  });
  test('pengaturan hanya untuk yang berizin; otomatis dapat dimatikan', async () => {
    assert.equal((await call('PUT', '/smart-crm/settings', { autoTasks: false }, agentCookie)).status, 403);
    const s = await ok('PUT', '/smart-crm/settings', { autoTasks: false, followUpDays: 21 });
    assert.equal(s.autoTasks, false);
    assert.equal(s.followUpDays, 21);
    assert.equal((await ok('GET', '/smart-crm/settings')).loyalMinOrders, 3);
  });
});

describe('anonimisasi', () => {
  test('data pintar ikut terhapus', async () => {
    const id = await newContact({ salutation: 'Bu' });
    await ok('PATCH', `/contacts/${id}`, { dobDay: 1, dobMonth: 2, npwp: '012345678901000' });
    await ok('PUT', `/contacts/${id}/nik`, { nik: '3273021234567890' });
    await ok('POST', `/contacts/${id}/notes`, { body: 'rahasia', isPinned: true });
    const t = await ok('POST', '/tasks', { title: 'Hubungi Bu Rahasia', notes: 'detail', contactId: id });
    await ok('POST', `/contacts/${id}/anonymize`, { password, reason: 'permintaan pelanggan' });
    const r = await row(id);
    assert.deepEqual([r.salutation, r.dobDay, r.npwp, r.nikEnc, r.companyId], [null, null, null, null, null]);
    assert.equal((await db.execute(sql`select 1 from contact_notes where contact_id = ${id}`)).length, 0);
    assert.equal((await task(t.id)).title.includes('Rahasia'), false);
  });
});
