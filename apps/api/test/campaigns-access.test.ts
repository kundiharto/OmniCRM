/**
 * Uji hak akses kampanye, sequence, dan Status WhatsApp per channel terhadap API dev yang sedang berjalan.
 * Memakai dua workspace sementara berisi channel Simulator; kampanye tidak punya penerima, jadi tidak ada kiriman.
 *   npm run test:campaigns
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { eq, inArray } from 'drizzle-orm';
import { campaigns, channelMembers, channels, contacts, createDb, roles, sequenceEnrollments, sequences, statusPosts, users, workspaces } from '@omni/db';
import { hashPassword } from '@omni/server';
import { defaultPermissions } from '@omni/shared';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
const at = new Date(Date.now() + 7 * 86_400_000);
const range = `from=${new Date(at.getTime() - 3600_000).toISOString()}&to=${new Date(at.getTime() + 3600_000).toISOString()}`;

let ws = '', otherWs = '';
let own = '', closed = '', foreign = ''; // channel
let mine = '', theirs = '', alien = ''; // kampanye
let staff = '', admin = ''; // cookie

async function call(cookie: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as any, headers: res.headers };
}
const channel = async (workspaceId: string, name: string) => (await db.insert(channels).values({ workspaceId, type: 'simulator', name, connStatus: 'connected', settings: {} }).returning())[0]!.id;
const campaign = async (workspaceId: string, channelId: string, name: string, status = 'draft') => (await db.insert(campaigns).values({ workspaceId, channelId, name, body: 'Halo', status, scheduledAt: at }).returning())[0]!.id;
const row = async (id: string) => (await db.select().from(campaigns).where(eq(campaigns.id, id)))[0]!;
async function login(name: string, role: 'admin' | 'agent', roleId?: string) {
  const email = `kampanye-${name}-${tag}@example.test`;
  const [u] = await db.insert(users).values({ workspaceId: ws, name, email, role, roleId, passwordHash: await hashPassword(password) }).returning();
  const r = await call('', 'POST', '/auth/login', { email, password });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { id: u!.id, cookie: r.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ') };
}

describe('Hak akses kampanye, sequence, dan status per channel', () => {
  before(async () => {
    const made = await db.insert(workspaces).values([{ name: `__uji-kampanye-${tag}` }, { name: `__uji-kampanye-lain-${tag}` }]).returning();
    [ws, otherWs] = made.map((w) => w.id) as [string, string];
    own = await channel(ws, 'Milik staf');
    closed = await channel(ws, 'Tertutup');
    foreign = await channel(otherWs, 'Workspace lain');
    mine = await campaign(ws, own, 'Milik');
    theirs = await campaign(ws, closed, 'Tertutup');
    alien = await campaign(otherWs, foreign, 'Asing');
    await db.insert(statusPosts).values([own, closed].map((channelId) => ({ workspaceId: ws, channelId, kind: 'text', text: channelId, scheduledAt: at, status: 'cancelled' })));
    const [r] = await db.insert(roles).values({ workspaceId: ws, name: `kampanye-${tag}`, baseRole: 'agent', permissions: [...new Set([...defaultPermissions('agent'), 'campaigns.view', 'campaigns.manage', 'campaigns.enroll'])] as any, channelAccess: 'assigned' }).returning();
    const s = await login('staf', 'agent', r!.id);
    await db.insert(channelMembers).values({ channelId: own, userId: s.id });
    staff = s.cookie;
    admin = (await login('admin', 'admin')).cookie;
  });
  after(async () => {
    await db.delete(workspaces).where(inArray(workspaces.id, [ws, otherWs].filter(Boolean)));
    await client.end();
  });

  test('daftar dan kalender hanya memuat channel yang boleh diakses', async () => {
    const ids = async (c: string) => (await call(c, 'GET', '/campaigns')).data.map((x: any) => x.id).sort();
    assert.deepEqual(await ids(staff), [mine]);
    assert.deepEqual(await ids(admin), [mine, theirs].sort());
    const items = async (c: string) => (await call(c, 'GET', `/campaigns-calendar?${range}`)).data.items as { type: string; id: string; title: string }[];
    const seen = await items(staff);
    assert.deepEqual(seen.filter((i) => i.type === 'campaign').map((i) => i.id), [mine]);
    assert.deepEqual(seen.filter((i) => i.type === 'status').map((i) => i.title), [own]);
    assert.equal((await items(admin)).length, 4);
  });

  const attempts: [string, string, unknown?][] = [['GET', ''], ['PATCH', '', { name: 'Diubah' }], ['POST', '/schedule', {}], ['POST', '/pause'], ['POST', '/resume'], ['POST', '/cancel'], ['DELETE', '']];
  test('channel tertutup ditolak 403 dan workspace lain 404, tanpa mengubah data', async () => {
    for (const [id, want] of [[theirs, 403], [alien, 404]] as const) {
      // Status dibuat memenuhi syarat tiap aksi, agar yang menolak benar-benar hak aksesnya
      for (const [method, path, body] of attempts) {
        const status = path === '/pause' ? 'running' : path === '/resume' ? 'paused' : 'draft';
        await db.update(campaigns).set({ status }).where(eq(campaigns.id, id));
        const before = await row(id);
        assert.equal((await call(staff, method, `/campaigns/${id}${path}`, body)).status, want, `${method} ${path}`);
        assert.deepEqual(await row(id), before, `${method} ${path} tidak mengubah kampanye`);
      }
    }
  });

  test('kampanye tidak bisa dibuat di atau dipindahkan ke channel yang tidak boleh diakses', async () => {
    for (const channelId of [closed, foreign]) {
      assert.equal((await call(staff, 'PATCH', `/campaigns/${mine}`, { channelId })).status, 403);
      assert.equal((await call(staff, 'POST', '/campaigns', { name: 'x', body: 'Halo', channelId, audience: { type: 'contacts' } })).status, 403);
    }
    assert.equal((await call(admin, 'PATCH', `/campaigns/${mine}`, { channelId: foreign })).status, 403, 'admin pun tidak bisa memakai channel workspace lain');
    assert.equal((await row(mine)).channelId, own);
  });

  test('pemilik akses tetap bisa mengelola kampanyenya', async () => {
    const good = async (method: string, path: string, body?: unknown) => { const r = await call(staff, method, `/campaigns/${mine}${path}`, body); assert.equal(r.status, 200, `${method} ${path} ${JSON.stringify(r.data)}`); return r.data; };
    assert.equal((await good('GET', '')).id, mine);
    await good('PATCH', '', { name: 'Nama baru', channelId: own });
    assert.equal((await row(mine)).name, 'Nama baru');
    await good('POST', '/schedule', { scheduledAt: at.toISOString() });
    await good('POST', '/pause');
    await good('POST', '/cancel');
    await good('DELETE', '');
  });

  const steps = [{ delayHours: 24, body: 'Halo' }];
  test('sequence: daftar, ubah, hapus, dan pendaftaran mengikuti hak channel', async () => {
    const seq = async (workspaceId: string, channelId: string) => (await db.insert(sequences).values({ workspaceId, channelId, name: 'Uji', steps }).returning())[0]!.id;
    const [a, b, c] = [await seq(ws, own), await seq(ws, closed), await seq(otherWs, foreign)];
    const [contact] = await db.insert(contacts).values({ workspaceId: ws, name: 'Budi', phone: `62800${Date.now()}`.slice(0, 14) }).returning();
    const body = { name: 'Diubah', channelId: own, steps };
    const get = async (id: string) => (await db.select().from(sequences).where(eq(sequences.id, id)))[0]!;

    assert.deepEqual((await call(staff, 'GET', '/sequences')).data.map((x: any) => x.id), [a]);
    assert.equal((await call(admin, 'GET', '/sequences')).data.length, 2);
    for (const [id, want] of [[b, 403], [c, 404]] as const) {
      const was = await get(id);
      for (const [method, path, data] of [['PUT', '', body], ['POST', '/enroll', { contactIds: [contact!.id] }], ['GET', '/enrollments'], ['DELETE', '']] as [string, string, unknown?][]) {
        assert.equal((await call(staff, method, `/sequences/${id}${path}`, data)).status, want, `${method} ${path}`);
      }
      assert.deepEqual(await get(id), was);
      assert.equal((await db.select().from(sequenceEnrollments).where(eq(sequenceEnrollments.sequenceId, id))).length, 0);
    }
    for (const channelId of [closed, foreign]) {
      assert.equal((await call(staff, 'POST', '/sequences', { ...body, channelId })).status, 403);
      assert.equal((await call(staff, 'PUT', `/sequences/${a}`, { ...body, channelId })).status, 403);
    }
    assert.equal((await call(admin, 'POST', '/sequences', { ...body, channelId: foreign })).status, 403, 'admin pun tidak bisa memakai channel workspace lain');

    assert.equal((await call(staff, 'PUT', `/sequences/${a}`, body)).data.name, 'Diubah');
    const enroll = await call(admin, 'POST', `/sequences/${a}/enroll`, { contactIds: [contact!.id] });
    assert.equal(enroll.data.enrolled, 1);
    assert.equal((await call(staff, 'GET', `/sequences/${a}/enrollments`)).data.length, 1);
    assert.equal((await call(staff, 'DELETE', `/sequences/${a}`)).status, 200);
  });

  test('Status WhatsApp: daftar, buat, dan batal mengikuti hak channel', async () => {
    const post = async (workspaceId: string, channelId: string) => (await db.insert(statusPosts).values({ workspaceId, channelId, kind: 'text', text: 'Uji', scheduledAt: at, status: 'scheduled' }).returning())[0]!.id;
    const [a, b, c] = [await post(ws, own), await post(ws, closed), await post(otherWs, foreign)];
    const status = async (id: string) => (await db.select().from(statusPosts).where(eq(statusPosts.id, id)))[0]!.status;

    const seen = (await call(staff, 'GET', '/status-posts')).data as { channelId: string }[];
    assert.deepEqual([...new Set(seen.map((p) => p.channelId))], [own]);
    const body = { kind: 'text', text: 'Halo', scheduledAt: at.toISOString() };
    assert.equal((await call(staff, 'POST', '/status-posts', { ...body, channelId: closed })).status, 403);
    assert.equal((await call(staff, 'POST', '/status-posts', { ...body, channelId: foreign })).status, 404);
    assert.equal((await call(staff, 'POST', '/status-posts', { ...body, channelId: own })).status, 400, 'lolos hak akses, lalu ditolak karena Simulator tidak punya Status');
    assert.equal((await call(staff, 'POST', `/status-posts/${b}/cancel`)).status, 403);
    assert.equal((await call(staff, 'POST', `/status-posts/${c}/cancel`)).status, 404);
    assert.deepEqual([await status(b), await status(c)], ['scheduled', 'scheduled']);
    assert.equal((await call(staff, 'POST', `/status-posts/${a}/cancel`)).status, 200);
    assert.equal(await status(a), 'cancelled');
  });
});
