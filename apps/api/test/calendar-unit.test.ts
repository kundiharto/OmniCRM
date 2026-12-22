/** Aturan murni Smart Calendar & Booking (ADR-0032). Tidak butuh server. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  areaScore,
  buildIcs,
  computeSlots,
  effectiveHours,
  isFree,
  isTravelTitle,
  mapsLinks,
  parseMapsPoint,
  pickHost,
  recommendSlots,
  routeHosts,
  zoneLabel,
  zonedToUtc,
  type HostInput,
  type SlotRules,
  type WorkHours,
} from '@omni/shared';

const TZ = 'Asia/Jakarta';
const at = (time: string, date = '2027-03-01') => zonedToUtc(date, time, TZ); // Senin
const hours: WorkHours = { timezone: TZ, days: { '1': ['09:00', '12:00'] } };
const rules: SlotRules = { durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, slotStepMin: 60, minNoticeMin: 0, horizonDays: 30 };
const slots = (hosts: HostInput[], extra: Partial<Parameters<typeof computeSlots>[0]> = {}) =>
  computeSlots({ rules, now: at('00:00'), from: at('00:00'), to: at('00:00', '2027-03-02'), hosts, ...extra });
const starts = (s: { start: number }[]) => s.map((x) => new Date(x.start + 7 * 3600_000).toISOString().slice(11, 16));
const host = (userId: string, extra: Partial<HostInput> = {}): HostInput => ({ userId, hours, busy: [], ...extra });

describe('waktu & zona', () => {
  test('jam dinding WIB/WITA/WIT ke UTC', () => {
    assert.equal(new Date(zonedToUtc('2027-03-01', '09:00', 'Asia/Jakarta')).toISOString(), '2027-03-01T02:00:00.000Z');
    assert.equal(new Date(zonedToUtc('2027-03-01', '09:00', 'Asia/Jayapura')).toISOString(), '2027-03-01T00:00:00.000Z');
    assert.equal(zoneLabel('Asia/Makassar'), 'WITA');
    assert.equal(zoneLabel('UTC'), 'GMT+0');
  });
  test('zona dengan DST tetap benar', () => {
    assert.equal(new Date(zonedToUtc('2027-07-01', '09:00', 'Europe/London')).toISOString(), '2027-07-01T08:00:00.000Z');
  });
  test('staf tanpa jam kerja memakai jam jenis acara, lalu Senin–Jumat', () => {
    assert.equal(effectiveHours(null, hours), hours);
    assert.deepEqual(Object.keys(effectiveHours({ timezone: TZ, days: {} }, null).days), ['1', '2', '3', '4', '5']);
  });
});

describe('ketersediaan', () => {
  test('slot mengikuti jam kerja host', () => {
    assert.deepEqual(starts(slots([host('a')])), ['09:00', '10:00', '11:00']);
  });
  test('jadwal sibuk menutup slot; jeda acara baru ikut dihitung', () => {
    const busy = [{ start: at('10:00'), end: at('11:00') }];
    assert.deepEqual(starts(slots([host('a', { busy })])), ['09:00', '11:00']);
    assert.deepEqual(starts(slots([host('a', { busy })], { rules: { ...rules, bufferBeforeMin: 15 } })), ['09:00']);
  });
  test('jeda acara lama dan baru tidak dijumlahkan', () => {
    const busy = [{ start: at('09:00'), end: at('10:00'), blockStart: at('08:00'), blockEnd: at('11:00') }];
    const r = { bufferBeforeMin: 60, bufferAfterMin: 60 };
    assert.equal(isFree(at('11:00'), at('12:00'), r, busy), true);
    assert.equal(isFree(at('10:30'), at('11:30'), r, busy), false);
  });
  test('jeda minimum dan batas horizon', () => {
    assert.deepEqual(starts(slots([host('a')], { now: at('09:30'), rules: { ...rules, minNoticeMin: 60 } })), ['11:00']);
    assert.deepEqual(slots([host('a')], { now: at('00:00', '2027-01-01'), rules: { ...rules, horizonDays: 7 } }), []);
  });
  test('gabungan beberapa host', () => {
    const s = slots([host('a', { busy: [{ start: at('09:00'), end: at('10:00') }] }), host('b')]);
    assert.deepEqual(s.map((x) => x.hosts.map((h) => h.userId)), [['b'], ['a', 'b'], ['a', 'b']]);
  });
  test('demo butuh staf DAN unit tersedia', () => {
    const unit = { id: 'u1', busy: [{ start: at('09:00'), end: at('11:00') }] };
    assert.deepEqual(starts(slots([host('a')], { resources: [unit] })), ['11:00']);
    assert.deepEqual(slots([host('a')], { resources: [] }), []);
    assert.deepEqual(slots([host('a')], { resources: [unit, { id: 'u2', busy: [] }] })[0]!.resourceIds, ['u2']);
  });
});

describe('area & routing', () => {
  test('skor area kecamatan > kota > lain', () => {
    assert.equal(areaScore('32.73.02.1001', '32.73.02.1005'), 2);
    assert.equal(areaScore('32.73.02', '32.73.09'), 1);
    assert.equal(areaScore('32.73.02', '31.71.01'), -1);
    assert.equal(areaScore(null, '31.71.01'), 0);
  });
  test('slot berdekatan dengan kunjungan satu area disarankan lebih dulu', () => {
    const visit = { start: at('11:00'), end: at('12:00'), regionCode: '32.73.02' };
    const s = slots([host('a', { busy: [visit], visits: [visit] })], { regionCode: '32.73.02.1001' });
    assert.deepEqual(starts(recommendSlots(s)), ['10:00', '09:00']);
    assert.equal(recommendSlots(slots([host('a', { visits: [visit] })], { regionCode: '31.71.01' })).length, 0);
  });
  test('sticky PIC hanya bila pemilik melayani acara', () => {
    assert.deepEqual(routeHosts(['a', 'b'], 'b'), { hostIds: ['b'], sticky: true });
    assert.deepEqual(routeHosts(['a', 'b'], 'x'), { hostIds: ['a', 'b'], sticky: false });
  });
  test('round-robin memilih yang paling lama tidak kebagian; area menang', () => {
    const h = (userId: string, score = 0) => ({ userId, areaScore: score, proximityMin: null });
    assert.equal(pickHost([h('a'), h('b')], { a: 200, b: 100 }), 'b');
    assert.equal(pickHost([h('a'), h('b')], { b: 100 }), 'a');
    assert.equal(pickHost([h('a', 2), h('b')], { a: 999 }), 'a');
  });
});

describe('lokasi, perjalanan, ICS', () => {
  test('titik dari tautan Maps', () => {
    const p = { latitude: -6.9, longitude: 107.6 };
    for (const s of ['-6.9, 107.6', 'https://www.google.com/maps/place/X/@-6.9,107.6,17z', 'https://maps.apple.com/?ll=-6.9,107.6', 'https://www.google.com/maps/search/?api=1&query=-6.9%2C107.6', 'https://www.google.com/maps/place/X/data=!3d-6.9!4d107.6']) {
      assert.deepEqual(parseMapsPoint(s), p, s);
    }
    for (const s of ['https://maps.app.goo.gl/abc', '200, 10', 'Jalan Mawar 5', '100%']) assert.equal(parseMapsPoint(s), null, s);
    assert.match(mapsLinks({ address: 'Jl. Dago 1, Bandung' })!.google, /query=Jl\.%20Dago/);
    assert.equal(mapsLinks({}), null);
  });
  test('judul perjalanan', () => {
    for (const s of ['Flight to Bali', 'GA 402 CGK-DPS', 'Kereta api ke Bandung', '✈️ SUB']) assert.equal(isTravelTitle(s), true, s);
    for (const s of ['Rapat tim', 'Makan siang', 'ID 1234', '']) assert.equal(isTravelTitle(s), false, s);
  });
  test('ICS di-escape dan dilipat', () => {
    const ics = buildIcs([{ uid: 'x@omni', start: at('09:00'), end: at('10:00'), summary: 'Demo; unit, A', description: `${'panjang '.repeat(30)}\nBEGIN:VEVENT` }]);
    assert.match(ics, /DTSTART:20270301T020000Z/);
    assert.match(ics, /SUMMARY:Demo\\; unit\\, A/);
    assert.equal(ics.split('\r\n').filter((l) => l === 'BEGIN:VEVENT').length, 1);
    assert.ok(ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75));
  });
});
