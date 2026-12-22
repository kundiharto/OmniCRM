/**
 * Filter kata kasar (ADR-0042) — mesin murni: normalisasi, batas kata, tingkat, kata kustom, pengecualian,
 * dan kasus positif palsu. Tanpa DB/jaringan/AI.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { atLeast, decideOutbound, detect, DEFAULT_ENGINE_CONFIG, type EngineConfig } from '../src/services/profanity-engine.ts';
import { levelOfSeverity, PROFANITY_LEVELS } from '@omni/shared';

const cfg = (p: Partial<EngineConfig> = {}): EngineConfig => ({ ...DEFAULT_ENGINE_CONFIG, ...p });

describe('deteksi dasar', () => {
  test('kalimat bersih tidak terdeteksi', () => {
    for (const t of ['terima kasih, pesanan sudah kami kirim', 'Selamat pagi Bu, ada yang bisa dibantu?', 'Total Rp150.000 ongkir Rp12.000', '', ' ', 'a'])
      assert.equal(detect(t), null, t);
  });
  test('huruf besar/kecil, angka pengganti huruf, dan tanda baca', () => {
    for (const t of ['DASAR GOBLOK', 'dasar g0bl0k!', 'goblok!!!', 'Dasar Goblok.']) assert.ok(detect(t), t);
  });
  test('tingkat: sedang vs berat', () => {
    assert.equal(detect('dasar goblok')?.level, 'sedang');
    assert.equal(detect('kontol lu')?.level, 'berat');
    assert.ok(detect('kontol lu')!.categories.length > 0);
  });
  test('hanya batas kata: kata di dalam kata lain tidak ditandai', () => {
    for (const t of ['Pantai Kuta indah', 'kampungan', 'kontrol kualitas', 'Jl. Tai Chi no 3', 'bangsawan']) assert.equal(detect(t), null, t);
  });
  test('kata ambigu bawaan tidak ditandai (anjing/babi = hewan) kecuali daftar diperluas', () => {
    assert.equal(detect('anjing saya lucu'), null);
    assert.ok(detect('anjing lu', cfg({ expanded: true })));
  });
  test('pengulangan teks panjang tetap terbatas & cepat', () => {
    const t0 = Date.now();
    detect('goblok '.repeat(3000));
    assert.ok(Date.now() - t0 < 1500);
  });
});

describe('pencocokan teliti (opsional)', () => {
  test('standar tidak menangkap pemisah; teliti menangkap', () => {
    assert.equal(detect('g-o-b-l-o-k'), null);
    assert.ok(detect('g-o-b-l-o-k', cfg({ thorough: true })));
    assert.ok(detect('g o b l o k', cfg({ thorough: true })));
  });
  test('teliti tetap tidak menandai kalimat biasa', () => {
    for (const t of ['saya mau beli baju bodo dan kain batik', 'Terima kasih banyak ya kak', 'ongkir ke Bandung berapa?']) assert.equal(detect(t, cfg({ thorough: true })), null, t);
  });
});

describe('kata kustom & pengecualian per workspace', () => {
  test('kata kustom memakai tingkatnya sendiri dan ditandai kustom', () => {
    const c = cfg({ custom: [{ term: 'Kompetitor XYZ', severity: 3 }] });
    const d = detect('harga kompetitor xyz lebih murah', c);
    assert.equal(d?.level, 'berat');
    assert.equal(d?.custom, true);
    assert.equal(detect('harga kompetitor xyz lebih murah'), null);
  });
  test('pengecualian: frasa tempat/marga tidak ditandai, kata yang sama di luar frasa tetap', () => {
    const c = cfg({ allow: ['Bajingan Sidoarjo'] });
    assert.equal(detect('Pengiriman ke Bajingan Sidoarjo', c), null);
    assert.ok(detect('Dasar bajingan!', c));
    assert.ok(detect('Pengiriman ke Bajingan Sidoarjo'), 'tanpa pengecualian ditandai');
  });
  test('ambang tingkat', () => {
    const d = detect('dasar goblok');
    assert.ok(atLeast(d, 'ringan') && atLeast(d, 'sedang') && !atLeast(d, 'berat'));
    assert.ok(!atLeast(null, 'ringan'));
  });
  test('pemetaan tingkat pustaka → Omni', () => {
    assert.deepEqual([1, 2, 3, 4].map(levelOfSeverity), ['ringan', 'sedang', 'berat', 'berat']);
    assert.deepEqual([...PROFANITY_LEVELS], ['ringan', 'sedang', 'berat']);
  });
});

describe('keputusan kirim keluar', () => {
  const base = { hit: true, actor: 'user' as const };
  test('mati / bersih → kirim', () => {
    assert.equal(decideOutbound({ ...base, mode: 'off' }), 'send');
    assert.equal(decideOutbound({ ...base, mode: 'block', hit: false }), 'send');
  });
  test('peringatkan → kirim dengan peringatan (agen & AI)', () => {
    assert.equal(decideOutbound({ ...base, mode: 'warn' }), 'warn');
    assert.equal(decideOutbound({ mode: 'warn', actor: 'ai', hit: true }), 'warn');
  });
  test('blokir: agen harus konfirmasi & berizin; AI ditahan untuk persetujuan', () => {
    assert.equal(decideOutbound({ ...base, mode: 'block' }), 'need_confirm');
    assert.equal(decideOutbound({ ...base, mode: 'block', confirmed: true, canOverride: true }), 'confirmed');
    assert.equal(decideOutbound({ ...base, mode: 'block', confirmed: true, canOverride: false }), 'forbidden');
    assert.equal(decideOutbound({ mode: 'block', actor: 'ai', hit: true, confirmed: true, canOverride: true }), 'hold');
  });
});
