/**
 * Token Efficiency & Cost-Control Engine (ADR-0035) — integrasi lapisan AI langsung (Postgres + Redis),
 * memakai adapter "mock" di workspace sementara. Tidak ada pengiriman ke pelanggan nyata maupun penyedia AI nyata.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { and, eq, sql } from 'drizzle-orm';
import {
  agentStyleExamples,
  agentStyleProfiles,
  aiConversationSummaries,
  aiEfficiencyEvents,
  aiRequests,
  aiSemanticCache,
  aiSources,
  channelMembers,
  channels,
  contactIdentities,
  contacts,
  conversations,
  createDb,
  kbDocuments,
  messages,
  products,
  users,
  workspaces,
} from '@omni/db';
import { createLogger, createRedis, hashPassword } from '@omni/server';
import {
  buildWindow,
  claimDue,
  configureAi,
  generateSuggestions,
  indexDocument,
  indexExampleVectors,
  loadEfficiency,
  lookupSemanticCache,
  noteStaffMessageSent,
  onInboundMessage,
  onResolved,
  refreshRollingSummary,
  retrieve,
  run,
  savePolicy,
  scheduleDebounced,
  topStyleExamples,
  type EfficiencyConfig,
} from '@omni/ai';

const { db, client } = createDb();
const redis = createRedis();
configureAi({ db, redis, log: createLogger('uji-efisiensi') });
const tag = randomBytes(4).toString('hex');
let ws = '';
let wsOther = '';
let sim = '';
let staff = '';
let chatSource = '';
const redisKeys: string[] = [];

async function setCfg(patch: Partial<Omit<EfficiencyConfig, 'features'>> & { features?: Partial<EfficiencyConfig['features']> }, workspace = ws) {
  const cur = await loadEfficiency(workspace);
  await savePolicy(workspace, { efficiency: { ...cur, ...patch, features: { ...cur.features, ...(patch.features ?? {}) } } as unknown as Record<string, unknown> });
}
const copilotCalls = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(aiRequests).where(and(eq(aiRequests.workspaceId, ws), eq(aiRequests.purpose, 'copilot'), eq(aiRequests.status, 'ok'))))[0]!.n;
const eventCount = async (kind: string) => (await db.select({ n: sql<number>`count(*)::int` }).from(aiEfficiencyEvents).where(and(eq(aiEfficiencyEvents.workspaceId, ws), eq(aiEfficiencyEvents.kind, kind))))[0]!.n;
const setModel = (modelId: string) => db.update(aiSources).set({ modelId }).where(eq(aiSources.id, chatSource));

let seq = 0;
/** Percakapan baru dengan riwayat pesan: [arah, teks]. Pesan terakhir 'in' = pemicu. */
async function conv(name: string, history: ['in' | 'out', string | null, object[]?][]) {
  const [c] = await db.insert(contacts).values({ workspaceId: ws, name }).returning();
  const [i] = await db.insert(contactIdentities).values({ workspaceId: ws, contactId: c!.id, channelId: sim, identifier: `u-${tag}-${++seq}`, replyAddress: 'x' }).returning();
  const [v] = await db.insert(conversations).values({ workspaceId: ws, contactId: c!.id, channelId: sim, identityId: i!.id, assigneeId: staff }).returning();
  let t = Date.now() - 600_000;
  for (const [dir, body, att] of history) {
    await db.insert(messages).values({ workspaceId: ws, conversationId: v!.id, channelId: sim, direction: dir, senderType: dir === 'in' ? 'contact' : 'user', senderId: dir === 'out' ? staff : null, body, attachments: (att ?? []) as never, createdAt: new Date((t += 5000)) });
  }
  return v!.id;
}
const kbDoc = async (title: string, body: string) => {
  const [d] = await db.insert(kbDocuments).values({ workspaceId: ws, kind: 'faq', title, body, status: 'published', publishedBody: body, publishedAt: new Date() }).returning();
  await indexDocument(d!.id);
  return d!.id;
};

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-efisiensi-${tag}` }).returning();
  const [w2] = await db.insert(workspaces).values({ name: `__uji-efisiensi-lain-${tag}` }).returning();
  ws = w!.id;
  wsOther = w2!.id;
  const [u] = await db.insert(users).values({ workspaceId: ws, name: 'Penguji', email: `ef-${tag}@example.test`, role: 'admin', passwordHash: await hashPassword(`Uji-${randomBytes(12).toString('base64url')}-9a`) }).returning();
  staff = u!.id;
  const [c] = await db.insert(channels).values({ workspaceId: ws, type: 'simulator', name: 'Simulator uji', connStatus: 'connected', settings: {} }).returning();
  sim = c!.id;
  await db.insert(channelMembers).values({ channelId: sim, userId: staff });
  const base = { workspaceId: ws, sourceType: 'custom_endpoint' as const, adapterKind: 'mock', connectorKind: 'custom_endpoint' };
  const [s1] = await db.insert(aiSources).values({ ...base, name: 'Utama', modelId: 'mock', priority: 10, tier: 'standard', purposes: ['copilot', 'simulate', 'extract', 'summarize'] }).returning();
  chatSource = s1!.id;
  await db.insert(aiSources).values({ ...base, name: 'Embedding', modelId: 'mock', priority: 10, purposes: ['embed'] });
});

after(async () => {
  for (const w of [ws, wsOther]) {
    if (!w) continue;
    await db.execute(sql`delete from agent_style_examples where workspace_id = ${w}`);
    await db.execute(sql`delete from agent_style_profiles where workspace_id = ${w}`);
    await db.delete(aiRequests).where(eq(aiRequests.workspaceId, w));
    await db.delete(aiEfficiencyEvents).where(eq(aiEfficiencyEvents.workspaceId, w));
    await db.delete(workspaces).where(eq(workspaces.id, w));
  }
  if (redisKeys.length) await redis.del(...redisKeys);
  await redis.quit();
  await client.end();
});

describe('Message Debouncer', () => {
  test('pesan beruntun dalam jendela 2,5 dtk digabung jadi satu pemicu', async () => {
    const ns = `ai:debounce:uji:${tag}`;
    redisKeys.push(ns, `${ns}:first`);
    const k = randomUUID();
    const t0 = 1_000_000;
    const a = await scheduleDebounced(k, 2500, 10_000, t0, ns);
    const b = await scheduleDebounced(k, 2500, 10_000, t0 + 1000, ns);
    const c = await scheduleDebounced(k, 2500, 10_000, t0 + 2000, ns);
    assert.deepEqual([a.merged, b.merged, c.merged], [false, true, true]);
    assert.equal(c.dueAt, t0 + 4500); // tiap pesan menggeser jatuh tempo
    assert.deepEqual(await claimDue(t0 + 4400, 20, ns), []); // belum tenang 2,5 dtk
    assert.deepEqual(await claimDue(t0 + 4600, 20, ns), [k]); // satu pemicu untuk tiga pesan
    assert.deepEqual(await claimDue(t0 + 9000, 20, ns), []); // tidak diproses dua kali
  });
  test('pelanggan yang terus mengetik tidak menunda tanpa batas (batas tunggu maksimum)', async () => {
    const ns = `ai:debounce:uji:${tag}`;
    const k = randomUUID();
    const t0 = 5_000_000;
    let last = 0;
    for (let i = 0; i < 8; i++) last = (await scheduleDebounced(k, 2500, 6000, t0 + i * 2000, ns)).dueAt;
    assert.equal(last, t0 + 6000);
    assert.deepEqual(await claimDue(t0 + 6000, 20, ns), [k]);
  });
  test('klaim atomik: dua instance tidak memproses key yang sama', async () => {
    const ns = `ai:debounce:uji:${tag}`;
    const k = randomUUID();
    await scheduleDebounced(k, 100, 1000, 9_000_000, ns);
    const [x, y] = await Promise.all([claimDue(9_001_000, 20, ns), claimDue(9_001_000, 20, ns)]);
    assert.equal(x.length + y.length, 1);
  });
});

describe('Zero-Token Gate', () => {
  test('basa-basi → saran statis dari database, 0 panggilan AI', async () => {
    const before = await copilotCalls();
    const id = await conv('Budi Santoso', [['in', 'oke terima kasih ya kak']]);
    const r = await generateSuggestions({ conversationId: id });
    assert.equal(r.servedBy, 'Balasan cepat (tanpa AI)');
    assert.equal(r.suggestions.length, 3);
    assert.ok(r.suggestions.some((s) => s.text.includes('Budi')));
    assert.equal(await copilotCalls(), before);
    assert.ok((await eventCount('gate_skip')) >= 1);
    // balasan cepat tersimpan di database & dapat diubah admin
    const [row] = await db.execute<{ n: number }>(sql`select count(*)::int as n from ai_quick_replies where workspace_id = ${ws}`);
    assert.ok(row!.n >= 12);
  });
  test('stiker tanpa teks dan pesan beruntun basa-basi juga dilewati', async () => {
    const before = await copilotCalls();
    const sticker = await conv('Siti', [['in', null, [{ kind: 'sticker', key: 'k', mime: 'image/webp' }]]]);
    assert.equal((await generateSuggestions({ conversationId: sticker })).servedBy, 'Balasan cepat (tanpa AI)');
    const burst = await conv('Rina', [['in', 'halo'], ['in', 'oke'], ['in', 'makasih']]);
    assert.equal((await generateSuggestions({ conversationId: burst })).servedBy, 'Balasan cepat (tanpa AI)');
    assert.equal(await copilotCalls(), before);
  });
  test('pertanyaan nyata (walau diawali sapaan) tetap memanggil AI', async () => {
    const before = await copilotCalls();
    const id = await conv('Dewi', [['in', 'halo, harga paket premium berapa?']]);
    const r = await generateSuggestions({ conversationId: id });
    assert.notEqual(r.servedBy, 'Balasan cepat (tanpa AI)');
    assert.equal(await copilotCalls(), before + 1);
  });
  test('regenerate menembus gate; feature flag mati = perilaku lama', async () => {
    const id = await conv('Tono', [['in', 'terima kasih']]);
    const before = await copilotCalls();
    assert.notEqual((await generateSuggestions({ conversationId: id, regenerate: true })).servedBy, 'Balasan cepat (tanpa AI)');
    await setCfg({ features: { zeroTokenGate: false } });
    const id2 = await conv('Tono2', [['in', 'terima kasih']]);
    assert.notEqual((await generateSuggestions({ conversationId: id2 })).servedBy, 'Balasan cepat (tanpa AI)');
    assert.equal(await copilotCalls(), before + 2);
    await setCfg({ features: { zeroTokenGate: true } });
  });
});

describe('Semantic Cache FAQ', () => {
  const Q = 'Apakah produk ini punya garansi resmi selama 12 bulan?';
  test('FAQ berulang dari kontak lain dilayani cache (similarity ≥ 0.92) tanpa LLM; nama diisi ulang', async () => {
    const docId = await kbDoc('Garansi', 'Semua produk memiliki garansi resmi selama 12 bulan sejak tanggal pembelian.');
    const first = await conv('Budi Santoso', [['in', Q]]);
    const calls0 = await copilotCalls();
    const r1 = await generateSuggestions({ conversationId: first });
    assert.notEqual(r1.servedBy, 'Cache FAQ (tanpa AI)');
    assert.equal(await copilotCalls(), calls0 + 1);
    const cached = await db.select().from(aiSemanticCache).where(eq(aiSemanticCache.workspaceId, ws));
    assert.equal(cached.length, 1);
    assert.ok(!JSON.stringify(cached[0]!.suggestions).includes('Budi')); // tidak membawa identitas kontak

    const second = await conv('Siti Aminah', [['in', Q.replace('Apakah', 'apakah')]]);
    const r2 = await generateSuggestions({ conversationId: second });
    assert.equal(r2.servedBy, 'Cache FAQ (tanpa AI)');
    assert.equal(await copilotCalls(), calls0 + 1); // tidak ada panggilan LLM baru
    assert.ok(r2.knowledgeRefs.some((k) => k.id === docId));
    assert.ok((await eventCount('cache_hit')) >= 1);
    const [hit] = await db.select().from(aiSemanticCache).where(eq(aiSemanticCache.workspaceId, ws));
    assert.equal(hit!.hits, 1);
  });
  test('pertanyaan berbeda (di bawah ambang) tidak memakai cache', async () => {
    const calls0 = await copilotCalls();
    const id = await conv('Agus', [['in', 'Bagaimana cara klaim garansi kalau barang rusak sebelum 12 bulan?']]);
    const r = await generateSuggestions({ conversationId: id });
    assert.notEqual(r.servedBy, 'Cache FAQ (tanpa AI)');
    assert.equal(await copilotCalls(), calls0 + 1);
  });
  test('isolasi: workspace lain tidak pernah melihat cache workspace ini', async () => {
    const mine = await lookupSemanticCache(ws, Q, 0.92);
    assert.ok(mine.hit);
    const other = await lookupSemanticCache(wsOther, Q, 0.92);
    assert.equal(other.hit, null);
  });
  test('perubahan knowledge base menginvalidasi cache', async () => {
    assert.ok((await db.select().from(aiSemanticCache).where(eq(aiSemanticCache.workspaceId, ws))).length > 0);
    const [doc] = await db.select().from(kbDocuments).where(eq(kbDocuments.workspaceId, ws));
    await db.update(kbDocuments).set({ publishedBody: 'Garansi resmi kini 24 bulan.', updatedAt: new Date() }).where(eq(kbDocuments.id, doc!.id));
    await indexDocument(doc!.id);
    assert.equal((await db.select().from(aiSemanticCache).where(eq(aiSemanticCache.workspaceId, ws))).length, 0);
    assert.equal((await lookupSemanticCache(ws, Q, 0.92)).hit, null);
  });
  test('perubahan harga/stok produk membuat cap pengetahuan berbeda → entri lama tidak dipakai', async () => {
    const id = await conv('Lia', [['in', Q]]);
    await generateSuggestions({ conversationId: id }); // mengisi cache
    assert.ok((await lookupSemanticCache(ws, Q, 0.92)).hit);
    await db.insert(products).values({ workspaceId: ws, name: `Produk Uji ${tag}`, price: 10000, currency: 'IDR', active: true });
    assert.equal((await lookupSemanticCache(ws, Q, 0.92)).hit, null);
  });
  test('flag dimatikan atau ambang diubah → tidak ada hit', async () => {
    const id = await conv('Mira', [['in', Q]]);
    await generateSuggestions({ conversationId: id }); // isi ulang
    await setCfg({ features: { semanticCache: false } });
    const calls0 = await copilotCalls();
    await generateSuggestions({ conversationId: await conv('Nia', [['in', Q]]) });
    assert.equal(await copilotCalls(), calls0 + 1);
    await setCfg({ features: { semanticCache: true } });
  });
});

describe('Micro-RAG', () => {
  before(async () => {
    for (let i = 0; i < 6; i++) await kbDoc(`Kopi Gayo bagian ${i}`, `Informasi kopigayo nomor ${i}: biji kopigayo disangrai medium dan dikemas vakum ${i}.`);
    for (let i = 0; i < 5; i++) await db.insert(products).values({ workspaceId: ws, name: `Kopigayo Paket ${i}`, price: 40000 + i, currency: 'IDR', stock: 10 + i, active: true, description: 'Deskripsi sangat panjang. '.repeat(30), attributes: { berat: '250g' } });
  });
  test('retrieve membatasi jumlah potongan (LIMIT) ke TOP-N', async () => {
    assert.equal((await retrieve(ws, 'kopigayo disangrai', ['published'], 3)).length, 3);
    assert.equal((await retrieve(ws, 'kopigayo disangrai', ['published'], 1)).length, 1);
    assert.ok((await retrieve(ws, 'kopigayo disangrai', ['published'], 5)).length <= 5);
    assert.ok((await retrieve(ws, 'kopigayo disangrai', ['published'], 999)).length <= 10);
  });
  test('Co-Pilot memakai maks. 3 potongan KB & produk format ringkas; flag mati = 5', async () => {
    await setCfg({ features: { semanticCache: false } });
    await setModel('mock:echo');
    const q = 'tolong jelaskan kopigayo yang disangrai medium itu seperti apa';
    const r = await generateSuggestions({ conversationId: await conv('Eka', [['in', q]]) });
    const info = r.suggestions[0]!.text;
    assert.match(info, /kb=3 /);
    assert.match(info, /prod=3 /);
    assert.ok(!info.includes('Deskripsi sangat panjang'));
    await setCfg({ features: { microRag: false } });
    const legacy = (await generateSuggestions({ conversationId: await conv('Eka2', [['in', q]]) })).suggestions[0]!.text;
    assert.match(legacy, /kb=5 /);
    await setCfg({ features: { microRag: true } });
    await setModel('mock');
  });
});

describe('Sliding window & ringkasan bergulir', () => {
  const longHistory = (): ['in' | 'out', string][] => Array.from({ length: 13 }, (_, i) => [i % 2 === 0 ? 'in' : 'out', `pesan nomor ${i} tentang pesanan`] as ['in' | 'out', string]);
  test('maks. 5 pesan terakhir verbatim + ringkasan konteks sebelumnya', async () => {
    await setCfg({ features: { semanticCache: false, microRag: true } });
    await setModel('mock:echo');
    const id = await conv('Fajar', longHistory());
    const info = (await generateSuggestions({ conversationId: id })).suggestions[0]!.text;
    assert.match(info, /hist=5 /);
    assert.match(info, /summary=true/);
    await setCfg({ features: { slidingWindow: false } });
    const legacy = (await generateSuggestions({ conversationId: await conv('Fajar2', longHistory()) })).suggestions[0]!.text;
    assert.match(legacy, /hist=13 /);
    assert.match(legacy, /summary=false/);
    await setCfg({ features: { slidingWindow: true } });
    await setModel('mock');
  });
  test('jendela dapat dikonfigurasi per workspace', async () => {
    await setCfg({ windowMessages: 3 });
    await setModel('mock:echo');
    const info = (await generateSuggestions({ conversationId: await conv('Gita', longHistory()) })).suggestions[0]!.text;
    assert.match(info, /hist=3 /);
    await setCfg({ windowMessages: 5 });
    await setModel('mock');
  });
  test('ringkasan bergulir diperbarui di latar (LLM ringan) dan dipakai buildWindow', async () => {
    const id = await conv('Hana', longHistory());
    const r = await refreshRollingSummary(id, ws);
    assert.equal((r as { updated?: boolean }).updated, true);
    const [row] = await db.select().from(aiConversationSummaries).where(eq(aiConversationSummaries.conversationId, id));
    assert.equal(row!.source, 'llm');
    assert.equal(row!.coveredCount, 8);
    const w = await buildWindow(id, longHistory().map(([d, t]) => ({ who: d === 'in' ? 'Pelanggan' : 'Staf', text: t })), 5, 13);
    assert.equal(w.summarySource, 'llm');
    assert.equal(w.recent.length, 5);
    assert.equal((await refreshRollingSummary(id, ws) as { skipped?: string }).skipped, 'fresh');
  });
});

describe('Keluaran ringkas: validasi & fallback', () => {
  test('opsi >30 kata dipangkas; JSON rusak → fallback; keduanya tercatat', async () => {
    await setCfg({ features: { semanticCache: false } });
    await setModel('mock:long');
    const r = await generateSuggestions({ conversationId: await conv('Ivan', [['in', 'jelaskan detail layanan purna jual kalian']]) });
    assert.ok(r.suggestions.length === 3 && r.suggestions.every((s) => s.text.split(/\s+/).length <= 30));
    assert.ok((await eventCount('format_repaired')) >= 1);
    await setModel('mock:badjson');
    const f = await generateSuggestions({ conversationId: await conv('Joko', [['in', 'jelaskan detail layanan purna jual kalian']]) });
    assert.ok(f.suggestions.length >= 1 && f.suggestions[0]!.text.length > 0);
    assert.ok((await eventCount('format_fallback')) >= 1);
    await setModel('mock:invalid'); // teks bukan JSON sama sekali
    const g = await generateSuggestions({ conversationId: await conv('Kiki', [['in', 'jelaskan detail layanan purna jual kalian']]) });
    assert.ok(g.suggestions.length >= 1);
    await setModel('mock');
  });
});

describe('Batching ekstraksi pasif', () => {
  const run6 = async (convId: string) => {
    const calls: [string, number | undefined][] = [];
    const out: string[] = [];
    for (let i = 0; i < 12; i++) out.push(await onInboundMessage(ws, convId, async (c, d) => void calls.push([c, d])));
    redisKeys.push(`extract:cnt:${convId}`);
    return { calls, out };
  };
  test('tidak jalan di tiap pesan: hanya kelipatan 6', async () => {
    const { calls, out } = await run6(randomUUID());
    assert.equal(calls.length, 2);
    assert.deepEqual(out.map((o, i) => (o === 'scheduled' ? i + 1 : 0)).filter(Boolean), [6, 12]);
    assert.equal(out.filter((o) => o === 'skipped').length, 10);
    assert.ok((await eventCount('batch_skip')) >= 10);
  });
  test('kelipatan dapat dikonfigurasi (mis. 3)', async () => {
    await setCfg({ extractEveryN: 3 });
    const { calls } = await run6(randomUUID());
    assert.equal(calls.length, 4);
    await setCfg({ extractEveryN: 6 });
  });
  test('percakapan resolved memicu batch segera + penanda force', async () => {
    const id = randomUUID();
    redisKeys.push(`extract:force:${id}`);
    const calls: [string, number | undefined][] = [];
    assert.equal(await onResolved(ws, id, async (c, d) => void calls.push([c, d])), 'scheduled');
    assert.deepEqual(calls, [[id, 0]]);
    assert.equal(await redis.get(`extract:force:${id}`), '1');
  });
  test('flag mati → perilaku lama (tiap pesan, resolved tidak memicu)', async () => {
    await setCfg({ features: { batchExtraction: false } });
    const { calls } = await run6(randomUUID());
    assert.equal(calls.length, 12);
    assert.equal(await onResolved(ws, randomUUID(), async () => assert.fail('tidak boleh dijadwalkan')), 'legacy');
    await setCfg({ features: { batchExtraction: true } });
  });
});

describe('Model tiering (tugas latar → tier utility)', () => {
  test('extract memilih sumber utility lebih dulu; copilot tetap standar; flag mati = urutan prioritas', async () => {
    const [u] = await db.insert(aiSources).values({ workspaceId: ws, sourceType: 'custom_endpoint', adapterKind: 'mock', connectorKind: 'custom_endpoint', name: 'Murah', modelId: 'mock', priority: 50, tier: 'utility', purposes: ['extract', 'copilot', 'summarize'] }).returning();
    const req = { system: 's', messages: [{ role: 'user' as const, content: 'x' }] };
    const tierOf = async (purpose: 'extract' | 'copilot', salt: string) => {
      const out = await run({ workspaceId: ws, purpose, actor: { type: 'system' }, idempotencySalt: salt, request: req });
      const [row] = await db.select({ tier: aiRequests.tier }).from(aiRequests).where(eq(aiRequests.requestKey, out.requestKey));
      return { name: out.source.name, tier: row!.tier };
    };
    assert.deepEqual(await tierOf('extract', randomUUID()), { name: 'Murah', tier: 'utility' });
    assert.deepEqual(await tierOf('copilot', randomUUID()), { name: 'Utama', tier: 'standard' });
    await setCfg({ features: { modelTiering: false } });
    assert.deepEqual(await tierOf('extract', randomUUID()), { name: 'Utama', tier: 'standard' });
    await setCfg({ features: { modelTiering: true } });
    await db.delete(aiSources).where(eq(aiSources.id, u!.id));
  });
});

describe('Gaya per-user terkompresi', () => {
  test('TOP-2 contoh paling relevan (pgvector), terisolasi per user; ringkasan tiap N pesan', async () => {
    const mk = async (name: string) => (await db.insert(users).values({ workspaceId: ws, name, email: `${name}-${tag}@example.test`, role: 'agent', passwordHash: 'x' }).returning())[0]!.id;
    const a = await mk('stafa');
    const b = await mk('stafb');
    const texts = ['Pengiriman ke luar kota biasanya 2-3 hari kerja ya kak', 'Pembayaran bisa transfer atau QRIS kak', 'Untuk retur barang rusak kami ganti baru kak', 'Terima kasih sudah order, ditunggu pesanan berikutnya ya'];
    const seed = async (userId: string, list: string[]) => {
      await db.insert(agentStyleProfiles).values({ userId, workspaceId: ws, sampleCount: 20 }).onConflictDoNothing();
      const rows = await db.insert(agentStyleExamples).values(list.map((text) => ({ userId, workspaceId: ws, text }))).returning({ id: agentStyleExamples.id, text: agentStyleExamples.text });
      await indexExampleVectors(userId, ws, rows);
    };
    await seed(a, texts);
    await seed(b, ['Pengiriman luar kota rahasia staf B 5 hari']);
    const top = await topStyleExamples(a, ws, 'berapa lama pengiriman ke luar kota', 2);
    assert.equal(top.length, 2);
    assert.ok(top[0]!.startsWith('Pengiriman ke luar kota'));
    assert.ok(top.every((t) => !t.includes('staf B')));
    assert.deepEqual(await topStyleExamples(a, ws, 'x', 0), []);

    await setCfg({ styleSummaryEvery: 3 });
    let refreshed = 0;
    const states: string[] = [];
    for (let i = 0; i < 7; i++) states.push(await noteStaffMessageSent(a, ws, async () => { refreshed++; await db.update(agentStyleProfiles).set({ sentSinceSummary: 0 }).where(eq(agentStyleProfiles.userId, a)); }));
    assert.equal(refreshed, 2);
    assert.deepEqual(states, ['counted', 'counted', 'refreshed', 'counted', 'counted', 'refreshed', 'counted']);
    await setCfg({ styleSummaryEvery: 25 });
  });
});
