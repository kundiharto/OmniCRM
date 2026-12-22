/**
 * Uji alamat berjenjang (ADR-0029) terhadap API dev yang sedang berjalan.
 * Membuat workspace sementara (channel Simulator saja — tidak ada kiriman ke pelanggan nyata) lalu menghapusnya.
 *   npm run test:address
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { channelMembers, channels, contacts, createDb, serviceRecords, users, workspaces } from '@omni/db';
import { regionKey } from '@omni/shared';
import { hashPassword } from '@omni/server';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const DAGO = '32.73.02.1004';
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const email = `alamat-${tag}@example.test`;
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
let ws = '';
let sim = '';
let cookie = '';

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${BASE}${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* CSV */
  }
  return { status: res.status, data, headers: res.headers };
}
async function ok(method: string, path: string, body?: unknown) {
  const r = await call(method, path, body);
  assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
  return r.data;
}
const row = async (id: string) => (await db.select().from(contacts).where(eq(contacts.id, id)))[0]!;
let seq = 0;
const newContact = async (extra: object = {}) => (await ok('POST', '/api/contacts', { name: `Uji ${tag} ${++seq}`, phone: `62800${Date.now() % 1_000_000}${seq}`, ...extra })).id as string;

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-alamat-${tag}` }).returning();
  ws = w!.id;
  const [u] = await db.insert(users).values({ workspaceId: ws, name: 'Penguji', email, role: 'admin', availability: 'online', passwordHash: await hashPassword(password) }).returning();
  const [c] = await db.insert(channels).values({ workspaceId: ws, type: 'simulator', name: 'Simulator uji', connStatus: 'connected', settings: {} }).returning();
  sim = c!.id;
  await db.insert(channelMembers).values({ channelId: sim, userId: u!.id });
  const login = await call('POST', '/api/auth/login', { email, password });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  cookie = login.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
});

after(async () => {
  if (ws) {
    await db.execute(sql`delete from orders where workspace_id = ${ws}`);
    await db.delete(workspaces).where(eq(workspaces.id, ws));
  }
  await client.end();
});

describe('referensi wilayah', () => {
  test('normalisasi nama', () => {
    assert.equal(regionKey('Kab. Bandung Barat', 2), 'bandungbarat');
    assert.equal(regionKey('DKI Jakarta', 1), regionKey('Daerah Khusus Ibukota Jakarta', 1));
    assert.equal(regionKey('Kotagede', 3), 'kotagede');
  });
  test('cascade provinsi → kelurahan', async () => {
    assert.equal((await ok('GET', '/api/regions')).length, 38);
    assert.ok((await ok('GET', '/api/regions?parent=32')).some((r: any) => r.code === '32.73' && r.name === 'Kota Bandung'));
    assert.ok((await ok('GET', '/api/regions?parent=32.73')).some((r: any) => r.name === 'Coblong'));
    const villages = await ok('GET', '/api/regions?parent=32.73.02');
    assert.equal(villages.find((r: any) => r.code === DAGO).postalCode, '40135');
  });
  test('kode pos, pencarian, dan wajib login', async () => {
    const p = await ok('GET', '/api/regions/postal/40135');
    assert.ok(p.villages.some((v: any) => v.code === DAGO));
    assert.ok(DAGO.startsWith(p.common.code));
    assert.deepEqual((await ok('GET', '/api/regions/postal/00000')).villages, []);
    assert.equal((await ok('GET', `/api/regions/search?q=${encodeURIComponent('dago, coblong')}`))[0].code, DAGO);
    assert.equal((await fetch(`${BASE}/api/regions`)).status, 401);
    assert.equal((await call('GET', '/api/regions/99')).status, 404);
    const meta = await ok('GET', '/api/regions/meta');
    assert.equal(meta.counts.kelurahanDesa, 83762);
  });
});

describe('penulisan alamat kontak', () => {
  test('kode wilayah → nama kanonik + kode pos; nilai di luar referensi ditolak', async () => {
    const id = await newContact({ address: { regionCode: DAGO, street: 'Jl. Uji 1' } });
    let c = await row(id);
    assert.equal(c.regionCode, DAGO);
    assert.equal(c.postalCode, '40135');
    assert.deepEqual(c.customAttrs, { alamat: 'Jl. Uji 1', provinsi: 'Jawa Barat', kota: 'Kota Bandung', kecamatan: 'Coblong', kelurahan: 'Dago', kode_pos: '40135' });
    for (const bad of [{ regionCode: '32.73.99' }, { regionCode: DAGO, postalCode: '10110' }, { postalCode: '99999' }, { province: 'Jawa Antah' }]) {
      assert.equal((await call('PUT', `/api/contacts/${id}/address`, bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await row(id)).regionCode, DAGO, 'penolakan tidak mengubah data');
    await ok('PUT', `/api/contacts/${id}/address`, { postalCode: '40135' });
    c = await row(id);
    assert.ok(c.regionCode && DAGO.startsWith(c.regionCode));
    await ok('PUT', `/api/contacts/${id}/address`, { country: 'SG', city: 'Singapore', postalCode: '238823' });
    c = await row(id);
    assert.equal(c.regionCode, null);
    assert.equal(c.countryCode, 'SG');
    assert.equal(c.customAttrs.negara, 'Singapura');
    await ok('PUT', `/api/contacts/${id}/address`, {});
    assert.deepEqual((await row(id)).customAttrs, {});
  });

  test('alamat teks lama disalin sebelum ditimpa editor', async () => {
    const id = await newContact();
    await db.update(contacts).set({ customAttrs: { kota: 'Bandung', provinsi: 'Jabar' } }).where(eq(contacts.id, id));
    await ok('PUT', `/api/contacts/${id}/address`, { regionCode: DAGO });
    assert.deepEqual((await row(id)).addressLegacy!.values, { kota: 'Bandung', provinsi: 'Jabar' });
  });

  test('perubahan per nama (field profil)', async () => {
    const id = await newContact();
    const ambiguous = await call('PATCH', `/api/contacts/${id}/fields`, { kota: 'Bandung' });
    assert.equal(ambiguous.status, 400);
    assert.match(ambiguous.data.error, /ambigu/);
    await ok('PATCH', `/api/contacts/${id}/fields`, { kota: 'kota bandung' });
    assert.equal((await row(id)).regionCode, '32.73');
    await ok('PATCH', `/api/contacts/${id}/fields`, { kecamatan: 'Coblong', kelurahan: 'DAGO' });
    assert.equal((await row(id)).regionCode, DAGO);
    // Pindah kota di provinsi lain → level bawah ikut dikosongkan
    await ok('PATCH', `/api/contacts/${id}/fields`, { kota: 'Kota Surabaya' });
    const c = await row(id);
    assert.equal(c.regionCode, '35.78');
    assert.equal(c.customAttrs.provinsi, 'Jawa Timur');
    assert.equal(c.customAttrs.kelurahan, undefined);
    assert.equal(c.postalCode, null);
    assert.equal((await call('PATCH', `/api/contacts/${id}/fields`, { provinsi: 'Atlantis' })).status, 400);
    await ok('PATCH', `/api/contacts/${id}/fields`, { provinsi: null });
    assert.equal((await row(id)).regionCode, null);
  });

  test('impor: yang cocok dikodekan, yang tidak cocok disimpan & bisa disaring; ekspor memuat alamat', async () => {
    const r = await ok('POST', '/api/contacts/import', {
      rows: [
        { name: 'Impor cocok', phone: '628111000001', 'field:provinsi': 'DKI Jakarta', 'field:kota': 'Jakarta Pusat', 'field:kecamatan': 'Menteng' },
        { name: 'Impor tidak cocok', phone: '628111000002', 'field:provinsi': 'Jawa Barat', 'field:kota': 'Bdg Kidul', 'field:alamat': 'Jl. Tetap Ada' },
      ],
    });
    assert.equal(r.created, 2);
    assert.equal(r.errors.length, 1);
    const good = (await db.select().from(contacts).where(sql`workspace_id = ${ws} and phone = '628111000001'`))[0]!;
    assert.equal(good.customAttrs.kota, 'Kota Administrasi Jakarta Pusat');
    assert.equal(good.regionCode!.split('.').length, 3);
    const bad = (await db.select().from(contacts).where(sql`workspace_id = ${ws} and phone = '628111000002'`))[0]!;
    assert.equal(bad.regionCode, '32');
    assert.equal(bad.customAttrs.kota, undefined);
    assert.equal(bad.customAttrs.alamat, 'Jl. Tetap Ada');
    assert.equal(bad.addressLegacy!.values.kota, 'Bdg Kidul');
    const issues = await ok('GET', '/api/contacts?addressIssue=1');
    assert.ok(issues.items.some((i: any) => i.id === bad.id));
    assert.ok(!issues.items.some((i: any) => i.id === good.id));
    const jakarta = await ok('GET', '/api/contacts?region=31');
    assert.deepEqual(jakarta.items.map((i: any) => i.id), [good.id]);
    const csv = (await call('GET', '/api/contacts/export')).data as string;
    assert.match(csv, /kode_wilayah/);
    assert.ok(csv.includes(good.regionCode!));
  });

  test('gabung kontak membawa alamat dan bisa dibatalkan', async () => {
    const target = await newContact();
    const source = await newContact({ address: { regionCode: DAGO } });
    const m = await ok('POST', `/api/contacts/${target}/merge`, { sourceId: source });
    assert.equal((await row(target)).regionCode, DAGO);
    await ok('POST', `/api/contacts/merge-log/${m.mergeLogId}/undo`);
    const t = await row(target);
    assert.equal(t.regionCode, null);
    assert.equal(t.customAttrs.kota, undefined);
  });
});

describe('segmentasi, kampanye, pesanan, API publik, alamat usaha', () => {
  let bandung = '';
  let surabaya = '';
  before(async () => {
    bandung = await newContact({ address: { regionCode: DAGO, street: 'Jl. Dago 2' } });
    surabaya = await newContact({ address: { regionCode: '35.78' } });
  });

  test('segmen & kampanye menyaring berdasarkan kode wilayah', async () => {
    const inBandung = await ok('POST', '/api/segments/preview', { regionCodes: ['32.73'] });
    assert.ok(inBandung.sample.some((s: any) => s.id === bandung));
    assert.ok(!inBandung.sample.some((s: any) => s.id === surabaya));
    const both = await ok('POST', '/api/segments/preview', { regionCodes: ['32.73', '35'] });
    assert.equal(both.count, inBandung.count + 1);
    assert.equal((await call('POST', '/api/segments/preview', { regionCodes: ["32' or 1=1"] })).status, 400);
    // Draf saja — tidak pernah dijadwalkan/dikirim
    const campaign = await ok('POST', '/api/campaigns', { name: 'Uji wilayah', channelId: sim, body: 'Halo {{kota}}', audience: { type: 'contacts', regionCodes: ['35.78'] } });
    assert.equal(campaign.recipients, 1);
  });

  test('pesanan menyalin alamat kontak, bisa diubah, dan divalidasi', async () => {
    const items = [{ name: 'Barang uji', price: 1000, qty: 1 }];
    const copied = await ok('POST', '/api/orders', { contactId: bandung, items });
    assert.equal(copied.shippingRegionCode, DAGO);
    assert.equal(copied.shippingAddress.alamat, 'Jl. Dago 2');
    const other = await ok('POST', '/api/orders', { contactId: bandung, items, shippingAddress: { regionCode: '35.78', street: 'Gudang' } });
    assert.equal(other.shippingAddress.kota, 'Kota Surabaya');
    assert.equal((await call('POST', '/api/orders', { contactId: bandung, items, shippingAddress: { regionCode: '11.99' } })).status, 400);
    const patched = await ok('PATCH', `/api/orders/${other.id}`, { shippingAddress: null });
    assert.equal(patched.shippingRegionCode, null);
  });

  test('API publik memvalidasi alamat', async () => {
    const key = await ok('POST', '/api/api-keys', { name: 'uji', scopes: ['contacts:read', 'contacts:write'] });
    const token = key.key ?? key.token ?? key.secret;
    const auth = { authorization: `Bearer ${token}` };
    const bad = await call('POST', '/public/v1/contacts', { phone: '628111000009', customAttrs: { kota: 'Kota Khayalan' } }, auth);
    assert.equal(bad.status, 400, JSON.stringify(bad.data));
    const good = await call('POST', '/public/v1/contacts', { phone: '628111000009', customAttrs: { provinsi: 'Jabar', kota: 'Kota Bandung', catatan: 'x' } }, auth);
    assert.equal(good.status, 200, JSON.stringify(good.data));
    assert.equal(good.data.contact.address.regionCode, '32.73');
    assert.equal(good.data.contact.customAttrs.provinsi, 'Jawa Barat');
    const patched = await call('PATCH', `/public/v1/contacts/${good.data.contact.id}`, { address: { postalCode: '40135', regionCode: DAGO } }, auth);
    assert.equal(patched.data.address.regionCode, DAGO);
    assert.equal(patched.data.customAttrs.catatan, 'x');
  });

  test('alamat usaha', async () => {
    const saved = await ok('PUT', '/api/org/address', { regionCode: DAGO, street: 'Kantor' });
    assert.equal(saved.text.kota, 'Kota Bandung');
    assert.equal((await ok('GET', '/api/org/address')).regionCode, DAGO);
  });

  test('Aksi Otomatis mendeteksi field wilayah & memvalidasi tulisan', async () => {
    const meta = await ok('GET', '/api/auto/meta');
    const field = (model: string, key: string) => meta.models.find((m: any) => m.key === model).fields.find((f: any) => f.key === key);
    assert.equal(field('contacts', 'region_code').type, 'region');
    assert.equal(field('orders', 'shipping_region_code').type, 'region');
    assert.ok(!meta.models.some((m: any) => m.key === 'regions'));
    const rule = await ok('POST', '/api/auto/rules', {
      name: 'Uji wilayah',
      model: 'contacts',
      trigger: 'manual',
      filter: { mode: 'all', items: [{ field: 'region_code', op: 'in_region', value: ['32.73'] }] },
      actions: [{ id: 'a1', type: 'update_record', params: { values: [{ field: 'region_code', value: '35.78' }] } }],
    });
    const miss = await ok('POST', `/api/auto/rules/${rule.id}/simulate`, { recordId: surabaya });
    assert.equal(miss.matches, false, JSON.stringify(miss));
    const hit = await ok('POST', `/api/auto/rules/${rule.id}/simulate`, { recordId: bandung });
    assert.equal(hit.matches, true, JSON.stringify(hit));
    await ok('POST', `/api/auto/rules/${rule.id}/run`, { recordIds: [bandung] });
    const moved = await row(bandung);
    assert.equal(moved.regionCode, '35.78');
    assert.equal(moved.customAttrs.kota, 'Kota Surabaya');
    assert.equal(moved.customAttrs.alamat, 'Jl. Dago 2');
  });
});

describe('formulir percakapan (Simulator)', () => {
  test('kode pos → pilih nomor → tersimpan di data & kontak', async () => {
    const form = await ok('POST', '/api/automation/forms', {
      name: 'Alamat uji',
      kind: 'registration',
      fields: [{ key: 'wilayah', label: 'Wilayah Anda', type: 'region', required: true }],
      confirmText: 'Cek data',
      doneText: 'Tercatat',
    });
    await ok('POST', '/api/automation/flows', {
      name: 'Uji alamat',
      trigger: { type: 'keyword', match: { mode: 'contains', keywords: ['daftaralamat'] } },
      startNodeId: 'f',
      nodes: [{ id: 'f', type: 'form', formId: form.id }],
    });
    const phone = '628999000111';
    const outbound = async () => [...(await db.execute<{ body: string }>(sql`select m.body from messages m join conversations c on c.id = m.conversation_id where c.workspace_id = ${ws} and m.direction = 'out' order by m.created_at`))].map((m) => m.body ?? '');
    const say = async (text: string, expect: RegExp) => {
      const before = (await outbound()).length;
      await ok('POST', '/api/simulator/inbound', { channelId: sim, phone, name: 'Pelanggan uji', text });
      for (let i = 0; i < 80; i++) {
        const fresh = (await outbound()).slice(before);
        const hit = fresh.find((b) => expect.test(b));
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.fail(`tidak ada balasan ${expect} untuk "${text}": ${JSON.stringify((await outbound()).slice(before))}`);
    };
    await say('daftaralamat', /Wilayah Anda\?/);
    await say('00000', /Kode pos tidak ditemukan/);
    const { villages } = await ok('GET', '/api/regions/postal/40614');
    assert.ok(villages.length > 1);
    const list = await say('40614', /Pilih wilayah/);
    await say('99', /balas dengan nomor/);
    const chosen = villages[1];
    const n = list.split('\n').find((l) => l.includes(chosen.label))!.split('.')[0]!;
    await say(n, new RegExp(`Wilayah Anda: ${chosen.name},`));
    await say('ya', /Tercatat/);
    const [rec] = await db.select().from(serviceRecords).where(eq(serviceRecords.workspaceId, ws));
    const picked = rec!.data.wilayah_kode as string;
    assert.match(picked, /^32\.73\.\d{2}\.\d{4}$/);
    assert.match(rec!.data.wilayah as string, /Kota Bandung, Jawa Barat 40614$/);
    const [c] = await db.select().from(contacts).where(sql`workspace_id = ${ws} and phone = ${phone}`);
    assert.equal(c!.regionCode, picked);
  });
});
