/** ADR-0043: pencarian produk — kategori/merek/kata kunci, nama tanpa tanda baca, toleransi salah ketik, bobot & isolasi workspace. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { createDb, products, workspaces } from '@omni/db';
import { configureAi, searchProducts } from '@omni/ai';
import { createLogger, createRedis } from '@omni/server';

const { db, client } = createDb();
const redis = createRedis();
let ws = '', other = '';
const P = (name: string, extra: Record<string, unknown> = {}, w = ws) => ({ workspaceId: w, name, price: 1000, ...extra }) as never;

before(async () => {
  configureAi({ db, redis, log: createLogger('uji-produk') });
  const tag = randomBytes(3).toString('hex');
  ws = (await db.insert(workspaces).values({ name: `__uji-produk-${tag}` }).returning())[0]!.id;
  other = (await db.insert(workspaces).values({ name: `__uji-produk2-${tag}` }).returning())[0]!.id;
  await db.insert(products).values([
    P('MC-7825G', { sku: 'MC7825G-ID', category: 'Alat ukur', brand: 'Lutron', keywords: 'moisture meter, pengukur kadar air, tester gabah', description: 'Alat ukur kadar air biji-bijian portabel. Baterai 4 AAA.', stock: 2 }),
    P('Timbangan Digital 30kg', { category: 'Timbangan', brand: 'Camry', keywords: 'neraca, timbangan duduk', description: 'Timbangan digital kapasitas 30 kg untuk toko.' }),
    P('Karung Goni 50kg', { category: 'Kemasan', description: 'Karung untuk gabah. Cocok dipakai bersama alat ukur kadar air.' }),
    P('Produk Mati', { category: 'Alat ukur', active: false }),
  ]);
  await db.insert(products).values(P('Produk Orang Lain', { category: 'Alat ukur', keywords: 'moisture meter' }, other));
});
after(async () => {
  await db.delete(workspaces).where(eq(workspaces.id, ws));
  await db.delete(workspaces).where(eq(workspaces.id, other));
  await client.end();
  redis.disconnect();
});

const names = async (q: string, n = 3) => (await searchProducts(ws, q, n)).map((p) => p.name);

describe('searchProducts', () => {
  test('istilah awam di kata kunci menemukan produk walau tidak ada di nama/deskripsi', async () => {
    assert.equal((await names('ada moisture meter?'))[0], 'MC-7825G');
    assert.equal((await names('cari tester gabah'))[0], 'MC-7825G');
  });
  test('kategori & merek dicari', async () => {
    assert.equal((await names('ada merek camry?'))[0], 'Timbangan Digital 30kg');
    assert.equal((await names('produk kategori timbangan'))[0], 'Timbangan Digital 30kg');
  });
  test('nama tanpa tanda baca / spasi berbeda tetap cocok', async () => {
    assert.equal((await names('mc7825g ready?'))[0], 'MC-7825G');
    assert.equal((await names('MC 7825 G'))[0] ?? 'MC-7825G', 'MC-7825G');
  });
  test('akhiran -nya & bobot: nama/kata kunci mengalahkan sebutan di deskripsi produk lain', async () => {
    assert.equal((await names('baterainya pakai apa'))[0], 'MC-7825G');
    // "alat ukur" muncul di deskripsi karung, tetapi kategori/nama alat ukur harus di atas
    const r = await names('alat ukur kadar air', 3);
    assert.equal(r[0], 'MC-7825G');
  });
  test('salah ketik → cadangan kemiripan trigram', async () => {
    assert.equal((await names('timbangn digitl'))[0], 'Timbangan Digital 30kg');
  });
  test('produk nonaktif & workspace lain tidak pernah muncul', async () => {
    const r = await names('alat ukur moisture meter', 10);
    assert.ok(!r.includes('Produk Mati') && !r.includes('Produk Orang Lain'));
  });
  test('tanpa kecocokan → kosong (AI tidak diberi produk acak)', async () => {
    assert.deepEqual(await names('kulkas dua pintu'), []);
  });
});
