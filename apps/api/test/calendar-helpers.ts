/** Perkakas bersama uji Smart Calendar: workspace sementara + channel Simulator, dihapus setelah selesai. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { channelMembers, channels, contactIdentities, contacts, conversations, createDb, roles, users, workspaces } from '@omni/db';
import { createRedis, hashPassword } from '@omni/server';
import { addDays, localDate, zonedToUtc } from '@omni/shared';

export const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
export const TZ = 'Asia/Jakarta';

export function harness(label: string) {
  const { db, client } = createDb();
  const redis = createRedis();
  const tag = randomBytes(4).toString('hex');
  const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
  const state = { ws: '', sim: '', users: {} as Record<string, string>, cookies: {} as Record<string, string> };

  async function call(method: string, path: string, body?: unknown, as = 'admin') {
    const res = await fetch(`${BASE}/api${path}`, {
      method,
      redirect: 'manual',
      headers: { cookie: state.cookies[as] ?? '', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: any = text;
    try {
      data = JSON.parse(text);
    } catch {
      /* bukan JSON */
    }
    return { status: res.status, data, headers: res.headers };
  }
  async function ok(method: string, path: string, body?: unknown, as = 'admin') {
    const r = await call(method, path, body, as);
    assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${JSON.stringify(r.data).slice(0, 400)}`);
    return r.data;
  }

  /** `key` dipakai sebagai nama user & nama sesi. */
  async function addUser(key: string, role: 'admin' | 'agent', extra: Partial<typeof users.$inferInsert> = {}) {
    const days = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [String(d), ['08:00', '20:00'] as [string, string]]));
    const [u] = await db
      .insert(users)
      .values({ workspaceId: state.ws, name: key, email: `${key}-${tag}@example.test`, role, availability: 'online', passwordHash: await hashPassword(password), workHours: { timezone: TZ, days }, ...extra })
      .returning();
    state.users[key] = u!.id;
    await db.insert(channelMembers).values({ channelId: state.sim, userId: u!.id });
    const r = await call('POST', '/auth/login', { email: u!.email, password }, '');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    state.cookies[key] = r.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
    return u!.id;
  }

  async function setup() {
    const [w] = await db.insert(workspaces).values({ name: `__uji-${label}-${tag}` }).returning();
    state.ws = w!.id;
    const [c] = await db.insert(channels).values({ workspaceId: state.ws, type: 'simulator', name: 'Simulator uji', connStatus: 'connected', settings: {} }).returning();
    state.sim = c!.id;
    await addUser('admin', 'admin');
  }

  async function teardown() {
    if (state.ws) {
      const connections = await db.execute<{ id: string }>(sql`select id from calendar_connections where workspace_id = ${state.ws}`);
      for (const x of connections) await redis.del(`calsim:${x.id}`);
      for (const table of ['bookings', 'deals', 'orders']) await db.execute(sql`delete from ${sql.identifier(table)} where workspace_id = ${state.ws}`);
      await db.delete(workspaces).where(eq(workspaces.id, state.ws));
      await db.delete(roles).where(eq(roles.workspaceId, state.ws));
    }
    await client.end();
    redis.disconnect();
  }

  let seq = 0;
  const phone = () => `628${String(Date.now() % 10_000_000).padStart(7, '0')}${++seq}`;
  const newContact = async (extra: Record<string, unknown> = {}) => (await ok('POST', '/contacts', { name: `Budi ${tag} ${seq + 1}`, phone: phone(), ...extra })).id as string;
  const contactRow = async (id: string) => (await db.select().from(contacts).where(eq(contacts.id, id)))[0]!;
  async function conversationFor(contactId: string) {
    const [i] = await db.insert(contactIdentities).values({ workspaceId: state.ws, contactId, channelId: state.sim, identifier: `uji-${randomBytes(6).toString('hex')}`, replyAddress: 'uji' }).returning();
    const [c] = await db.insert(conversations).values({ workspaceId: state.ws, contactId, channelId: state.sim, identityId: i!.id }).returning();
    return c!.id;
  }
  /** Jam dinding WIB `offset` hari dari sekarang, sebagai ISO. */
  const when = (offset: number, time: string) => new Date(zonedToUtc(addDays(localDate(Date.now(), TZ), offset), time, TZ)).toISOString();
  const dayRange = (offset: number) => `from=${encodeURIComponent(when(offset, '00:00'))}&to=${encodeURIComponent(when(offset + 1, '00:00'))}`;
  const resetRateLimit = async () => {
    const keys = await redis.keys('rate:book:*');
    if (keys.length) await redis.del(...keys);
  };

  return { db, client, redis, tag, password, state, call, ok, addUser, setup, teardown, phone, newContact, contactRow, conversationFor, when, dayRange, resetRateLimit };
}
