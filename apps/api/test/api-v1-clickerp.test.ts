/**
 * Kunci integrasi & hak akses multi-inbox untuk ClickERP (ADR-0050) lewat HTTP. Workspace sementara, channel simulator dan
 * Cloud API tanpa kredensial; tidak ada pengiriman ke pelanggan nyata. Perlu worker berjalan & WEBHOOK_EGRESS_MODE=open.
 */
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import { apiKeys, appSettings, assignmentLog, auditLogs, channelMembers, channels, contactIdentities, contacts, conversations, createDb, messageTemplates, messages, users, workspaces } from '@omni/db';
import { hashPassword, newToken, sha256 } from '@omni/server';
import { API_V1_SCOPE_KEYS } from '@omni/shared';
import { redis } from '../src/context.ts';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
let ws = '';
let other = '';
let admin = { id: '', cookie: '' };
let rina = '';
let gone = '';
let inboxA = '';
let inboxB = '';
let cloud = '';
let foreignInbox = '';
let K: { key: string; secret: string; clientId: string; id: string };
let hook: Server;
let hookSecret = '';
const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
let seq = 0;
const phone = () => `+62858${String(Date.now() % 1_000_000).padStart(6, '0')}${String(seq++).padStart(2, '0')}`;
const idem = () => `erp-${newToken(9)}`;

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
function sign(sub: string, o: { secret?: string; claims?: Record<string, unknown>; header?: Record<string, unknown> } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = `${b64({ alg: 'HS256', typ: 'JWT', ...o.header })}.${b64({ iss: K.clientId, aud: 'omnicrm-api-v1', sub, iat: now, exp: now + 120, ...o.claims })}`;
  return `${head}.${createHmac('sha256', o.secret ?? K.secret).update(head).digest('base64url')}`;
}
interface O { as?: string | null; token?: string; key?: string; headers?: Record<string, string>; idem?: string | null }
async function api(method: string, path: string, body?: unknown, o: O = {}) {
  const token = o.token ?? (o.as ? sign(o.as) : undefined);
  const ik = o.idem === null ? undefined : (o.idem ?? (method === 'POST' ? idem() : undefined));
  const res = await fetch(`${BASE}/api/v1${path}`, { method, headers: { authorization: `Bearer ${o.key ?? K.key}`, ...(token ? { 'x-omni-user-assertion': token } : {}), ...(ik ? { 'idempotency-key': ik } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...o.headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, headers: res.headers, json: (await res.json()) as any };
}
async function good(method: string, path: string, body?: unknown, o: O = {}) {
  const r = await api(method, path, body, o);
  assert.ok(r.status >= 200 && r.status < 300, `${method} ${path} → ${r.status} ${JSON.stringify(r.json).slice(0, 400)}`);
  return r.json.data;
}
async function denied(r: Awaited<ReturnType<typeof api>>, status: number, code: string) {
  assert.deepEqual([r.status, r.json.error?.code], [status, code], JSON.stringify(r.json).slice(0, 400));
  return r.json.error;
}
const ui = (method: string, path: string, body?: unknown, cookie = admin.cookie) => fetch(`${BASE}/api${path}`, { method, headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
async function until<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, what = 'kondisi', ms = 12_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v as T; if (Date.now() > end) throw new Error(`timeout menunggu ${what}`); await new Promise((r) => setTimeout(r, 120)); }
}
const eventOf = (event: string, match: (d: any) => boolean = () => true) => until(() => received.map((r) => ({ ...r, json: JSON.parse(r.body) })).find((r) => r.json.event === event && match(r.json.data)), event);
const login = async (email: string) => (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })).headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
/** Percakapan yang sudah ada di sebuah inbox, seolah pelanggan pernah chat. */
async function conversation(channelId: string, p = phone(), c: Partial<typeof contacts.$inferInsert> = {}) {
  const digits = p.slice(1);
  const [contact] = await db.insert(contacts).values({ workspaceId: ws, name: 'Budi Santoso', phone: digits, ...c }).returning();
  const [identity] = await db.insert(contactIdentities).values({ workspaceId: ws, contactId: contact!.id, channelId, identifier: digits, replyAddress: digits }).returning();
  const [conv] = await db.insert(conversations).values({ workspaceId: ws, channelId, contactId: contact!.id, identityId: identity!.id, aiMode: 'off' }).returning();
  return { id: conv!.id, contactId: contact!.id, phone: p, digits };
}
async function inbound(channelId: string, digits: string, text: string) {
  const r = await ui('POST', '/simulator/inbound', { channelId, phone: digits, text });
  if (!r.ok) throw new Error(`simulator ${r.status} ${await r.text()}`);
}

before(async () => {
  const [w, w2] = await db.insert(workspaces).values([{ name: `__uji-erp-${tag}` }, { name: `__uji-erp2-${tag}` }]).returning();
  ws = w!.id; other = w2!.id;
  await db.insert(appSettings).values({ workspaceId: ws, key: 'contacts.newFromChat', value: 'auto' });
  const passwordHash = await hashPassword(password);
  const mk = async (name: string, role: 'admin' | 'agent', active = true) => (await db.insert(users).values({ workspaceId: ws, name, email: `${name}-${tag}@example.test`, role, active, passwordHash }).returning())[0]!.id;
  admin.id = await mk('admin', 'admin'); rina = await mk('rina', 'agent'); gone = await mk('nonaktif', 'agent', false);
  admin.cookie = await login(`admin-${tag}@example.test`);
  const ch = await db.insert(channels).values([
    { workspaceId: ws, type: 'simulator' as const, name: 'Penjualan', connStatus: 'connected' as const, aiDefaultMode: 'off' as const, settings: {} },
    { workspaceId: ws, type: 'simulator' as const, name: 'Keuangan', connStatus: 'connected' as const, aiDefaultMode: 'off' as const, settings: {} },
    { workspaceId: ws, type: 'wa_cloud' as const, name: 'Resmi', displayIdentifier: '628123456789', connStatus: 'connected' as const, aiDefaultMode: 'off' as const, settings: {} },
    { workspaceId: other, type: 'simulator' as const, name: 'Milik orang', connStatus: 'connected' as const, settings: {} },
  ]).returning();
  [inboxA, inboxB, cloud, foreignInbox] = ch.map((c) => c.id) as [string, string, string, string];
  await db.insert(channelMembers).values([{ channelId: inboxA, userId: rina }, { channelId: cloud, userId: rina }, { channelId: inboxA, userId: gone }]);
  const made = await ui('POST', '/api-keys', { name: 'ClickERP', scopes: [...API_V1_SCOPE_KEYS], rateLimitPerMinute: 1200, expiresInDays: 1, actorMode: 'assertion' });
  const k = (await made.json()) as any;
  assert.equal(made.status, 200, JSON.stringify(k));
  assert.equal(k.assertionSecretEnc, undefined);
  K = { key: k.key, secret: k.assertionSecret, clientId: k.clientId, id: k.id };
  hook = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { received.push({ headers: req.headers, body }); res.writeHead(200).end('ok'); });
  });
  await new Promise<void>((r) => hook.listen(0, '127.0.0.1', r));
  const events = ['message_status.sent', 'message_status.delivered', 'message_status.read', 'message_status.failed', 'message_status.replied', 'contact.opt_out_changed', 'conversation.handover_changed'];
  hookSecret = (await good('POST', '/webhooks', { url: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/omni`, events }, { as: admin.id })).secret;
});
after(async () => {
  hook?.close();
  for (const id of [ws, other]) if (id) await db.delete(workspaces).where(eq(workspaces.id, id));
  await client.end();
  redis.disconnect();
  setTimeout(() => process.exit(), 300).unref();
});

describe('identitas user bertindak', () => {
  test('identitas tanpa tanda tangan sah → 401; X-User-Id polos tidak berlaku', async () => {
    const send = { channel_id: inboxA, phone_e164: phone(), text: 'Halo' };
    await denied(await api('POST', '/messages', send), 401, 'user_assertion_required');
    await denied(await api('POST', '/messages', send, { headers: { 'x-user-id': rina } }), 401, 'user_assertion_required');
    const now = Math.floor(Date.now() / 1000);
    const none = `${b64({ alg: 'none' })}.${b64({ iss: K.clientId, aud: 'omnicrm-api-v1', sub: admin.id, iat: now, exp: now + 60 })}.x`;
    const good_ = sign(rina);
    const swapped = [good_.split('.')[0], b64({ iss: K.clientId, aud: 'omnicrm-api-v1', sub: admin.id, iat: now, exp: now + 60 }), good_.split('.')[2]].join('.');
    const cases: [string, string][] = [
      [rina, 'malformed'], [none, 'algorithm'], [swapped, 'signature'], [sign(rina, { secret: 'rahasia-lain' }), 'signature'], [sign(rina, { header: { alg: 'RS256' } }), 'algorithm'],
      [sign(rina, { claims: { iss: randomUUID() } }), 'issuer'], [sign(rina, { claims: { aud: 'lain' } }), 'audience'], [sign(rina, { claims: { iat: now - 400, exp: now - 200 } }), 'expired'],
      [sign(rina, { claims: { exp: now + 86_400 } }), 'lifetime'], [sign('bukan-uuid'), 'claims'], [sign(randomUUID()), 'unknown_user'],
    ];
    for (const [token, reason] of cases) assert.equal((await denied(await api('POST', '/messages', send, { token }), 401, 'invalid_user_assertion')).details.reason, reason);
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.workspaceId, ws), eq(auditLogs.action, 'api_v1.assertion_rejected')));
    assert.equal(logs.length, cases.length);
    assert.ok(logs.every((l) => l.actorId === null), 'identitas palsu tidak dicatat sebagai pelaku');
  });
  test('user nonaktif → 403; bukti user pada kunci biasa → 400; API lama menolak kunci integrasi', async () => {
    await denied(await api('GET', '/conversations', undefined, { as: gone }), 403, 'acting_user_inactive');
    const key = `omni_live_${newToken(24)}`;
    await db.insert(apiKeys).values({ workspaceId: ws, name: 'biasa', prefix: key.slice(0, 16), hash: sha256(key), scopes: [...API_V1_SCOPE_KEYS], rateLimitPerMinute: 1200, createdBy: admin.id });
    await denied(await api('GET', '/me', undefined, { key, as: rina }), 400, 'bad_request');
    assert.equal((await good('GET', '/me', undefined, { key })).mode, 'creator');
    const legacy = await fetch(`${BASE}/public/v1/channels`, { headers: { authorization: `Bearer ${K.key}` } });
    assert.equal(legacy.status, 403);
  });
  test('kunci integrasi hanya dibuat admin penuh, dan mati bila pembuatnya turun hak', async () => {
    const [lead] = await db.insert(users).values({ workspaceId: ws, name: 'Lead', email: `lead-${tag}@example.test`, role: 'admin', passwordHash: await hashPassword(password) }).returning();
    const cookie = await login(lead!.email);
    const made = (await (await ui('POST', '/api-keys', { name: 'x', scopes: ['directory:read'], actorMode: 'assertion' }, cookie)).json()) as any;
    assert.equal((await api('GET', '/inboxes', undefined, { key: made.key })).status, 200);
    await db.update(users).set({ role: 'supervisor' }).where(eq(users.id, lead!.id));
    assert.equal((await api('GET', '/inboxes', undefined, { key: made.key })).status, 401);
    assert.equal((await ui('POST', '/api-keys', { name: 'y', scopes: ['directory:read'], actorMode: 'assertion' }, cookie)).status, 403);
  });
  test('/me menampilkan kunci & user bertindak; mengganti kunci mempertahankan client_id', async () => {
    const me = await good('GET', '/me', undefined, { as: rina });
    assert.deepEqual([me.mode, me.client_id, me.acting_user.id, me.created_by.id], ['integration', K.clientId, rina, admin.id]);
    assert.equal((await good('GET', '/me')).acting_user, null);
    const old = { ...K };
    const r = (await (await ui('POST', `/api-keys/${K.id}/rotate`)).json()) as any;
    assert.equal(r.clientId, old.clientId);
    assert.notEqual(r.assertionSecret, old.secret);
    K = { key: r.key, secret: r.assertionSecret, clientId: r.clientId, id: r.id };
    await denied(await api('GET', '/me', undefined, { token: sign(rina, { secret: old.secret }) }), 401, 'invalid_user_assertion');
    assert.equal((await api('GET', '/me', undefined, { key: old.key })).status, 401);
  });
});

describe('ACL inbox per user', () => {
  test('tanpa izin inbox → 403 saat mengirim maupun membaca, dan tercatat di audit', async () => {
    const mine = await conversation(inboxA);
    const theirs = await conversation(inboxB);
    const [msg] = await db.insert(messages).values({ workspaceId: ws, conversationId: theirs.id, channelId: inboxB, direction: 'in', senderType: 'contact', kind: 'text', body: 'rahasia' }).returning();
    const before = (await db.select().from(messages).where(eq(messages.channelId, inboxB))).length;
    const tries: [string, string, unknown?][] = [
      ['POST', '/messages', { channel_id: inboxB, phone_e164: theirs.phone, text: 'x' }], ['POST', '/messages', { conversation_id: theirs.id, text: 'x' }], ['POST', '/messages/preflight', { channel_id: inboxB, phone_e164: theirs.phone }],
      ['GET', `/conversations/${theirs.id}`], ['GET', `/conversations/${theirs.id}/messages`], ['GET', `/conversations/${theirs.id}/notes`], ['GET', `/messages/${msg!.id}`], ['GET', `/channels/${inboxB}`], ['GET', `/conversations?channel_id=${inboxB}`],
      ['POST', `/conversations/${theirs.id}/notes`, { text: 'x' }], ['POST', `/conversations/${theirs.id}/assign`, { assignee_id: null }], ['POST', `/conversations/${theirs.id}/handover`, {}], ['POST', `/conversations/${theirs.id}/resolve`], ['POST', `/conversations/${theirs.id}/ai-mode`, { ai_mode: 'off' }], ['PATCH', `/conversations/${theirs.id}`, { status: 'resolved' }],
    ];
    for (const [m, p, b] of tries) {
      const e = await denied(await api(m, p, b, { as: rina }), 403, 'inbox_access_denied');
      assert.equal(e.details.inbox_id, inboxB);
    }
    assert.equal((await db.select().from(messages).where(eq(messages.channelId, inboxB))).length, before);
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.workspaceId, ws), eq(auditLogs.action, 'api_v1.access_denied'), eq(auditLogs.targetId, inboxB)));
    assert.equal(logs.length, tries.length);
    assert.ok(logs.every((l) => l.actorId === rina && (l.meta as any).api_key_id === K.id && l.targetType === 'channel'));
    assert.deepEqual((await good('GET', '/conversations', undefined, { as: rina })).filter((c: any) => c.channel_id !== inboxA && c.channel_id !== cloud), []);
    assert.equal((await api('GET', `/conversations/${mine.id}`, undefined, { as: rina })).status, 200);
    assert.equal((await api('GET', `/conversations/${theirs.id}`, undefined, { as: admin.id })).status, 200, 'admin berhak');
    await denied(await api('POST', '/messages', { channel_id: foreignInbox, phone_e164: phone(), text: 'x' }, { as: admin.id }), 404, 'not_found');
  });
  test('broadcast ikut dibatasi per inbox', async () => {
    const body = (channel_id: string) => ({ name: 'Uji', channel_id, category: 'transactional', text: 'Halo', audience: { type: 'recipients', recipients: [{ phone_e164: phone() }] } });
    await denied(await api('POST', '/broadcasts', body(inboxB), { as: rina }), 403, 'inbox_access_denied');
    const b = await good('POST', '/broadcasts', body(inboxB), { as: admin.id });
    assert.notEqual((await api('GET', `/broadcasts/${b.id}`, undefined, { as: rina })).status, 200);
  });
  test('izin yang dicabut berlaku juga untuk Idempotency-Key lama', async () => {
    const key = idem();
    const body = { channel_id: inboxA, phone_e164: phone(), text: 'Halo' };
    await good('POST', '/messages', body, { as: rina, idem: key });
    await db.delete(channelMembers).where(and(eq(channelMembers.channelId, inboxA), eq(channelMembers.userId, rina)));
    await denied(await api('POST', '/messages', body, { as: rina, idem: key }), 403, 'inbox_access_denied');
    await db.insert(channelMembers).values({ channelId: inboxA, userId: rina });
  });
  test('direktori: user & inbox untuk admin; user biasa hanya inbox miliknya', async () => {
    const us = await good('GET', '/users?limit=100');
    assert.deepEqual(Object.keys(us[0]).sort(), ['email', 'id', 'is_active', 'name', 'role', 'role_name']);
    assert.equal(us.find((u: any) => u.id === gone).is_active, false);
    const all = await good('GET', '/inboxes');
    assert.deepEqual(all.map((i: any) => i.id).sort(), [inboxA, inboxB, cloud].sort());
    assert.equal(all.find((i: any) => i.id === cloud).phone_e164, '+628123456789');
    assert.deepEqual((await good('GET', '/inboxes', undefined, { as: rina })).map((i: any) => i.id).sort(), [inboxA, cloud].sort());
    await denied(await api('GET', '/conversations'), 401, 'user_assertion_required');
  });
});

describe('pengiriman', () => {
  test('tanpa Idempotency-Key ditolak; kunci ganda tidak mengirim pesan kedua, juga setelah ingatan Redis habis', async () => {
    const p = phone();
    const body = { channel_id: inboxA, phone_e164: p, text: 'Tagihan INV-1' };
    await denied(await api('POST', '/messages', body, { as: rina, idem: null }), 400, 'idempotency_key_required');
    const key = idem();
    const [a, b] = await Promise.all([api('POST', '/messages', body, { as: rina, idem: key }), api('POST', '/messages', body, { as: rina, idem: key })]);
    assert.ok([a, b].some((r) => r.status === 201));
    assert.ok([a, b].every((r) => r.status === 201 || r.json.error.code === 'idempotency_conflict'));
    const first = [a, b].find((r) => r.status === 201)!.json.data;
    const again = await api('POST', '/messages', body, { as: rina, idem: key });
    assert.equal(again.json.data.id, first.id);
    assert.equal(again.headers.get('idempotent-replay'), 'true');
    const keys = await redis.keys(`api:v1:idem:${K.clientId}:*`);
    if (keys.length) await redis.del(...keys);
    const late = await api('POST', '/messages', body, { as: rina, idem: key });
    assert.deepEqual([late.status, late.json.data.id, late.headers.get('idempotent-replay')], [201, first.id, 'true']);
    if ((await redis.keys(`api:v1:idem:${K.clientId}:*`)).length) await redis.del(...(await redis.keys(`api:v1:idem:${K.clientId}:*`)));
    await denied(await api('POST', '/messages', { ...body, text: 'lain' }, { as: rina, idem: key }), 409, 'idempotency_conflict');
    await denied(await api('POST', '/messages', body, { as: admin.id, idem: key }), 409, 'idempotency_conflict');
    const rows = await db.select().from(messages).where(eq(messages.conversationId, first.conversation_id));
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0]!.senderId, rows[0]!.senderType, (rows[0]!.meta as any).actingUser.id], [rina, 'system', rina]);
  });
  test('nomor dengan 2 kontak → ambiguous + kandidat, tidak memilih diam-diam', async () => {
    const p = phone();
    const two = await db.insert(contacts).values([{ workspaceId: ws, name: 'Budi Lama', phone: p.slice(1) }, { workspaceId: ws, name: 'Budi Baru', phone: p.slice(1) }]).returning();
    const l = await good('POST', '/contacts/lookup', { phone_e164: p }, { as: rina });
    assert.deepEqual([l.match_count, l.ambiguous, l.contact_id], [2, true, null]);
    assert.deepEqual(l.candidates.map((c: any) => c.id).sort(), two.map((c) => c.id).sort());
    assert.deepEqual(Object.keys(l.candidates[0]).sort(), ['id', 'name', 'updated_at']);
    for (const r of [await api('POST', '/messages', { channel_id: inboxA, phone_e164: p, text: 'x' }, { as: rina }), await api('POST', '/contacts/upsert', { phone_e164: p, name: 'Z' }, { as: admin.id })]) {
      const e = await denied(r, 409, 'contact_ambiguous');
      assert.deepEqual([e.details.match_count, e.details.ambiguous, e.details.candidates.length], [2, true, 2]);
    }
    const m = await good('POST', '/messages', { channel_id: inboxA, contact_id: two[1]!.id, text: 'x' }, { as: rina });
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, m.conversation_id));
    assert.equal(conv!.contactId, two[1]!.id);
    assert.equal((await good('POST', '/contacts/lookup', { phone_e164: phone() }, { as: rina })).match_count, 0);
  });
  test('jendela 24 jam hanya untuk channel berjendela; serah terima menahan integrasi', async () => {
    const c = await conversation(cloud);
    const pre = await good('POST', '/messages/preflight', { conversation_id: c.id }, { as: rina });
    assert.deepEqual([pre.can_send, pre.blockers[0].code, pre.reply_window.applies, pre.reply_window.open], [false, 'reply_window_closed', true, false]);
    assert.equal((await good('POST', '/messages/preflight', { conversation_id: c.id, uses_template: true }, { as: rina })).can_send, true);
    const blocked = await denied(await api('POST', '/messages', { conversation_id: c.id, text: 'x' }, { as: rina }), 409, 'send_blocked');
    assert.equal(blocked.details.blockers[0].code, 'reply_window_closed');
    const s = await conversation(inboxA);
    const ok = await good('POST', '/messages/preflight', { conversation_id: s.id }, { as: rina });
    assert.deepEqual([ok.can_send, ok.reply_window.applies, ok.human_handover_active], [true, false, false]);
    const [h] = await db.insert(assignmentLog).values({ conversationId: s.id, toUserId: rina, reason: 'ai_handover', reasonCode: 'user_requested_human', needSummary: 'isi rahasia pelanggan' }).returning();
    const started = await eventOf('conversation.handover_changed', (d) => d.handover_id === h!.id && d.active);
    assert.ok(!started.body.includes('isi rahasia'));
    assert.equal((await good('POST', '/messages/preflight', { conversation_id: s.id }, { as: rina })).human_handover_active, true);
    await denied(await api('POST', '/messages', { conversation_id: s.id, text: 'x' }, { as: rina }), 409, 'send_blocked');
    await good('POST', '/messages', { conversation_id: s.id, text: 'x', allow_during_handover: true }, { as: rina });
    await db.update(assignmentLog).set({ releasedAt: new Date() }).where(eq(assignmentLog.id, h!.id));
    await eventOf('conversation.handover_changed', (d) => d.handover_id === h!.id && !d.active && d.ended_at);
  });
});

describe('berhenti dua level', () => {
  test('marketing_opt_out menahan marketing saja; hard_dnc menahan keduanya', async () => {
    const c = await conversation(inboxA, undefined, { consentStatus: 'opted_in' });
    const send = (category: string) => api('POST', '/messages', { conversation_id: c.id, text: 'x', category }, { as: rina });
    assert.equal((await send('marketing')).status, 201);
    await db.update(contacts).set({ consentStatus: 'opted_out' }).where(eq(contacts.id, c.contactId));
    assert.equal((await denied(await send('marketing'), 409, 'send_blocked')).details.blockers[0].code, 'marketing_opt_out');
    assert.equal((await send('transactional')).status, 201);
    await db.update(contacts).set({ transactionalOptOut: true }).where(eq(contacts.id, c.contactId));
    for (const k of ['marketing', 'transactional']) assert.equal((await denied(await send(k), 409, 'send_blocked')).details.blockers[0].code, 'hard_dnc');
    // Kontak ganda bernomor sama tidak menjadi jalan memutar
    const [twin] = await db.insert(contacts).values({ workspaceId: ws, name: 'Kembaran', phone: c.digits, consentStatus: 'opted_in' }).returning();
    const pre = await good('POST', '/messages/preflight', { channel_id: inboxA, contact_id: twin!.id }, { as: rina });
    assert.deepEqual([pre.transactional_opt_out, pre.can_send], [true, false]);
    // `consent: opted_in` dari sinkron form tidak menghapus permintaan berhenti total
    const up = await good('PATCH', `/contacts/${c.contactId}`, { consent: 'opted_in' }, { as: admin.id });
    assert.deepEqual([up.marketing_opt_out, up.transactional_opt_out], [true, true]);
  });
  test('OTP lolos saat hard_dnc; pesan lain tetap tertahan dan jenis OTP tidak bisa disalahgunakan', async () => {
    const [auth, utility] = await db.insert(messageTemplates).values([
      { workspaceId: ws, channelId: cloud, name: 'kode_verifikasi', language: 'id', category: 'AUTHENTICATION', status: 'APPROVED', components: [{ type: 'BODY', text: '{{1}} adalah kode verifikasi Anda.' }] },
      { workspaceId: ws, channelId: cloud, name: 'tagihan', language: 'id', category: 'UTILITY', status: 'APPROVED', components: [{ type: 'BODY', text: 'Tagihan {{1}}' }] },
    ]).returning();
    const c = await conversation(cloud, undefined, { transactionalOptOut: true });
    const otp = (o: object = {}, opt: O = {}) => api('POST', '/messages/otp', { channel_id: cloud, phone_e164: c.phone, code: '482915', template: { name: 'kode_verifikasi' }, ...o }, { as: rina, ...opt });
    const count = async () => (await db.select().from(messages).where(eq(messages.conversationId, c.id))).length;

    // Lolos sekali, kunci ganda tidak mengirim lagi
    const key = idem();
    const sent = await otp({}, { idem: key });
    assert.equal(sent.status, 201, JSON.stringify(sent.json));
    assert.equal((await otp({}, { idem: key })).json.data.id, sent.json.data.id);
    const saved = await redis.keys('api:v1:idem:*');
    if (saved.length) await redis.del(...saved);
    const again = await otp({}, { idem: key });
    assert.deepEqual([again.json.data.id, again.headers.get('idempotent-replay'), await count()], [sent.json.data.id, 'true', 1]);
    await denied(await otp({ code: '111222' }, { idem: key }), 409, 'idempotency_conflict');

    // Kode tidak tersisa di pesan maupun audit, dan pemakaiannya tercatat atas nama user
    const [row] = await db.select().from(messages).where(eq(messages.id, sent.json.data.id));
    const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.targetId, row!.id), eq(auditLogs.action, 'message.otp_sent')));
    assert.ok(!JSON.stringify([row, log, sent.json]).includes('482915'), 'kode OTP tidak disimpan');
    assert.deepEqual([log!.actorId, (log!.meta as any).stop_exempted, (log!.meta as any).channel_id], [rina, true, cloud]);
    const guess = createHash('sha256').update(`${rina}${JSON.stringify({ channel_id: cloud, phone_e164: c.phone, code: '482915', template: { name: 'kode_verifikasi' } })}`).digest('hex');
    assert.notEqual((row!.meta as any).apiFingerprint, guess, 'kode tidak bisa ditebak balik dari sidik jari');

    // Pesan lain tetap tertahan, juga bila memakai template OTP lewat jalur biasa atau mengaku OTP
    for (const body of [{ text: 'Kode OTP Anda 482915' }, { template: { name: 'tagihan', params: ['INV-1'] } }, { template: { name: 'kode_verifikasi', params: ['482915'] } }, { template: { name: 'kode_verifikasi', params: ['482915'] }, category: 'marketing' }]) {
      const e = await denied(await api('POST', '/messages', { conversation_id: c.id, ...body }, { as: rina }), 409, 'send_blocked');
      assert.equal(e.details.blockers[0].code, 'hard_dnc');
    }
    await denied(await api('POST', '/messages', { conversation_id: c.id, text: 'x', category: 'otp' }, { as: rina }), 422, 'validation_error');
    await denied(await otp({ template: { id: utility!.id } }), 400, 'bad_request');
    for (const bad of [{ code: 'PROMO50' }, { code: '123' }, { text: 'Diskon 50%' }, { template: { id: auth!.id, params: ['Diskon 50%'] } }, { contact_id: c.contactId }]) await denied(await otp(bad), 422, 'validation_error');
    await denied(await otp({ channel_id: inboxA }), 400, 'bad_request');

    // Hak inbox, Idempotency-Key, dan scope tetap berlaku
    await denied(await otp({}, { idem: null }), 400, 'idempotency_key_required');
    await denied(await otp({ channel_id: inboxB }), 403, 'inbox_access_denied');
    await denied(await otp({}, { as: null }), 401, 'user_assertion_required');
    await db.update(apiKeys).set({ scopes: ['messages:send'] }).where(eq(apiKeys.id, K.id));
    try { await denied(await otp(), 403, 'insufficient_scope'); } finally { await db.update(apiKeys).set({ scopes: [...API_V1_SCOPE_KEYS] }).where(eq(apiKeys.id, K.id)); }
    assert.equal(await count(), 1);

    // Batas per nomor per jam
    let last = await otp();
    for (let i = 0; i < 25 && last.status === 201; i++) last = await otp();
    await denied(last, 429, 'rate_limited');
    assert.ok(Number(last.headers.get('retry-after')) > 0);
  });
  test('OTP lewat API lama: lolos STOP hanya di inbox yang boleh diakses pembuat kunci', async () => {
    const legacy = async (createdBy: string) => { const key = `omni_live_${newToken(24)}`; await db.insert(apiKeys).values({ workspaceId: ws, name: 'OTP lama', prefix: key.slice(0, 16), hash: sha256(key), scopes: ['otp:send', 'messages:send'], createdBy }); return key; };
    const post = async (key: string, path: string, body: object) => (await fetch(`${BASE}/public/v1${path}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'idempotency-key': idem() }, body: JSON.stringify(body) })).status;
    const c = await conversation(cloud, undefined, { transactionalOptOut: true });
    const body = { channelId: cloud, to: c.digits, code: '482915', templateName: 'kode_verifikasi' };
    const [mine, outsider] = [await legacy(rina), await legacy(gone)];
    assert.equal(await post(mine, '/otp', body), 200);
    assert.equal(await post(mine, '/otp', { ...body, code: 'PROMO50' }), 409, 'kode berhuruf tidak ikut dikecualikan');
    assert.equal(await post(mine, '/messages', { channelId: cloud, conversationId: c.id, template: { name: 'kode_verifikasi', params: ['482915'] } }), 409);
    await db.update(users).set({ active: true }).where(eq(users.id, gone));
    try { assert.equal(await post(outsider, '/otp', body), 409); } finally { await db.update(users).set({ active: false }).where(eq(users.id, gone)); }
  });
  test('balasan STOP, STOP PROMO, dan MULAI sesuai level yang diterapkan', async () => {
    const c = await conversation(inboxA);
    const state = async () => (await db.select().from(contacts).where(eq(contacts.id, c.contactId)))[0]!;
    const reply = (re: RegExp) => until(async () => (await db.select().from(messages).where(and(eq(messages.conversationId, c.id), eq(messages.direction, 'out')))).find((m) => re.test(m.body ?? '')), String(re));
    await inbound(inboxA, c.digits, 'STOP PROMO');
    assert.match((await reply(/pesan promosi lagi/)).body!, /tagihan masih dapat kami kirim[\s\S]*Balas STOP\./);
    assert.deepEqual([(await state()).consentStatus, (await state()).transactionalOptOut], ['opted_out', false]);
    await eventOf('contact.opt_out_changed', (d) => d.contact_id === c.contactId && d.level === 'marketing');
    await inbound(inboxA, c.digits, 'Berhenti');
    assert.match((await reply(/semua pesan otomatis dari kami dihentikan/)).body!, /pesanan dan tagihan[\s\S]*Kode verifikasi yang Anda minta sendiri tetap[\s\S]*STOP PROMO/);
    assert.equal((await state()).transactionalOptOut, true);
    const ev = await eventOf('contact.opt_out_changed', (d) => d.contact_id === c.contactId && d.level === 'all');
    assert.deepEqual([ev.json.data.phone_e164, ev.json.data.previous_level, ev.json.data.marketing_opt_out, ev.json.data.transactional_opt_out], [c.phone, 'marketing', true, true]);
    await inbound(inboxA, c.digits, 'mulai');
    await until(async () => (await state()).consentStatus === 'opted_in' && !(await state()).transactionalOptOut, 'MULAI');
  });
  test('panel kontak: berhenti total lewat UI', async () => {
    const c = await conversation(inboxA);
    assert.ok((await ui('PATCH', `/contacts/${c.contactId}`, { consentStatus: 'opted_out', transactionalOptOut: true })).ok);
    const d = (await (await ui('GET', `/contacts/${c.contactId}`)).json()) as any;
    assert.equal((d.contact ?? d).transactionalOptOut, true);
  });
});

describe('rekonsiliasi & webhook status', () => {
  test('waktu status akurat, tanpa isi chat, dan hanya milik integrasi & inbox yang berhak', async () => {
    const since = new Date(Date.now() - 1000).toISOString();
    const key = idem();
    const p = phone();
    const m = await good('POST', '/messages', { channel_id: inboxA, phone_e164: p, text: 'ISI-RAHASIA-KELUAR' }, { as: rina, idem: key });
    await until(async () => (await db.select().from(messages).where(eq(messages.id, m.id)))[0]!.sentAt, 'terkirim');
    // Laporan "dibaca" tanpa laporan "sampai" lebih dulu
    await db.update(messages).set({ deliveryStatus: 'read' }).where(eq(messages.id, m.id));
    await inbound(inboxA, p.slice(1), 'ISI-RAHASIA-MASUK');
    const missing = randomUUID();
    const st = await until(async () => { const r = await good('POST', '/messages/status', { idempotency_keys: [key, 'tidak-ada-1'], message_ids: [missing] }); return r.items[0]?.replied_at ? r : null; }, 'balasan');
    assert.deepEqual(st.not_found, { message_ids: [missing], idempotency_keys: ['tidak-ada-1'] });
    const i = st.items[0];
    assert.deepEqual([i.message_id, i.idempotency_key, i.inbox_id, i.status, i.error_code, i.failed_at], [m.id, key, inboxA, 'read', null, null]);
    assert.ok(i.sent_at <= i.delivered_at && i.delivered_at <= i.read_at && i.conversation_url.endsWith(`/inbox/${m.conversation_id}`));
    assert.ok(!JSON.stringify(st).includes('RAHASIA'));

    const [bad] = await db.insert(messages).values({ workspaceId: ws, conversationId: m.conversation_id, channelId: inboxA, direction: 'out', senderType: 'system', kind: 'text', body: 'x', deliveryStatus: 'pending', apiClientId: K.clientId, idempotencyKey: idem() }).returning();
    await db.update(messages).set({ deliveryStatus: 'failed', error: '(#131047) Re-engagement message' }).where(eq(messages.id, bad!.id));
    const f = (await good('POST', '/messages/status', { message_ids: [bad!.id] })).items[0];
    assert.deepEqual([f.status, f.error_code, !!f.failed_at, f.sent_at], ['failed', 'channel_131047', true, null]);

    // Halaman kecil menghasilkan himpunan yang sama persis, tanpa terlewat atau ganda
    const whole = (await good('POST', '/messages/status', { updated_since: since, limit: 200 })).items.map((x: any) => x.message_id);
    const paged: string[] = [];
    let cursor: string | null = null;
    do { const r: any = await good('POST', '/messages/status', cursor ? { cursor, limit: 1 } : { updated_since: since, limit: 1 }); paged.push(...r.items.map((x: any) => x.message_id)); cursor = r.next_cursor; } while (cursor);
    assert.deepEqual(paged, whole);
    assert.ok(whole.includes(m.id) && whole.includes(bad!.id));

    const b = await good('POST', '/messages', { channel_id: inboxB, phone_e164: phone(), text: 'x' }, { as: admin.id });
    assert.deepEqual((await good('POST', '/messages/status', { message_ids: [b.id] }, { as: rina })).not_found.message_ids, [b.id]);
    assert.equal((await good('POST', '/messages/status', { message_ids: [b.id] })).items.length, 1);
    const second = (await (await ui('POST', '/api-keys', { name: 'lain', scopes: ['messages:send'], actorMode: 'assertion' })).json()) as any;
    assert.equal((await good('POST', '/messages/status', { message_ids: [m.id] }, { key: second.key })).items.length, 0, 'integrasi lain tidak melihatnya');
    assert.equal((await api('POST', '/messages/status', {})).status, 422);
    assert.equal((await api('POST', '/messages/status', { cursor: 'rusak' })).status, 422);
  });
  test('webhook: HMAC sah atas isi mentah, event_id unik, idempotency_key asal, dan tanpa chat', async () => {
    const key = idem();
    const p = phone();
    const m = await good('POST', '/messages', { channel_id: inboxA, phone_e164: p, text: 'ISI-RAHASIA-KELUAR' }, { as: rina, idem: key });
    const mine = (d: any) => d.message_id === m.id;
    await eventOf('message_status.sent', mine);
    for (const st of ['delivered', 'read'] as const) await db.update(messages).set({ deliveryStatus: st }).where(eq(messages.id, m.id));
    await inbound(inboxA, p.slice(1), 'ISI-RAHASIA-MASUK');
    await eventOf('message_status.delivered', mine);
    await eventOf('message_status.read', mine);
    const r = await eventOf('message_status.replied', mine);
    assert.deepEqual([r.json.data.idempotency_key, r.json.data.reply_summary, !!r.json.data.replied_at], [key, 'Pelanggan membalas dengan teks.', true]);
    assert.ok(r.json.data.conversation_url.endsWith(m.conversation_id));
    const m2 = await good('POST', '/messages', { channel_id: inboxA, phone_e164: p, text: 'x' }, { as: rina });
    await eventOf('message_status.sent', (d) => d.message_id === m2.id);
    await db.update(messages).set({ deliveryStatus: 'failed', error: `Nomor ${p} tidak terdaftar di WhatsApp` }).where(eq(messages.id, m2.id));
    const failed = await eventOf('message_status.failed', (d) => d.message_id === m2.id);
    assert.equal(failed.json.data.error_code, 'recipient_not_found');
    assert.ok(!failed.body.includes(p));
    for (const x of received) {
      const [, t, v] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(x.headers['x-omnicrm-signature']))!;
      assert.equal(createHmac('sha256', hookSecret).update(`${t}.${x.body}`).digest('hex'), v);
      assert.ok(!x.body.includes('RAHASIA'), x.body);
      const j = JSON.parse(x.body);
      assert.equal(j.event_id, j.id);
    }
    const ids = received.map((x) => JSON.parse(x.body).event_id);
    assert.equal(new Set(ids).size, ids.length);
  });
  test('pesan bukan dari API tidak menghasilkan event status', async () => {
    const c = await conversation(inboxA);
    const [m] = await db.insert(messages).values({ workspaceId: ws, conversationId: c.id, channelId: inboxA, direction: 'out', senderType: 'user', kind: 'text', body: 'manual', deliveryStatus: 'pending' }).returning();
    await db.update(messages).set({ deliveryStatus: 'sent' }).where(eq(messages.id, m!.id));
    const [{ n }] = await db.execute<{ n: number }>(sql`select count(*)::int n from webhook_events where row_id = ${m!.id} and event like 'message_status.%'`) as any;
    assert.equal(n, 0);
    assert.ok((await db.select().from(messages).where(eq(messages.id, m!.id)))[0]!.sentAt, 'waktu kirim tetap tercatat');
  });
});
