/** Pesan API yang membawa petunjuk bisa diklik (ADR-0034), terhadap API dev yang sedang berjalan. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { channels } from '@omni/db';
import { harness } from './calendar-helpers.ts';

const h = harness('petunjuk');
const { db, state, ok, call } = h;
const makeType = async (extra: Record<string, unknown>) => (await ok('POST', '/calendar/event-types', { name: 'Uji petunjuk', kind: 'online', meetingProvider: 'none', ...extra })).id as string;

before(() => h.setup());
after(() => h.teardown());

describe('respons error membawa hint', () => {
  test('jenis acara tanpa anggota → aksi gabung & ubah', async () => {
    const typeId = await makeType({ hostIds: [] });
    const r = await call('POST', '/calendar/links', { eventTypeId: typeId, contactId: await h.newContact() });
    assert.equal(r.status, 409);
    assert.equal(r.data.error, 'Jenis acara ini belum punya anggota tim yang aktif.');
    assert.equal(r.data.hint.code, 'calendar.type_no_host');
    assert.deepEqual(r.data.hint.actions[0].params, { typeId });
    assert.equal(r.data.hint.actions[0].run, 'calendar.join_type');
    assert.equal(r.data.hint.actions[1].to, `/calendar/types?do=edit-type&id=${typeId}`);
  });
  test('jenis acara nonaktif → aksi aktifkan, juga saat membuat booking', async () => {
    const typeId = await makeType({ hostIds: [state.users.admin], active: false });
    const r = await call('POST', '/calendar/bookings', { eventTypeId: typeId, contactId: await h.newContact(), start: h.when(3, '10:00') });
    assert.equal(r.status, 409);
    assert.equal(r.data.hint.code, 'calendar.type_inactive');
  });
  test('WhatsApp belum terhubung → aksi hubungkan', async () => {
    const [ch] = await db.insert(channels).values({ workspaceId: state.ws, type: 'wa_baileys', name: 'WA uji', connStatus: 'disconnected', settings: {}, active: false }).returning();
    const r = await call('POST', `/channels/${ch!.id}/wa`, { op: 'myProfile' });
    assert.equal(r.status, 409, JSON.stringify(r.data));
    assert.equal(r.data.hint.code, 'channel.wa_disconnected');
    assert.deepEqual(r.data.hint.actions[0].params, { channelId: ch!.id });
    await db.delete(channels).where(eq(channels.id, ch!.id));
  });
  test('tanpa sumber AI → tautan tambah sumber', async () => {
    const r = await call('POST', '/ai/simulations/messages', { text: 'Halo' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.unavailable, true);
    assert.equal(r.data.hint.code, 'ai.no_source');
    assert.ok(r.data.hint.actions[0].to.startsWith('/ai/'));
  });
  test('aksi otomatis tanpa aksi tidak bisa diaktifkan → tautan ke editornya', async () => {
    const rule = await ok('POST', '/auto/rules', { name: 'Uji petunjuk', model: 'contacts', trigger: 'manual', actions: [] });
    const r = await call('POST', `/auto/rules/${rule.id}/toggle`, { active: true });
    assert.equal(r.status, 400);
    assert.equal(r.data.hint.actions[0].to, `/automation/actions?do=edit-rule&id=${rule.id}`);
  });
  test('error tanpa petunjuk tidak berubah bentuk', async () => {
    const r = await call('GET', '/calendar/bookings/00000000-0000-0000-0000-000000000000');
    assert.equal(r.status, 404);
    assert.equal('hint' in r.data, false);
  });
});
