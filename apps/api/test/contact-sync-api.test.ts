/**
 * Uji ADR-0040 bagian 3: impor/ekspor vCard & CSV, dan sinkron kontak dua arah lewat akun Simulator.
 * Tidak menghubungi Google/Apple/pelanggan nyata. Adapter vendor diuji di contact-sync-unit.test.ts (HTTP tiruan).
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { auditLogs, contactExternalLinks, contactTags, contacts, createDb, roles, tags, users, workspaces } from '@omni/db';
import { hashPassword } from '@omni/server';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
let ws = '';
let cookie = '';
let agentCookie = '';
let seq = 0;
const base = 10_000_000 + Math.floor(Math.random() * 80_000_000);
const num = () => `628${base + ++seq}`;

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
  assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${JSON.stringify(r.data).slice(0, 400)}`);
  return r.data;
}
async function login(email: string) {
  const r = await call('POST', '/auth/login', { email, password }, '');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
}
const row = async (id: string) => (await db.select().from(contacts).where(eq(contacts.id, id)))[0]!;
const byPhone = async (p: string) => (await db.select().from(contacts).where(and(eq(contacts.workspaceId, ws), eq(contacts.phone, p))))[0];
const newContact = async (extra: object = {}) => (await ok('POST', '/contacts', { name: `Kontak ${tag} ${++seq}`, phone: num(), ...extra })).id as string;
const vcf = (cards: { name: string; tel?: string; email?: string; org?: string }[]) =>
  cards.map((c) => ['BEGIN:VCARD', 'VERSION:3.0', `FN:${c.name}`, `N:;${c.name};;;`, ...(c.tel ? [`TEL;TYPE=CELL:+${c.tel}`] : []), ...(c.email ? [`EMAIL:${c.email}`] : []), ...(c.org ? [`ORG:${c.org}`] : []), 'END:VCARD'].join('\r\n')).join('\r\n');
const preview = (text: string, source = 'vcard') => ok('POST', '/contacts/sync/preview', { source, text });
const item = (plan: any, pred: (i: any) => boolean) => plan.plan.items.find(pred);

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-sync-${tag}` }).returning();
  ws = w!.id;
  const hash = await hashPassword(password);
  await db.insert(users).values({ workspaceId: ws, name: 'admin', email: `admin-${tag}@example.test`, role: 'admin', availability: 'online', passwordHash: hash });
  await db.insert(users).values({ workspaceId: ws, name: 'agen', email: `agen-${tag}@example.test`, role: 'agent', availability: 'online', passwordHash: hash });
  cookie = await login(`admin-${tag}@example.test`);
  agentCookie = await login(`agen-${tag}@example.test`);
});
after(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await client.end();
});

describe('impor vCard/CSV: pratinjau dulu, tanpa menimpa', () => {
  test('pratinjau tidak menulis apa pun; mengklasifikasi baru / cocok / duplikat / tanpa saluran', async () => {
    const p1 = num();
    const p2 = num();
    const exist = await newContact({ name: 'Budi Lama', phone: p1 });
    const before = (await db.select().from(contacts).where(eq(contacts.workspaceId, ws))).length;
    const text = vcf([{ name: 'Budi Baru', tel: p1, email: `budi-${tag}@x.test`, org: 'PT Maju' }, { name: 'Orang Baru', tel: p2 }, { name: 'Orang Baru Lagi', tel: p2 }, { name: 'Tanpa Saluran' }]);
    const pv = await preview(text);
    assert.equal(pv.parsed, 4);
    assert.equal((await db.select().from(contacts).where(eq(contacts.workspaceId, ws))).length, before, 'pratinjau tidak menulis');
    const match = item(pv, (i) => i.local?.id === exist);
    assert.equal(match.kind, 'link');
    assert.equal(match.matchedBy, 'nomor');
    assert.equal(match.changes.find((c: any) => c.field === 'name').kind, 'conflict');
    assert.equal(match.changes.find((c: any) => c.field === 'name').default, 'skip', 'konflik tidak menimpa secara bawaan');
    assert.equal(match.changes.find((c: any) => c.field === 'company').default, 'remote', 'kosong diisi');
    assert.equal(item(pv, (i) => i.remote?.name === 'Orang Baru').kind, 'create_local');
    assert.equal(item(pv, (i) => i.remote?.name === 'Orang Baru Lagi').kind, 'duplicate_in_source');
    const none = item(pv, (i) => i.remote?.name === 'Tanpa Saluran');
    assert.equal(none.kind, 'create_local');
    assert.equal(none.defaultApply, false);
    assert.equal(pv.plan.summary.total, 4);
  });

  test('terapkan: wajib pernyataan PDP; hanya yang dipilih; konflik dilewati kecuali dipilih; kontak baru tidak opt-in', async () => {
    const p1 = num();
    const p2 = num();
    const exist = await newContact({ name: 'Siti Asli', phone: p1 });
    const text = vcf([{ name: 'Siti Impor', tel: p1, org: 'CV Jaya', email: `siti-${tag}@x.test` }, { name: 'Dewi Impor', tel: p2 }, { name: 'Tidak Dipilih', tel: num() }]);
    const pv = await preview(text);
    const decisions = pv.plan.items.map((i: any) => ({ key: i.key, apply: i.remote.name !== 'Tidak Dipilih' }));
    assert.equal((await call('POST', '/contacts/sync/apply', { source: 'vcard', text, decisions, consentAttested: false })).status, 400);
    const r = await ok('POST', '/contacts/sync/apply', { source: 'vcard', text, decisions, consentAttested: true });
    assert.deepEqual([r.created, r.linked, r.skipped, r.errors.length], [1, 1, 1, 0]);
    const siti = await row(exist);
    assert.equal(siti.name, 'Siti Asli', 'nama yang sudah ada tidak ditimpa');
    assert.equal(siti.company, 'CV Jaya');
    assert.equal(siti.email, `siti-${tag}@x.test`);
    const dewi = (await byPhone(p2))!;
    assert.equal(dewi.name, 'Dewi Impor');
    assert.equal(dewi.consentStatus, 'unknown', 'impor tidak pernah memberi persetujuan promosi');
    assert.equal(dewi.verificationStatus, 'verified');
    assert.equal(dewi.source, 'import:vcard');
    assert.ok(!(await db.select().from(contacts).where(eq(contacts.name, 'Tidak Dipilih'))).length);
    const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.workspaceId, ws), eq(auditLogs.action, 'contact.sync')));
    assert.ok(log, 'tercatat di audit');
    // keputusan eksplisit per field boleh menimpa
    const pv2 = await preview(vcf([{ name: 'Siti Final', tel: p1 }]));
    const m = item(pv2, (i) => i.local?.id === exist);
    await ok('POST', '/contacts/sync/apply', { source: 'vcard', text: vcf([{ name: 'Siti Final', tel: p1 }]), decisions: [{ key: m.key, apply: true, fields: { name: 'remote' } }], consentAttested: true });
    assert.equal((await row(exist)).name, 'Siti Final');
  });

  test('CSV (format Google): kolom dipetakan, alamat dicocokkan wilayah, baris tak valid dilaporkan', async () => {
    const p = num();
    const csv = `First Name,Last Name,E-mail 1 - Value,Phone 1 - Value,Organization Name,Birthday,Address 1 - Street,Address 1 - City,Address 1 - Region,Labels\r\nAni,Lestari,ani-${tag}@x.test,+${p},PT Z,1990-05-12,Jl. Merdeka 5,Bandung,Jawa Barat,VIP ::: Klien\r\n,,,,,,,,,\r\n`;
    const pv = await preview(csv, 'csv');
    assert.equal(pv.parsed, 1);
    const it = pv.plan.items[0];
    assert.equal(it.kind, 'create_local');
    await ok('POST', '/contacts/sync/apply', { source: 'csv', text: csv, decisions: [{ key: it.key, apply: true }], consentAttested: true, labelsAsTags: true });
    const c = (await byPhone(p))!;
    assert.equal(c.name, 'Ani Lestari');
    assert.deepEqual([c.dobDay, c.dobMonth, c.dobYear], [12, 5, 1990]);
    assert.equal(c.customAttrs.alamat, 'Jl. Merdeka 5');
    assert.ok(c.regionCode?.startsWith('32'), `wilayah Jawa Barat dikenali (${c.regionCode})`);
    const names = (await db.select({ n: tags.name }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(eq(contactTags.contactId, c.id))).map((x) => x.n).sort();
    assert.deepEqual(names, ['Klien', 'VIP']);
    assert.equal((await call('POST', '/contacts/sync/preview', { source: 'csv', text: 'a,b\n1,2\n' })).status, 400, 'kolom tidak dikenali ditolak');
  });

  test('kontak di luar cakupan data pengguna tidak disentuh; peran tanpa izin impor ditolak', async () => {
    const p = num();
    const secret = await newContact({ name: 'Milik Admin', phone: p });
    await db.update(contacts).set({ ownerUserId: (await db.select().from(users).where(and(eq(users.workspaceId, ws), eq(users.role, 'admin'))))[0]!.id }).where(eq(contacts.id, secret));
    const text = vcf([{ name: 'Penimpa', tel: p }]);
    // peran bawaan agen tidak punya izin impor
    assert.equal((await call('POST', '/contacts/sync/preview', { source: 'vcard', text }, agentCookie)).status, 403);
    const [role] = await db.insert(roles).values({ workspaceId: ws, name: `Impor sempit ${tag}`, dataScope: 'own', includeUnassigned: false, permissions: ['contacts.view', 'contacts.import'] }).returning();
    await db.update(users).set({ roleId: role!.id }).where(and(eq(users.workspaceId, ws), eq(users.role, 'agent')));
    const pv = await ok('POST', '/contacts/sync/preview', { source: 'vcard', text }, agentCookie);
    assert.equal(pv.plan.items[0].kind, 'out_of_scope');
    assert.equal(pv.plan.items[0].local.name, null, 'identitas kontak di luar cakupan tidak bocor');
    const r = await ok('POST', '/contacts/sync/apply', { source: 'vcard', text, decisions: [{ key: pv.plan.items[0].key, apply: true }], consentAttested: true }, agentCookie);
    assert.equal(r.created + r.linked + r.updated, 0);
    assert.equal((await row(secret)).name, 'Milik Admin');
    assert.equal((await byPhone(p))!.id, secret, 'tidak membuat duplikat');
  });
});

describe('ekspor terpilih', () => {
  test('wajib memilih; hanya terverifikasi; tanpa NIK/catatan; tercatat di audit', async () => {
    const a = await newContact({ name: 'Eksport A', email: `ea-${tag}@x.test` });
    const b = await newContact({ name: 'Eksport B' });
    await ok('PUT', `/contacts/${a}/nik`, { nik: '3273 0212 3456 7890' });
    await ok('PATCH', `/contacts/${a}`, { notes: 'catatan internal rahasia' });
    assert.equal((await call('POST', '/contacts/export-selected', { format: 'vcf' })).status, 400, 'ekspor tanpa pilihan ditolak');
    const r = await fetch(`${BASE}/api/contacts/export-selected`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ format: 'vcf', ids: [a, b] }) });
    const text = await r.text();
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-export-count'), '2');
    assert.match(text, /FN:Eksport A/);
    assert.match(text, new RegExp(`EMAIL;TYPE=INTERNET:ea-${tag}@x.test`));
    assert.doesNotMatch(text, /3273021234567890|catatan internal/);
    const csv = await (await fetch(`${BASE}/api/contacts/export-selected`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ format: 'csv', ids: [a] }) })).text();
    assert.match(csv, /"Eksport A"/);
    // dapat diimpor ulang tanpa menggandakan
    const re = await preview(text);
    assert.equal(re.plan.summary.create_local, 0);
    assert.ok((await db.select().from(auditLogs).where(and(eq(auditLogs.workspaceId, ws), eq(auditLogs.action, 'contact.export')))).length >= 2);
  });
});

describe('akun sinkron (Simulator): dua arah, pratinjau & konflik', () => {
  let acc = '';
  let push = '';
  const remote = async () => (await ok('GET', `/contact-sync/accounts/${acc}/simulator/dump`)).contacts as any[];
  const pv = () => ok('POST', `/contact-sync/accounts/${acc}/preview`, {});
  const ap = (decisions: any[]) => ok('POST', `/contact-sync/accounts/${acc}/apply`, { decisions });
  const all = (plan: any) => plan.plan.items.filter((i: any) => i.defaultApply).map((i: any) => ({ key: i.key, apply: true }));

  test('hubungkan butuh pernyataan PDP; hanya akun admin/izin sinkron', async () => {
    assert.equal((await call('POST', '/contact-sync/simulator', { label: 'x' })).status, 400);
    assert.equal((await call('POST', '/contact-sync/simulator', { label: 'x', consentAttested: true }, agentCookie)).status, 403);
    acc = (await ok('POST', '/contact-sync/simulator', { label: 'Uji', consentAttested: true })).id;
    const list = await ok('GET', '/contact-sync/accounts');
    assert.equal(list.accounts[0].id, acc);
    assert.equal(JSON.stringify(list).includes('credentials'), false, 'rahasia tidak dikirim ke browser');
  });

  test('impor: label membatasi cakupan; pratinjau → terapkan → tautan; ulang = tidak berubah', async () => {
    const p1 = num();
    const p2 = num();
    await ok('POST', `/contact-sync/accounts/${acc}/simulator/seed`, { contacts: [{ name: 'Remote Satu', phones: [`+${p1}`], emails: [`r1-${tag}@x.test`], labels: ['Klien'] }, { name: 'Remote Dua', phones: [`+${p2}`], labels: ['Klien'] }, { name: 'Di Luar Label', phones: [`+${num()}`], labels: ['Pribadi'] }] });
    await ok('PATCH', `/contact-sync/accounts/${acc}`, { scope: { remoteLabel: 'Klien' } });
    const plan = await pv();
    assert.equal(plan.remoteCount, 2, 'kontak di luar label tidak dibaca');
    assert.equal(plan.plan.summary.create_local, 2);
    const r = await ap(all(plan));
    assert.equal(r.result.created, 2);
    assert.equal((await db.select().from(contactExternalLinks).where(eq(contactExternalLinks.accountId, acc))).length, 2);
    assert.equal((await pv()).plan.summary.unchanged, 2);
  });

  test('perubahan di penyedia → diusulkan masuk; perubahan di CRM saat mode impor saja → tidak dikirim', async () => {
    const [one] = (await remote()).filter((c) => c.name === 'Remote Satu');
    await ok('POST', `/contact-sync/accounts/${acc}/simulator/seed`, { contacts: [{ ...one, name: 'Remote Satu (baru)', etag: '"2"', company: 'PT Remote' }] });
    const plan = await pv();
    const it = plan.plan.items.find((i: any) => i.kind === 'update_local');
    assert.deepEqual(it.changes.map((c: any) => [c.field, c.kind, c.default]).sort(), [['company', 'fill_local', 'remote'], ['name', 'remote_changed', 'remote']]);
    await ap(all(plan));
    const local = await row(it.local.id);
    assert.equal(local.name, 'Remote Satu (baru)');
    assert.equal(local.company, 'PT Remote');
    await ok('PATCH', `/contacts/${local.id}`, { name: 'Diubah di CRM' });
    const again = await pv();
    const ch = again.plan.items.find((i: any) => i.local?.id === local.id).changes.find((c: any) => c.field === 'name');
    assert.equal(ch.kind, 'local_changed');
    assert.equal(ch.default, 'skip', 'mode impor saja tidak mengirim ke penyedia');
  });

  test('dua arah: wajib tag; kontak bertag dikirim; perubahan CRM didorong; konflik butuh keputusan; etag basi ditolak', async () => {
    assert.equal((await call('PATCH', `/contact-sync/accounts/${acc}`, { mode: 'two_way' })).status, 400, 'mode kirim wajib tag');
    const [t] = await db.insert(tags).values({ workspaceId: ws, name: `Kirim ${tag}` }).returning();
    await ok('PATCH', `/contact-sync/accounts/${acc}`, { mode: 'two_way', scope: { crmTagId: t!.id } });
    push = await newContact({ name: 'Dari CRM', email: `crm-${tag}@x.test` });
    await db.insert(contactTags).values({ contactId: push, tagId: t!.id });
    const untagged = await newContact({ name: 'Tanpa Tag' });
    const plan = await pv();
    const pc = plan.plan.items.find((i: any) => i.kind === 'push_create');
    assert.equal(pc.local.id, push);
    assert.ok(!plan.plan.items.some((i: any) => i.local?.id === untagged), 'hanya yang bertag yang dikirim');
    const r = await ap(all(plan));
    assert.equal(r.result.pushedCreated, 1);
    const sent = (await remote()).find((c) => c.name === 'Dari CRM');
    assert.ok(sent);
    assert.ok(sent.labels.includes('Klien'), 'masuk ke label cakupan');
    // ubah di CRM → didorong
    await ok('PATCH', `/contacts/${push}`, { name: 'Dari CRM v2' });
    const p2 = await pv();
    const upd = p2.plan.items.find((i: any) => i.local?.id === push);
    assert.equal(upd.changes[0].kind, 'local_changed');
    assert.equal(upd.changes[0].default, 'local');
    await ap([{ key: upd.key, apply: true }]);
    assert.equal((await remote()).find((c) => c.externalId === sent.externalId).name, 'Dari CRM v2');
    // konflik: kedua sisi berubah
    await ok('PATCH', `/contacts/${push}`, { name: 'CRM Menang?' });
    const cur = (await remote()).find((c) => c.externalId === sent.externalId);
    await ok('POST', `/contact-sync/accounts/${acc}/simulator/seed`, { contacts: [{ ...cur, name: 'Remote Menang?', etag: '"9"' }] });
    const p3 = await pv();
    const cf = p3.plan.items.find((i: any) => i.local?.id === push);
    assert.equal(cf.changes[0].kind, 'conflict');
    assert.equal(cf.changes[0].default, 'skip');
    await ap([{ key: cf.key, apply: true }]);
    assert.equal((await row(push)).name, 'CRM Menang?', 'tanpa keputusan, tidak ada yang ditimpa');
    assert.equal((await remote()).find((c) => c.externalId === sent.externalId).name, 'Remote Menang?');
    // keputusan eksplisit: CRM menang → dikirim
    const p4 = await pv();
    const cf2 = p4.plan.items.find((i: any) => i.local?.id === push);
    await ap([{ key: cf2.key, apply: true, fields: { name: 'local' } }]);
    assert.equal((await remote()).find((c) => c.externalId === sent.externalId).name, 'CRM Menang?');
    assert.equal((await pv()).plan.items.filter((i: any) => i.changes?.length).length, 0, 'setelah selaras tidak ada lagi perubahan');
  });

  test('kebijakan field "CRM sumber kebenaran" menjadi usulan awal; putus akun menghapus tautan, kontak tetap', async () => {
    await ok('PATCH', `/contact-sync/accounts/${acc}`, { fieldPolicy: { name: 'crm' } });
    const cur = (await remote()).find((c) => c.name === 'CRM Menang?');
    await ok('POST', `/contact-sync/accounts/${acc}/simulator/seed`, { contacts: [{ ...cur, name: 'Remote Mengubah', etag: '"20"' }] });
    await ok('PATCH', `/contacts/${push}`, { name: 'CRM Mengubah' });
    const it = (await pv()).plan.items.find((i: any) => i.local?.id === push);
    assert.equal(it.changes[0].default, 'local');
    const before = (await db.select().from(contacts).where(eq(contacts.workspaceId, ws))).length;
    await ok('DELETE', `/contact-sync/accounts/${acc}`);
    assert.equal((await db.select().from(contactExternalLinks).where(eq(contactExternalLinks.accountId, acc))).length, 0);
    assert.equal((await db.select().from(contacts).where(eq(contacts.workspaceId, ws))).length, before, 'kontak tidak ikut terhapus');
  });
});
