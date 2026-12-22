/** Kesehatan izin & peninjauan izin baru lewat API HTTP (ADR-0041). Data uji dibersihkan. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { auditLogs, createDb, notifications, roles, users, workspaces } from '@omni/db';
import { FEATURES } from '@omni/shared';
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
const setKnown = (drop: string[]) =>
  db.execute(sql`update workspaces set settings = jsonb_set(settings, '{permissionReview,known}', (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_array_elements_text(settings->'permissionReview'->'known') k where not (${JSON.stringify(drop)}::jsonb ? k))) where id = ${ws}`);

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-fitur-${tag}` }).returning();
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
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await client.end();
});

describe('Kesehatan izin & integrasi + peninjauan izin baru', () => {
  test('RBAC: agent ditolak di semua endpoint', async () => {
    for (const [m, p] of [['GET', '/system/health'], ['POST', '/system/health/resync'], ['GET', '/org/permission-review'], ['POST', '/org/permission-review/ack']] as const)
      assert.equal((await call(agent, m, p, m === 'POST' ? { keys: 'all' } : undefined)).status, 403, p);
  });

  test('laporan kesehatan: struktur & jumlah fitur sesuai registry', async () => {
    const r = await call(admin, 'GET', '/system/health');
    assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300));
    assert.equal(r.data.totals.features, FEATURES.length);
    assert.ok(Array.isArray(r.data.findings) && r.data.matrix.length > 5);
    assert.deepEqual(r.data.findings.filter((f: { id: string }) => f.id === 'perm-module-unowned' || f.id === 'table-unowned'), []);
  });

  test('workspace baru: tanpa izin tertunda; izin baru → tertunda, admin dinotifikasi, peran kustom tidak mendapat', async () => {
    assert.deepEqual((await call(admin, 'GET', '/org/permission-review')).data.pending, []);
    const custom = await call(admin, 'POST', '/org/roles', { name: `Kustom ${tag}`, description: null, baseRole: 'agent', level: 10, permissions: ['inbox.view'], dataScope: 'own', includeUnassigned: true, channelAccess: 'assigned', channelIds: [], maskedFields: [] });
    assert.equal(custom.status, 200, JSON.stringify(custom.data));
    await setKnown(['calendar.manage', 'tasks.view_team']); // seolah-olah izin ini baru ditambahkan di kode
    const sync = await call(admin, 'POST', '/system/health/resync', {});
    assert.deepEqual(sync.data.added.sort(), ['calendar.manage', 'tasks.view_team']);
    const p = (await call(admin, 'GET', '/org/permission-review')).data.pending as { key: string; holders: string[]; customWithout: number }[];
    assert.equal(p.length, 2);
    assert.ok(p.every((x) => x.holders.includes('Admin') && !x.holders.some((h) => h.startsWith('Kustom')) && x.customWithout >= 1));
    const n = await db.select().from(notifications).where(eq(notifications.workspaceId, ws));
    assert.ok(n.some((x) => x.type === 'permission.new'));
    assert.equal((await call(admin, 'GET', '/system/health')).data.findings.find((f: { id: string }) => f.id === 'perm-review-pending')?.level, 'warn');
  });

  test('terapkan bawaan hanya ke peran sistem yang diubah; kustom tak tersentuh; lalu ditandai ditinjau', async () => {
    const list = (await call(admin, 'GET', '/org/roles')).data.roles as { id: string; system: string | null; permissions: string[]; name: string }[];
    const sup = list.find((r) => r.system === 'supervisor')!;
    const custom = list.find((r) => r.name.startsWith('Kustom'))!;
    await call(admin, 'PUT', `/org/roles/${sup.id}`, { ...sup, permissions: sup.permissions.filter((x) => x !== 'calendar.manage' && x !== 'tasks.view_team') });
    const before = (await call(admin, 'GET', '/org/permission-review')).data.pending as { fixable: { name: string }[] }[];
    assert.ok(before.every((x) => x.fixable.some((f) => f.name === 'Supervisor')));
    const r = await call(admin, 'POST', '/org/permission-review/apply-defaults', { keys: ['calendar.manage', 'tasks.view_team'] });
    assert.equal(r.status, 200);
    const after2 = (await call(admin, 'GET', '/org/roles')).data.roles as typeof list;
    assert.ok(after2.find((x) => x.id === sup.id)!.permissions.includes('calendar.manage'));
    assert.ok(!after2.find((x) => x.id === custom.id)!.permissions.includes('calendar.manage'));
    assert.equal((await call(admin, 'POST', '/org/permission-review/ack', { keys: ['calendar.manage'] })).data.acknowledged, 1);
    assert.equal((await call(admin, 'POST', '/org/permission-review/ack', { keys: 'all' })).data.acknowledged, 1);
    assert.deepEqual((await call(admin, 'GET', '/org/permission-review')).data.pending, []);
  });

  test('kunci izin usang terdeteksi & dibersihkan tanpa mengubah akses lain', async () => {
    await db.execute(sql`update roles set permissions = permissions || '["bogus.perm"]'::jsonb where workspace_id = ${ws} and key is null`);
    const h = await call(admin, 'GET', '/system/health');
    const f = h.data.findings.find((x: { id: string }) => x.id === 'role-stale-perms');
    assert.ok(f?.fix);
    assert.equal((await call(admin, 'POST', '/system/health/fix', { id: 'clean_stale_permissions' })).data.changed, 1);
    const [r] = await db.select().from(roles).where(sql`${roles.workspaceId} = ${ws} and ${roles.key} is null`);
    assert.deepEqual(r!.permissions, ['inbox.view']);
  });

  test('celah ditutup: audit otomatis, ekspor CSV berizin, filter segmen booking', async () => {
    const t = await call(admin, 'POST', '/tasks', { title: `Uji audit ${tag}` });
    assert.equal(t.status, 200, JSON.stringify(t.data));
    await new Promise((r) => setTimeout(r, 400));
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.workspaceId, ws));
    assert.ok(logs.some((l) => l.action === 'tasks.create_or_act'), 'audit otomatis tugas');
    assert.ok(!JSON.stringify(logs.map((l) => l.meta)).includes('Uji audit'), 'isi permintaan tidak ikut dicatat');
    for (const p of ['/tickets/export', '/orders/export', '/calendar/bookings/export']) {
      assert.equal((await call(agent, 'GET', p)).status, 403, `${p} agent`);
      const res = await fetch(`${BASE}/api${p}`, { headers: { cookie: admin } });
      assert.equal(res.status, 200, p);
      assert.match(res.headers.get('content-type') ?? '', /text\/csv/);
    }
    const seg = await call(admin, 'POST', '/segments/preview', { neverBooked: true });
    assert.equal(seg.status, 200, JSON.stringify(seg.data));
    assert.equal((await call(admin, 'POST', '/segments/preview', { bookedWithinDays: 30 })).data.count, 0);
  });

  test('perbaikan-diri: otomatis hanya risiko rendah; sedang perlu admin; pengecualian & permintaan dicatat', async () => {
    // 1) risiko rendah diperbaiki sendiri oleh pemeriksaan harian
    await db.execute(sql`update roles set permissions = permissions || '["bogus.perm2"]'::jsonb where workspace_id = ${ws} and key is null`);
    const run = await call(admin, 'POST', '/system/health/run', {});
    assert.equal(run.status, 200, JSON.stringify(run.data));
    const [r] = await db.select().from(roles).where(sql`${roles.workspaceId} = ${ws} and ${roles.key} is null`);
    assert.ok(!r!.permissions!.includes('bogus.perm2'), 'kunci usang dibersihkan otomatis');
    let h = (await call(admin, 'GET', '/system/health')).data;
    assert.ok(h.autoFixed.length >= 1);
    // 2) risiko sedang tidak otomatis: retensi tetap mati sampai admin menyetujui
    const off = h.findings.find((f: { id: string }) => f.id === 'retention-off');
    assert.equal(off?.risk, 'medium');
    assert.equal((await call(admin, 'POST', '/system/health/fix', { id: 'enable_retention' })).status, 200);
    h = (await call(admin, 'GET', '/system/health')).data;
    assert.ok(!h.findings.some((f: { id: string }) => f.id === 'retention-off'));
    // 3) pengecualian "sengaja" menyembunyikan temuan & bisa dipulihkan
    await setKnown(['calendar.manage']);
    await call(admin, 'POST', '/system/health/resync', {});
    assert.ok((await call(admin, 'GET', '/system/health')).data.findings.some((f: { id: string }) => f.id === 'perm-review-pending'));
    assert.equal((await call(admin, 'POST', '/system/health/dismiss', { id: 'perm-review-pending', note: 'Ditinjau minggu depan' })).status, 200);
    h = (await call(admin, 'GET', '/system/health')).data;
    assert.ok(!h.findings.some((f: { id: string }) => f.id === 'perm-review-pending') && h.dismissed.length === 1);
    await call(admin, 'POST', '/system/health/restore', { id: 'perm-review-pending' });
    assert.ok((await call(admin, 'GET', '/system/health')).data.findings.some((f: { id: string }) => f.id === 'perm-review-pending'));
    // 4) permintaan perbaikan untuk pengembang: idempoten per kunci, bisa ditandai selesai
    const a = await call(admin, 'POST', '/system/health/requests', { key: 'gap:uji.audit', title: 'Uji', text: 'Perbaiki X' });
    const b = await call(admin, 'POST', '/system/health/requests', { key: 'gap:uji.audit', title: 'Uji', text: 'Perbaiki X' });
    assert.equal(a.data.id, b.data.id);
    assert.equal((await call(admin, 'PATCH', `/system/health/requests/${a.data.id}`, { done: true })).status, 200);
    assert.equal((await call(agent, 'POST', '/system/health/requests', { key: 'k', title: 't', text: 'x' })).status, 403);
    assert.equal((await call(agent, 'POST', '/system/health/fix', { id: 'enable_retention' })).status, 403);
  });
});
