/** ADR-0043: ongkir sebagai intent mandiri — deteksi pertanyaan ongkir & kandidat pencarian tujuan dari alamat bebas. */
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { isShippingQuestion } from '../../../packages/ai/src/autopilot.ts';
import { bullConnection, pgClient, redis } from '../src/context.ts';
import { destinationCandidates } from '../src/services/rajaongkir.ts';
import { compactProduct, productSnippet } from '../../../packages/ai/src/prompts.ts';
import { searchTerms } from '../../../packages/ai/src/text.ts';

// rajaongkir.ts ikut membuka koneksi context.ts; tanpa ditutup, proses tes tidak pernah selesai
after(async () => {
  redis.disconnect();
  bullConnection.disconnect();
  await pgClient.end();
});

describe('isShippingQuestion', () => {
  test('kasus nyata & variasinya terdeteksi', () => {
    assert.ok(isShippingQuestion('Cek ongkir bisa nggak ya? Kalau aku berat produk anda 3 kg, kirim ke tempatku Jalan Medan Merdeka Selatan No. 8-9, Jakarta Pusat berapa biayanya'));
    assert.ok(isShippingQuestion('ongkos kirim ke bandung berapa?'));
    assert.ok(isShippingQuestion('biaya pengiriman ke Surabaya 2kg'));
    assert.ok(isShippingQuestion('kalau dikirim ke Medan berapa ya?'));
    // tanpa kata "ongkir", alamat bertitik ("No.") & panjang — kasus yang lolos sebelumnya
    assert.ok(isShippingQuestion('Kalau kirim ke tempatku Jalan Medan Merdeka Selatan No. 8-9, Jakarta Pusat berapa biayanya ya totalnya? Aku butuh 1 unit aja'));
    assert.ok(isShippingQuestion('Jl. Mawar 5, Kota Bandung, berapa biayanya?'));
  });
  test('pertanyaan harga/stok biasa BUKAN ongkir', () => {
    assert.ok(!isShippingQuestion('harga sepatu hitam berapa?'));
    assert.ok(!isShippingQuestion('stok masih ready kak?'));
    assert.ok(!isShippingQuestion('ada promo bulan ini?'));
  });
});

describe('destinationCandidates', () => {
  test('alamat lengkap → nama wilayah, bukan jalan/nomor', () => {
    const c = destinationCandidates('Jalan Medan Merdeka Selatan No. 8-9, Jakarta Pusat');
    assert.equal(c[0], 'jakarta pusat');
    assert.ok(!c.some((x) => /jalan|no\./.test(x)));
  });
  test('kode pos diutamakan; kecamatan + kota', () => {
    assert.equal(destinationCandidates('Jl. Mawar 5, Kemayoran, Jakarta Pusat 10610')[0], '10610');
    assert.ok(destinationCandidates('Kec. Kemayoran, Kota Jakarta Pusat').includes('kemayoran jakarta pusat'));
  });
  test('tanpa koma → ekor kalimat; terlalu pendek → kosong', () => {
    assert.ok(destinationCandidates('jakarta').includes('jakarta'));
    assert.deepEqual(destinationCandidates('  '), []);
  });
});


const DESC = `MC-7825G adalah alat ukur kadar air (grain moisture meter) portabel untuk biji-bijian seperti padi/gabah, beras, jagung, kedelai, gandum, dan kopi.

Fungsi & Spesifikasi Utama
• Komoditas yang diukur: Mendukung puluhan jenis biji-bijian dan olahannya (gabah, beras, jagung, kopi, hingga bentuk tepung), baik di karung maupun terhampar.
• Tampilan & resolusi: Layar LCD digital dengan resolusi 0.1.
• Akurasi: Sekitar ±(0.5% + 0.1).
• Daya & fitur: Menggunakan 4 baterai AAA 1,5V, dilengkapi fitur mati otomatis dan indikator baterai lemah.`;

describe('pencarian & konteks produk (deskripsi tidak boleh hilang di mode hemat token)', () => {
  test('akhiran -nya ikut dicari: "baterainya" → juga "baterai"', () => {
    assert.ok(searchTerms('baterainya pakai apa?').includes('baterai'));
    assert.ok(searchTerms('akurasinya berapa persen').includes('akurasi'));
  });
  test('cuplikan = identitas produk + baris yang relevan dengan pertanyaan', () => {
    const base = { id: 'x', name: 'MC-7825G', price: 4250000, currency: 'IDR', stock: 2, attributes: {} };
    assert.match(compactProduct({ ...base, description: DESC }, 'ada alat ukur?'), /alat ukur kadar air/);
    assert.match(productSnippet(DESC, 'baterainya pakai apa?'), /4 baterai AAA/);
    assert.match(productSnippet(DESC, 'layarnya digital ga?'), /LCD digital/);
    assert.match(productSnippet(DESC, 'pakai ngukur tepung bisa?'), /tepung/);
    assert.ok(productSnippet(DESC, 'x').length <= 520);
    assert.equal(productSnippet(null, 'x'), '');
  });
});
