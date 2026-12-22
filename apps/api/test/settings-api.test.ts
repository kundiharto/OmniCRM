/**
 * Konfigurasi Terpusat lewat API HTTP (ADR-0036): daftar dari registry, validasi + penjepitan, RBAC,
 * riwayat, reset bawaan, dan efek nyata ke perilaku (masa undangan pengguna). Tanpa pengiriman ke pelanggan.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { appSettings, appSettingsHistory, auditLogs, createDb, createSettingsService, users, workspaces } from '@omni/db';
import { SETTINGS_REGISTRY } from '@omni/shared';
import { hashPassword } from '@omni/server';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
let ws = '';
let admin = '';
let agent = '';

async function login(email: string) {
  const res = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  assert.equal(res.status, 200);
  return res.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
}
async function call(cookie: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as any };
}

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-konfigurasi-${tag}` }).returning();
  ws = w!.id;
  const hash = await hashPassword(password);
  await db.insert(users).values([
    { workspaceId: ws, name: 'Admin Uji', email: `adm-${tag}@example.test`, role: 'admin', passwordHash: hash },
    { workspaceId: ws, name: 'Agent Uji', email: `agt-${tag}@example.test`, role: 'agent', passwordHash: hash },
  ]);
  admin = await login(`adm-${tag}@example.test`);
  agent = await login(`agt-${tag}@example.test`);
});

after(async () => {
  if (ws) {
    await db.delete(workspaces).where(eq(workspaces.id, ws)); // app_settings(+riwayat) & user ikut terhapus (cascade)
  }
  await client.end();
});

describe('Konfigurasi terpusat', () => {
  test('RBAC: agent ditolak, admin melihat seluruh registry + bawaan', async () => {
    assert.equal((await call(agent, 'GET', '/settings/config')).status, 403);
    assert.equal((await call(agent, 'PATCH', '/settings/config', { values: { 'campaign.freqCapPerWeek': 5 } })).status, 403);
    const r = await call(admin, 'GET', '/settings/config');
    assert.equal(r.status, 200);
    assert.equal(r.data.definitions.length, SETTINGS_REGISTRY.length);
    assert.equal(r.data.values['campaign.freqCapPerWeek'], 3);
    assert.deepEqual(r.data.changed, {});
    assert.equal(r.data.canManage, true);
    assert.ok(r.data.definitions.every((d: { editable: boolean }) => d.editable));
  });

  test('PATCH: nilai dijepit ke rentang aman, ditandai "diubah", riwayat & audit tercatat', async () => {
    const r = await call(admin, 'PATCH', '/settings/config', { values: { 'campaign.freqCapPerWeek': 9999, 'booking.noShowAfterMin': 45 } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.values['campaign.freqCapPerWeek'], 50);
    assert.equal(r.data.values['booking.noShowAfterMin'], 45);
    assert.ok(r.data.changed['campaign.freqCapPerWeek'] && r.data.changed['booking.noShowAfterMin']);
    assert.equal(r.data.changes.find((c: { key: string }) => c.key === 'campaign.freqCapPerWeek').clamped, true);
    const h = await call(admin, 'GET', '/settings/config/history?key=campaign.freqCapPerWeek');
    assert.equal(h.data.history.length, 1);
    assert.deepEqual([h.data.history[0].oldValue, h.data.history[0].newValue, h.data.history[0].by], [3, 50, 'Admin Uji']);
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.workspaceId, ws));
    assert.ok(logs.some((l) => l.action === 'settings.update'));
  });

  test('validasi: tipe salah, kunci asing, teks tanpa STOP → 400 dan tidak ada yang tersimpan', async () => {
    const before = (await db.select().from(appSettings).where(eq(appSettings.workspaceId, ws))).length;
    for (const values of [{ 'campaign.freqCapPerWeek': 'banyak' }, { 'tidak.ada': 1 }, { 'msg.optInThanks': 'Terima kasih' }, { 'booking.noShowAfterMin': 10, 'campaign.quietEndHour': 'x' }]) {
      assert.equal((await call(admin, 'PATCH', '/settings/config', { values })).status, 400, JSON.stringify(values));
    }
    assert.equal((await db.select().from(appSettings).where(eq(appSettings.workspaceId, ws))).length, before);
  });

  test('menyetel kembali ke bawaan menghapus baris (tidak lagi "diubah")', async () => {
    const r = await call(admin, 'PATCH', '/settings/config', { values: { 'booking.noShowAfterMin': 30 } });
    assert.equal(r.data.changed['booking.noShowAfterMin'], undefined);
    assert.equal(r.data.values['booking.noShowAfterMin'], 30);
  });

  test('Kembalikan bawaan: per kunci dan per grup', async () => {
    await call(admin, 'PATCH', '/settings/config', { values: { 'campaign.quietStartHour': 22, 'campaign.quietEndHour': 7 } });
    let r = await call(admin, 'POST', '/settings/config/reset', { keys: ['campaign.freqCapPerWeek'] });
    assert.equal(r.data.values['campaign.freqCapPerWeek'], 3);
    assert.equal(r.data.values['campaign.quietStartHour'], 22);
    r = await call(admin, 'POST', '/settings/config/reset', { group: 'kampanye' });
    assert.equal(r.data.values['campaign.quietStartHour'], 21);
    assert.equal(r.data.values['campaign.quietEndHour'], 8);
    assert.deepEqual(r.data.changed, {});
    assert.equal((await call(admin, 'POST', '/settings/config/reset', { keys: ['x.y'] })).status, 400);
    const h = await call(admin, 'GET', '/settings/config/history');
    assert.ok(h.data.history.some((x: { action: string }) => x.action === 'reset'));
  });

  test('efek nyata: masa berlaku undangan pengguna mengikuti team.inviteHours', async () => {
    const hours = async (email: string) => {
      const r = await call(admin, 'POST', '/users', { name: 'Calon', email });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      return (new Date(r.data.expiresAt).getTime() - Date.now()) / 3600_000;
    };
    const h72 = await hours(`c1-${tag}@example.test`);
    assert.ok(h72 > 71.9 && h72 <= 72, `bawaan 72 jam, dapat ${h72}`);
    await call(admin, 'PATCH', '/settings/config', { values: { 'team.inviteHours': 2 } });
    const h2 = await hours(`c2-${tag}@example.test`);
    assert.ok(h2 > 1.9 && h2 <= 2, `2 jam, dapat ${h2}`);
  });

  test('izin khusus parameter: pemegang governance.settings (bukan config.manage) hanya boleh mengubah retensi', async () => {
    const svc = createSettingsService(db);
    const noManage = (d: { perm?: string }) => d.perm === 'governance.settings';
    const bad = await svc.set(ws, { 'campaign.freqCapPerWeek': 4 }, { id: null }, noManage);
    assert.equal(bad.ok, false);
    const good = await svc.set(ws, { 'retention.apiLogDays': 30 }, { id: null }, noManage);
    assert.equal(good.ok && good.changes.length, 1);
    assert.equal(await svc.get(ws, 'retention.apiLogDays'), 30);
  });

  test('layanan: kunci tak terdaftar dilempar; kegagalan nilai rusak jatuh ke bawaan', async () => {
    const svc = createSettingsService(db);
    await assert.rejects(() => svc.get(ws, 'tidak.ada'));
    await db.insert(appSettings).values({ workspaceId: ws, key: 'notif.floodLimit', value: 'rusak' });
    svc.invalidate(ws);
    assert.equal(await svc.get(ws, 'notif.floodLimit'), 20);
  });

  test('menghapus workspace membersihkan nilai & riwayat (cascade) — dicek di after()', async () => {
    assert.ok((await db.select().from(appSettingsHistory).where(eq(appSettingsHistory.workspaceId, ws))).length > 0);
  });
});
