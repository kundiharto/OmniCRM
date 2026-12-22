/**
 * Uji ADR-0040 bagian 1 & 2: relasi kontak dua arah & calon kontak dari chat masuk.
 * Workspace sementara + channel Simulator saja — tidak ada kiriman ke pelanggan nyata.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import { channelMembers, channels, contacts, conversations, createDb, messages, notifications, roles, users, workspaces } from '@omni/db';
import { hashPassword } from '@omni/server';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
let ws = '';
let sim = '';
let admin = '';
let cookie = '';
let agentCookie = '';
let seq = 0;
const phoneBase = 10_000_000 + Math.floor(Math.random() * 80_000_000);
const phone = () => `6285${phoneBase + ++seq}`;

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
async function login(email: string) {
  const r = await call('POST', '/auth/login', { email, password }, '');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
}
const newContact = async (extra: object = {}) => (await ok('POST', '/contacts', { name: `Kontak ${tag} ${++seq}`, phone: phone(), ...extra })).id as string;
const row = async (id: string) => (await db.select().from(contacts).where(eq(contacts.id, id)))[0]!;
const rels = async (id: string) => await ok('GET', `/contacts/${id}/relationships`);
const setMode = (mode: string) => ok('PATCH', '/settings/config', { values: { 'contacts.newFromChat': mode } });
const inbound = (num: string, name: string | undefined, text = 'Halo, mau tanya produk') => ok('POST', '/simulator/inbound', { channelId: sim, phone: num, name, text });
const byPhone = async (num: string) => (await db.select().from(contacts).where(and(eq(contacts.workspaceId, ws), eq(contacts.phone, num))))[0];

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-review-${tag}` }).returning();
  ws = w!.id;
  const hash = await hashPassword(password);
  const mk = async (name: string, role: 'admin' | 'agent') => (await db.insert(users).values({ workspaceId: ws, name, email: `${name}-${tag}@example.test`, role, availability: 'online', passwordHash: hash }).returning())[0]!.id;
  admin = await mk('admin', 'admin');
  await mk('agen', 'agent');
  const [c] = await db.insert(channels).values({ workspaceId: ws, type: 'simulator', name: 'Simulator uji', connStatus: 'connected', settings: {} }).returning();
  sim = c!.id;
  await db.insert(channelMembers).values({ channelId: sim, userId: admin });
  cookie = await login(`admin-${tag}@example.test`);
  agentCookie = await login(`agen-${tag}@example.test`);
});

after(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await client.end();
});

describe('status prospek bawaan', () => {
  test('permintaan pertama yang bersamaan tidak membuat daftar dobel', async () => {
    const lists = await Promise.all(Array.from({ length: 8 }, () => ok('GET', '/lead-statuses')));
    for (const l of lists) assert.deepEqual(l.map((s: { name: string }) => s.name), ['Baru', 'Cold', 'Warm', 'Hot', 'Pelanggan']);
  });
});

describe('relasi kontak', () => {
  test('buat relasi + kontak baru lengkap: kontak tercipta, relasi tertaut, cermin otomatis', async () => {
    const parent = await newContact({ name: `Ibu ${tag}` });
    const r = await ok('POST', `/contacts/${parent}/relationships`, {
      relation: 'anak',
      birthDay: 7,
      birthMonth: 8,
      birthYear: 2015,
      newContact: { name: `Anak ${tag}`, phone: '0812 3456 7001', email: `Anak-${tag}@Contoh.test`, address: { regionCode: '32.73' } },
    });
    assert.ok(r.relatedContactId);
    assert.equal(r.related.verificationStatus, 'verified');
    const child = await row(r.relatedContactId);
    assert.equal(child.name, `Anak ${tag}`);
    assert.equal(child.phone, '6281234567001');
    assert.equal(child.email, `anak-${tag}@contoh.test`);
    assert.equal(child.regionCode, '32.73');
    assert.deepEqual([child.dobDay, child.dobMonth, child.dobYear], [7, 8, 2015]);
    assert.equal(child.source, 'relasi');
    const back = await rels(child.id);
    assert.equal(back.length, 1);
    assert.equal(back[0].relation, 'orang_tua');
    assert.equal(back[0].relatedContactId, parent);
    assert.equal(back[0].name, `Ibu ${tag}`);
    // mengubah jenis relasi memutakhirkan cermin; menghapus menghapus keduanya
    await ok('PATCH', `/relationships/${r.id}`, { relation: 'saudara' });
    assert.equal((await rels(child.id))[0].relation, 'saudara');
    await ok('DELETE', `/relationships/${r.id}`);
    assert.equal((await rels(parent)).length, 0);
    assert.equal((await rels(child.id)).length, 0);
  });

  test('pilih kontak yang sudah ada; cegah duplikat & relasi ke diri sendiri', async () => {
    const a = await newContact();
    const b = await newContact({ name: `Pasangan ${tag}` });
    const r = await ok('POST', `/contacts/${a}/relationships`, { relation: 'pasangan', relatedContactId: b, momentLabel: 'Anniversary', momentDay: 1, momentMonth: 2 });
    assert.equal(r.name, `Pasangan ${tag}`);
    const mirror = (await rels(b))[0];
    assert.equal(mirror.relation, 'pasangan');
    assert.equal(mirror.momentLabel, 'Anniversary');
    assert.equal((await call('POST', `/contacts/${a}/relationships`, { relation: 'pasangan', relatedContactId: b })).status, 409);
    assert.equal((await call('POST', `/contacts/${a}/relationships`, { relation: 'teman', relatedContactId: a })).status, 400);
    assert.equal((await call('POST', `/contacts/${a}/relationships`, { relation: 'teman' })).status, 400);
    // kontak baru dengan nomor yang sama dengan kontak yang ada → 409 + petunjuk memilih yang ada
    const dup = await call('POST', `/contacts/${a}/relationships`, { relation: 'teman', newContact: { name: 'Kembaran', phone: (await row(b)).phone } });
    assert.equal(dup.status, 409);
    assert.equal(dup.data.data.duplicateOf.id, b);
    assert.equal((await rels(a)).length, 1, 'tidak ada baris relasi yatim setelah gagal');
  });

  test('data lama berupa nama saja: dijadikan kontak satu klik, atau ditautkan ke kontak yang ada', async () => {
    const a = await newContact();
    const old = await ok('POST', `/contacts/${a}/relationships`, { relation: 'anak', name: 'Dewi', birthDay: 3, birthMonth: 9 });
    assert.equal(old.relatedContactId, null);
    assert.equal((await call('POST', `/contacts/${a}/relationships`, { relation: 'anak', name: 'dewi' })).status, 409);
    const p = await ok('POST', `/relationships/${old.id}/promote`, { phone: '081234560002' });
    assert.ok(p.relatedContactId);
    const c = await row(p.relatedContactId);
    assert.equal(c.name, 'Dewi');
    assert.deepEqual([c.dobDay, c.dobMonth], [3, 9]);
    assert.equal((await rels(c.id))[0].relation, 'orang_tua');
    assert.equal((await call('POST', `/relationships/${old.id}/promote`, {})).status, 409);
    // tautkan ke kontak yang sudah ada
    const old2 = await ok('POST', `/contacts/${a}/relationships`, { relation: 'teman', name: 'Rina' });
    const exist = await newContact({ name: 'Rina Asli' });
    const l = await ok('POST', `/relationships/${old2.id}/link`, { relatedContactId: exist });
    assert.equal(l.name, 'Rina Asli');
    // ganti nama kontak → nama pada relasi mengikuti
    await ok('PATCH', `/contacts/${exist}`, { name: 'Rina Baru' });
    assert.equal((await rels(a)).find((x: any) => x.id === old2.id).name, 'Rina Baru');
  });

  test('anonimisasi kontak membersihkan nama pada relasi balik di kontak lain (UU PDP)', async () => {
    const a = await newContact({ name: `Rahasia ${tag}` });
    const b = await newContact();
    await ok('POST', `/contacts/${a}/relationships`, { relation: 'teman', relatedContactId: b });
    assert.equal((await rels(b))[0].name, `Rahasia ${tag}`);
    await ok('POST', `/contacts/${a}/anonymize`, { password, reason: 'Permintaan subjek data (uji otomatis)' });
    const back = (await rels(b))[0];
    assert.equal(back.name, 'Kontak dianonimkan');
    assert.equal(back.relatedContactId, null);
  });

  test('RBAC: kontak di luar cakupan data tidak bisa ditautkan; tanpa izin membuat tidak bisa membuat kontak', async () => {
    const [role] = await db.insert(roles).values({ workspaceId: ws, name: `Sempit ${tag}`, dataScope: 'own', includeUnassigned: false }).returning();
    const mine = (await db.update(users).set({ roleId: role!.id }).where(and(eq(users.workspaceId, ws), eq(users.role, 'agent'))).returning())[0]!;
    const other = await newContact({ name: 'Milik admin' });
    await db.update(contacts).set({ ownerUserId: admin }).where(eq(contacts.id, other));
    const own = await newContact();
    await db.update(contacts).set({ ownerUserId: mine.id }).where(eq(contacts.id, own));
    const denied = await call('POST', `/contacts/${own}/relationships`, { relation: 'teman', relatedContactId: other }, agentCookie);
    assert.equal(denied.status, 403, JSON.stringify(denied.data));
    // admin dapat melihat kontak terkait; agen hanya melihat nama bila relasi sudah ada tetapi tidak bisa membukanya
    const link = await ok('POST', `/contacts/${own}/relationships`, { relation: 'teman', relatedContactId: other });
    const asAgent = (await ok('GET', `/contacts/${own}/relationships`, undefined, agentCookie))[0];
    assert.equal(asAgent.related.accessible, false);
    assert.equal(asAgent.related.phone, null);
    assert.ok(link.id);
  });
});

describe('kontak baru dari chat masuk', () => {
  test('mode bawaan "tanya dulu": percakapan tercatat, kontak = calon, nama profil terpisah, notifikasi keputusan', async () => {
    await setMode('ask');
    const num = phone();
    await inbound(num, `Budi WA ${tag}`);
    const c = (await byPhone(num))!;
    assert.equal(c.verificationStatus, 'pending');
    assert.equal(c.name, null, 'nama resmi tidak diisi dari profil');
    assert.equal(c.channelDisplayName, `Budi WA ${tag}`);
    const [m] = await db.select().from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId)).where(eq(conversations.contactId, c.id));
    assert.equal(m!.messages.body, 'Halo, mau tanya produk');
    const list = await ok('GET', '/conversations');
    const conv = (list.items ?? list).find((x: any) => x.contact.id === c.id);
    assert.equal(conv.contact.verificationStatus, 'pending');
    assert.equal(conv.contact.name, `Budi WA ${tag}`, 'tampilan memakai nama profil sebagai cadangan');
    // pesan kedua: tidak membuat kontak/notifikasi baru, nama profil diperbarui
    await inbound(num, `Budi Baru ${tag}`, 'Halo lagi');
    assert.equal((await db.select().from(contacts).where(and(eq(contacts.workspaceId, ws), eq(contacts.phone, num)))).length, 1);
    assert.equal((await byPhone(num))!.channelDisplayName, `Budi Baru ${tag}`);
    const notifs = await db.select().from(notifications).where(and(eq(notifications.workspaceId, ws), eq(notifications.type, 'contact.decision'), eq(notifications.contactId, c.id)));
    assert.ok(notifs.length >= 1 && notifs.length <= 2);
    // tidak tampil di daftar kontak utama, tampil di antrean peninjauan
    assert.ok(!(await ok('GET', '/contacts')).items.some((x: any) => x.id === c.id));
    const q = await ok('GET', '/contacts/review');
    const item = q.items.find((x: any) => x.id === c.id);
    assert.ok(item);
    assert.equal(item.inboundCount, 2);
    assert.ok((await ok('GET', '/contacts/review/count')).count >= 1);
    assert.ok((await ok('GET', '/contacts?tab=review')).items.some((x: any) => x.id === c.id));
  });

  test('keputusan "tambah sebagai kontak": data dilengkapi, nama resmi dipilih pengguna, nama profil tetap tersimpan', async () => {
    const num = phone();
    await inbound(num, `Siti ✨ ${tag}`);
    const c = (await byPhone(num))!;
    const r = await ok('POST', `/contacts/${c.id}/decision`, { action: 'add', contact: { name: `Siti Aminah ${tag}`, phone: num, email: `siti-${tag}@contoh.test`, address: { regionCode: '32.73' } } });
    assert.equal(r.verificationStatus, 'verified');
    const after = await row(c.id);
    assert.equal(after.name, `Siti Aminah ${tag}`);
    assert.equal(after.channelDisplayName, `Siti ✨ ${tag}`);
    assert.equal(after.regionCode, '32.73');
    assert.ok(after.verificationDecidedAt && after.verificationDecidedBy);
    assert.ok((await ok('GET', '/contacts')).items.some((x: any) => x.id === c.id));
    assert.equal((await call('POST', `/contacts/${c.id}/decision`, { action: 'ignore' })).status, 409, 'sudah diputuskan');
    // pesan berikutnya tidak menimpa nama resmi
    await inbound(num, 'Nama Lain');
    assert.equal((await row(c.id)).name, `Siti Aminah ${tag}`);
  });

  test('keputusan "tambah" ditolak bila nomor/email dipakai kontak lain → sarankan gabung', async () => {
    const existing = await newContact({ email: `ada-${tag}@contoh.test` });
    const num = phone();
    await inbound(num, 'Orang Baru');
    const c = (await byPhone(num))!;
    const r = await call('POST', `/contacts/${c.id}/decision`, { action: 'add', contact: { name: 'Orang Baru', email: `ada-${tag}@contoh.test` } });
    assert.equal(r.status, 409);
    assert.equal(r.data.data.duplicateOf.id, existing);
  });

  test('saran kecocokan (email sama / nama mirip) lalu gabung: percakapan pindah ke kontak yang ada', async () => {
    const real = await newContact({ name: `Ahmad Fauzi ${tag}`, email: `fauzi-${tag}@contoh.test` });
    const num = phone();
    await inbound(num, `Ahmad Fauzi ${tag}`);
    const c = (await byPhone(num))!;
    const s = await ok('GET', `/contacts/${c.id}/match-suggestions`);
    assert.equal(s.suggestions[0].id, real);
    assert.equal(s.suggestions[0].reason, 'nama mirip');
    await db.update(contacts).set({ email: `fauzi-${tag}@contoh.test` }).where(eq(contacts.id, c.id));
    assert.equal((await ok('GET', `/contacts/${c.id}/match-suggestions`)).suggestions[0].reason, 'email sama');
    const m = await ok('POST', `/contacts/${c.id}/decision`, { action: 'merge', targetId: real });
    assert.equal(m.contactId, real);
    assert.equal((await row(c.id)).mergedIntoId, real);
    const convs = await db.select().from(conversations).where(eq(conversations.contactId, real));
    assert.ok(convs.length >= 1);
    assert.equal((await row(real)).verificationStatus, 'verified');
    // tidak bisa menggabung ke calon kontak lain
    const n2 = phone();
    await inbound(n2, 'Calon Lain');
    const other = (await byPhone(n2))!;
    const n3 = phone();
    await inbound(n3, 'Calon Ketiga');
    const third = (await byPhone(n3))!;
    assert.equal((await call('POST', `/contacts/${third.id}/decision`, { action: 'merge', targetId: other.id })).status, 400);
  });

  test('abaikan: percakapan keluar dari antrean tanpa AI; bisa dibuka kembali. Bukan pelanggan: AI mati, tidak dikampanyekan', async () => {
    const num = phone();
    await inbound(num, 'Spam Promo');
    const c = (await byPhone(num))!;
    await ok('POST', `/contacts/${c.id}/decision`, { action: 'ignore' });
    const conv = (await db.select().from(conversations).where(eq(conversations.contactId, c.id)))[0]!;
    assert.equal(conv.quarantined, true);
    assert.equal(conv.status, 'resolved');
    assert.equal((await row(c.id)).verificationStatus, 'ignored');
    assert.ok((await ok('GET', '/contacts/review?status=ignored')).items.some((x: any) => x.id === c.id));
    await ok('POST', `/contacts/${c.id}/decision`, { action: 'reopen' });
    assert.equal((await row(c.id)).verificationStatus, 'pending');
    assert.equal((await db.select().from(conversations).where(eq(conversations.contactId, c.id)))[0]!.quarantined, false);
    await ok('POST', `/contacts/${c.id}/decision`, { action: 'not_customer' });
    assert.equal((await row(c.id)).verificationStatus, 'not_customer');
    assert.equal((await db.select().from(conversations).where(eq(conversations.contactId, c.id)))[0]!.aiMode, 'off');
  });

  test('calon kontak tidak masuk segmen/kampanye; setelah terverifikasi baru ikut', async () => {
    const before = (await ok('POST', '/segments/preview', {})).count;
    const num = phone();
    await inbound(num, 'Calon Segmen');
    const c = (await byPhone(num))!;
    assert.equal((await ok('POST', '/segments/preview', {})).count, before, 'calon kontak tidak dihitung');
    await ok('POST', `/contacts/${c.id}/decision`, { action: 'add', contact: { name: 'Sudah Resmi', phone: num } });
    assert.equal((await ok('POST', '/segments/preview', {})).count, before + 1);
  });

  test('mode "otomatis tapi perlu ditinjau": kontak langsung ada & bernama, bertanda perlu ditinjau', async () => {
    await setMode('auto_review');
    const num = phone();
    await inbound(num, `Rudi ${tag}`);
    const c = (await byPhone(num))!;
    assert.equal(c.verificationStatus, 'needs_review');
    assert.equal(c.name, `Rudi ${tag}`);
    assert.ok((await ok('GET', '/contacts')).items.some((x: any) => x.id === c.id), 'tampil di daftar utama');
    assert.ok((await ok('GET', '/contacts?tab=review')).items.some((x: any) => x.id === c.id));
    await ok('POST', `/contacts/${c.id}/decision`, { action: 'approve' });
    assert.equal((await row(c.id)).verificationStatus, 'verified');
  });

  test('mode "otomatis" (perilaku lama): kontak langsung terverifikasi dengan nama profil', async () => {
    await setMode('auto');
    const num = phone();
    await inbound(num, `Lama ${tag}`);
    const c = (await byPhone(num))!;
    assert.equal(c.verificationStatus, 'verified');
    assert.equal(c.name, `Lama ${tag}`);
    assert.equal(c.channelDisplayName, `Lama ${tag}`);
  });

  test('AI untuk calon kontak dapat dimatikan lewat konfigurasi; kontak lama tetap normal', async () => {
    await setMode('ask');
    await ok('PATCH', '/settings/config', { values: { 'contacts.pendingAllowAi': false } });
    const num = phone();
    await db.update(channels).set({ aiDefaultMode: 'copilot' }).where(eq(channels.id, sim));
    await inbound(num, 'Tanpa AI');
    const c = (await byPhone(num))!;
    assert.equal((await db.select().from(conversations).where(eq(conversations.contactId, c.id)))[0]!.aiMode, 'off');
    await ok('PATCH', '/settings/config', { values: { 'contacts.pendingAllowAi': true } });
    const n2 = phone();
    await inbound(n2, 'Dengan AI');
    assert.equal((await db.select().from(conversations).where(eq(conversations.contactId, (await byPhone(n2))!.id)))[0]!.aiMode, 'copilot');
    // kontak yang sudah ada sebelum fitur ini (default verified) tidak terpengaruh
    const old = await newContact();
    assert.equal((await row(old)).verificationStatus, 'verified');
  });

  test('RBAC: tanpa izin kontak tidak bisa memutuskan', async () => {
    const num = phone();
    await inbound(num, 'Cek RBAC');
    const c = (await byPhone(num))!;
    // agen ber-cakupan sempit (dari tes sebelumnya) tidak melihat calon kontak milik antrean orang lain
    const r = await call('POST', `/contacts/${c.id}/decision`, { action: 'ignore' }, agentCookie);
    assert.ok([403, 404].includes(r.status), String(r.status));
    assert.equal((await call('GET', '/contacts/review', undefined, '')).status, 401);
  });
});
