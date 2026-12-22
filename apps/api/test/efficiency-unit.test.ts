/** Token Efficiency & Cost-Control Engine (ADR-0035) — logika murni, tanpa DB/Redis. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  DEFAULT_EFFICIENCY,
  cacheEligibleQuestion,
  classifyTrivial,
  clampTokens,
  compactProduct,
  containsContactData,
  copilotFormatRules,
  cosine,
  diceSimilarity,
  estimateTokens,
  extractiveSummary,
  fillName,
  neutralizeName,
  parseCompactSuggestions,
  preferTier,
  resolveEfficiency,
  shouldRunExtractionBatch,
  splitWindow,
  summarizeStyle,
  trailingCustomerLines,
  truncateWords,
  wordCount,
} from '@omni/ai';

describe('konfigurasi per workspace', () => {
  test('default sesuai spesifikasi', () => {
    const c = resolveEfficiency();
    assert.equal(c.debounceMs, 2500);
    assert.equal(c.cacheSimilarity, 0.92);
    assert.equal(c.kbTopK, 3);
    assert.equal(c.styleExamples, 2);
    assert.equal(c.windowMessages, 5);
    assert.equal(c.styleSummaryEvery, 25);
    assert.equal(c.styleSummaryMaxTokens, 60);
    assert.equal(c.maxWordsPerOption, 30);
    assert.equal(c.extractEveryN, 6);
    assert.ok(Object.entries(c.features).every(([k, v]) => v === (k !== 'autoSuggest'))); // semua fitur hemat aktif; saran otomatis mati (on-demand)
  });
  test('nilai parsial digabung, di luar rentang dijepit, tipe salah diabaikan', () => {
    const c = resolveEfficiency({ debounceMs: 99_999_999, kbTopK: 0, cacheSimilarity: 'x', features: { semanticCache: false, bogus: true } });
    assert.equal(c.debounceMs, 30_000);
    assert.equal(c.kbTopK, 1);
    assert.equal(c.cacheSimilarity, 0.92);
    assert.equal(c.features.semanticCache, false);
    assert.equal(c.features.zeroTokenGate, true);
    assert.equal('bogus' in c.features, false);
  });
});

describe('Zero-Token Gate', () => {
  const trivial: [string, string][] = [
    ['halo', 'greeting'], ['Halo kak!', 'greeting'], ['selamat pagi', 'greeting'], ['assalamualaikum', 'greeting'],
    ['oke', 'ack'], ['Oke siap kak', 'ack'], ['sip', 'ack'], ['baik, noted', 'ack'], ['👍', 'ack'],
    ['terima kasih', 'thanks'], ['makasih banyak ya kak', 'thanks'], ['Thanks!', 'thanks'], ['oke terima kasih', 'thanks'],
  ];
  for (const [t, k] of trivial) test(`basa-basi: "${t}" → ${k}`, () => assert.equal(classifyTrivial(t), k));
  test('stiker tanpa teks → sticker; gambar/dokumen bukan basa-basi', () => {
    assert.equal(classifyTrivial('', ['sticker']), 'sticker');
    assert.equal(classifyTrivial(null, ['sticker', 'sticker']), 'sticker');
    assert.equal(classifyTrivial('', ['image']), null);
    assert.equal(classifyTrivial('oke', ['image']), null);
    assert.equal(classifyTrivial('', []), null);
  });
  const real = ['halo, harga paket premium berapa?', 'oke tapi stoknya masih ada?', 'terima kasih, tapi barang saya rusak', 'siap, kirim ke alamat saya ya', 'halo saya mau pesan 3 pcs', 'ok', 'ya'].slice(0, 5);
  for (const t of real) test(`bukan basa-basi: "${t}"`, () => assert.equal(classifyTrivial(t), null));
});

describe('keluaran Co-Pilot ringkas (maks. 30 kata) — validasi & fallback', () => {
  test('truncateWords memotong di batas kalimat bila ada', () => {
    const body = Array.from({ length: 24 }, (_, i) => `k${i}`).join(' ');
    const long = `${body}. Kalimat kedua yang cukup panjang untuk dipotong di tengah jalan ya.`;
    assert.equal(truncateWords(long, 30), `${body}.`); // berhenti di akhir kalimat pertama, bukan di tengah kalimat kedua
    const out = truncateWords('Kalimat pertama. ' + Array.from({ length: 50 }, (_, i) => `k${i}`).join(' '), 30);
    assert.ok(wordCount(out) <= 30 && out.endsWith('.'));
    assert.ok(wordCount(truncateWords(Array.from({ length: 80 }, (_, i) => `k${i}`).join(' '), 30)) <= 30);
  });
  test('format ringkas valid → ok, kode v dipetakan ke varian', () => {
    const r = parseCompactSuggestions('{"s":[{"v":"i","t":"Satu"},{"v":"f","t":"Dua"},{"v":"c","t":"Tiga"}]}', 30);
    assert.equal(r.status, 'ok');
    assert.deepEqual(r.list.map((x) => x.variant), ['informative', 'friendly', 'closing']);
  });
  test('format lama {"suggestions":[…]} tetap diterima', () => {
    const r = parseCompactSuggestions('```json\n{"suggestions":[{"variant":"friendly","text":"Halo"},{"variant":"closing","text":"Yuk"}]}\n```', 30);
    assert.equal(r.list.length, 2);
    assert.equal(r.list[0]!.variant, 'friendly');
  });
  test('opsi melebihi batas kata dipangkas → repaired', () => {
    const t = Array.from({ length: 90 }, (_, i) => `kata${i}`).join(' ');
    const r = parseCompactSuggestions(JSON.stringify({ s: [{ v: 'i', t }, { v: 'f', t: 'ok' }, { v: 'c', t: 'ya' }] }), 30);
    assert.equal(r.status, 'repaired');
    assert.ok(r.list.every((x) => wordCount(x.text) <= 30));
  });
  test('teks polos (bukan JSON) → fallback satu opsi; kosong/rusak → empty', () => {
    const f = parseCompactSuggestions('Terima kasih sudah menghubungi kami, kak.', 30);
    assert.equal(f.status, 'fallback');
    assert.equal(f.list.length, 1);
    assert.equal(parseCompactSuggestions('', 30).status, 'empty');
    assert.equal(parseCompactSuggestions('{"s":[{"v":"i","t":"  "}]}', 30).status, 'empty');
  });
  test('aturan format memuat batas kata dan kontrak JSON', () => assert.match(copilotFormatRules(30), /MAKSIMAL 30 kata[\s\S]*"s"/));
});

describe('Micro-RAG: format produk ringkas', () => {
  test('key-value satu baris; deskripsi hanya cuplikan pendek (ADR-0043), tidak membengkak', () => {
    const line = compactProduct({ id: '1', name: 'Kopi Gayo', price: 45000, currency: 'IDR', stock: 12, description: 'Paragraf panjang '.repeat(30), attributes: { berat: '250g', roast: 'medium' } });
    assert.ok(line.startsWith('- nama=Kopi Gayo | harga=Rp45.000 | stok=12 | berat=250g | roast=medium'));
    assert.ok(line.includes(' | info=Paragraf panjang'));
    assert.ok(line.length < 700, 'cuplikan deskripsi harus dibatasi (hemat token)');
    // tanpa deskripsi → format lama persis
    assert.equal(compactProduct({ id: '1', name: 'Kopi Gayo', price: 45000, currency: 'IDR', stock: 12, description: null, attributes: { berat: '250g' } }), '- nama=Kopi Gayo | harga=Rp45.000 | stok=12 | berat=250g');
  });
});

describe('sliding window & ringkasan', () => {
  const lines = Array.from({ length: 12 }, (_, i) => ({ who: i % 2 ? 'Staf (Ani)' : 'Pelanggan', text: `pesan ${i}` }));
  test('maks. N pesan terakhir verbatim, sisanya jadi bahan ringkasan', () => {
    const w = splitWindow(lines, 5);
    assert.equal(w.recent.length, 5);
    assert.equal(w.older.length, 7);
    assert.equal(w.recent[4]!.text, 'pesan 11');
    assert.equal(splitWindow(lines.slice(0, 3), 5).older.length, 0);
  });
  test('ringkasan ekstraktif ringkas & kosong bila tidak ada pesan lama', () => {
    const s = extractiveSummary(splitWindow(lines, 5).older);
    assert.match(s, /^\(7 pesan sebelumnya\)/);
    assert.ok(s.length <= 500);
    assert.equal(extractiveSummary([]), '');
  });
  test('pesan pelanggan beruntun di ujung = satu konteks (debounce)', () => {
    const l = [
      { direction: 'in', isNote: false, t: 'a' }, { direction: 'out', isNote: false, t: 'b' },
      { direction: 'in', isNote: false, t: 'c' }, { direction: 'out', isNote: true, t: 'catatan' }, { direction: 'in', isNote: false, t: 'd' },
    ];
    assert.deepEqual(trailingCustomerLines(l).map((x) => x.t), ['c', 'd']);
  });
});

describe('ringkasan gaya (≤60 token)', () => {
  test('menjepit ke batas token', () => {
    const s = summarizeStyle({ tone: 'santai', greeting: 'Halo kak', addressTerm: 'kak', medianLength: 120, emojiRate: 0.5, topEmojis: ['😊', '🙏'], particles: ['ya', 'dong', 'aja'], signOff: 'Terima kasih sudah order ya' }, 'Selalu sebut nama pelanggan dan tawarkan bantuan lanjutan '.repeat(5), 60);
    assert.ok(estimateTokens(s) <= 60, `${estimateTokens(s)} token`);
    assert.match(s, /nada santai/);
    assert.equal(summarizeStyle({}, null), '');
    assert.ok(estimateTokens(clampTokens('x'.repeat(2000), 60)) <= 61);
  });
});

describe('tier model', () => {
  test('sumber tier pilihan didahulukan, urutan prioritas dipertahankan', () => {
    const chain = [{ n: 'A', tier: 'standard' }, { n: 'B', tier: 'utility' }, { n: 'C', tier: 'standard' }, { n: 'D', tier: 'utility' }];
    assert.deepEqual(preferTier(chain, 'utility').map((x) => x.n), ['B', 'D', 'A', 'C']);
    assert.deepEqual(preferTier(chain, undefined).map((x) => x.n), ['A', 'B', 'C', 'D']);
    assert.deepEqual(preferTier([{ n: 'A' }], 'utility').map((x) => x.n), ['A']);
  });
});

describe('semantic cache: kemiripan & privasi', () => {
  test('Dice/cosine', () => {
    assert.equal(diceSimilarity('Berapa harga paket premium?', 'berapa harga paket premium'), 1);
    assert.ok(diceSimilarity('berapa harga paket premium', 'bagaimana cara retur barang rusak') < 0.3);
    assert.ok(Math.abs(cosine([1, 0], [1, 0]) - 1) < 1e-9);
    assert.equal(cosine([1, 0], [0, 1]), 0);
  });
  test('hanya pertanyaan mandiri yang layak di-cache', () => {
    assert.equal(cacheEligibleQuestion('berapa harga paket premium bulanan?'), true);
    assert.equal(cacheEligibleQuestion('yang tadi berapa ya'), false);
    assert.equal(cacheEligibleQuestion('oke'), false);
    assert.equal(cacheEligibleQuestion('cek pesanan saya sudah sampai mana'), false);
  });
  test('nama kontak dinetralkan lalu diisi nama kontak lain; tanpa nama → "kak"', () => {
    const n = neutralizeName('Halo Budi Santoso, paketnya Rp50.000 ya Budi', 'Budi Santoso');
    assert.equal(n, 'Halo {{nama}}, paketnya Rp50.000 ya {{nama}}');
    assert.equal(fillName(n, 'Siti Aminah'), 'Halo Siti, paketnya Rp50.000 ya Siti');
    assert.equal(fillName(n, '628123456789'), 'Halo kak, paketnya Rp50.000 ya kak');
  });
  test('jawaban yang memuat data kontak tidak boleh di-cache', () => {
    const c = { name: 'Budi Santoso', values: ['Jl. Melati 5 Bandung', 'budi@contoh.id'] };
    assert.equal(containsContactData('Kami kirim ke Jl. Melati 5 Bandung ya', c), true);
    assert.equal(containsContactData('Hubungi budi@contoh.id', c), true);
    assert.equal(containsContactData('Hubungi 0812 3456 7890', c), true);
    assert.equal(containsContactData('Paket premium Rp50.000 per bulan', c), false);
  });
});

describe('trigger ekstraksi batch', () => {
  test('tiap kelipatan 6 pesan, atau saat resolved', () => {
    const hits = Array.from({ length: 20 }, (_, i) => i + 1).filter((n) => shouldRunExtractionBatch({ inboundCount: n, every: 6 }));
    assert.deepEqual(hits, [6, 12, 18]);
    assert.equal(shouldRunExtractionBatch({ inboundCount: 2, every: 6, resolved: true }), true);
    assert.equal(shouldRunExtractionBatch({ inboundCount: 0, every: 6 }), false);
    assert.equal(shouldRunExtractionBatch({ inboundCount: 4, every: 2 }), true);
  });
});

test('DEFAULT_EFFICIENCY tidak dapat dimutasi lewat resolveEfficiency', () => {
  const c = resolveEfficiency({ features: { debouncer: false } });
  c.features.debouncer = true;
  assert.equal(resolveEfficiency({}).features.debouncer, true);
  assert.equal(DEFAULT_EFFICIENCY.features.debouncer, true);
  assert.equal(DEFAULT_EFFICIENCY.features.autoSuggest, false); // Co-Pilot on-demand secara default
});

describe('parameter yang dulu tertanam kini dapat dikonfigurasi', () => {
  test('default sama dengan perilaku semula & dijepit ke rentang aman', () => {
    const d = resolveEfficiency({});
    assert.deepEqual([d.cacheMaxEntries, d.cacheMinWords, d.cacheMaxChars, d.gateMaxWords, d.summaryMaxWords, d.outputMaxTokens, d.customerTextMaxChars], [500, 3, 300, 6, 60, 400, 600]);
    const c = resolveEfficiency({ cacheMaxEntries: 1, gateMaxWords: 99, outputMaxTokens: 1 });
    assert.deepEqual([c.cacheMaxEntries, c.gateMaxWords, c.outputMaxTokens], [20, 12, 100]);
  });
  test('gateMaxWords & cache min/max berpengaruh', () => {
    assert.equal(classifyTrivial('oke ya terima kasih banyak kak', [], 6), 'thanks');
    assert.equal(classifyTrivial('oke ya terima kasih banyak kak', [], 3), null);
    assert.equal(cacheEligibleQuestion('harga paket bulanan', { minWords: 3 }), true);
    assert.equal(cacheEligibleQuestion('harga paket bulanan', { minWords: 5 }), false);
    assert.equal(cacheEligibleQuestion('harga paket bulanan berapa ya kak', { maxChars: 10 }), false);
  });
});
