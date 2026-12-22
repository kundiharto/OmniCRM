/**
 * Uji Smart Calendar & Booking (ADR-0032) terhadap API dev yang sedang berjalan.
 * Workspace sementara + channel Simulator saja — tidak ada kiriman ke pelanggan nyata.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { and, desc, eq } from 'drizzle-orm';
import { bookings, contacts, messages, notifications, roles, tasks, users } from '@omni/db';
import { harness } from './calendar-helpers.ts';

const h = harness('kalender');
const { db, state, ok, call, when, dayRange } = h;
let online = '';
let onsite = '';

const makeType = async (extra: Record<string, unknown>) => (await ok('POST', '/calendar/event-types', extra)).id as string;
const book = (body: Record<string, unknown>, as = 'admin') => call('POST', '/calendar/bookings', body, as);
const booked = async (body: Record<string, unknown>) => ok('POST', '/calendar/bookings', body);
const row = async (id: string) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0]!;
const task = async (id: string) => (await db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const lastMessage = async (conversationId: string) => (await db.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(desc(messages.createdAt)).limit(1))[0];
const slotStarts = async (typeId: string, day: number, query = '') => (await ok('GET', `/calendar/availability?eventTypeId=${typeId}&${dayRange(day)}${query}`)).slots.map((s: any) => s.start as string);
const publicCall = (method: string, path: string, body?: unknown) => call(method, path, body, 'anon');
const tokenOf = (url: string) => url.split('/').pop()!;

before(async () => {
  await h.setup();
  await h.addUser('sari', 'agent');
  await h.addUser('doni', 'agent');
  online = await makeType({ name: 'Demo online', kind: 'online', hostIds: [state.users.sari, state.users.doni], meetingProvider: 'custom', meetingUrl: 'https://meet.example.test/demo' });
  onsite = await makeType({ name: 'Kunjungan', kind: 'onsite', hostIds: [state.users.sari], minNoticeMin: 0 });
});
after(() => h.teardown());
beforeEach(() => h.resetRateLimit());

describe('jenis acara & izin', () => {
  test('bawaan mengikuti jenis; agent tidak boleh mengelola', async () => {
    const types = await ok('GET', '/calendar/event-types', undefined, 'sari');
    const visit = types.find((t: any) => t.id === onsite);
    assert.deepEqual([visit.durationMin, visit.bufferBeforeMin, visit.bufferAfterMin], [60, 60, 60]);
    assert.equal(types.find((t: any) => t.id === online).publicUrl, null);
    assert.equal((await call('POST', '/calendar/event-types', { name: 'X', kind: 'online' }, 'sari')).status, 403);
    assert.equal((await call('GET', '/calendar/event-types', undefined, 'anon')).status, 401);
  });
});

describe('routing & booking', () => {
  test('sticky PIC: hanya slot pemilik kontak', async () => {
    const id = await h.newContact();
    await db.update(contacts).set({ ownerUserId: state.users.doni }).where(eq(contacts.id, id));
    const a = await ok('GET', `/calendar/availability?eventTypeId=${online}&contactId=${id}&${dayRange(3)}`);
    assert.equal(a.sticky, true);
    assert.ok(a.slots.every((s: any) => s.hosts.length === 1 && s.hosts[0].id === state.users.doni));
    const b = await booked({ eventTypeId: online, contactId: id, start: when(3, '09:00') });
    assert.equal(b.hostUserId, state.users.doni);
  });

  test('tanpa PIC: bergiliran', async () => {
    const hosts: string[] = [];
    for (const time of ['10:00', '11:00', '12:00', '13:00']) hosts.push((await booked({ eventTypeId: online, contactId: await h.newContact(), start: when(4, time) })).hostUserId);
    assert.notEqual(hosts[0], hosts[1]);
    assert.deepEqual([hosts[2], hosts[3]], [hosts[0], hosts[1]]);
  });

  test('dua permintaan bersamaan untuk slot yang sama: tepat satu berhasil', async () => {
    const [a, b] = [await h.newContact(), await h.newContact()];
    const start = when(5, '09:00');
    const results = await Promise.all([a, b].map((contactId) => book({ eventTypeId: onsite, contactId, start })));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  });

  test('efek lintas menu: tugas persiapan H-1, status kontak, notifikasi, konfirmasi di chat', async () => {
    const statuses = await ok('GET', '/lead-statuses');
    const warm = statuses.find((s: any) => s.name === 'Warm').id;
    await ok('PATCH', `/calendar/event-types/${online}`, { contactStatusId: warm });
    const id = await h.newContact({ salutation: 'Pak' });
    const conv = await h.conversationFor(id);
    const b = await booked({ eventTypeId: online, contactId: id, conversationId: conv, start: when(6, '14:00'), notes: 'Butuh paket 10 user' });
    const prep = await task((await row(b.id)).prepTaskId!);
    assert.match(prep.title, /^Siapkan materi\/penawaran untuk Pak Budi/);
    assert.equal(prep.assigneeId, b.hostUserId);
    assert.equal(prep.dueAt!.toISOString(), when(5, '09:00'));
    assert.equal((await h.contactRow(id)).leadStatusId, warm);
    assert.equal(b.meetingUrl, 'https://meet.example.test/demo');
    const message = await lastMessage(conv);
    assert.match(message!.body!, /terkonfirmasi/);
    assert.match(message!.body!, /\/book\/m\//);
    assert.match(message!.body!, /14\.00 WIB/);
    const [n] = await db.select().from(notifications).where(and(eq(notifications.userId, b.hostUserId), eq(notifications.type, 'booking.new'), eq(notifications.contactId, id)));
    assert.ok(n);
    // Reschedule menggeser tugas; batal membatalkannya
    const moved = await ok('POST', `/calendar/bookings/${b.id}/reschedule`, { start: when(8, '15:00') });
    assert.equal((await task(prep.id)).dueAt!.toISOString(), when(7, '09:00'));
    assert.equal(moved.rescheduleCount, 1);
    await ok('POST', `/calendar/bookings/${b.id}/cancel`, { reason: 'uji' });
    assert.equal((await task(prep.id)).status, 'cancelled');
    assert.match((await lastMessage(conv))!.body!, /dibatalkan/);
    assert.ok((await slotStarts(online, 8)).includes(when(8, '15:00')));
    await ok('PATCH', `/calendar/event-types/${online}`, { contactStatusId: null });
  });

  test('tugas berjam menutup slot; blok perjalanan tidak menutup rapat online', async () => {
    await ok('POST', '/tasks', { title: 'Kerja fokus', assigneeId: state.users.sari, schedule: { start: when(9, '09:00'), end: when(9, '10:00') } });
    await ok('POST', '/tasks', { title: 'Tempuh', assigneeId: state.users.sari, tags: ['perjalanan'], schedule: { start: when(9, '13:00'), end: when(9, '14:00') } });
    const forSari = async (typeId: string) => (await ok('GET', `/calendar/availability?eventTypeId=${typeId}&hostUserId=${state.users.sari}&${dayRange(9)}`)).slots.map((s: any) => s.start);
    const visit = await forSari(onsite);
    const meet = await forSari(online);
    assert.ok(!meet.includes(when(9, '09:00')) && !visit.includes(when(9, '09:00')));
    assert.ok(meet.includes(when(9, '13:00')));
    assert.ok(!visit.includes(when(9, '13:00')));
    assert.equal((await call('POST', '/tasks', { title: 'Terbalik', schedule: { start: when(9, '10:00'), end: when(9, '09:00') } })).status, 400);
  });

  test('demo unit: butuh staf DAN unit bebas', async () => {
    const unit = await ok('POST', '/calendar/resources', { name: 'Unit demo A' });
    const demo = await makeType({ name: 'Demo unit', kind: 'demo', hostIds: [state.users.sari, state.users.doni], resourceIds: [unit.id], minNoticeMin: 0 });
    const first = await booked({ eventTypeId: demo, contactId: await h.newContact(), start: when(10, '09:00') });
    assert.equal(first.resourceName, 'Unit demo A');
    // Staf lain masih kosong, tetapi unitnya terpakai
    assert.equal((await book({ eventTypeId: demo, contactId: await h.newContact(), start: when(10, '09:00') })).status, 409);
  });

  test('onsite menarik alamat & titik kontak; slot satu area disarankan', async () => {
    const a = await h.newContact({ customAttrs: { alamat: 'Jl. Dago 1' }, address: { regionCode: '32.73.02', street: 'Jl. Dago 1' } });
    await ok('PUT', `/calendar/contacts/${a}/location`, { point: 'https://maps.google.com/?q=-6.88,107.61' });
    const first = await booked({ eventTypeId: onsite, contactId: a, start: when(11, '09:00') });
    assert.match(first.locationText, /Jl\. Dago 1/);
    assert.equal(first.regionCode, '32.73.02');
    assert.deepEqual([first.latitude, first.longitude], [-6.88, 107.61]);
    assert.match(first.maps.apple, /maps\.apple\.com/);
    const b = await h.newContact({ address: { regionCode: '32.73.02', street: 'Jl. Dago 9' } });
    const av = await ok('GET', `/calendar/availability?eventTypeId=${onsite}&contactId=${b}&from=${encodeURIComponent(when(11, '00:00'))}&to=${encodeURIComponent(when(14, '00:00'))}`);
    assert.ok(av.recommended.length > 0);
    assert.equal(av.recommended[0], when(11, '11:00'));
  });
});

describe('tautan zero-form & kelola mandiri', () => {
  test('pelanggan cukup memilih waktu; tidak ada data lain yang bocor', async () => {
    const id = await h.newContact({ email: `z-${h.tag}@example.test` });
    await db.update(contacts).set({ ownerUserId: state.users.doni }).where(eq(contacts.id, id));
    const conv = await h.conversationFor(id);
    const link = await ok('POST', '/calendar/links', { eventTypeId: online, contactId: id, conversationId: conv });
    const token = tokenOf(link.url);
    const page = await publicCall('GET', `/book/link/${token}`);
    assert.equal(page.status, 200);
    assert.match(page.data.greeting, /Budi/);
    assert.ok(!JSON.stringify(page.data).includes((await h.contactRow(id)).phone!));
    const slots = await publicCall('GET', `/book/link/${token}/slots?${dayRange(12)}`);
    assert.ok(slots.data.slots.length > 0 && typeof slots.data.slots[0] === 'string');
    assert.ok(!JSON.stringify(slots.data).includes(state.users.doni!));
    const made = await publicCall('POST', `/book/link/${token}`, { start: slots.data.slots[2], timezone: 'Asia/Makassar' });
    assert.equal(made.status, 200, JSON.stringify(made.data));
    const [b] = await db.select().from(bookings).where(eq(bookings.contactId, id));
    assert.deepEqual([b!.hostUserId, b!.source, b!.timezone], [state.users.doni, 'link', 'Asia/Makassar']);
    assert.match((await lastMessage(conv))!.body!, /WITA/);
    assert.equal((await publicCall('POST', `/book/link/${token}`, { start: slots.data.slots[6] })).status, 409);
    assert.equal((await publicCall('GET', `/book/link/${token}x`)).status, 404);

    const manage = made.data.manageToken;
    const later = (await publicCall('GET', `/book/manage/${manage}/slots?${dayRange(13)}`)).data.slots[4];
    const moved = await publicCall('POST', `/book/manage/${manage}/reschedule`, { start: later });
    assert.equal(moved.status, 200, JSON.stringify(moved.data));
    assert.equal(moved.data.startsAt, later);
    const ics = await publicCall('GET', `/book/manage/${manage}/event.ics`);
    assert.match(String(ics.data), /BEGIN:VEVENT/);
    assert.equal((await publicCall('GET', `/book/manage/${manage.slice(0, -2)}xx`)).status, 404);
    const cancelled = await publicCall('POST', `/book/manage/${manage}/cancel`, {});
    assert.equal(cancelled.data.status, 'cancelled');
    assert.equal(cancelled.data.meetingUrl, null);
  });

  test('halaman umum mati secara bawaan dan tidak membocorkan alamat kontak lama', async () => {
    assert.equal((await publicCall('GET', `/book/event/${onsite}`)).status, 404);
    await ok('PATCH', `/calendar/event-types/${onsite}`, { publicEnabled: true });
    const phone = h.phone();
    const known = await h.newContact({ phone, address: { street: 'Alamat Rahasia 7', regionCode: '32.73.02' } });
    await db.update(contacts).set({ ownerUserId: state.users.doni }).where(eq(contacts.id, known));
    const conv = await h.conversationFor(known);
    const body = { start: when(15, '10:00'), name: 'Orang Lain', phone, address: 'Jl. Isian Pengunjung 2' };
    assert.equal((await publicCall('POST', `/book/event/${onsite}`, { ...body, website: 'bot' })).status, 400);
    assert.equal((await publicCall('POST', `/book/event/${onsite}`, { ...body, phone: undefined })).status, 400);
    const made = await publicCall('POST', `/book/event/${onsite}`, body);
    assert.equal(made.status, 200, JSON.stringify(made.data));
    assert.ok(!JSON.stringify(made.data).includes('Rahasia'));
    assert.equal(made.data.locationText, 'Jl. Isian Pengunjung 2');
    assert.equal((await h.contactRow(known)).name?.startsWith('Budi'), true);
    const sent = (await lastMessage(conv))!.body!;
    assert.match(sent, /terkonfirmasi/);
    assert.ok(!sent.includes('Isian') && !sent.includes('Orang Lain') && !sent.includes('Budi'), 'pesan tidak memuat teks pengunjung');
    await ok('PATCH', `/calendar/event-types/${onsite}`, { publicEnabled: false });
  });

  test('batas laju permintaan tulis', async () => {
    let last = 0;
    for (let i = 0; i < 14 && last !== 429; i++) last = (await publicCall('POST', '/book/link/tidak-ada', { start: when(2, '09:00') })).status;
    assert.equal(last, 429);
  });
});

describe('pengingat & tidak hadir', () => {
  test('H-24 terkirim sekali; kontak opt-out tidak dikirimi', async () => {
    const id = await h.newContact();
    const conv = await h.conversationFor(id);
    const b = await booked({ eventTypeId: online, contactId: id, conversationId: conv, start: when(16, '09:00') });
    await db.update(bookings).set({ startsAt: new Date(Date.now() + 20 * 3600_000), endsAt: new Date(Date.now() + 20.5 * 3600_000) }).where(eq(bookings.id, b.id));
    await ok('POST', '/calendar/run-jobs');
    await ok('POST', '/calendar/run-jobs');
    const sent = await db.select().from(messages).where(eq(messages.conversationId, conv));
    assert.equal(sent.filter((m) => /mengingatkan/.test(m.body ?? '')).length, 1);

    const quiet = await h.newContact();
    const conv2 = await h.conversationFor(quiet);
    await db.update(contacts).set({ consentStatus: 'opted_out' }).where(eq(contacts.id, quiet));
    const c = await booked({ eventTypeId: online, contactId: quiet, conversationId: conv2, start: when(16, '11:00') });
    await db.update(bookings).set({ startsAt: new Date(Date.now() + 30 * 60_000), endsAt: new Date(Date.now() + 60 * 60_000), reminder1At: null }).where(eq(bookings.id, c.id));
    await ok('POST', '/calendar/run-jobs');
    assert.equal((await db.select().from(messages).where(eq(messages.conversationId, conv2))).length, 0);
    await db.delete(bookings).where(eq(bookings.workspaceId, state.ws));
  });

  test('lewat 30 menit tanpa ditandai → tidak hadir + tugas berisi draf; "Hadir" membatalkannya', async () => {
    const id = await h.newContact();
    const conv = await h.conversationFor(id);
    const b = await booked({ eventTypeId: online, contactId: id, conversationId: conv, start: when(17, '09:00'), sendMessage: false });
    assert.equal((await call('POST', `/calendar/bookings/${b.id}/outcome`, { status: 'completed' })).status, 409);
    await db.update(bookings).set({ startsAt: new Date(Date.now() - 2 * 3600_000), endsAt: new Date(Date.now() - 3600_000) }).where(eq(bookings.id, b.id));
    await ok('POST', '/calendar/run-jobs');
    const after1 = await row(b.id);
    assert.equal(after1.status, 'no_show');
    const follow = await task(after1.followupTaskId!);
    assert.match(follow.notes!, /jadwalkan ulang/);
    // Hanya draf: tidak ada pesan terkirim
    assert.equal((await db.select().from(messages).where(eq(messages.conversationId, conv))).length, 0);
    await ok('POST', `/calendar/bookings/${b.id}/outcome`, { status: 'completed' });
    assert.equal((await task(follow.id)).status, 'cancelled');
  });
});

describe('akses & tata kelola', () => {
  test('cakupan "milik sendiri": jadwal rekan hanya tampak sibuk', async () => {
    const [role] = await db.insert(roles).values({ workspaceId: state.ws, name: `Sales ${h.tag}`, baseRole: 'agent', level: 10, permissions: ['calendar.view', 'calendar.team', 'calendar.book'], dataScope: 'own', includeUnassigned: false, channelAccess: 'assigned' }).returning();
    await h.addUser('tamu', 'agent');
    await db.update(users).set({ roleId: role!.id }).where(eq(users.id, state.users.tamu!));
    const id = await h.newContact();
    await db.update(contacts).set({ ownerUserId: state.users.doni }).where(eq(contacts.id, id));
    const b = await booked({ eventTypeId: online, contactId: id, start: when(18, '09:00') });
    const team = await ok('GET', `/calendar/team?${dayRange(18)}`, undefined, 'tamu');
    const item = team.find((m: any) => m.id === state.users.doni).items[0];
    assert.deepEqual([item.label, item.id], ['Sibuk', null]);
    assert.equal((await call('GET', `/calendar/bookings/${b.id}`, undefined, 'tamu')).status, 403);
    assert.equal((await call('POST', `/calendar/bookings/${b.id}/cancel`, {}, 'tamu')).status, 403);
    const events = await ok('GET', `/calendar/events?${dayRange(18)}`, undefined, 'tamu');
    assert.equal(events.bookings.length, 0);
  });

  test('layer kalender: tugas & momen kontak VIP', async () => {
    const id = await h.newContact();
    const date = when(20, '12:00').slice(0, 10);
    await db.update(contacts).set({ isVip: true, dobMonth: Number(date.slice(5, 7)), dobDay: Number(date.slice(8, 10)) }).where(eq(contacts.id, id));
    await ok('POST', '/tasks', { title: 'Tenggat uji', dueAt: when(20, '15:00') });
    const e = await ok('GET', `/calendar/events?${dayRange(20)}`);
    assert.ok(e.tasks.some((t: any) => t.title === 'Tenggat uji'));
    assert.ok(e.occasions.some((o: any) => o.contactId === id && o.kind === 'birthday'));
    assert.equal((await ok('GET', `/calendar/events?${dayRange(20)}&layers=bookings`)).tasks.length, 0);
  });

  test('gabung kontak memindahkan booking; anonimkan menghapus data pribadinya', async () => {
    const keep = await h.newContact();
    const dupe = await h.newContact({ address: { street: 'Jl. Hapus 1', regionCode: '32.73.02' } });
    const b = await booked({ eventTypeId: onsite, contactId: dupe, start: when(21, '09:00'), notes: 'rahasia', sendMessage: false });
    await ok('POST', `/contacts/${keep}/merge`, { sourceId: dupe });
    assert.equal((await row(b.id)).contactId, keep);
    await ok('POST', `/contacts/${keep}/anonymize`, { reason: 'uji anonim', password: h.password });
    const r = await row(b.id);
    assert.deepEqual([r.locationText, r.notes, r.status], [null, null, 'cancelled']);
  });

  test('hapus jenis acara ber-riwayat hanya mengarsipkan', async () => {
    const r = await ok('DELETE', `/calendar/event-types/${onsite}`);
    assert.equal(r.archived, true);
  });
});
