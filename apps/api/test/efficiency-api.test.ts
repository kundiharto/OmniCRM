/**
 * Token Efficiency Engine lewat API HTTP (ADR-0035): konfigurasi per workspace, statistik penghematan,
 * tier sumber AI, dan alur ujung-ke-ujung pesan masuk → debouncer → Co-Pilot (adapter mock, simulator; tanpa pengiriman nyata).
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import { aiEfficiencyEvents, aiRequests, aiSources, aiSuggestionSets, channelMembers, channels, conversations, createDb, messages, users, workspaces } from '@omni/db';
import { hashPassword } from '@omni/server';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
let ws = '';
let sim = '';
let userId = '';
let cookie = '';

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data: any = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}
async function ok(method: string, path: string, body?: unknown) {
  const r = await call(method, path, body);
  assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
  return r.data;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const copilotCalls = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(aiRequests).where(and(eq(aiRequests.workspaceId, ws), eq(aiRequests.purpose, 'copilot'), eq(aiRequests.status, 'ok'))))[0]!.n;
const events = async (kind: string) => (await db.select({ n: sql<number>`count(*)::int` }).from(aiEfficiencyEvents).where(and(eq(aiEfficiencyEvents.workspaceId, ws), eq(aiEfficiencyEvents.kind, kind))))[0]!.n;
const convIds = async () => new Set((await db.select({ id: conversations.id }).from(conversations).where(eq(conversations.workspaceId, ws))).map((c) => c.id));
const newConv = async (known: Set<string>) => [...(await convIds())].find((id) => !known.has(id))!;
const inbound = (phone: string, text: string) => ok('POST', '/simulator/inbound', { channelId: sim, phone, name: 'Pelanggan Uji', text });

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-efisiensi-api-${tag}` }).returning();
  ws = w!.id;
  const email = `efa-${tag}@example.test`;
  const [u] = await db.insert(users).values({ workspaceId: ws, name: 'Penguji', email, role: 'admin', passwordHash: await hashPassword(password) }).returning();
  userId = u!.id;
  const [c] = await db.insert(channels).values({ workspaceId: ws, type: 'simulator', name: 'Simulator uji', connStatus: 'connected', settings: {} }).returning();
  sim = c!.id;
  await db.insert(channelMembers).values({ channelId: sim, userId });
  await db.insert(aiSources).values({ workspaceId: ws, sourceType: 'custom_endpoint', adapterKind: 'mock', connectorKind: 'custom_endpoint', name: 'Mock', modelId: 'mock', purposes: ['copilot', 'extract', 'summarize'] });
  const login = await call('POST', '/auth/login', { email, password });
  cookie = login.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
});

after(async () => {
  if (ws) {
    await db.delete(aiRequests).where(eq(aiRequests.workspaceId, ws));
    await db.delete(aiEfficiencyEvents).where(eq(aiEfficiencyEvents.workspaceId, ws));
    await db.delete(workspaces).where(eq(workspaces.id, ws));
  }
  await client.end();
});

describe('konfigurasi & statistik', () => {
  test('default sesuai spesifikasi; PATCH parsial, divalidasi, dan dipertahankan', async () => {
    const d = await ok('GET', '/ai/efficiency/config');
    assert.equal(d.config.debounceMs, 2500);
    assert.equal(d.config.cacheSimilarity, 0.92);
    assert.equal(d.config.kbTopK, 3);
    assert.equal(d.config.extractEveryN, 6);
    assert.equal(d.config.features.zeroTokenGate, true);
    const p = await ok('PATCH', '/ai/efficiency/config', { kbTopK: 2, features: { semanticCache: false } });
    assert.equal(p.config.kbTopK, 2);
    assert.equal(p.config.features.semanticCache, false);
    assert.equal(p.config.features.debouncer, true); // fitur lain tidak berubah
    assert.equal((await ok('GET', '/ai/efficiency/config')).config.kbTopK, 2);
    assert.equal((await call('PATCH', '/ai/efficiency/config', { kbTopK: 99 })).status, 400);
    assert.equal((await call('PATCH', '/ai/efficiency/config', { bogus: 1 })).status, 400);
    const q = await ok('PATCH', '/ai/efficiency/config', { gateMaxWords: 4, summaryMaxWords: 40, cacheMaxEntries: 100 });
    assert.deepEqual([q.config.gateMaxWords, q.config.summaryMaxWords, q.config.cacheMaxEntries], [4, 40, 100]);
    assert.equal((await call('PATCH', '/ai/efficiency/config', { outputMaxTokens: 5 })).status, 400);
    await ok('PATCH', '/ai/efficiency/config', { kbTopK: 3, gateMaxWords: 6, summaryMaxWords: 60, cacheMaxEntries: 500, features: { semanticCache: true } });
  });
  test('statistik penghematan memuat semua ukuran yang dijanjikan', async () => {
    const s = await ok('GET', '/ai/efficiency/stats?days=7');
    for (const k of ['totals', 'cache', 'gate', 'debounce', 'batch', 'format', 'contextTrim', 'promptCache', 'tiers']) assert.ok(k in s, k);
    for (const k of ['tokensAvoided', 'costAvoidedMicroUsd', 'callsAvoided']) assert.equal(typeof s.totals[k], 'number');
    assert.ok('hitRate' in s.cache);
  });
  test('sumber AI dapat diberi tier utility (default standar)', async () => {
    const made = await ok('POST', '/ai/sources', { scope: 'workspace', sourceType: 'custom_endpoint', adapterKind: 'mock', name: 'Murah', modelId: 'mock', baseUrl: 'http://127.0.0.1:9', tier: 'utility', purposes: ['extract'] });
    assert.equal(made.tier, 'utility');
    const list = await ok('GET', '/ai/sources');
    assert.equal(list.find((s: any) => s.name === 'Mock')?.tier ?? 'standard', 'standard');
    assert.equal((await ok('PATCH', `/ai/sources/${made.id}`, { tier: 'standard' })).tier, 'standard');
    await ok('DELETE', `/ai/sources/${made.id}`);
  });
  test('balasan cepat statis dapat dibaca & diubah admin', async () => {
    const list = await ok('GET', '/ai/quick-replies');
    assert.ok(list.length >= 12);
    const r = await ok('PATCH', `/ai/quick-replies/${list[0].id}`, { text: 'Halo {{nama}}, ada yang bisa dibantu?' });
    assert.match(r.text, /dibantu/);
  });
});

describe('alur ujung-ke-ujung (simulator)', () => {
  test('default: pesan masuk tidak memicu AI; saran hanya muncul saat staf memintanya', async () => {
    assert.equal((await ok('GET', '/ai/efficiency/config')).config.features.autoSuggest, false);
    const phone = `62812${String(Date.now() % 10_000_000).padStart(7, '0')}`;
    const known = await convIds();
    await inbound(phone, 'Halo, saya mau tanya tentang paket layanan');
    const conv = { id: await newConv(known) };
    await db.update(conversations).set({ assigneeId: userId, aiMode: 'copilot' }).where(eq(conversations.id, conv.id));
    const base = await copilotCalls();
    await inbound(phone, 'berapa harga bulanannya');
    await sleep(4500);
    assert.equal(await copilotCalls(), base); // tidak ada panggilan otomatis
    assert.equal(await ok('GET', `/conversations/${conv.id}/ai/suggestions`), null);
    const r = await ok('POST', `/conversations/${conv.id}/ai/suggestions`, { regenerate: false }); // "Minta saran AI"
    assert.ok(r.suggestions?.length >= 1);
    assert.equal(await copilotCalls(), base + 1);
  });

  test('autoSuggest dinyalakan: 3 pesan beruntun → satu panggilan Co-Pilot; basa-basi → nol panggilan AI', async () => {
    await ok('PATCH', '/ai/efficiency/config', { features: { autoSuggest: true } });
    const phone = `62811${String(Date.now() % 10_000_000).padStart(7, '0')}`;
    const known = await convIds();
    await inbound(phone, 'Halo, saya mau tanya tentang paket layanan');
    const conv = { id: await newConv(known) };
    await db.update(conversations).set({ assigneeId: userId, aiMode: 'copilot' }).where(eq(conversations.id, conv.id));
    await sleep(3500); // tunggu pemicu pertama (tanpa assignee) lewat
    const base = await copilotCalls();
    await inbound(phone, 'untuk perusahaan kecil ya');
    await sleep(500);
    await inbound(phone, 'berapa harga bulanannya');
    await sleep(500);
    await inbound(phone, 'dan apakah ada diskon tahunan');
    assert.equal(await copilotCalls(), base); // masih dalam jendela debounce 2,5 dtk
    await sleep(4500);
    assert.equal(await copilotCalls(), base + 1); // digabung menjadi satu panggilan
    assert.ok((await events('debounce_merge')) >= 2);
    const sets = await db.select().from(aiSuggestionSets).where(eq(aiSuggestionSets.conversationId, conv.id));
    assert.ok(sets.length >= 1);

    // staf membalas, lalu pelanggan hanya berbasa-basi → saran statis tanpa AI
    await db.insert(messages).values({ workspaceId: ws, conversationId: conv.id, channelId: sim, direction: 'out', senderType: 'user', senderId: userId, body: 'Paket bulanan Rp100.000 kak, ada diskon tahunan.' });
    await sleep(1100);
    const calls = await copilotCalls();
    await inbound(phone, 'oke makasih');
    await sleep(4500);
    assert.equal(await copilotCalls(), calls);
    assert.ok((await events('gate_skip')) >= 1);
    const stats = await ok('GET', '/ai/efficiency/stats?days=1');
    assert.ok(stats.gate.skipped >= 1);
    assert.ok(stats.totals.callsAvoided >= 3);
    await ok('PATCH', '/ai/efficiency/config', { features: { autoSuggest: false } });
  });
});
