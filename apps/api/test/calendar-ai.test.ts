/** Tombol AI kalender dengan adapter "mock" di workspace sementara — tanpa penyedia AI nyata, tanpa kirim pesan. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { aiRequests, aiSources, bookingLinks, contactNotes, messages, products } from '@omni/db';
import { harness } from './calendar-helpers.ts';

const h = harness('kalender-ai');
const { db, state, ok, call, when } = h;
let type = '';
let contact = '';
let conv = '';
let booking = '';

const say = (body: string) => db.insert(messages).values({ workspaceId: state.ws, conversationId: conv, channelId: state.sim, direction: 'in', senderType: 'contact', kind: 'text', body });
const aiCalls = async () => (await db.select().from(aiRequests).where(eq(aiRequests.workspaceId, state.ws))).length;
const count = async () => (await db.select().from(messages).where(eq(messages.conversationId, conv))).length;

before(async () => {
  await h.setup();
  type = (await ok('POST', '/calendar/event-types', { name: 'Demo', kind: 'online', hostIds: [state.users.admin], minNoticeMin: 0 })).id;
  contact = await h.newContact();
  conv = await h.conversationFor(contact);
  await db.insert(products).values({ workspaceId: state.ws, name: 'Mesin Kopi X200', price: 1 });
  await db.insert(contactNotes).values({ workspaceId: state.ws, contactId: contact, body: 'Selalu tawarkan garansi', isPinned: true });
  await say('Saya tertarik Mesin Kopi X200. Selasa siang atau Kamis pagi bisa?');
  booking = (await ok('POST', '/calendar/bookings', { eventTypeId: type, contactId: contact, start: when(20, '09:00'), sendMessage: false })).id;
});
after(async () => {
  await db.delete(aiRequests).where(eq(aiRequests.workspaceId, state.ws));
  await h.teardown();
});

describe('tombol AI kalender', () => {
  test('tanpa sumber AI: pesan jelas; fitur kalender biasa tidak memanggil AI', async () => {
    await ok('GET', `/calendar/bookings/${booking}`);
    assert.equal(await aiCalls(), 0);
    assert.equal((await call('POST', `/ai/calendar/briefing/${booking}`, {})).status, 409);
  });

  test('briefing: catatan tersemat & produk apa adanya, ringkasan AI, tidak menyimpan apa pun', async () => {
    await db.insert(aiSources).values({ workspaceId: state.ws, sourceType: 'byok', adapterKind: 'mock', connectorKind: 'api_key', name: 'Tiruan', modelId: 'mock', purposes: ['summarize', 'extract', 'compose'] });
    await ok('PATCH', '/ai/policy', { routingMode: 'workspace' });
    const before = await count();
    const r = await ok('POST', `/ai/calendar/briefing/${booking}`, {});
    assert.deepEqual(r.pinned, ['Selalu tawarkan garansi']);
    assert.ok(r.products.includes('Disebut di chat: Mesin Kopi X200'));
    assert.ok(r.summary.length > 0 && r.questions.length > 0);
    assert.equal(await count(), before);
  });

  test('sarankan slot: hanya waktu yang benar-benar kosong, dalam rentang yang diminta; draf saja', async () => {
    const before = await count();
    const r = await ok('POST', '/ai/calendar/suggest-slots', { conversationId: conv, eventTypeId: type });
    assert.equal(r.matched, true);
    assert.equal(r.understood.length, 2);
    for (const s of r.slots) assert.ok(r.understood.some((w: any) => s >= w.from && s < w.to), `${s} di luar rentang`);
    assert.match(r.draft, /1\. (Senin|Selasa|Rabu|Kamis)/);
    assert.equal(await count(), before);
    assert.equal((await db.select().from(bookingLinks).where(eq(bookingLinks.contactId, contact))).length, 0);
  });
});
