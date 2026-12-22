/** WhatsApp Business (ADR-0048): tingkat pembatasan, satuan harga pesanan, penerjemahan data Baileys (mock, tanpa koneksi). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { orderPriceDivisor, waLimitLevel, waLimitText, type WaLimits } from '@omni/shared';
import { capOf, chatIdentifier, commerceContent, fetchCatalog, lockOf, rereadLabels, saveCatalogImage } from '../../wa-gateway/src/wa-business.ts';

const NOW = Date.UTC(2026, 11, 22, 5);
const cap = (status: NonNullable<WaLimits['cap']>['status'], endsAt: number | null = null): WaLimits => ({ cap: { status, used: 9, total: 10, endsAt } });

describe('tingkat pembatasan', () => {
  test('kosong / NONE → ok; peringatan; habis; dibatasi', () => {
    assert.equal(waLimitLevel(null, NOW), 'ok');
    assert.equal(waLimitLevel(cap('NONE'), NOW), 'ok');
    assert.equal(waLimitLevel(cap('SECOND_WARNING'), NOW), 'warning');
    assert.equal(waLimitLevel(cap('CAPPED'), NOW), 'capped');
    assert.equal(waLimitLevel({ ...cap('CAPPED'), lock: { active: true, until: null, type: null } }, NOW), 'locked');
  });
  test('masa berlaku lewat → selesai sendiri', () => {
    assert.equal(waLimitLevel({ lock: { active: true, until: NOW - 1, type: null } }, NOW), 'ok');
    assert.equal(waLimitLevel(cap('CAPPED', NOW - 1), NOW), 'ok');
    assert.equal(waLimitText(cap('CAPPED', NOW - 1), NOW), null);
  });
  test('teks menyebut kuota', () => assert.match(waLimitText(cap('CAPPED'), NOW)!.body, /9 dari 10/));
});

test('satuan harga pesanan: dicocokkan dengan total pesan, tidak menebak', () => {
  assert.equal(orderPriceDivisor(150_000_000, 150_000), 1000);
  assert.equal(orderPriceDivisor(150_000, 150_000), 1);
  assert.equal(orderPriceDivisor(77, 150_000), null);
  assert.equal(orderPriceDivisor(150_000, null), null);
});

describe('data Baileys', () => {
  test('kuota & timelock', () => {
    assert.deepEqual(capOf({ capping_status: 'CAPPED', used_quota: 10, total_quota: 10, cycle_end_timestamp: '1800000000' } as never), { status: 'CAPPED', used: 10, total: 10, endsAt: 1_800_000_000_000 });
    assert.equal(capOf(null), undefined);
    assert.equal(capOf({ capping_status: 'ANEH' } as never), undefined);
    assert.deepEqual(lockOf({ isActive: false }), { active: false, until: null, type: null });
  });
  test('pesan pesanan & produk terbaca', () => {
    const o = commerceContent({ orderMessage: { orderId: 'O1', token: 'T', itemCount: 2, totalAmount1000: 150_000_000, totalCurrencyCode: 'IDR', message: 'Kirim besok' } } as never)!;
    assert.equal(o.text, '🛒 Pesanan WhatsApp: 2 barang · Rp150.000\nKirim besok');
    assert.deepEqual(o.meta.waOrder, { orderId: 'O1', token: 'T', itemCount: 2, total: 150_000, currency: 'IDR' });
    assert.equal(commerceContent({ productMessage: { product: { productId: 'P1', title: 'Kopi', priceAmount1000: 25_000_000, currencyCode: 'IDR' } } } as never)!.text, '🛍️ Produk: Kopi · Rp25.000');
    assert.equal(commerceContent({ conversation: 'halo' }), undefined);
  });
  test('identitas chat: LID → nomor bila diketahui', async () => {
    const sock = (pn: string | null) => ({ signalRepository: { lidMapping: { getPNForLID: async () => pn } } }) as never;
    assert.equal(await chatIdentifier(sock('628111:0@s.whatsapp.net'), '99@lid'), '628111');
    assert.equal(await chatIdentifier(sock(null), '99@lid'), '99@lid');
    assert.equal(await chatIdentifier(sock(null), '628222@s.whatsapp.net'), '628222');
    assert.equal(await chatIdentifier(sock(null), '12-3@g.us'), '12-3@g.us');
  });
  test('katalog: semua halaman, tanpa duplikat, berhenti bila kursor berulang', async () => {
    const p = (id: string) => ({ id, name: id, description: '', price: 1, currency: 'IDR', imageUrls: { requested: 'https://a', original: '' } });
    const pages: Record<string, unknown> = { '': { products: [p('1'), p('2')], nextPageCursor: 'x' }, x: { products: [p('2'), p('3')], nextPageCursor: 'x' } };
    const r = await fetchCatalog({ user: { id: '1:2@s.whatsapp.net' }, getCatalog: async (o: { cursor?: string }) => pages[o.cursor ?? ''] } as never);
    assert.deepEqual([r.items.map((i) => i.id), r.truncated], [['1', '2', '3'], false]);
  });
  test('foto hanya dari host WhatsApp', async () => {
    for (const u of ['http://mmg.whatsapp.net/a', 'https://127.0.0.1/a', 'https://evilwhatsapp.net/a', 'https://whatsapp.net.evil.test/a']) await assert.rejects(saveCatalogImage(u, { put: async () => assert.fail('tidak boleh disimpan') }), /tidak dikenal/);
  });
  test('baca ulang label gagal → penanda versi dikembalikan', async () => {
    let v: unknown = { version: 7 };
    const sock = (fail: boolean) => ({ authState: { keys: { get: async () => ({ regular: v }), set: async (d: Record<string, { regular: unknown }>) => { v = d['app-state-sync-version']!.regular; } } }, resyncAppState: async () => { if (fail) throw new Error('putus'); } }) as never;
    await assert.rejects(rereadLabels(sock(true)), /putus/);
    assert.deepEqual(v, { version: 7 });
    await rereadLabels(sock(false));
    assert.equal(v, null);
  });
});
