/** Adapter Google, Outlook, dan CalDAV diuji dengan HTTP tiruan (tanpa jaringan, tanpa server). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { caldavProvider } from '../src/services/calendar-providers/caldav.ts';
import { googleProvider } from '../src/services/calendar-providers/google.ts';
import { eventsFromIcs } from '../src/services/calendar-providers/ics.ts';
import { microsoftProvider } from '../src/services/calendar-providers/microsoft.ts';
import { CalendarAuthError, type EventPayload, type Http } from '../src/services/calendar-providers/types.ts';

const TZ = 'Asia/Jakarta';
const ms = (s: string) => Date.parse(s);
const iso = (n: number) => new Date(n).toISOString();
const payload: EventPayload = { uid: 'abc@omni-crm', summary: 'Demo', description: 'Isi', location: null, start: ms('2027-03-01T02:00:00Z'), end: ms('2027-03-01T03:00:00Z'), requestMeeting: true };

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}
function fake(handler: (r: Seen) => { status?: number; body?: unknown }) {
  const seen: Seen[] = [];
  const http: Http = async (url, init = {}) => {
    const r = { method: init.method ?? 'GET', url, headers: init.headers ?? {}, body: init.body ?? '' };
    seen.push(r);
    const out = handler(r);
    return { status: out.status ?? 200, text: typeof out.body === 'string' ? out.body : JSON.stringify(out.body ?? {}) };
  };
  return { http, seen };
}
const token = async () => 'token-uji';
const wrap = (events: string) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events}\r\nEND:VCALENDAR`;
const vevent = (...lines: string[]) => ['BEGIN:VEVENT', 'UID:1', ...lines, 'END:VEVENT'].join('\r\n');
const read = (ics: string, from = '2027-01-01T00:00:00Z', to = '2027-12-31T00:00:00Z') => eventsFromIcs(ics, 'r', ms(from), ms(to), TZ);

describe('ICS', () => {
  test('zona, UTC, mengambang, dan seharian', () => {
    assert.equal(iso(read(wrap(vevent('DTSTART;TZID=Asia/Jayapura:20270301T090000', 'DTEND;TZID=Asia/Jayapura:20270301T100000')))[0]!.start), '2027-03-01T00:00:00.000Z');
    assert.equal(iso(read(wrap(vevent('DTSTART:20270301T090000Z', 'DURATION:PT90M')))[0]!.end), '2027-03-01T10:30:00.000Z');
    assert.equal(iso(read(wrap(vevent('DTSTART:20270301T090000', 'DTEND:20270301T100000')))[0]!.start), '2027-03-01T02:00:00.000Z');
    const day = read(wrap(vevent('DTSTART;VALUE=DATE:20270301', 'TRANSP:TRANSPARENT', 'SUMMARY:Ulang tahun')))[0]!;
    assert.deepEqual([day.allDay, day.status, iso(day.start), iso(day.end)], [true, 'free', '2027-02-28T17:00:00.000Z', '2027-03-01T17:00:00.000Z']);
  });
  test('status sibuk, OOO, dibatalkan', () => {
    const base = ['DTSTART:20270301T090000Z', 'DTEND:20270301T100000Z'];
    assert.equal(read(wrap(vevent(...base, 'X-MICROSOFT-CDO-BUSYSTATUS:OOF')))[0]!.status, 'oof');
    assert.equal(read(wrap(vevent(...base, 'STATUS:CANCELLED'))).length, 0);
    assert.equal(read(wrap(vevent(...base, 'SUMMARY:A\\, B', 'BEGIN:VALARM', 'TRIGGER:-PT15M', 'END:VALARM')))[0]!.title, 'A, B');
  });
  test('mingguan dengan BYDAY, COUNT, EXDATE, dan satu kejadian digeser', () => {
    const rule = vevent('DTSTART;TZID=Asia/Jakarta:20270301T090000', 'DTEND;TZID=Asia/Jakarta:20270301T100000', 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=5', 'EXDATE;TZID=Asia/Jakarta:20270303T090000');
    const moved = vevent('RECURRENCE-ID;TZID=Asia/Jakarta:20270308T090000', 'DTSTART;TZID=Asia/Jakarta:20270308T130000', 'DTEND;TZID=Asia/Jakarta:20270308T140000');
    const got = read(wrap(`${rule}\r\n${moved}`)).sort((a, b) => a.start - b.start);
    assert.deepEqual(got.map((e) => iso(e.start).slice(0, 16)), ['2027-03-01T02:00', '2027-03-08T06:00', '2027-03-10T02:00', '2027-03-15T02:00']);
    assert.equal(new Set(got.map((e) => e.id)).size, 4);
  });
  test('bulanan "Jumat terakhir" dan harian sejak lama', () => {
    const monthly = read(wrap(vevent('DTSTART:20270129T030000Z', 'DTEND:20270129T040000Z', 'RRULE:FREQ=MONTHLY;BYDAY=-1FR;UNTIL=20270401T000000Z')));
    assert.deepEqual(monthly.map((e) => iso(e.start).slice(0, 10)), ['2027-01-29', '2027-02-26', '2027-03-26']);
    const daily = read(wrap(vevent('DTSTART:20200101T030000Z', 'DTEND:20200101T040000Z', 'RRULE:FREQ=DAILY')), '2027-03-01T00:00:00Z', '2027-03-04T00:00:00Z');
    assert.equal(daily.length, 3);
  });
});

describe('Google', () => {
  test('status transparan/ulang tahun/ditolak = bebas; halaman diikuti', async () => {
    const item = (id: string, extra: object) => ({ id, start: { dateTime: '2027-03-01T09:00:00+07:00' }, end: { dateTime: '2027-03-01T10:00:00+07:00' }, ...extra });
    const { http, seen } = fake((r) =>
      r.url.includes('pageToken=2')
        ? { body: { items: [item('e', { eventType: 'outOfOffice' })] } }
        : { body: { nextPageToken: '2', items: [item('a', {}), item('b', { transparency: 'transparent' }), item('c', { eventType: 'birthday' }), item('d', { attendees: [{ self: true, responseStatus: 'declined' }] }), item('x', { status: 'cancelled' }), { id: 'f', start: { date: '2027-03-02' }, end: { date: '2027-03-03' } }] } },
    );
    const got = await googleProvider(token, http, TZ).listEvents('kal@x', ms('2027-03-01T00:00:00Z'), ms('2027-03-05T00:00:00Z'));
    assert.deepEqual(got.map((e) => [e.id, e.status]), [['a', 'busy'], ['b', 'free'], ['c', 'free'], ['d', 'free'], ['f', 'busy'], ['e', 'oof']]);
    assert.equal(iso(got.find((e) => e.id === 'f')!.start), '2027-03-01T17:00:00.000Z');
    assert.match(seen[0]!.url, /calendars\/kal%40x\/events\?singleEvents=true/);
    assert.equal(seen[0]!.headers.authorization, 'Bearer token-uji');
  });
  test('buat dengan Meet; hapus/ubah acara yang sudah hilang tidak error; 401 = hubungkan ulang', async () => {
    const { http, seen } = fake((r) => (r.method === 'POST' ? { body: { id: 'g1', hangoutLink: 'https://meet.google.com/abc' } } : { status: 410 }));
    const p = googleProvider(token, http, TZ);
    assert.deepEqual(await p.createEvent('primary', payload), { id: 'g1', meetingUrl: 'https://meet.google.com/abc' });
    assert.match(seen[0]!.url, /conferenceDataVersion=1/);
    assert.match(seen[0]!.body, /hangoutsMeet/);
    assert.equal(await p.updateEvent('primary', 'g1', payload), null);
    await p.deleteEvent('primary', 'g1');
    assert.equal(await p.getEvent('primary', 'g1'), null);
    await assert.rejects(googleProvider(token, fake(() => ({ status: 401 })).http, TZ).listCalendars(), CalendarAuthError);
  });
});

describe('Outlook', () => {
  test('showAs dipetakan; akun tanpa Teams tetap tertulis', async () => {
    const e = (id: string, showAs: string) => ({ id, showAs, start: { dateTime: '2027-03-01T02:00:00.0000000' }, end: { dateTime: '2027-03-01T03:00:00.0000000' } });
    const { http, seen } = fake((r) => {
      if (r.method === 'GET') return { body: { value: [e('a', 'busy'), e('b', 'free'), e('c', 'oof'), e('d', 'workingElsewhere'), { ...e('x', 'busy'), isCancelled: true }] } };
      return r.body.includes('isOnlineMeeting') ? { status: 400 } : { body: { id: 'm1' } };
    });
    const p = microsoftProvider(token, http, TZ);
    const got = await p.listEvents('kal', ms('2027-03-01T00:00:00Z'), ms('2027-03-02T00:00:00Z'));
    assert.deepEqual(got.map((x) => x.status), ['busy', 'free', 'oof', 'free']);
    assert.equal(iso(got[0]!.start), '2027-03-01T02:00:00.000Z');
    assert.deepEqual(await p.createEvent('kal', payload), { id: 'm1', meetingUrl: null });
    assert.equal(seen.filter((s) => s.method === 'POST').length, 2);
  });
  test('tautan halaman ke host lain ditolak (token tidak dikirim)', async () => {
    const { http, seen } = fake(() => ({ body: { value: [], '@odata.nextLink': 'https://jahat.example/next' } }));
    await assert.rejects(microsoftProvider(token, http, TZ).listEvents('kal', 0, 1), /tidak dikenal/);
    assert.equal(seen.length, 1);
  });
});

describe('CalDAV', () => {
  const multi = (...r: string[]) => `<?xml version="1.0"?><multistatus xmlns="DAV:">${r.join('')}</multistatus>`;
  const server = (r: Seen) => {
    if (r.method === 'PROPFIND' && r.body.includes('current-user-principal')) return { status: 207, body: multi('<response><href>/</href><propstat><prop><current-user-principal><href>/123/principal/</href></current-user-principal></prop></propstat></response>') };
    if (r.method === 'PROPFIND' && r.body.includes('calendar-home-set')) return { status: 207, body: multi('<response><propstat><prop><C:calendar-home-set xmlns:C="urn:ietf:params:xml:ns:caldav"><href>https://p42-caldav.example.com/123/calendars/</href></C:calendar-home-set></prop></propstat></response>') };
    if (r.method === 'PROPFIND')
      return {
        status: 207,
        body: multi(
          '<response><href>/123/calendars/</href><propstat><prop><resourcetype><collection/></resourcetype></prop></propstat></response>',
          '<response><href>/123/calendars/work/</href><propstat><prop><displayname>Kerja &amp; Proyek</displayname><resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype></prop></propstat></response>',
          '<response><href>/123/calendars/todo/</href><propstat><prop><resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype><supported-calendar-component-set><comp name="VTODO"/></supported-calendar-component-set></prop></propstat></response>',
        ),
      };
    if (r.method === 'REPORT') {
      if (r.body.includes('<C:expand')) return { status: 400 };
      return { status: 207, body: multi(`<response><href>/123/calendars/work/a.ics</href><propstat><prop><calendar-data>${wrap(vevent('DTSTART:20270301T090000Z', 'DTEND:20270301T100000Z', 'SUMMARY:A &amp; B'))}</calendar-data></prop></propstat></response>`) };
    }
    if (r.method === 'PUT') return { status: r.headers['if-match'] ? 412 : 201 };
    return { status: 404 };
  };
  const creds = { serverUrl: 'https://caldav.example.com/', username: 'u@example.test', password: 'app-pass' };

  test('penemuan kalender, REPORT dengan cadangan tanpa expand, tulis', async () => {
    const { http, seen } = fake(server);
    const p = caldavProvider(creds, http, TZ);
    const list = await p.listCalendars();
    assert.deepEqual(list.map((c) => [c.id, c.name]), [['https://p42-caldav.example.com/123/calendars/work/', 'Kerja & Proyek']]);
    const events = await p.listEvents(list[0]!.id, ms('2027-03-01T00:00:00Z'), ms('2027-03-02T00:00:00Z'));
    assert.deepEqual(events.map((e) => [e.id, e.title]), [['https://p42-caldav.example.com/123/calendars/work/a.ics', 'A & B']]);
    const w = await p.createEvent(list[0]!.id, payload);
    assert.equal(w.id, 'https://p42-caldav.example.com/123/calendars/work/abc%40omni-crm.ics');
    assert.match(seen.at(-1)!.body, /DTSTART:20270301T020000Z/);
    assert.equal(await p.updateEvent(list[0]!.id, w.id, payload), null);
    await p.deleteEvent(list[0]!.id, w.id);
    assert.equal(await p.getEvent(list[0]!.id, w.id), null);
  });
  test('kredensial tidak dikirim ke situs lain', async () => {
    const { http, seen } = fake(() => ({ status: 207, body: multi('<response><propstat><prop><current-user-principal><href>https://jahat.test/p/</href></current-user-principal></prop></propstat></response>') }));
    await assert.rejects(caldavProvider(creds, http, TZ).listCalendars(), /situs lain/);
    assert.equal(seen.length, 1);
    await assert.rejects(caldavProvider(creds, http, TZ).getEvent('x', 'http://caldav.example.com/a.ics'), /situs lain/);
  });
});
