/** Logika deterministik Smart Contact & Smart Task (ADR-0031) — tanpa database. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  ageOn,
  cleanSocialLink,
  companyDomain,
  companyNameKey,
  completeness,
  contactBadges,
  daysUntilAnnual,
  formatNik,
  formatNpwp,
  formatPhone,
  needsFollowUp,
  nextAtHour,
  nextOccurrence,
  normalizePhone,
  parseQuickContact,
  parseQuickTask,
  priorityScore,
  taskTabs,
  timezoneOfRegion,
} from '@omni/shared';

// Selasa, 8 Des 2026 09:00 WIB
const NOW = new Date('2026-12-08T02:00:00Z');
const day = 86400_000;

describe('nomor telepon', () => {
  test('0812, 812, 62812, +62 812 menjadi bentuk yang sama', () => {
    for (const raw of ['081234567890', '81234567890', '6281234567890', '+62 812-3456-7890', '0062 81234567890']) {
      assert.equal(normalizePhone(raw), '6281234567890', raw);
    }
    assert.equal(formatPhone('6281234567890'), '+6281234567890');
  });
  test('nomor luar negeri tidak diberi 62; yang tidak valid ditolak', () => {
    assert.equal(normalizePhone('+1 415 555 0100'), '14155550100');
    assert.equal(normalizePhone('123'), null);
    assert.equal(normalizePhone(''), null);
    assert.equal(normalizePhone(null), null);
  });
});

describe('format legal & media sosial', () => {
  test('NIK 16 digit dan NPWP bertanda baca', () => {
    assert.equal(formatNik('3273-0212 3456 7890 99'), '3273021234567890');
    assert.equal(formatNpwp('012345678901000'), '01.234.567.8-901.000');
    assert.equal(formatNpwp('0123456'), '01.234.56');
    assert.equal(formatNpwp('3273021234567890'), '3273021234567890');
  });
  test('tautan sosmed dibersihkan dari parameter pelacak', () => {
    assert.deepEqual(cleanSocialLink('https://www.instagram.com/toko.maju/?igsh=abc&utm_source=x'), { platform: 'instagram', url: 'https://www.instagram.com/toko.maju/', handle: 'toko.maju' });
    assert.equal(cleanSocialLink('tiktok.com/@budi?_t=1')!.platform, 'tiktok');
    assert.equal(cleanSocialLink('linkedin.com/in/budi-s?trk=a')!.handle, 'budi-s');
    assert.equal(cleanSocialLink('https://contoh.co.id/p?id=7&fbclid=z')!.url, 'https://contoh.co.id/p?id=7');
    assert.equal(cleanSocialLink('bukan tautan'), null);
  });
});

describe('tanggal tahunan & usia', () => {
  test('hitung mundur tanpa tahun lahir', () => {
    assert.equal(daysUntilAnnual(8, 12, '2026-12-08'), 0);
    assert.equal(daysUntilAnnual(15, 12, '2026-12-08'), 7);
    assert.equal(daysUntilAnnual(1, 1, '2026-12-08'), 24);
    assert.equal(daysUntilAnnual(29, 2, '2027-02-27'), 1); // tahun bukan kabisat → 28 Feb
  });
  test('usia hanya bila tahun diisi', () => {
    assert.equal(ageOn({ day: 9, month: 12, year: 1990 }, '2026-12-08'), 35);
    assert.equal(ageOn({ day: 8, month: 12, year: 1990 }, '2026-12-08'), 36);
    assert.equal(ageOn({ day: 8, month: 12, year: null }, '2026-12-08'), null);
  });
});

describe('zona waktu, perusahaan, kelengkapan', () => {
  test('zona dari kode provinsi', () => {
    assert.equal(timezoneOfRegion('32.73.02.1004')!.label, 'WIB');
    assert.equal(timezoneOfRegion('62')!.label, 'WIB');
    assert.equal(timezoneOfRegion('64.72')!.label, 'WITA');
    assert.equal(timezoneOfRegion('51')!.iana, 'Asia/Makassar');
    assert.equal(timezoneOfRegion('91.03')!.label, 'WIT');
    assert.equal(timezoneOfRegion(null), null);
  });
  test('domain publik tidak membentuk grup; nama dinormalkan', () => {
    assert.equal(companyDomain('a@GMAIL.com'), null);
    assert.equal(companyDomain('a@yahoo.co.id'), null);
    assert.equal(companyDomain('a@majujaya.co.id'), 'majujaya.co.id');
    assert.equal(companyNameKey('PT. Maju Jaya, Tbk'), companyNameKey('maju  jaya'));
  });
  test('persentase kelengkapan', () => {
    const empty = completeness({ name: 'Budi', phone: '62812' });
    const more = completeness({ name: 'Budi', phone: '62812', email: 'b@x.id', company: 'X', salutation: 'Pak', regionCode: '32', dobDay: 1, dobMonth: 1 });
    assert.ok(empty.percent > 0 && empty.percent < more.percent);
    assert.ok(empty.missing.includes('Email'));
    assert.equal(more.missing.includes('Email'), false);
  });
});

describe('kesehatan relasi & lencana', () => {
  test('perlu follow-up hanya untuk prospek/aktif tanpa interaksi > 14 hari', () => {
    const old = new Date(NOW.getTime() - 15 * day);
    const recent = new Date(NOW.getTime() - 13 * day);
    assert.equal(needsFollowUp({ active: true, lastInteractionAt: old, createdAt: old, now: NOW, days: 14 }), true);
    assert.equal(needsFollowUp({ active: true, lastInteractionAt: recent, createdAt: old, now: NOW, days: 14 }), false);
    assert.equal(needsFollowUp({ active: false, lastInteractionAt: old, createdAt: old, now: NOW, days: 14 }), false);
    assert.equal(needsFollowUp({ active: true, lastInteractionAt: null, createdAt: old, now: NOW, days: 14 }), true);
  });
  test('VIP manual atau ambang belanja; Loyal dari jumlah pesanan', () => {
    const s = { vipMinSpend: 1_000_000, loyalMinOrders: 3 };
    assert.deepEqual(contactBadges({ isVip: false, paidOrders: 1, totalSpent: 100 }, s), []);
    assert.deepEqual(contactBadges({ isVip: true, paidOrders: 0, totalSpent: 0 }, s), ['vip']);
    assert.deepEqual(contactBadges({ isVip: false, paidOrders: 3, totalSpent: 2_000_000 }, s), ['vip', 'loyal']);
    assert.deepEqual(contactBadges({ isVip: false, paidOrders: 0, totalSpent: 9e9 }, { vipMinSpend: null, loyalMinOrders: 3 }), []);
  });
});

describe('input cepat kontak', () => {
  test('nama - perusahaan nomor #tag', () => {
    assert.deepEqual(parseQuickContact('Budi Santoso - PT Maju Jaya 08123456789 #distributor'), { name: 'Budi Santoso', company: 'PT Maju Jaya', phone: '628123456789', email: null, tags: ['distributor'] });
    assert.deepEqual(parseQuickContact('Sari sari@toko.id +62 811 2222 333'), { name: 'Sari', company: null, phone: '628112222333', email: 'sari@toko.id', tags: [] });
  });
});

describe('input cepat tugas', () => {
  const p = (s: string) => parseQuickTask(s, { now: NOW, utcOffsetMinutes: 420 });
  test('contoh spesifikasi', () => {
    const t = p('Kirim revisi penawaran @Andi #sales !tinggi besok 10:00');
    assert.equal(t.title, 'Kirim revisi penawaran');
    assert.equal(t.mention, 'Andi');
    assert.deepEqual(t.tags, ['sales']);
    assert.equal(t.priority, 'high');
    assert.equal(t.dueAt, '2026-12-09T03:00:00.000Z');
  });
  test('hari ini, lusa, nama hari, tanggal, jam saja, jenis aksi', () => {
    assert.equal(p('Cek stok hari ini 16.30').dueAt, '2026-12-08T09:30:00.000Z');
    assert.equal(p('Cek stok lusa').dueAt, '2026-12-10T02:00:00.000Z');
    assert.equal(p('Rapat jumat 14:00').dueAt, '2026-12-11T07:00:00.000Z');
    assert.equal(p('Tagih 15/12').dueAt, '2026-12-15T02:00:00.000Z');
    assert.equal(p('Telepon Bu Dewi jam 08:00').dueAt, '2026-12-09T01:00:00.000Z'); // sudah lewat → besok
    assert.equal(p('Telepon Bu Dewi').type, 'call');
    assert.equal(p('Follow up Pak Eko').type, 'followup');
    assert.equal(p('Rapikan arsip').dueAt, null);
    assert.equal(p('Rapikan arsip').priority, 'normal');
  });
  test('angka biasa di judul tidak dianggap tanggal atau jam', () => {
    const t = p('Kirim 2.5 kg sampel versi 3.1');
    assert.equal(t.title, 'Kirim 2.5 kg sampel versi 3.1');
    assert.equal(t.dueAt, null);
  });
});

describe('prioritas, tab, pengulangan', () => {
  const base = { priority: 'normal' as const, dueAt: new Date(NOW.getTime() + 3600_000), now: NOW };
  test('kontak VIP / pengambil keputusan naik peringkat', () => {
    assert.ok(priorityScore({ ...base, vip: true }) > priorityScore(base));
    assert.ok(priorityScore({ ...base, decisionMaker: true }) > priorityScore(base));
    assert.ok(priorityScore({ ...base, dueAt: new Date(NOW.getTime() - 2 * day) }) > priorityScore(base));
    assert.ok(priorityScore({ ...base, priority: 'high' }) > priorityScore(base));
    assert.ok(priorityScore({ ...base, dueAt: null }) < priorityScore(base));
  });
  test('tab: fokus, menunggu, perhatian, backlog', () => {
    const t = { status: 'open', dueAt: null as Date | null, waitingUntil: null as Date | null, waiting: false, blocked: false, snoozeCount: 0, priority: 'normal' };
    const tabs = (x: Partial<typeof t>) => taskTabs({ ...t, ...x }, { now: NOW, utcOffsetMinutes: 420 });
    assert.deepEqual(tabs({}), ['backlog']);
    assert.deepEqual(tabs({ dueAt: new Date(NOW.getTime() + 3600_000) }), ['focus']);
    assert.deepEqual(tabs({ dueAt: new Date(NOW.getTime() - 2 * day) }), ['focus', 'attention']);
    assert.deepEqual(tabs({ dueAt: new Date(NOW.getTime() + 5 * day) }), []);
    assert.deepEqual(tabs({ waiting: true, waitingUntil: new Date(NOW.getTime() + day), dueAt: new Date(NOW.getTime() - day) }), ['waiting']);
    assert.deepEqual(tabs({ waiting: true, waitingUntil: new Date(NOW.getTime() - 3600_000) }), ['focus', 'waiting', 'attention']);
    assert.deepEqual(tabs({ blocked: true, dueAt: new Date(NOW.getTime() - day) }), []);
    assert.deepEqual(tabs({ snoozeCount: 4, dueAt: new Date(NOW.getTime() + 5 * day) }), ['attention']);
    assert.deepEqual(tabs({ status: 'done' }), []);
  });
  test('pengulangan setelah selesai vs jadwal kalender', () => {
    const done = new Date('2026-12-08T05:00:00Z');
    const due = new Date('2026-12-01T03:00:00Z');
    assert.equal(nextOccurrence({ mode: 'after_completion', every: 3, unit: 'day' }, due, done).toISOString(), '2026-12-11T05:00:00.000Z');
    assert.equal(nextOccurrence({ mode: 'schedule', every: 1, unit: 'week' }, due, done).toISOString(), '2026-12-15T03:00:00.000Z');
    assert.equal(nextOccurrence({ mode: 'schedule', every: 1, unit: 'month' }, new Date('2027-01-31T03:00:00Z'), new Date('2027-01-31T04:00:00Z')).toISOString(), '2027-02-28T03:00:00.000Z');
  });
});

describe('rekomendasi jam pengingat', () => {
  test('jam lokal kontak berikutnya, dikembalikan sebagai waktu mutlak', () => {
    // NOW = 09:00 WIB = 10:00 WITA = 11:00 WIT
    assert.equal(nextAtHour(14, 'Asia/Makassar', NOW).toISOString(), '2026-12-08T06:00:00.000Z');
    assert.equal(nextAtHour(10, 'Asia/Jayapura', NOW).toISOString(), '2026-12-09T01:00:00.000Z');
    assert.equal(nextAtHour(9, 'Asia/Jakarta', NOW).toISOString(), '2026-12-09T02:00:00.000Z');
  });
  test('detik pada waktu sekarang tidak menggeser hasil', () => {
    assert.equal(nextAtHour(10, 'Asia/Makassar', new Date(NOW.getTime() + 45_700)).toISOString(), '2026-12-09T02:00:00.000Z');
  });
});
