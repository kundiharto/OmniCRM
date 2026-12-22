/** API publik baca-saja (deals/tasks/orders/bookings/tickets) & retensi opsional — hanya pada workspace uji (ADR-0041). */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { createDb, tasks, tickets, users, workspaces } from '@omni/db';
import { hashPassword } from '@omni/server';
import { bullConnection, redis, settings } from '../src/context.ts';
import { purgeOptionalRetention } from '../src/services/ops.ts';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
let ws = '';
let admin = '';
let userId = '';

async function call(cookie: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as any };
}

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-extra-${tag}` }).returning();
  ws = w!.id;
  const [u] = await db.insert(users).values({ workspaceId: ws, name: 'Admin Uji', email: `adm-${tag}@example.test`, role: 'admin', passwordHash: await hashPassword(password) }).returning();
  userId = u!.id;
  const res = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `adm-${tag}@example.test`, password }) });
  admin = res.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
});
after(async () => {
  if (ws) await db.delete(workspaces).where(eq(workspaces.id, ws));
  await client.end();
  redis.disconnect();
  bullConnection.disconnect();
  // services/ops.ts membuka koneksi yang menahan proses; keluarkan paksa setelah laporan tes terkirim
  setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref();
});

describe('API publik data bisnis', () => {
  test('scope ditegakkan; kolom hanya yang aman; terisolasi per workspace', async () => {
    await db.insert(tickets).values({ workspaceId: ws, seq: 1, title: `Tiket ${tag}`, status: 'open', priority: 'normal', category: 'lainnya', source: 'manual', createdBy: userId } as never).catch(() => undefined);
    const k = await call(admin, 'POST', '/api-keys', { name: `uji-${tag}`, scopes: ['tickets:read', 'tasks:read'] });
    assert.equal(k.status, 200, JSON.stringify(k.data).slice(0, 200));
    const key = k.data.key as string;
    const pub = (p: string) => fetch(`${BASE}/public/v1${p}`, { headers: { authorization: `Bearer ${key}` } });
    const t = await pub('/tickets');
    assert.equal(t.status, 200);
    const body = (await t.json()) as { items: Record<string, unknown>[] };
    assert.ok(Array.isArray(body.items));
    for (const it of body.items) assert.ok(!('description' in it) && !('workspaceId' in it), 'tanpa kolom internal');
    assert.equal((await pub('/tasks')).status, 200);
    for (const p of ['/orders', '/deals', '/bookings']) assert.equal((await pub(p)).status, 403, `${p} tanpa scope`);
    assert.equal((await fetch(`${BASE}/public/v1/tickets`)).status, 401);
  });
});

describe('retensi opsional', () => {
  test('mati secara bawaan (0); bila diaktifkan hanya menghapus yang melewati batas & berstatus selesai', async () => {
    const old = new Date(Date.now() - 30 * 86400_000);
    const [oldDone] = await db.insert(tasks).values({ workspaceId: ws, title: 'lama selesai', status: 'done', doneAt: old, createdBy: userId } as never).returning();
    const [newDone] = await db.insert(tasks).values({ workspaceId: ws, title: 'baru selesai', status: 'done', doneAt: new Date(), createdBy: userId } as never).returning();
    const [oldOpen] = await db.insert(tasks).values({ workspaceId: ws, title: 'lama terbuka', status: 'open', createdBy: userId } as never).returning();
    assert.deepEqual(await purgeOptionalRetention(ws), {}, 'bawaan 0 = tidak menghapus apa pun');
    // set lewat instance proses ini agar cache konfigurasi (15 dtk) ikut diperbarui
    await settings.set(ws, { 'retention.tasksDoneDays': 7 }, { id: userId, name: 'Uji' });
    const r = await purgeOptionalRetention(ws);
    assert.equal(r.tasks, 1);
    const left = (await db.select({ id: tasks.id }).from(tasks).where(eq(tasks.workspaceId, ws))).map((x) => x.id);
    assert.ok(!left.includes(oldDone!.id) && left.includes(newDone!.id) && left.includes(oldOpen!.id));
  });
});
