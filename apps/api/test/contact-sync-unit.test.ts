/**
 * Uji unit ADR-0040: vCard/CSV, diff tiga arah, adapter Google People API & CardDAV dengan HTTP/server tiruan.
 * TIDAK diuji dengan akun Google/Apple nyata (butuh kredensial) — ditandai di dokumentasi.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { RELATION_INVERSE, RELATION_TYPES, buildVcard, contactsToCsv, csvToContacts, diffFields, emptySync, inverseRelation, normalizeBirthday, parseCsv, parseVcards, patchVcardText, toValues, type SyncValues } from '@omni/shared';
import { CalendarAuthError, type Http } from '../src/services/calendar-providers/types.ts';
import { carddavProvider } from '../src/services/contact-providers/carddav.ts';
import { applyValues, fromPerson, googleContacts, toPerson } from '../src/services/contact-providers/google.ts';

describe('relasi: kebalikan', () => {
  test('setiap jenis punya kebalikan; kebalikan dari kebalikan = semula', () => {
    for (const r of RELATION_TYPES) assert.equal(RELATION_INVERSE[RELATION_TYPES.includes(RELATION_INVERSE[r]) ? RELATION_INVERSE[r] : 'lainnya'], RELATION_INVERSE[RELATION_INVERSE[r]]);
    for (const r of RELATION_TYPES) assert.equal(inverseRelation(inverseRelation(r)), r);
    assert.equal(inverseRelation('anak'), 'orang_tua');
    assert.equal(inverseRelation('atasan'), 'bawahan');
    assert.equal(inverseRelation('asing'), 'lainnya');
  });
});

describe('vCard', () => {
  test('bangun → parse bolak-balik, termasuk karakter khusus, multibyte & lipat baris', () => {
    const c = { ...emptySync(), name: 'Budi, S.E. ✨', phones: ['6281234567890'], emails: ['b@x.com'], company: 'PT A;B', birthday: '--03-04', street: 'Jl. Mawar No. 1\nBlok C', city: 'Bandung', region: 'Jawa Barat', postal: '40111', country: 'Indonesia', labels: ['VIP', 'Klien, lama'] };
    const text = buildVcard(c, 'uid-1');
    assert.ok(text.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75), 'baris ≤ 75 oktet');
    const [r] = parseVcards(text).contacts;
    assert.equal(r!.name, c.name);
    assert.deepEqual(r!.phones, ['+6281234567890']);
    assert.equal(r!.company, 'PT A;B');
    assert.equal(r!.birthday, '--03-04');
    assert.equal(r!.street, 'Jl. Mawar No. 1 Blok C');
    assert.deepEqual(r!.labels, ['VIP', 'Klien, lama']);
    assert.equal(r!.externalId, 'uid-1');
  });
  test('parse vCard dari Apple/Android: grup item1., 2.1 quoted-printable, kartu kosong dilewati, tanpa END', () => {
    const text = [
      'BEGIN:VCARD', 'VERSION:3.0', 'N:Santoso;Andi;;;', 'item1.TEL;type=pref:+62 812-1111-2222', 'item1.X-ABLabel:HP', 'EMAIL;TYPE=WORK:ANDI@Contoh.test', 'BDAY:1990-05-12', 'NOTE:rahasia', 'END:VCARD',
      'BEGIN:VCARD', 'VERSION:2.1', 'FN;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:Jos=C3=A9', 'TEL:0813 9999 0000', 'END:VCARD',
      'BEGIN:VCARD', 'VERSION:3.0', 'END:VCARD',
      'BEGIN:VCARD', 'FN:Tanpa End', 'TEL:081200000000',
    ].join('\n');
    const p = parseVcards(text);
    assert.equal(p.contacts.length, 3);
    assert.equal(p.skipped.length, 1);
    assert.equal(p.contacts[0]!.name, 'Andi Santoso');
    assert.equal(p.contacts[0]!.phones[0], '+62 812-1111-2222');
    assert.equal(p.contacts[0]!.birthday, '1990-05-12');
    assert.equal(p.contacts[1]!.name, 'José');
    assert.equal(p.contacts[2]!.name, 'Tanpa End');
  });
  test('patch vCard menjaga foto, grup, dan properti lain', () => {
    const raw = ['BEGIN:VCARD', 'VERSION:3.0', 'FN:Lama', 'N:;Lama;;;', 'TEL;TYPE=CELL:+6281111', 'EMAIL:a@b.co', 'PHOTO;ENCODING=b:AAAA', 'X-ADDRESSBOOKSERVER-KIND:contact', 'NOTE:jangan hilang', 'REV:20200101T000000Z', 'END:VCARD'].join('\r\n');
    const out = patchVcardText(raw, { name: 'Baru', phone: '628222', kota: 'Bandung' });
    assert.match(out, /FN:Baru/);
    assert.match(out, /TEL;TYPE=CELL:\+628222/);
    assert.match(out, /PHOTO;ENCODING=b:AAAA/);
    assert.match(out, /NOTE:jangan hilang/);
    assert.match(out, /EMAIL:a@b.co/);
    assert.match(out, /ADR;TYPE=HOME:;;;Bandung;;;/);
    assert.doesNotMatch(out, /REV:20200101/);
  });
  test('tanggal lahir: berbagai format', () => {
    assert.equal(normalizeBirthday('1990-05-12'), '1990-05-12');
    assert.equal(normalizeBirthday('19900512'), '1990-05-12');
    assert.equal(normalizeBirthday('--0512'), '--05-12');
    assert.equal(normalizeBirthday('12/05/1990'), '1990-05-12');
    assert.equal(normalizeBirthday('0000-05-12'), '--05-12');
    assert.equal(normalizeBirthday('1990-13-40'), null);
    assert.equal(normalizeBirthday('besok'), null);
  });
});

describe('CSV', () => {
  test('CSV Google (nama kolom bernomor, sel multi-nilai, kutip & newline)', () => {
    const csv = '﻿First Name,Last Name,E-mail 1 - Value,Phone 1 - Value,Phone 2 - Value,Organization Name,Birthday,Address 1 - Street,Labels\r\n"Ani","Lestari","ani@x.co ::: ani2@x.co","0812-3456-7890","08111111111","PT ""Maju""","1990-05-12","Jl. A\nNo 2","* myContacts ::: VIP"\r\n';
    const { contacts, mapping } = csvToContacts(parseCsv(csv));
    assert.equal(contacts.length, 1);
    const c = contacts[0]!;
    assert.equal(c.name, 'Ani Lestari');
    assert.deepEqual(c.emails, ['ani@x.co', 'ani2@x.co']);
    assert.deepEqual(c.phones, ['0812-3456-7890', '08111111111']);
    assert.equal(c.company, 'PT "Maju"');
    assert.equal(c.street, 'Jl. A\nNo 2');
    assert.deepEqual(c.labels, ['* myContacts', 'VIP']);
    assert.deepEqual(mapping.unmapped, []);
  });
  test('CSV Indonesia dengan pemisah titik koma & Outlook; baris kosong dilewati; pemisah terdeteksi', () => {
    const { contacts, skipped } = csvToContacts(parseCsv('Nama;Telepon;Email;Perusahaan\nBudi;0812 1;b@x.co;CV A\n;;;\nSiti;;s@x.co;'));
    assert.equal(contacts.length, 2);
    assert.equal(skipped.length, 0, 'baris yang semuanya kosong tidak dihitung');
    assert.equal(contacts[0]!.company, 'CV A');
  });
  test('ekspor CSV mencegah injeksi formula & bisa dibaca ulang', () => {
    const out = contactsToCsv([{ ...emptySync(), name: '=HYPERLINK("http://jahat")', phones: ['6281234'], emails: ['a@b.co'] }, { ...emptySync(), name: 'Biasa', phones: ['6281234500235'] }]);
    assert.match(out, /"'=HYPERLINK/);
    const back = csvToContacts(parseCsv(out));
    assert.equal(back.contacts.length, 2);
    assert.equal(back.contacts[1]!.name, 'Biasa');
    assert.equal(toValues(back.contacts[1]!).phone, '6281234500235');
  });
});

describe('diff tiga arah & sumber kebenaran', () => {
  const v = (o: Partial<SyncValues>): SyncValues => ({ name: null, phone: null, email: null, company: null, birthday: null, alamat: null, kota: null, provinsi: null, kode_pos: null, ...o });
  test('kosong diisi, berbeda tanpa base = konflik (default lewati)', () => {
    const d = diffFields(v({ name: 'A', phone: '628111' }), v({ name: 'A Lain', email: 'x@y.co', phone: '628111' }), null, {}, 'two_way');
    assert.equal(d.find((x) => x.field === 'email')!.kind, 'fill_local');
    assert.equal(d.find((x) => x.field === 'email')!.default, 'remote');
    assert.equal(d.find((x) => x.field === 'name')!.kind, 'conflict');
    assert.equal(d.find((x) => x.field === 'name')!.default, 'skip');
    assert.equal(d.find((x) => x.field === 'phone'), undefined, 'sama = tidak ada perubahan');
  });
  test('base: hanya satu sisi berubah → diusulkan; kedua sisi → konflik', () => {
    const base = v({ name: 'Lama', company: 'X' });
    const d = diffFields(v({ name: 'Lama', company: 'CRM' }), v({ name: 'Baru', company: 'Remote' }), base, {}, 'two_way');
    assert.equal(d.find((x) => x.field === 'name')!.kind, 'remote_changed');
    assert.equal(d.find((x) => x.field === 'name')!.default, 'remote');
    assert.equal(d.find((x) => x.field === 'company')!.kind, 'conflict');
    const d2 = diffFields(v({ name: 'CRM Ubah' }), v({ name: 'Lama' }), base, {}, 'two_way');
    assert.equal(d2[0]!.kind, 'local_changed');
    assert.equal(d2[0]!.default, 'local');
  });
  test('kebijakan field & mode membatasi arah', () => {
    const crm = diffFields(v({ name: 'CRM' }), v({ name: 'Remote' }), null, { name: 'crm' }, 'two_way');
    assert.equal(crm[0]!.default, 'local');
    assert.equal(diffFields(v({ name: 'CRM' }), v({ name: 'Remote' }), null, { name: 'remote' }, 'two_way')[0]!.default, 'remote');
    // impor saja: tidak pernah mengirim ke penyedia
    assert.equal(diffFields(v({ name: 'CRM' }), v({ name: 'Remote' }), null, { name: 'crm' }, 'import_only')[0]!.default, 'skip');
    assert.equal(diffFields(v({ name: 'CRM', email: 'a@b.co' }), v({ name: null }), null, {}, 'import_only').find((x) => x.field === 'name')!.default, 'skip');
    // kirim saja: tidak pernah mengambil
    assert.equal(diffFields(v({}), v({ name: 'R' }), null, {}, 'export_only')[0]!.default, 'skip');
  });
});

describe('adapter Google People API (HTTP tiruan)', () => {
  const person = { resourceName: 'people/c1', etag: 'e1', names: [{ displayName: 'Ani Lestari', givenName: 'Ani', familyName: 'Lestari' }], phoneNumbers: [{ value: '0812-3456-7890', canonicalForm: '+6281234567890' }, { value: '021 555' }], emailAddresses: [{ value: 'ani@x.co' }], organizations: [{ name: 'PT A', title: 'Dir' }], birthdays: [{ date: { year: 1990, month: 5, day: 12 } }], addresses: [{ streetAddress: 'Jl. A 1', city: 'Bandung', region: 'Jawa Barat', postalCode: '40111' }], memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/g1' } }] };
  const groups = { contactGroups: [{ resourceName: 'contactGroups/g1', name: 'Klien', groupType: 'USER_CONTACT_GROUP' }, { resourceName: 'contactGroups/myContacts', name: 'myContacts', groupType: 'SYSTEM_CONTACT_GROUP' }] };
  const seen: { method: string; url: string; body: string; auth: string }[] = [];
  const http: Http = async (url, init = {}) => {
    seen.push({ method: init.method ?? 'GET', url, body: init.body ?? '', auth: init.headers?.authorization ?? '' });
    const send = (b: unknown, status = 200) => ({ status, text: JSON.stringify(b) });
    if (url.includes('/contactGroups') && (init.method ?? 'GET') === 'GET') return send(groups);
    if (url.includes('/contactGroups') && init.method === 'POST') return send({ resourceName: 'contactGroups/baru' });
    if (url.includes('/people/me/connections')) return send({ connections: [person, { resourceName: 'people/c2', etag: 'e2', names: [{ displayName: 'Tanpa Label' }] }] });
    if (url.includes(':createContact')) return send({ ...JSON.parse(init.body!), resourceName: 'people/c9', etag: 'n1' });
    if (url.includes(':updateContact')) return send({ ...JSON.parse(init.body!), etag: 'e1b' });
    if (url.includes('/people/c1')) return send(person);
    return send({}, 404);
  };
  const g = googleContacts(async () => 'token-uji', http);
  test('daftar label hanya grup buatan pengguna; list dibatasi label; field dipetakan', async () => {
    assert.deepEqual(await g.labels(), [{ id: 'contactGroups/g1', name: 'Klien' }]);
    assert.equal((await g.list(null)).length, 2);
    const [only] = await g.list('contactGroups/g1');
    assert.equal(only!.externalId, 'people/c1');
    assert.equal(only!.name, 'Ani Lestari');
    assert.deepEqual(only!.phones, ['+6281234567890', '021 555']);
    assert.equal(only!.birthday, '1990-05-12');
    assert.equal(only!.street, 'Jl. A 1');
    assert.deepEqual(only!.labels, ['Klien']);
    assert.ok(seen.every((s) => s.auth === 'Bearer token-uji'));
  });
  test('update hanya mengganti field yang dikirim & mempertahankan nomor kedua; etag basi ditolak', async () => {
    const r = await g.update('people/c1', 'e1', { phone: '628999', company: 'PT Baru' });
    assert.equal(r.etag, 'e1b');
    const call = seen.filter((s) => s.url.includes(':updateContact')).at(-1)!;
    const sent = JSON.parse(call.body);
    assert.equal(sent.phoneNumbers[0].value, '+628999');
    assert.equal(sent.phoneNumbers[1].value, '021 555');
    assert.equal(sent.organizations[0].name, 'PT Baru');
    assert.equal(sent.organizations[0].title, 'Dir');
    assert.equal(sent.emailAddresses[0].value, 'ani@x.co', 'field yang tidak dikirim tetap');
    assert.match(call.url, /updatePersonFields=/);
    await assert.rejects(g.update('people/c1', 'basi', { name: 'X' }), (e: any) => e.code === 'STALE');
  });
  test('buat kontak dengan label; ensureLabel membuat grup bila belum ada', async () => {
    const made = await g.create({ ...emptySync(), name: 'Baru', phones: ['6281'], emails: ['b@x.co'], birthday: '--03-04' }, 'contactGroups/g1');
    assert.deepEqual(made, { externalId: 'people/c9', etag: 'n1' });
    const body = JSON.parse(seen.filter((s) => s.url.includes(':createContact')).at(-1)!.body);
    assert.equal(body.memberships[0].contactGroupMembership.contactGroupResourceName, 'contactGroups/g1');
    assert.deepEqual(body.birthdays[0].date, { month: 3, day: 4 });
    assert.equal(await g.ensureLabel!('Klien'), 'contactGroups/g1');
    assert.equal(await g.ensureLabel!('Omni CRM'), 'contactGroups/baru');
  });
  test('akses ditolak (401) menjadi galat otorisasi', async () => {
    const bad = googleContacts(async () => 't', async () => ({ status: 401, text: '{}' }));
    await assert.rejects(bad.list(null), CalendarAuthError);
  });
  test('pemetaan murni', () => {
    const c = fromPerson(person, new Map([['contactGroups/g1', 'Klien']]));
    assert.equal(c.company, 'PT A');
    assert.equal(applyValues(person, { email: 'baru@x.co' }).emailAddresses![0]!.value, 'baru@x.co');
    assert.equal(toPerson({ ...emptySync(), name: 'X' }, null).names![0]!.givenName, 'X');
  });
});

describe('adapter CardDAV (server tiruan di memori)', () => {
  const store = new Map<string, { vcf: string; etag: string }>();
  let n = 0;
  const seen: { method: string; url: string; headers: Record<string, string> }[] = [];
  const ok = (body: string, status = 207) => ({ status, text: body });
  const BOOK = 'https://contacts.test/123/carddavhome/card/';
  const http: Http = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    seen.push({ method, url, headers: init.headers ?? {} });
    if (!init.headers?.authorization?.startsWith('Basic ')) return { status: 401, text: '' };
    const u = new URL(url);
    if (method === 'PROPFIND' && u.pathname === '/') return ok('<d:multistatus xmlns:d="DAV:"><d:response><d:propstat><d:prop><d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal></d:prop></d:propstat></d:response></d:multistatus>');
    if (method === 'PROPFIND' && u.pathname === '/123/principal/') return ok('<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:response><d:propstat><d:prop><c:addressbook-home-set><d:href>/123/carddavhome/</d:href></c:addressbook-home-set></d:prop></d:propstat></d:response></d:multistatus>');
    if (method === 'PROPFIND' && u.pathname === '/123/carddavhome/') return ok('<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:response><d:href>/123/carddavhome/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response><d:response><d:href>/123/carddavhome/card/</d:href><d:propstat><d:prop><d:displayname>Kontak</d:displayname><d:resourcetype><d:collection/><c:addressbook/></d:resourcetype></d:prop></d:propstat></d:response></d:multistatus>');
    if (method === 'REPORT') return ok(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav">${[...store].map(([p, v]) => `<d:response><d:href>${p}</d:href><d:propstat><d:prop><d:getetag>${v.etag}</d:getetag><c:address-data>${v.vcf.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</c:address-data></d:prop></d:propstat></d:response>`).join('')}</d:multistatus>`);
    if (method === 'PROPFIND') return ok(`<d:multistatus xmlns:d="DAV:"><d:response><d:propstat><d:prop><d:getetag>${store.get(u.pathname)?.etag ?? ''}</d:getetag></d:prop></d:propstat></d:response></d:multistatus>`);
    if (method === 'GET') return store.has(u.pathname) ? { status: 200, text: store.get(u.pathname)!.vcf } : { status: 404, text: '' };
    if (method === 'PUT') {
      const cur = store.get(u.pathname);
      if (init.headers?.['if-none-match'] === '*' && cur) return { status: 412, text: '' };
      if (init.headers?.['if-match'] && cur?.etag !== init.headers['if-match']) return { status: 412, text: '' };
      store.set(u.pathname, { vcf: init.body!, etag: `"v${++n}"` });
      return { status: cur ? 204 : 201, text: '' };
    }
    return { status: 405, text: '' };
  };
  const dav = carddavProvider({ serverUrl: 'https://contacts.test/', username: 'uji@contoh.test', password: 'app-password-uji' }, http);
  store.set('/123/carddavhome/card/a.vcf', { vcf: 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ani\r\nN:;Ani;;;\r\nTEL:+6281\r\nPHOTO;ENCODING=b:AAAA\r\nEND:VCARD\r\n', etag: '"v0"' });
  store.set('/123/carddavhome/card/grup.vcf', { vcf: 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Keluarga\r\nX-ADDRESSBOOKSERVER-KIND:group\r\nEND:VCARD\r\n', etag: '"g"' });

  test('penemuan buku alamat & list (kartu grup dilewati)', async () => {
    assert.deepEqual(await dav.labels(), [{ id: BOOK, name: 'Kontak' }]);
    const list = await dav.list(null);
    assert.equal(list.length, 1);
    assert.equal(list[0]!.name, 'Ani');
    assert.equal(list[0]!.etag, '"v0"');
    assert.equal(list[0]!.externalId, `${BOOK}a.vcf`);
  });
  test('update menambal vCard (foto tetap), If-Match; etag basi → STALE', async () => {
    const [a] = await dav.list(null);
    const r = await dav.update(a!.externalId!, a!.etag!, { name: 'Ani Baru', email: 'ani@x.co' });
    assert.equal(r.etag, '"v1"');
    const saved = store.get('/123/carddavhome/card/a.vcf')!.vcf;
    assert.match(saved, /FN:Ani Baru/);
    assert.match(saved, /PHOTO;ENCODING=b:AAAA/);
    assert.match(saved, /EMAIL;TYPE=INTERNET:ani@x.co/);
    assert.equal(seen.filter((s) => s.method === 'PUT').at(-1)!.headers['if-match'], '"v0"');
    await assert.rejects(dav.update(a!.externalId!, '"v0"', { name: 'Lagi' }), (e: any) => e.code === 'STALE');
  });
  test('buat kontak baru dengan If-None-Match: *; kredensial tidak dikirim ke situs lain', async () => {
    const made = await dav.create({ ...emptySync(), name: 'Baru Sekali', phones: ['6282'] }, BOOK);
    assert.match(made.externalId, /\.vcf$/);
    assert.ok(made.etag);
    assert.match([...store.values()].at(-1)!.vcf, /FN:Baru Sekali/);
    assert.equal(seen.filter((s) => s.method === 'PUT').at(-1)!.headers['if-none-match'], '*');
    const evil: Http = async (url) => (new URL(url).pathname === '/' ? ok('<d:multistatus xmlns:d="DAV:"><d:response><d:propstat><d:prop><d:current-user-principal><d:href>https://penyerang.example/p/</d:href></d:current-user-principal></d:prop></d:propstat></d:response></d:multistatus>') : { status: 500, text: '' });
    await assert.rejects(carddavProvider({ serverUrl: 'https://contacts.test/', username: 'u@x.co', password: 'rahasia-uji' }, evil).labels(), /situs lain/);
  });
  test('kredensial salah → galat otorisasi', async () => {
    await assert.rejects(carddavProvider({ serverUrl: 'https://contacts.test/', username: 'u@x.co', password: 'x' }, async () => ({ status: 401, text: '' })).labels(), CalendarAuthError);
  });
});
