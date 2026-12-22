/**
 * Tombol AI opsional kalender (ADR-0032). Hanya berjalan saat ditekan; hasilnya PRATINJAU — tidak ada yang
 * disimpan atau dikirim dari sini. Pencocokan slot tetap oleh Availability Engine, bukan oleh model.
 */
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { bookings, contactNotes, deals, messages, orderItems, orders, products } from '@omni/db';
import { addDays, formatWhen, localDate, salutationOf, timezoneOfRegion, weekdayOf, zonedToUtc } from '@omni/shared';
import { loadAccessibleConversation, requirePerm, type AuthUser } from '../auth.ts';
import { HttpError, db, hintError } from '../context.ts';
import { availability, type EventType } from '../services/availability.ts';
import { contactLocation, loadEventType } from '../services/booking.ts';
import { workspaceTz } from '../services/extraction.ts';
import { assertContactAccess, scopeUserIds } from '../services/scope.ts';
import { ask, history, own } from './smart-ai.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const strings = (v: unknown, max = 6) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().slice(0, 300)).slice(0, max) : []);

/** Produk yang diminati: dari deal, pesanan, dan penyebutan nama di percakapan — tanpa AI. */
async function interests(me: AuthUser, contactId: string, lines: string[]) {
  const out = new Set<string>();
  if (me.permissions.has('pipeline.view')) {
    const open = await db.select({ title: deals.title }).from(deals).where(and(eq(deals.contactId, contactId), eq(deals.status, 'open'))).limit(5);
    for (const d of open) if (d.title) out.add(`Deal: ${d.title}`);
  }
  if (me.permissions.has('orders.view')) {
    const bought = await db.select({ name: orderItems.name }).from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId)).where(eq(orders.contactId, contactId)).orderBy(desc(orders.createdAt)).limit(5);
    for (const b of bought) out.add(`Pernah dipesan: ${b.name}`);
  }
  if (me.permissions.has('catalog.view')) {
    const text = lines.join('\n').toLowerCase();
    const catalog = await db.select({ name: products.name }).from(products).where(and(eq(products.workspaceId, me.workspaceId), eq(products.active, true))).limit(500);
    for (const p of catalog) if (p.name.length > 3 && text.includes(p.name.toLowerCase())) out.add(`Disebut di chat: ${p.name}`);
  }
  return [...out].slice(0, 8);
}

export async function calendarAiRoutes(app: FastifyInstance) {
  // ── 1-Click Pre-Meeting Briefing ──
  app.post('/ai/calendar/briefing/:id', async (req) => {
    const me = requirePerm(req, 'ai.use');
    requirePerm(req, 'calendar.view');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const [b] = await db.select().from(bookings).where(and(eq(bookings.id, id), eq(bookings.workspaceId, me.workspaceId)));
    if (!b?.contactId) throw new HttpError(404, 'Booking tidak ditemukan');
    const scope = await scopeUserIds(me);
    const contact = await own(me, b.contactId).catch((err) => {
      if (scope && !scope.includes(b.hostUserId ?? '')) throw err;
      throw new HttpError(403, 'Anda belum punya akses ke kontak ini');
    });
    const lines = await history(me, contact.id);
    const pinned = await db.select({ body: contactNotes.body }).from(contactNotes).where(and(eq(contactNotes.contactId, contact.id), eq(contactNotes.isPinned, true))).limit(5);
    const interested = await interests(me, contact.id, lines);
    const out = await ask<{ meeting_brief?: { summary?: unknown; questions?: unknown } }>(
      me,
      'summarize',
      `Siapkan briefing singkat sebelum pertemuan "${b.title}". Maksimal 5 poin ringkasan dan 3 pertanyaan yang sebaiknya ditanyakan. Hanya dari data di bawah.\nJSON {"meeting_brief":{"summary":["..."],"questions":["..."]}}\n\nNama pelanggan: ${contact.name ?? '-'}\nKebutuhan saat booking: ${b.notes ?? '-'}\nProduk terkait: ${interested.join('; ') || '-'}\nRiwayat:\n${lines.join('\n') || '(belum ada)'}`,
      900,
    );
    // Catatan tersemat & produk ditampilkan apa adanya, bukan hasil olahan model
    return { summary: strings(out.meeting_brief?.summary), questions: strings(out.meeting_brief?.questions, 3), pinned: pinned.map((p) => p.body), products: interested };
  });

  // ── Sarankan Slot Kosong ──
  app.post('/ai/calendar/suggest-slots', async (req) => {
    const me = requirePerm(req, 'ai.use');
    requirePerm(req, 'calendar.book');
    const body = z.object({ conversationId: z.string().uuid(), eventTypeId: z.string().uuid() }).parse(req.body);
    const conv = await loadAccessibleConversation(me, body.conversationId);
    await assertContactAccess(me, conv.contactId);
    const contact = await own(me, conv.contactId);
    const type: EventType = await loadEventType(me.workspaceId, body.eventTypeId);
    if (!type.active) throw hintError(409, 'calendar.type_inactive', { id: type.id });
    const incoming = await db
      .select({ body: messages.body })
      .from(messages)
      .where(and(eq(messages.conversationId, conv.id), eq(messages.direction, 'in'), eq(messages.isPrivateNote, false), isNull(messages.trashedAt), isNull(messages.deletedAt), inArray(messages.kind, ['text', 'media'])))
      .orderBy(desc(messages.createdAt))
      .limit(5);
    const text = incoming.reverse().map((m) => m.body).filter(Boolean).join('\n').slice(-1500);
    if (!text) throw new HttpError(409, 'Belum ada pesan pelanggan untuk dibaca');
    const zone = timezoneOfRegion(contact.regionCode)?.iana ?? (await workspaceTz(me.workspaceId));
    const today = localDate(Date.now(), zone);
    const dayName = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'][weekdayOf(today)];
    const parsed = await ask<{ time_windows?: unknown }>(
      me,
      'extract',
      `Hari ini ${today} (${dayName}). Dari pesan pelanggan, ambil rentang waktu yang ia usulkan untuk bertemu. pagi=08:00-11:00, siang=11:00-15:00, sore=15:00-18:00, malam=18:00-21:00. Bila tidak ada usulan waktu, kembalikan daftar kosong.\nJSON {"time_windows":[{"date":"YYYY-MM-DD","from":"HH:mm","to":"HH:mm"}]}\n\nPesan pelanggan:\n${text}`,
    );
    const windows = (Array.isArray(parsed.time_windows) ? parsed.time_windows : [])
      .map((w) => w as { date?: string; from?: string; to?: string })
      .filter((w) => DATE.test(w.date ?? '') && TIME.test(w.from ?? '') && TIME.test(w.to ?? '') && w.from! < w.to! && w.date! >= today && w.date! <= addDays(today, type.horizonDays))
      .slice(0, 8)
      .map((w) => ({ start: zonedToUtc(w.date!, w.from!, zone), end: zonedToUtc(w.date!, w.to!, zone) }));

    const region = type.kind === 'online' ? null : (await contactLocation(contact)).regionCode;
    const find = (from: number, to: number) => availability({ eventType: type, from, to, ownerUserId: contact.ownerUserId, regionCode: region }).then((r) => r.slots.map((s) => s.start));
    // Dua slot per usulan agar pilihan mencakup semua hari yang disebut
    let slots: number[] = [];
    for (const w of windows) slots.push(...(await find(w.start, w.end)).slice(0, 2));
    const matched = slots.length > 0;
    if (!matched) slots = (await find(Date.now(), Date.now() + 14 * 86400_000)).slice(0, 4);
    slots = [...new Set(slots)].sort((a, b) => a - b).slice(0, 6);
    const hello = `Halo ${salutationOf(contact)} ${contact.name ?? ''}`.trim();
    const draft = slots.length
      ? `${hello}, ${matched ? 'untuk waktu yang diusulkan' : windows.length ? 'waktu yang diusulkan sudah penuh. Alternatif terdekat' : 'berikut jadwal terdekat'} ${type.name}:\n${slots.map((s, i) => `${i + 1}. ${formatWhen(s, zone)}`).join('\n')}\nMana yang paling cocok?`
      : `${hello}, mohon maaf, jadwal ${type.name} dalam waktu dekat sudah penuh. Kami kabari bila ada slot kosong.`;
    return { understood: windows.map((w) => ({ from: new Date(w.start).toISOString(), to: new Date(w.end).toISOString() })), matched, slots: slots.map((s) => new Date(s).toISOString()), draft };
  });
}
