/**
 * Halaman booking publik (ADR-0032): tautan personal (zero-form), halaman umum, dan tautan kelola mandiri.
 * Tanpa login → dibatasi lajunya, tidak pernah membocorkan data kontak yang tersimpan, dan URL bertoken
 * tidak dicatat di log akses.
 */
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { bookingLinks, bookings, contacts, eventTypes, users, workspaces } from '@omni/db';
import { buildIcs, mapsLinks, normalizePhone, recommendSlots, salutationOf, type Slot } from '@omni/shared';
import { sha256 } from '@omni/server';
import { HttpError, db, redis, settings } from '../context.ts';
import { availability } from '../services/availability.ts';
import { SLOT_TAKEN, cancelBooking, contactLocation, createBooking, loadContact, rescheduleBooking, rescheduleSlots, type Booking } from '../services/booking.ts';
import { manageToken, readManageToken } from '../services/booking-token.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Maks. jadwal mendatang per pelanggan: menu Konfigurasi (booking.maxUpcomingPerContact)
/** Token ada di URL → jangan tulis log permintaan. */
const quiet = { logLevel: 'warn' as const };

async function limit(req: FastifyRequest, bucket: 'read' | 'write') {
  const [max, windowSec] = bucket === 'read' ? [240, 60] : [Number(process.env.BOOKING_WRITE_LIMIT ?? 10), 600];
  const key = `rate:book:${bucket}:${req.ip}:${Math.floor(Date.now() / (windowSec * 1000))}`;
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, windowSec);
  if (n > max) throw new HttpError(429, 'Terlalu banyak permintaan. Coba lagi beberapa menit lagi.');
}

const instant = z.iso.datetime({ offset: true }).transform((s) => Date.parse(s));
const range = z.object({ from: instant, to: instant }).refine((r) => r.to > r.from && r.to - r.from <= 62 * 86400_000, 'Rentang tidak valid');

/** Hanya waktu — identitas staf lain dan alasan sibuk tidak dikirim ke publik. */
const publicSlots = (slots: Slot[]) => ({ slots: slots.map((s) => new Date(s.start).toISOString()), recommended: recommendSlots(slots).map((s) => new Date(s.start).toISOString()) });

async function typeInfo(type: typeof eventTypes.$inferSelect) {
  const [w] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, type.workspaceId));
  return { business: w?.name ?? '', name: type.name, description: type.description, kind: type.kind, durationMin: type.durationMin, locationText: type.kind === 'online' ? type.locationText : null, horizonDays: type.horizonDays };
}

async function linkOf(token: string) {
  const [row] = await db
    .select({ link: bookingLinks, type: eventTypes })
    .from(bookingLinks)
    .innerJoin(eventTypes, eq(eventTypes.id, bookingLinks.eventTypeId))
    .where(and(eq(bookingLinks.tokenHash, sha256(token)), gt(bookingLinks.expiresAt, new Date())));
  if (!row || !row.type.active) throw new HttpError(404, 'Tautan booking tidak berlaku atau sudah kedaluwarsa');
  const contact = await loadContact(row.link.workspaceId, row.link.contactId).catch(() => null);
  if (!contact) throw new HttpError(404, 'Tautan booking tidak berlaku atau sudah kedaluwarsa');
  return { ...row, contact };
}

async function publicType(id: string) {
  const [type] = UUID.test(id) ? await db.select().from(eventTypes).where(and(eq(eventTypes.id, id), eq(eventTypes.active, true), eq(eventTypes.publicEnabled, true))) : [];
  if (!type) throw new HttpError(404, 'Halaman booking tidak tersedia');
  return type;
}

async function managed(token: string) {
  const t = readManageToken(token);
  const [b] = t ? await db.select().from(bookings).where(and(eq(bookings.id, t.id), eq(bookings.tokenVersion, t.version))) : [];
  if (!b) throw new HttpError(404, 'Tautan tidak berlaku');
  return b;
}

async function bookingView(b: Booking) {
  const [w] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, b.workspaceId));
  const [host] = b.hostUserId ? await db.select({ name: users.name }).from(users).where(eq(users.id, b.hostUserId)) : [];
  const active = b.status === 'confirmed' && b.startsAt.getTime() > Date.now();
  return {
    business: w?.name ?? '',
    title: b.title,
    kind: b.kind,
    status: b.status,
    startsAt: b.startsAt,
    endsAt: b.endsAt,
    timezone: b.timezone,
    hostName: host?.name?.split(' ')[0] ?? null,
    meetingUrl: active ? b.meetingUrl : null,
    locationText: active ? b.locationText : null,
    maps: active && b.kind !== 'online' ? mapsLinks({ latitude: b.latitude, longitude: b.longitude, address: b.locationText }) : null,
    canChange: active,
    manageToken: manageToken(b),
  };
}

const submit = z.object({
  start: instant,
  timezone: z.string().max(64).optional(),
  notes: z.string().max(1000).optional(),
  /** Hanya untuk kunjungan bila alamat belum tercatat */
  address: z.string().trim().max(500).optional(),
});

export async function upcomingLimit(workspaceId: string) {
  return settings.get(workspaceId, 'booking.maxUpcomingPerContact');
}

async function upcoming(contactId: string) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(bookings).where(and(eq(bookings.contactId, contactId), eq(bookings.status, 'confirmed'), gt(bookings.startsAt, new Date())));
  return r!.n;
}

export async function bookingPublicRoutes(app: FastifyInstance) {
  // ── Tautan personal (zero-form) ───────────────────────────────────────────
  app.get('/book/link/:token', quiet, async (req) => {
    await limit(req, 'read');
    const { link, type, contact } = await linkOf((req.params as { token: string }).token);
    const [booked] = link.bookingId ? await db.select().from(bookings).where(and(eq(bookings.id, link.bookingId), eq(bookings.status, 'confirmed'), gt(bookings.startsAt, new Date()))) : [];
    const location = type.kind === 'online' ? null : await contactLocation(contact);
    return {
      type: await typeInfo(type),
      greeting: `${salutationOf(contact)} ${(contact.name ?? '').split(' ')[0]}`.trim(),
      needsAddress: !!location && !location.locationText && location.latitude == null,
      booking: booked ? await bookingView(booked) : null,
    };
  });

  app.get('/book/link/:token/slots', quiet, async (req) => {
    await limit(req, 'read');
    const { type, contact } = await linkOf((req.params as { token: string }).token);
    const q = range.parse(req.query);
    const region = type.kind === 'online' ? null : (await contactLocation(contact)).regionCode;
    return publicSlots((await availability({ eventType: type, from: q.from, to: q.to, ownerUserId: contact.ownerUserId, regionCode: region })).slots);
  });

  app.post('/book/link/:token', quiet, async (req) => {
    await limit(req, 'write');
    const { link, type, contact } = await linkOf((req.params as { token: string }).token);
    const body = submit.parse(req.body);
    const lock = `lock:booklink:${link.id}`;
    if (!(await redis.set(lock, '1', 'EX', 60, 'NX'))) throw new HttpError(409, 'Permintaan sedang diproses');
    try {
      const [current] = await db.select({ bookingId: bookingLinks.bookingId }).from(bookingLinks).where(eq(bookingLinks.id, link.id));
      if (current?.bookingId) {
        const [active] = await db.select({ id: bookings.id }).from(bookings).where(and(eq(bookings.id, current.bookingId), eq(bookings.status, 'confirmed'), gt(bookings.startsAt, new Date())));
        if (active) throw new HttpError(409, 'Tautan ini sudah dipakai. Gunakan menu ubah jadwal.');
      }
      if ((await upcoming(contact.id)) >= (await upcomingLimit(link.workspaceId))) throw new HttpError(409, 'Anda sudah punya beberapa jadwal mendatang. Hubungi kami untuk menambah.');
      const known = type.kind === 'online' ? null : await contactLocation(contact);
      const booking = await createBooking({
        workspaceId: link.workspaceId,
        eventTypeId: type.id,
        contactId: contact.id,
        conversationId: link.conversationId,
        start: body.start,
        timezone: body.timezone,
        notes: body.notes,
        source: 'link',
        actor: { userId: null, by: 'customer' },
        addressText: known && !known.locationText && known.latitude == null ? body.address : undefined,
      });
      await db.update(bookingLinks).set({ bookingId: booking.id }).where(eq(bookingLinks.id, link.id));
      return await bookingView(booking);
    } finally {
      await redis.del(lock);
    }
  });

  // ── Halaman umum per jenis acara (harus diaktifkan) ───────────────────────
  app.get('/book/event/:id', async (req) => {
    await limit(req, 'read');
    const type = await publicType((req.params as { id: string }).id);
    return { type: await typeInfo(type), greeting: null, needsAddress: type.kind !== 'online', booking: null };
  });

  app.get('/book/event/:id/slots', async (req) => {
    await limit(req, 'read');
    const type = await publicType((req.params as { id: string }).id);
    const q = range.parse(req.query);
    return publicSlots((await availability({ eventType: type, from: q.from, to: q.to })).slots);
  });

  app.post('/book/event/:id', async (req) => {
    await limit(req, 'write');
    const type = await publicType((req.params as { id: string }).id);
    const body = submit
      .extend({ name: z.string().trim().min(2).max(120), phone: z.string().max(30).optional(), email: z.email().max(200).optional().or(z.literal('')), website: z.string().max(200).optional() })
      .parse(req.body);
    // Kolom jebakan bot: manusia tidak pernah mengisinya
    if (body.website) throw new HttpError(400, 'Permintaan ditolak');
    const phone = body.phone ? normalizePhone(body.phone) : null;
    const email = body.email ? body.email.toLowerCase() : null;
    if (body.phone && !phone) throw new HttpError(400, 'Nomor WhatsApp tidak valid');
    if (!phone && !email) throw new HttpError(400, 'Isi nomor WhatsApp atau email');
    if (type.kind !== 'online' && !body.address) throw new HttpError(400, 'Isi alamat kunjungan');
    // Satukan dengan kontak yang sama (ADR-0006) tanpa menimpa datanya
    const [found] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.workspaceId, type.workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), isNull(contacts.anonymizedAt), eq(contacts.isGroup, false), phone ? eq(contacts.phone, phone) : sql`lower(${contacts.email}) = ${email}`))
      .limit(1);
    const contactId = found?.id ?? (await db.insert(contacts).values({ workspaceId: type.workspaceId, name: body.name, phone, email, source: 'booking' }).returning({ id: contacts.id }))[0]!.id;
    if (found && (await upcoming(found.id)) >= (await upcomingLimit(type.workspaceId))) throw new HttpError(409, SLOT_TAKEN);
    const booking = await createBooking({
      workspaceId: type.workspaceId,
      eventTypeId: type.id,
      contactId,
      start: body.start,
      timezone: body.timezone,
      notes: body.notes,
      source: 'public',
      actor: { userId: null, by: 'customer' },
      addressText: body.address,
    });
    return bookingView(booking);
  });

  // ── Kelola mandiri ────────────────────────────────────────────────────────
  app.get('/book/manage/:token', quiet, async (req) => {
    await limit(req, 'read');
    return bookingView(await managed((req.params as { token: string }).token));
  });

  app.get('/book/manage/:token/slots', quiet, async (req) => {
    await limit(req, 'read');
    const b = await managed((req.params as { token: string }).token);
    const q = range.parse(req.query);
    return publicSlots((await rescheduleSlots(b, q.from, q.to)).slots);
  });

  app.post('/book/manage/:token/reschedule', quiet, async (req) => {
    await limit(req, 'write');
    const b = await managed((req.params as { token: string }).token);
    if (b.startsAt.getTime() <= Date.now()) throw new HttpError(409, 'Jadwal ini sudah lewat');
    const body = z.object({ start: instant, timezone: z.string().max(64).optional() }).parse(req.body);
    return bookingView(await rescheduleBooking(b, { ...body, actor: { userId: null, by: 'customer' } }));
  });

  app.post('/book/manage/:token/cancel', quiet, async (req) => {
    await limit(req, 'write');
    const b = await managed((req.params as { token: string }).token);
    if (b.startsAt.getTime() <= Date.now()) throw new HttpError(409, 'Jadwal ini sudah lewat');
    const body = z.object({ reason: z.string().max(500).optional() }).parse(req.body ?? {});
    return bookingView(await cancelBooking(b, { ...body, actor: { userId: null, by: 'customer' } }));
  });

  app.get('/book/manage/:token/event.ics', quiet, async (req, reply) => {
    await limit(req, 'read');
    const b = await managed((req.params as { token: string }).token);
    const ics = buildIcs([{ uid: `${b.id}@omni-crm`, start: b.startsAt.getTime(), end: b.endsAt.getTime(), summary: b.title, location: b.meetingUrl ?? b.locationText, url: b.meetingUrl, status: b.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED' }]);
    return reply.header('content-type', 'text/calendar; charset=utf-8').header('content-disposition', 'attachment; filename="jadwal.ics"').send(ics);
  });
}
