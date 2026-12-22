/**
 * Tombol AI opsional (ADR-0031) dengan adapter "mock" di workspace sementara —
 * tidak memanggil penyedia AI nyata dan tidak mengirim pesan.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { aiRequests, aiSources, channelMembers, channels, contactIdentities, contacts, conversations, createDb, messages, tasks, users, workspaces } from '@omni/db';
import { hashPassword } from '@omni/server';

const BASE = `http://127.0.0.1:${process.env.API_PORT ?? 3001}`;
const { db, client } = createDb();
const tag = randomBytes(4).toString('hex');
const password = `Uji-${randomBytes(12).toString('base64url')}-9a`;
let ws = '';
let sim = '';
let cookie = '';
let source = '';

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
const aiCalls = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(aiRequests).where(eq(aiRequests.workspaceId, ws)))[0]!.n;
let seq = 0;
const newContact = async (extra: object = {}) => (await ok('POST', '/contacts', { name: `Kontak ${tag} ${++seq}`, phone: `62813${String(Date.now() % 1_000_000).padStart(6, '0')}${seq}`, ...extra })).id as string;

before(async () => {
  const [w] = await db.insert(workspaces).values({ name: `__uji-smart-ai-${tag}` }).returning();
  ws = w!.id;
  const email = `ai-${tag}@example.test`;
  const [u] = await db.insert(users).values({ workspaceId: ws, name: 'Penguji', email, role: 'admin', passwordHash: await hashPassword(password) }).returning();
  const [c] = await db.insert(channels).values({ workspaceId: ws, type: 'simulator', name: 'Simulator uji', connStatus: 'connected', settings: {} }).returning();
  sim = c!.id;
  await db.insert(channelMembers).values({ channelId: sim, userId: u!.id });
  const login = await call('POST', '/auth/login', { email, password });
  cookie = login.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ');
});

after(async () => {
  if (ws) {
    await db.delete(aiRequests).where(eq(aiRequests.workspaceId, ws));
    await db.delete(workspaces).where(eq(workspaces.id, ws));
  }
  await client.end();
});

describe('tanpa sumber AI', () => {
  test('pesan jelas, bukan galat server; membuka halaman tidak memanggil AI', async () => {
    const id = await newContact();
    await ok('GET', `/contacts/${id}`);
    await ok('GET', '/contacts');
    await ok('GET', '/tasks?sort=smart');
    assert.equal(await aiCalls(), 0);
    const r = await call('POST', '/ai/smart/detect-tasks', { text: '- kirim penawaran besok' });
    assert.equal(r.status, 409);
    assert.match(r.data.error, /sumber AI/i);
  });
});

describe('dengan sumber AI tiruan', () => {
  before(async () => {
    const [s] = await db.insert(aiSources).values({ workspaceId: ws, sourceType: 'byok', adapterKind: 'mock', connectorKind: 'api_key', name: 'Tiruan', modelId: 'mock', purposes: ['summarize', 'extract', 'compose'] }).returning();
    source = s!.id;
    await ok('PATCH', '/ai/policy', { routingMode: 'workspace' });
  });

  test('tempel teks: hanya kolom kosong, alamat dicocokkan, tidak menyimpan apa pun', async () => {
    const id = await newContact({ company: 'PT Sudah Ada' });
    const text = 'Halo, saya Rudi\nPT Baru Sekali\nEmail rudi@barusekali.co.id\nAlamat: Jl. Mawar 5, Coblong, Kota Bandung, Jawa Barat 40135';
    const r = await ok('POST', '/ai/smart/extract-contact', { text, contactId: id });
    assert.equal(r.fields.email, 'rudi@barusekali.co.id');
    assert.equal(r.fields.company, undefined, 'kolom terisi tidak ditawarkan');
    assert.equal(r.fields.phone, undefined);
    assert.ok(r.address.regionCode.startsWith('32.73'));
    assert.match(r.address.label, /^Jl\. Mawar 5, Coblong, .*Bandung, Jawa Barat/);
    assert.equal((await db.select().from(contacts).where(eq(contacts.id, id)))[0]!.email, null);
    const blank = await ok('POST', '/ai/smart/extract-contact', { text });
    assert.equal(blank.fields.company, 'PT Baru Sekali');
    assert.equal(blank.fields.name, 'Rudi');
  });

  test('ringkasan riwayat: pratinjau 3 poin, baru tersimpan setelah disetujui', async () => {
    const id = await newContact();
    const [i] = await db.insert(contactIdentities).values({ workspaceId: ws, contactId: id, channelId: sim, identifier: `a-${tag}`, replyAddress: 'a' }).returning();
    const [v] = await db.insert(conversations).values({ workspaceId: ws, contactId: id, channelId: sim, identityId: i!.id }).returning();
    await db.insert(messages).values({ workspaceId: ws, conversationId: v!.id, channelId: sim, direction: 'in', senderType: 'contact', body: 'Berapa harga paket grosir?' });
    const preview = await ok('POST', `/contacts/${id}/ai-summary`);
    assert.equal(preview.points.length, 3);
    assert.equal((await ok('GET', `/contacts/${id}`)).smart.aiSummary, null);
    await ok('PUT', `/contacts/${id}/ai-summary`, { points: preview.points });
    assert.equal((await ok('GET', `/contacts/${id}`)).smart.aiSummary, preview.points.join('\n'));
  });

  test('ringkasan tanpa riwayat ditolak tanpa memanggil AI', async () => {
    const id = await newContact();
    const before = await aiCalls();
    assert.equal((await call('POST', `/contacts/${id}/ai-summary`)).status, 400);
    assert.equal(await aiCalls(), before);
  });

  test('variasi pesan: tiga pilihan, tidak ada pesan terkirim', async () => {
    const id = await newContact();
    const r = await ok('POST', `/contacts/${id}/ai-variations`, { intent: 'birthday', draft: 'Selamat ulang tahun!' });
    assert.equal(r.variations.length, 3);
    assert.equal((await db.execute(sql`select 1 from messages m join conversations v on v.id = m.conversation_id where v.contact_id = ${id}`)).length, 0);
  });

  test('deteksi rencana kerja menghasilkan draf berjadwal tanpa membuat tugas', async () => {
    const n = async () => (await db.select().from(tasks).where(eq(tasks.workspaceId, ws))).length;
    const count = await n();
    const r = await ok('POST', '/ai/smart/detect-tasks', { text: 'Notulen:\n- Telepon vendor besok\n- Rapikan arsip' });
    assert.deepEqual(r.drafts.map((d: any) => d.title), ['Telepon vendor', 'Rapikan arsip']);
    assert.ok(new Date(r.drafts[0].dueAt).getTime() > Date.now());
    assert.equal(r.drafts[0].type, 'call');
    assert.equal(r.drafts[1].dueAt, null);
    assert.equal(await n(), count);
  });

  test('rencana hari ini hanya mengurutkan tugas milik sendiri yang ada', async () => {
    const a = await ok('POST', '/tasks', { title: 'Rencana A', dueAt: new Date().toISOString() });
    const b = await ok('POST', '/tasks', { title: 'Rencana B', dueAt: new Date().toISOString(), priority: 'urgent' });
    const r = await ok('POST', '/ai/smart/plan-day');
    const ids = r.plan.map((p: any) => p.taskId);
    assert.ok(ids.includes(a.id) && ids.includes(b.id));
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(r.plan.every((p: any) => p.title && p.minutes > 0));
  });

  test('pecah jadi langkah: pratinjau lalu dibuat berantai, induk muncul terakhir', async () => {
    const t = await ok('POST', '/tasks', { title: 'Siapkan pameran', dueAt: new Date().toISOString() });
    const r = await ok('POST', `/ai/smart/split-task/${t.id}`);
    assert.ok(r.steps.length >= 4 && r.steps.length <= 6);
    const made = await ok('POST', `/tasks/${t.id}/steps`, { steps: r.steps });
    assert.equal(made.length, r.steps.length);
    assert.equal(made[0].blockedByTaskId, null);
    assert.equal(made[1].blockedByTaskId, made[0].id);
    const parent = (await db.select().from(tasks).where(eq(tasks.id, t.id)))[0]!;
    assert.equal(parent.blockedByTaskId, made.at(-1).id);
  });

  test('jawaban AI yang rusak dilaporkan, bukan disimpan', async () => {
    await db.update(aiSources).set({ modelId: 'mock:invalid' }).where(eq(aiSources.id, source));
    const r = await call('POST', '/ai/smart/detect-tasks', { text: '- hal lain sama sekali' });
    assert.equal(r.status, 422);
    await db.update(aiSources).set({ modelId: 'mock' }).where(eq(aiSources.id, source));
  });
});
