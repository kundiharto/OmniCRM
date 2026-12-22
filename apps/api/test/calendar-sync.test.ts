/**
 * Sinkronisasi dua arah (ADR-0032) memakai penyedia Simulator: acara disimpan di Redis, sehingga tes bisa
 * meniru staf menambah/menggeser/menghapus jadwal dari aplikasi kalender di HP.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, desc, eq } from 'drizzle-orm';
import { bookingExternalEvents, bookings, calendarConnections, externalBusyBlocks, externalCalendars, messages, notifications, tasks } from '@omni/db';
import { harness } from './calendar-helpers.ts';

const h = harness('sync');
const { db, redis, state, ok, call, when, dayRange } = h;
let type = '';
let connection = '';
const SECRET = 'Dokter kandungan — sangat pribadi';

const put = (calendar: string, event: { id?: string; start: string; end: string; status?: string; title?: string; allDay?: boolean }) => {
  const id = event.id ?? `ext-${randomUUID()}`;
  return redis.hset(`calsim:${connection}`, `${calendar}|${id}`, JSON.stringify({ id, start: Date.parse(event.start), end: Date.parse(event.end), allDay: !!event.allDay, status: event.status ?? 'busy', title: event.title ?? 'Acara' })).then(() => id);
};
const sync = () => ok('POST', `/calendar/connections/${connection}/sync`, undefined, 'sari');
const slots = async (day: number) => (await ok('GET', `/calendar/availability?eventTypeId=${type}&${dayRange(day)}`)).slots.map((s: any) => s.start as string);
const row = async (id: string) => (await db.select().from(bookings).where(eq(bookings.id, id)))[0]!;
const written = async (id: string) => {
  const [link] = await db.select().from(bookingExternalEvents).where(eq(bookingExternalEvents.bookingId, id));
  if (!link) return null;
  const raw = await redis.hget(`calsim:${connection}`, `kerja|${link.externalId}`);
  return { link, event: raw ? JSON.parse(raw) : null };
};
const calendars = async () => (await ok('GET', '/calendar/connections', undefined, 'sari')).connections[0].calendars as { id: string; name: string; checkBusy: boolean; isWriteTarget: boolean }[];

before(async () => {
  await h.setup();
  await h.addUser('sari', 'agent');
  type = (await ok('POST', '/calendar/event-types', { name: 'Demo', kind: 'online', hostIds: [state.users.sari], bufferAfterMin: 0 })).id;
  const r = await ok('POST', '/calendar/connections/simulator', {}, 'sari');
  connection = r.connections[0].id;
});
after(() => h.teardown());

describe('koneksi & privasi', () => {
  test('kalender kerja utama dipilih otomatis; kredensial tidak ikut terkirim', async () => {
    const list = await calendars();
    assert.deepEqual(list.map((c) => [c.name, c.isWriteTarget, c.checkBusy]), [['Kerja', true, true], ['Pribadi', false, true]]);
    const raw = JSON.stringify(await ok('GET', '/calendar/connections', undefined, 'sari'));
    assert.ok(!raw.includes('credentials'));
    const [c] = await db.select().from(calendarConnections).where(eq(calendarConnections.id, connection));
    assert.ok(!c!.credentialsEnc.includes('Pribadi'));
  });

  test('acara pribadi menutup slot tanpa menyimpan judulnya', async () => {
    await put('pribadi', { start: when(3, '09:00'), end: when(3, '10:00'), title: SECRET });
    await sync();
    const open = await slots(3);
    assert.ok(!open.includes(when(3, '09:00')) && !open.includes(when(3, '09:30')) && open.includes(when(3, '10:00')));
    const blocks = await db.select().from(externalBusyBlocks).where(eq(externalBusyBlocks.userId, state.users.sari!));
    assert.equal(blocks.length, 1);
    assert.ok(!JSON.stringify(blocks).includes('kandungan'));
    const team = JSON.stringify(await ok('GET', `/calendar/team?${dayRange(3)}`));
    assert.ok(team.includes('Sibuk') && !team.includes('kandungan'));
  });

  test('all-day "free" tidak memblokir; "busy"/OOO memblokir', async () => {
    await put('pribadi', { start: when(4, '00:00'), end: when(5, '00:00'), allDay: true, status: 'free', title: 'Hari libur nasional' });
    await put('pribadi', { start: when(5, '00:00'), end: when(6, '00:00'), allDay: true, status: 'oof', title: 'Cuti' });
    await sync();
    assert.ok((await slots(4)).length > 0);
    assert.equal((await slots(5)).length, 0);
  });

  test('kalender yang tidak dicek tidak menyimpan apa pun', async () => {
    const personal = (await calendars()).find((c) => c.name === 'Pribadi')!;
    await ok('PATCH', `/calendar/external/${personal.id}`, { checkBusy: false }, 'sari');
    assert.equal((await db.select().from(externalBusyBlocks).where(eq(externalBusyBlocks.calendarId, personal.id))).length, 0);
    assert.ok((await slots(3)).includes(when(3, '09:00')));
    await ok('PATCH', `/calendar/external/${personal.id}`, { checkBusy: true }, 'sari');
    assert.ok(!(await slots(3)).includes(when(3, '09:00')));
  });

  test('koneksi milik staf lain tidak bisa disentuh', async () => {
    assert.equal((await call('POST', `/calendar/connections/${connection}/sync`)).status, 404);
    assert.equal((await call('DELETE', `/calendar/connections/${connection}`)).status, 404);
    const personal = (await calendars())[1]!;
    assert.equal((await call('PATCH', `/calendar/external/${personal.id}`, { checkBusy: false })).status, 404);
  });
});

describe('dua arah', () => {
  let booking = '';
  let conversation = '';
  let contact = '';

  test('booking ditulis ke kalender kerja saja, lengkap dengan ringkasan; tidak jadi blok sibuk ganda', async () => {
    contact = await h.newContact({ salutation: 'Bu' });
    conversation = await h.conversationFor(contact);
    const b = await ok('POST', '/calendar/bookings', { eventTypeId: type, contactId: contact, conversationId: conversation, start: when(7, '09:00'), notes: 'Ingin paket tahunan' });
    booking = b.id;
    const w = await written(booking);
    assert.equal(w!.event.start, Date.parse(when(7, '09:00')));
    assert.match(w!.event.title, /Demo — Bu Budi/);
    assert.match(w!.event.description, /Ingin paket tahunan/);
    assert.match(w!.event.description, /Tautan rapat: https:\/\/meet\.example\.test\//);
    assert.match(b.meetingUrl, /meet\.example\.test/);
    const keys = await redis.hkeys(`calsim:${connection}`);
    assert.equal(keys.filter((k) => k.startsWith('pribadi|') && k.includes(w!.link.externalId)).length, 0);
    await sync();
    assert.equal((await db.select().from(externalBusyBlocks).where(eq(externalBusyBlocks.externalId, w!.link.externalId))).length, 0);
    assert.equal((await row(booking)).pendingChange, null);
  });

  test('digeser dari HP → CRM & tugas ikut, pelanggan menunggu konfirmasi staf', async () => {
    const w = (await written(booking))!;
    const before = (await db.select().from(messages).where(eq(messages.conversationId, conversation))).length;
    await put('kerja', { id: w.link.externalId, start: when(9, '14:00'), end: when(9, '14:30'), title: w.event.title });
    await sync();
    const b = await row(booking);
    assert.equal(b.startsAt.toISOString(), when(9, '14:00'));
    assert.equal(b.pendingChange?.type, 'moved');
    assert.equal(b.pendingChange?.previousStartsAt, when(7, '09:00'));
    const [prep] = await db.select().from(tasks).where(eq(tasks.id, b.prepTaskId!));
    assert.equal(prep!.dueAt!.toISOString(), when(8, '09:00'));
    assert.equal((await db.select().from(messages).where(eq(messages.conversationId, conversation))).length, before);
    const [n] = await db.select().from(notifications).where(and(eq(notifications.userId, state.users.sari!), eq(notifications.type, 'booking.confirm_change')));
    assert.ok(n);

    const r = await ok('POST', `/calendar/bookings/${booking}/resolve-change`, { action: 'notify' }, 'sari');
    assert.equal(r.pendingChange, null);
    const [m] = await db.select().from(messages).where(eq(messages.conversationId, conversation)).orderBy(desc(messages.createdAt)).limit(1);
    assert.match(m!.body!, /berubah/);
    assert.match(m!.body!, /14\.00 WIB/);
  });

  test('"kembalikan" menulis ulang jadwal lama ke kalender', async () => {
    const w = (await written(booking))!;
    await put('kerja', { id: w.link.externalId, start: when(10, '10:00'), end: when(10, '10:30') });
    await sync();
    await ok('POST', `/calendar/bookings/${booking}/resolve-change`, { action: 'revert' }, 'sari');
    assert.equal((await row(booking)).startsAt.toISOString(), when(9, '14:00'));
    assert.equal((await written(booking))!.event.start, Date.parse(when(9, '14:00')));
  });

  test('dihapus dari HP → booking tidak dibatalkan diam-diam; bisa dipulihkan atau dibatalkan', async () => {
    let w = (await written(booking))!;
    await redis.hdel(`calsim:${connection}`, `kerja|${w.link.externalId}`);
    await sync();
    let b = await row(booking);
    assert.deepEqual([b.status, b.pendingChange?.type], ['confirmed', 'deleted']);
    assert.equal((await call('POST', `/calendar/bookings/${booking}/resolve-change`, { action: 'notify' }, 'sari')).status, 400);
    await ok('POST', `/calendar/bookings/${booking}/resolve-change`, { action: 'restore' }, 'sari');
    w = (await written(booking))!;
    assert.ok(w.event);
    await redis.hdel(`calsim:${connection}`, `kerja|${w.link.externalId}`);
    await sync();
    await ok('POST', `/calendar/bookings/${booking}/resolve-change`, { action: 'cancel' }, 'sari');
    b = await row(booking);
    assert.equal(b.status, 'cancelled');
    assert.equal(await written(booking), null);
  });

  test('batal dari CRM menghapus acara di kalender', async () => {
    const b = await ok('POST', '/calendar/bookings', { eventTypeId: type, contactId: contact, start: when(11, '09:00'), sendMessage: false });
    const w = (await written(b.id))!;
    await ok('POST', `/calendar/bookings/${b.id}/cancel`, { sendMessage: false });
    assert.equal(await redis.hget(`calsim:${connection}`, `kerja|${w.link.externalId}`), null);
  });

  test('ganti kalender kerja memindahkan booking mendatang', async () => {
    const b = await ok('POST', '/calendar/bookings', { eventTypeId: type, contactId: contact, start: when(12, '09:00'), sendMessage: false });
    const personal = (await calendars()).find((c) => c.name === 'Pribadi')!;
    await ok('PATCH', `/calendar/external/${personal.id}`, { isWriteTarget: true }, 'sari');
    await ok('PATCH', `/calendar/bookings/${b.id}`, {});
    const links = await db.select({ name: externalCalendars.name, id: bookingExternalEvents.externalId }).from(bookingExternalEvents).innerJoin(externalCalendars, eq(externalCalendars.id, bookingExternalEvents.calendarId)).where(eq(bookingExternalEvents.bookingId, b.id));
    assert.deepEqual(links.map((l) => l.name), ['Pribadi']);
    const keys = await redis.hkeys(`calsim:${connection}`);
    assert.equal(keys.filter((k) => k.startsWith('kerja|sim-')).length, 0);
  });
});

describe('perjalanan & ICS feed', () => {
  test('acara penerbangan menawarkan jeda sekali klik', async () => {
    await put('pribadi', { start: when(14, '10:00'), end: when(14, '12:00'), title: 'Flight GA 402 ke Denpasar' });
    await sync();
    const [s] = await ok('GET', '/calendar/travel-suggestions', undefined, 'sari');
    assert.ok(s && !JSON.stringify(s).includes('Denpasar'));
    await ok('POST', `/calendar/travel-suggestions/${s.id}`, { action: 'add', bufferMin: 120 }, 'sari');
    const made = await db.select().from(tasks).where(and(eq(tasks.assigneeId, state.users.sari!), eq(tasks.type, 'admin')));
    assert.equal(made.filter((t) => t.tags.includes('perjalanan')).length, 2);
    assert.equal((await ok('GET', '/calendar/travel-suggestions', undefined, 'sari')).length, 0);
  });

  test('feed privat: hanya lewat token, bisa diganti dan dicabut', async () => {
    const { url, webcal } = await ok('POST', '/calendar/feed', undefined, 'sari');
    assert.match(webcal, /^webcal:/);
    const path = new URL(url).pathname.replace(/^\/api/, '');
    const feed = await call('GET', path, undefined, 'anon');
    assert.equal(feed.status, 200);
    assert.match(String(feed.data), /BEGIN:VCALENDAR[\s\S]*SUMMARY:Demo/);
    assert.ok(!String(feed.data).includes('Denpasar') && !String(feed.data).includes('kandungan'));
    await ok('POST', '/calendar/feed', undefined, 'sari');
    assert.equal((await call('GET', path, undefined, 'anon')).status, 404);
    await ok('DELETE', '/calendar/feed', undefined, 'sari');
    assert.equal((await ok('GET', '/calendar/feed', undefined, 'sari')).enabled, false);
  });

  test('push dengan rahasia salah diabaikan; validasi Microsoft digemakan', async () => {
    assert.equal((await call('POST', '/calendar/push/google', {}, 'anon')).status, 200);
    const v = await call('POST', '/calendar/push/microsoft?validationToken=abc123', undefined, 'anon');
    assert.equal(v.data, 'abc123');
    assert.match(v.headers.get('content-type')!, /text\/plain/);
  });

  test('CalDAV ke alamat internal ditolak (egress); OAuth tanpa kredensial server dijelaskan', async () => {
    const r = await call('POST', '/calendar/connections/caldav', { username: 'uji@example.test', password: 'abcd-efgh', serverUrl: 'https://127.0.0.1:5433/' }, 'sari');
    assert.equal(r.status, 400);
    const o = await call('GET', '/calendar/oauth/google/start', undefined, 'sari');
    if (!process.env.GOOGLE_CLIENT_ID) assert.equal(o.status, 409);
  });

  test('putus koneksi menghapus blok sibuk', async () => {
    await ok('DELETE', `/calendar/connections/${connection}`, undefined, 'sari');
    assert.equal((await db.select().from(externalBusyBlocks).where(eq(externalBusyBlocks.userId, state.users.sari!))).length, 0);
  });
});
