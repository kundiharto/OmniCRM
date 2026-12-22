/** Kalender internal, jenis acara, dan booking oleh staf (ADR-0032). */
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  bookingLinks,
  bookingResources,
  bookings,
  contactAddresses,
  contacts,
  eventTypeHosts,
  eventTypeResources,
  eventTypes,
  externalBusyBlocks,
  externalCalendars,
  leadStatuses,
  messageTemplates,
  products,
  tasks,
  users,
} from '@omni/db';
import { EVENT_KINDS, TRAVEL_TAG, effectiveHours, isTimeZone, localDate, mapsLinks, parseMapsPoint, recommendSlots, salutationOf, type EventKind } from '@omni/shared';
import { newToken, sha256 } from '@omni/server';
import { loadAccessibleConversation, requirePerm, type AuthUser } from '../auth.ts';
import { HttpError, db, hintError } from '../context.ts';
import { assertCanBulkExport, sendCsv } from '../services/csv-export.ts';
import { audit } from '../services/audit.ts';
import { availability, eventHosts } from '../services/availability.ts';
import { cancelBooking, contactLocation, createBooking, loadContact, loadEventType, reload, rescheduleBooking, rescheduleSlots, setOutcome, type Booking } from '../services/booking.ts';
import { runNoShow, runReminders } from '../services/booking-jobs.ts';
import { sendBookingMessage } from '../services/booking-messages.ts';
import { manageUrl, webBaseUrl } from '../services/booking-token.ts';
import { pushBooking } from '../services/calendar-sync.ts';
import { workspaceTz } from '../services/extraction.ts';
import { assertContactAccess, contactScope, scopeUserIds, taskScope } from '../services/scope.ts';
import { smartSettings, vipSql } from '../services/smart-contact.ts';
import { createOnce } from '../services/smart-task.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOf = (req: FastifyRequest, what = 'Data') => {
  const id = (req.params as { id: string }).id;
  if (!UUID.test(id)) throw new HttpError(404, `${what} tidak ditemukan`);
  return id;
};
const instant = z.iso.datetime({ offset: true }).transform((s) => Date.parse(s));
const range = z.object({ from: instant, to: instant }).refine((r) => r.to > r.from && r.to - r.from <= 92 * 86400_000, 'Rentang waktu tidak valid (maksimal 92 hari)');
const httpUrl = z.url({ protocol: /^https?$/ }).max(500);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/);
const hoursSchema = z.object({
  timezone: z.string().min(1).max(64),
  days: z.record(z.string().regex(/^[0-6]$/), z.tuple([hhmm, hhmm]).refine(([a, b]) => a < b, 'Jam selesai harus setelah jam mulai').nullable()),
});

const typeBody = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1000).nullable().optional(),
  kind: z.enum(Object.keys(EVENT_KINDS) as [EventKind, ...EventKind[]]),
  durationMin: z.number().int().min(5).max(480),
  bufferBeforeMin: z.number().int().min(0).max(240),
  bufferAfterMin: z.number().int().min(0).max(240),
  minNoticeMin: z.number().int().min(0).max(20160),
  horizonDays: z.number().int().min(1).max(90),
  slotStepMin: z.number().int().min(5).max(240),
  hours: hoursSchema.nullable().optional(),
  meetingProvider: z.enum(['auto', 'custom', 'none']),
  meetingUrl: httpUrl.nullable().optional().or(z.literal('').transform(() => null)),
  locationText: z.string().max(300).nullable().optional(),
  contactStatusId: z.string().uuid().nullable().optional(),
  prepTaskEnabled: z.boolean(),
  prepTaskTitle: z.string().max(200).nullable().optional(),
  prepTaskDaysBefore: z.number().int().min(0).max(14),
  messagesEnabled: z.boolean(),
  reminderTemplateId: z.string().uuid().nullable().optional(),
  publicEnabled: z.boolean(),
  active: z.boolean(),
  hostIds: z.array(z.string().uuid()).max(50),
  resourceIds: z.array(z.string().uuid()).max(50),
});

/** Jenis bawaan agar form baru cukup diisi nama & anggota. */
const DEFAULTS = { durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: 15, minNoticeMin: 120, horizonDays: 30, slotStepMin: 30, meetingProvider: 'auto', prepTaskEnabled: true, prepTaskDaysBefore: 1, messagesEnabled: true, publicEnabled: false, active: true, hostIds: [], resourceIds: [] } as const;
const KIND_DEFAULTS: Record<EventKind, Partial<typeof eventTypes.$inferInsert>> = {
  online: {},
  onsite: { durationMin: 60, bufferBeforeMin: 60, bufferAfterMin: 60, minNoticeMin: 1440, slotStepMin: 60 },
  demo: { durationMin: 90, bufferBeforeMin: 60, bufferAfterMin: 60, minNoticeMin: 1440, slotStepMin: 60 },
};

async function checkRefs(workspaceId: string, b: Partial<z.infer<typeof typeBody>>) {
  const all = async (ids: string[], table: typeof users | typeof bookingResources, what: string) => {
    if (!ids.length) return;
    const found = await db.select({ id: table.id }).from(table).where(and(eq(table.workspaceId, workspaceId), inArray(table.id, ids)));
    if (found.length !== new Set(ids).size) throw new HttpError(400, `${what} tidak ditemukan`);
  };
  await all(b.hostIds ?? [], users, 'Anggota tim');
  await all(b.resourceIds ?? [], bookingResources, 'Unit demo');
  if (b.contactStatusId) {
    const [s] = await db.select({ id: leadStatuses.id }).from(leadStatuses).where(and(eq(leadStatuses.id, b.contactStatusId), eq(leadStatuses.workspaceId, workspaceId)));
    if (!s) throw new HttpError(400, 'Status prospek tidak ditemukan');
  }
  if (b.reminderTemplateId) {
    const [t] = await db.select({ id: messageTemplates.id }).from(messageTemplates).where(and(eq(messageTemplates.id, b.reminderTemplateId), eq(messageTemplates.workspaceId, workspaceId)));
    if (!t) throw new HttpError(400, 'Template tidak ditemukan');
  }
  if (b.hours && !isTimeZone(b.hours.timezone)) throw new HttpError(400, 'Zona waktu tidak dikenal');
}

async function saveMembers(typeId: string, b: Partial<z.infer<typeof typeBody>>) {
  if (b.hostIds) {
    const current = await db.select({ id: eventTypeHosts.userId }).from(eventTypeHosts).where(eq(eventTypeHosts.eventTypeId, typeId));
    const gone = current.filter((c) => !b.hostIds!.includes(c.id)).map((c) => c.id);
    if (gone.length) await db.delete(eventTypeHosts).where(and(eq(eventTypeHosts.eventTypeId, typeId), inArray(eventTypeHosts.userId, gone)));
    // Anggota lama mempertahankan giliran round-robin
    for (const userId of b.hostIds) await db.insert(eventTypeHosts).values({ eventTypeId: typeId, userId }).onConflictDoNothing();
  }
  if (b.resourceIds) {
    await db.delete(eventTypeResources).where(eq(eventTypeResources.eventTypeId, typeId));
    if (b.resourceIds.length) await db.insert(eventTypeResources).values([...new Set(b.resourceIds)].map((resourceId) => ({ eventTypeId: typeId, resourceId })));
  }
}

async function listTypes(workspaceId: string) {
  const types = await db.select().from(eventTypes).where(eq(eventTypes.workspaceId, workspaceId)).orderBy(desc(eventTypes.active), asc(eventTypes.name));
  const ids = types.map((t) => t.id);
  const hosts = ids.length ? await db.select({ t: eventTypeHosts.eventTypeId, id: users.id, name: users.name, active: users.active }).from(eventTypeHosts).innerJoin(users, eq(users.id, eventTypeHosts.userId)).where(inArray(eventTypeHosts.eventTypeId, ids)).orderBy(users.name) : [];
  const res = ids.length ? await db.select().from(eventTypeResources).where(inArray(eventTypeResources.eventTypeId, ids)) : [];
  return types.map((t) => ({
    ...t,
    hostIds: hosts.filter((h) => h.t === t.id).map((h) => h.id),
    hosts: hosts.filter((h) => h.t === t.id && h.active).map((h) => ({ id: h.id, name: h.name })),
    resourceIds: res.filter((r) => r.eventTypeId === t.id).map((r) => r.resourceId),
    publicUrl: t.publicEnabled && t.active ? `${webBaseUrl()}/book/e/${t.id}` : null,
  }));
}

// ── Akses booking ───────────────────────────────────────────────────────────
/** Booking terlihat bila host-nya dalam cakupan data, dibuat sendiri, atau kontaknya boleh dilihat. */
async function visibleBookings(me: AuthUser, rows: Booking[]) {
  const ids = await scopeUserIds(me);
  if (!ids) return new Set(rows.map((r) => r.id));
  const direct = rows.filter((r) => (r.hostUserId && ids.includes(r.hostUserId)) || r.createdBy === me.id);
  const rest = rows.filter((r) => !direct.includes(r) && r.contactId);
  const allowed = rest.length && me.permissions.has('contacts.view') ? await db.select({ id: contacts.id }).from(contacts).where(and(inArray(contacts.id, rest.map((r) => r.contactId!)), await contactScope(me))) : [];
  return new Set([...direct.map((r) => r.id), ...rest.filter((r) => allowed.some((a) => a.id === r.contactId)).map((r) => r.id)]);
}

async function ownBooking(me: AuthUser, id: string) {
  if (!UUID.test(id)) throw new HttpError(404, 'Booking tidak ditemukan');
  const [b] = await db.select().from(bookings).where(and(eq(bookings.id, id), eq(bookings.workspaceId, me.workspaceId)));
  if (!b) throw new HttpError(404, 'Booking tidak ditemukan');
  if (!(await visibleBookings(me, [b])).has(b.id)) throw new HttpError(403, 'Booking ini di luar cakupan data Anda');
  return b;
}

async function decorate(rows: Booking[]) {
  const cIds = [...new Set(rows.map((r) => r.contactId).filter((x): x is string => !!x))];
  const uIds = [...new Set(rows.map((r) => r.hostUserId).filter((x): x is string => !!x))];
  const rIds = [...new Set(rows.map((r) => r.resourceId).filter((x): x is string => !!x))];
  const cs = cIds.length ? await db.select({ id: contacts.id, name: contacts.name, phone: contacts.phone, email: contacts.email }).from(contacts).where(inArray(contacts.id, cIds)) : [];
  const us = uIds.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, uIds)) : [];
  const rs = rIds.length ? await db.select({ id: bookingResources.id, name: bookingResources.name }).from(bookingResources).where(inArray(bookingResources.id, rIds)) : [];
  return rows.map((b) => {
    const c = cs.find((x) => x.id === b.contactId);
    const { tokenVersion: _t, ...rest } = b;
    return {
      ...rest,
      contactName: c?.name ?? null,
      contactPhone: c?.phone ?? null,
      contactEmail: c?.email ?? null,
      hostName: us.find((x) => x.id === b.hostUserId)?.name ?? null,
      resourceName: rs.find((x) => x.id === b.resourceId)?.name ?? null,
      maps: b.kind === 'online' ? null : mapsLinks({ latitude: b.latitude, longitude: b.longitude, address: b.locationText }),
    };
  });
}
const view = async (b: Booking) => ({ ...(await decorate([b]))[0]!, manageUrl: manageUrl(b) });

async function slotView(found: Awaited<ReturnType<typeof availability>>) {
  const names = new Map(found.members.map((m) => [m.userId, m.name]));
  const iso = (s: (typeof found.slots)[number]) => ({ start: new Date(s.start).toISOString(), end: new Date(s.end).toISOString(), areaScore: s.areaScore, hosts: s.hosts.map((h) => ({ id: h.userId, name: names.get(h.userId) ?? '' })) });
  return { sticky: found.sticky, slots: found.slots.map(iso), recommended: recommendSlots(found.slots).map((s) => new Date(s.start).toISOString()) };
}

export async function calendarRoutes(app: FastifyInstance) {
  app.get('/calendar/bookings/export', async (req, reply) => {
    const me = requirePerm(req, 'calendar.export');
    assertCanBulkExport(me);
    const rows = await db
      .select({ judul: bookings.title, jenis: bookings.kind, status: bookings.status, mulai: bookings.startsAt, selesai: bookings.endsAt, zona_waktu: bookings.timezone, kontak: contacts.name, telepon: contacts.phone, host: users.name, lokasi: bookings.locationText, sumber: bookings.source, dibuat: bookings.createdAt })
      .from(bookings)
      .leftJoin(contacts, eq(contacts.id, bookings.contactId))
      .leftJoin(users, eq(users.id, bookings.hostUserId))
      .where(eq(bookings.workspaceId, me.workspaceId))
      .orderBy(desc(bookings.startsAt))
      .limit(50_000);
    return sendCsv(req, reply, me, 'booking', 'booking', ['judul', 'jenis', 'status', 'mulai', 'selesai', 'zona_waktu', 'kontak', 'telepon', 'host', 'lokasi', 'sumber', 'dibuat'], rows);
  });

  // ── Pengaturan jenis acara ────────────────────────────────────────────────
  app.get('/calendar/event-types', async (req) => listTypes(requirePerm(req, 'calendar.view').workspaceId));

  app.get('/calendar/options', async (req) => {
    const me = requirePerm(req, 'calendar.view');
    const ws = me.workspaceId;
    const manage = me.permissions.has('calendar.manage');
    return {
      users: await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.workspaceId, ws), eq(users.active, true))).orderBy(users.name),
      resources: await db.select().from(bookingResources).where(eq(bookingResources.workspaceId, ws)).orderBy(bookingResources.name),
      leadStatuses: await db.select({ id: leadStatuses.id, name: leadStatuses.name }).from(leadStatuses).where(eq(leadStatuses.workspaceId, ws)).orderBy(leadStatuses.position),
      products: manage ? await db.select({ id: products.id, name: products.name }).from(products).where(and(eq(products.workspaceId, ws), eq(products.active, true))).orderBy(products.name).limit(500) : [],
      templates: manage ? await db.select({ id: messageTemplates.id, name: messageTemplates.name, language: messageTemplates.language }).from(messageTemplates).where(and(eq(messageTemplates.workspaceId, ws), eq(messageTemplates.status, 'APPROVED'))) : [],
    };
  });

  app.post('/calendar/event-types', async (req) => {
    const me = requirePerm(req, 'calendar.manage');
    const raw = z.object({ kind: z.enum(['online', 'onsite', 'demo']).default('online') }).passthrough().parse(req.body);
    const b = typeBody.parse({ ...DEFAULTS, ...KIND_DEFAULTS[raw.kind], ...raw });
    await checkRefs(me.workspaceId, b);
    const { hostIds, resourceIds, ...values } = b;
    const [row] = await db.insert(eventTypes).values({ ...values, workspaceId: me.workspaceId }).returning();
    await saveMembers(row!.id, { hostIds, resourceIds });
    return (await listTypes(me.workspaceId)).find((t) => t.id === row!.id);
  });

  app.patch('/calendar/event-types/:id', async (req) => {
    const me = requirePerm(req, 'calendar.manage');
    const type = await loadEventType(me.workspaceId, idOf(req, 'Jenis acara'));
    const b = typeBody.partial().parse(req.body);
    await checkRefs(me.workspaceId, b);
    const { hostIds, resourceIds, ...values } = b;
    await db.update(eventTypes).set({ ...values, updatedAt: new Date() }).where(eq(eventTypes.id, type.id));
    await saveMembers(type.id, { hostIds, resourceIds });
    return (await listTypes(me.workspaceId)).find((t) => t.id === type.id);
  });

  app.delete('/calendar/event-types/:id', async (req) => {
    const me = requirePerm(req, 'calendar.manage');
    const type = await loadEventType(me.workspaceId, idOf(req, 'Jenis acara'));
    const [used] = await db.select({ id: bookings.id }).from(bookings).where(eq(bookings.eventTypeId, type.id)).limit(1);
    // Punya riwayat → dinonaktifkan agar booking lama tetap utuh
    if (used) await db.update(eventTypes).set({ active: false, publicEnabled: false }).where(eq(eventTypes.id, type.id));
    else await db.delete(eventTypes).where(eq(eventTypes.id, type.id));
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'calendar.event_type.delete', 'event_type', type.id, null, { name: type.name, archived: !!used }, req.ip);
    return { ok: true, archived: !!used };
  });

  const resourceBody = z.object({ name: z.string().trim().min(1).max(100), productId: z.string().uuid().nullable().optional(), active: z.boolean().optional() });
  const checkProduct = async (ws: string, id: string | null | undefined) => {
    if (!id) return;
    const [p] = await db.select({ id: products.id }).from(products).where(and(eq(products.id, id), eq(products.workspaceId, ws)));
    if (!p) throw new HttpError(400, 'Produk tidak ditemukan');
  };
  app.post('/calendar/resources', async (req) => {
    const me = requirePerm(req, 'calendar.manage');
    const b = resourceBody.parse(req.body);
    await checkProduct(me.workspaceId, b.productId);
    const [row] = await db.insert(bookingResources).values({ ...b, workspaceId: me.workspaceId }).returning();
    return row;
  });
  app.patch('/calendar/resources/:id', async (req) => {
    const me = requirePerm(req, 'calendar.manage');
    const b = resourceBody.partial().parse(req.body);
    await checkProduct(me.workspaceId, b.productId);
    const [row] = await db.update(bookingResources).set(b).where(and(eq(bookingResources.id, idOf(req, 'Unit')), eq(bookingResources.workspaceId, me.workspaceId))).returning();
    if (!row) throw new HttpError(404, 'Unit tidak ditemukan');
    return row;
  });

  // ── Ketersediaan ──────────────────────────────────────────────────────────
  app.get('/calendar/availability', async (req) => {
    const me = requirePerm(req, 'calendar.view');
    const q = range.safeExtend({ eventTypeId: z.string().uuid(), contactId: z.string().uuid().optional(), hostUserId: z.string().uuid().optional() }).parse(req.query);
    const type = await loadEventType(me.workspaceId, q.eventTypeId);
    let owner: string | null = null;
    let region: string | null = null;
    if (q.contactId) {
      await assertContactAccess(me, q.contactId);
      const c = await loadContact(me.workspaceId, q.contactId);
      owner = c.ownerUserId;
      region = (await contactLocation(c)).regionCode;
    }
    return slotView(await availability({ eventType: type, from: q.from, to: q.to, ownerUserId: owner, regionCode: region, hostUserId: q.hostUserId, ignoreNotice: true }));
  });

  // ── Booking ───────────────────────────────────────────────────────────────
  app.post('/calendar/bookings', async (req) => {
    const me = requirePerm(req, 'calendar.book');
    const b = z
      .object({ eventTypeId: z.string().uuid(), contactId: z.string().uuid(), start: instant, hostUserId: z.string().uuid().optional(), conversationId: z.string().uuid().optional(), notes: z.string().max(2000).optional(), sendMessage: z.boolean().default(true), timezone: z.string().max(64).optional() })
      .parse(req.body);
    await assertContactAccess(me, b.contactId);
    if (b.conversationId) {
      const conv = await loadAccessibleConversation(me, b.conversationId);
      if (conv.contactId !== b.contactId) throw new HttpError(400, 'Percakapan bukan milik kontak ini');
    }
    const booking = await createBooking({ ...b, workspaceId: me.workspaceId, source: 'staff', actor: { userId: me.id, by: 'staff' }, timezone: b.timezone ?? (await workspaceTz(me.workspaceId)) });
    return view(booking);
  });

  app.get('/calendar/bookings/:id', async (req) => view(await ownBooking(requirePerm(req, 'calendar.view'), idOf(req, 'Booking'))));

  app.get('/calendar/contacts/:id/bookings', async (req) => {
    const me = requirePerm(req, 'calendar.view');
    const contactId = idOf(req, 'Kontak');
    await assertContactAccess(me, contactId);
    const rows = await db.select().from(bookings).where(and(eq(bookings.workspaceId, me.workspaceId), eq(bookings.contactId, contactId))).orderBy(desc(bookings.startsAt)).limit(30);
    return decorate(rows);
  });

  app.patch('/calendar/bookings/:id', async (req) => {
    const me = requirePerm(req, 'calendar.book');
    const b = await ownBooking(me, idOf(req, 'Booking'));
    const body = z.object({ notes: z.string().max(2000).nullable().optional(), meetingUrl: httpUrl.nullable().optional(), locationText: z.string().max(500).nullable().optional() }).parse(req.body);
    await db.update(bookings).set({ ...body, syncPending: true, updatedAt: new Date() }).where(eq(bookings.id, b.id));
    await pushBooking(b.id);
    return view(await reload(b.id));
  });

  app.get('/calendar/bookings/:id/slots', async (req) => {
    const me = requirePerm(req, 'calendar.book');
    const b = await ownBooking(me, idOf(req, 'Booking'));
    const q = range.safeExtend({ hostUserId: z.string().uuid().optional() }).parse(req.query);
    return slotView(await rescheduleSlots(b, q.from, q.to, { hostUserId: q.hostUserId, ignoreNotice: true }));
  });

  app.post('/calendar/bookings/:id/reschedule', async (req) => {
    const me = requirePerm(req, 'calendar.book');
    const b = await ownBooking(me, idOf(req, 'Booking'));
    const body = z.object({ start: instant, hostUserId: z.string().uuid().optional(), sendMessage: z.boolean().default(true) }).parse(req.body);
    return view(await rescheduleBooking(b, { ...body, actor: { userId: me.id, by: 'staff' } }));
  });

  app.post('/calendar/bookings/:id/cancel', async (req) => {
    const me = requirePerm(req, 'calendar.book');
    const b = await ownBooking(me, idOf(req, 'Booking'));
    const body = z.object({ reason: z.string().max(500).optional(), sendMessage: z.boolean().default(true) }).parse(req.body ?? {});
    return view(await cancelBooking(b, { ...body, actor: { userId: me.id, by: 'staff' } }));
  });

  app.post('/calendar/bookings/:id/outcome', async (req) => {
    const me = requirePerm(req, 'calendar.book');
    const b = await ownBooking(me, idOf(req, 'Booking'));
    const body = z.object({ status: z.enum(['completed', 'no_show']) }).parse(req.body);
    return view(await setOutcome(b, body.status, { userId: me.id, by: 'staff' }));
  });

  /** Perubahan dari kalender staf: pelanggan baru diberi tahu setelah staf memilih di sini. */
  app.post('/calendar/bookings/:id/resolve-change', async (req) => {
    const me = requirePerm(req, 'calendar.book');
    const b = await ownBooking(me, idOf(req, 'Booking'));
    const change = b.pendingChange;
    if (!change) throw new HttpError(409, 'Tidak ada perubahan yang menunggu');
    const { action } = z.object({ action: z.enum(['notify', 'silent', 'revert', 'cancel', 'restore']) }).parse(req.body);
    const allowed = change.type === 'moved' ? ['notify', 'silent', 'revert'] : ['cancel', 'restore'];
    if (!allowed.includes(action)) throw new HttpError(400, 'Pilihan tidak cocok dengan jenis perubahan');
    let sent: Awaited<ReturnType<typeof sendBookingMessage>> | null = null;
    if (action === 'cancel') return view(await cancelBooking(b, { actor: { userId: me.id, by: 'staff' }, reason: 'Dihapus dari kalender staf' }));
    if (action === 'revert') {
      const start = Date.parse(change.previousStartsAt);
      const shift = start - b.startsAt.getTime();
      const duration = b.endsAt.getTime() - b.startsAt.getTime();
      await db
        .update(bookings)
        .set({ startsAt: new Date(start), endsAt: new Date(start + duration), blockStart: new Date(b.blockStart.getTime() + shift), blockEnd: new Date(start + duration + (b.blockEnd.getTime() - b.endsAt.getTime())), pendingChange: null, syncPending: true, updatedAt: new Date() })
        .where(eq(bookings.id, b.id));
    } else await db.update(bookings).set({ pendingChange: null, syncPending: action !== 'silent' || b.syncPending, updatedAt: new Date() }).where(eq(bookings.id, b.id));
    await pushBooking(b.id);
    if (action === 'notify') sent = await sendBookingMessage(b.id, 'changed');
    return { ...(await view(await reload(b.id))), message: sent };
  });

  // ── Tautan booking personal (/booking di chat) ────────────────────────────
  app.post('/calendar/links', async (req) => {
    const me = requirePerm(req, 'calendar.book');
    const b = z.object({ eventTypeId: z.string().uuid(), contactId: z.string().uuid(), conversationId: z.string().uuid().optional(), days: z.number().int().min(1).max(60).default(14) }).parse(req.body);
    const type = await loadEventType(me.workspaceId, b.eventTypeId);
    if (!type.active) throw hintError(409, 'calendar.type_inactive', { id: type.id });
    if (!(await eventHosts(type.id)).length) throw hintError(409, 'calendar.type_no_host', { id: type.id });
    await assertContactAccess(me, b.contactId);
    const contact = await loadContact(me.workspaceId, b.contactId);
    if (b.conversationId) {
      const conv = await loadAccessibleConversation(me, b.conversationId);
      if (conv.contactId !== contact.id) throw new HttpError(400, 'Percakapan bukan milik kontak ini');
    }
    const token = newToken(24);
    await db.insert(bookingLinks).values({ workspaceId: me.workspaceId, tokenHash: sha256(token), contactId: contact.id, eventTypeId: type.id, conversationId: b.conversationId ?? null, createdBy: me.id, expiresAt: new Date(Date.now() + b.days * 86400_000) });
    const url = `${webBaseUrl()}/book/t/${token}`;
    return { url, text: `Halo ${salutationOf(contact)} ${contact.name ?? ''}`.trim() + `, silakan pilih waktu untuk ${type.name} di tautan berikut (berlaku ${b.days} hari):\n${url}` };
  });

  // ── Tampilan kalender ─────────────────────────────────────────────────────
  app.get('/calendar/events', async (req) => {
    const me = requirePerm(req, 'calendar.view');
    const q = range.safeExtend({ layers: z.string().default('bookings,tasks,occasions'), userId: z.string().uuid().optional() }).parse(req.query);
    const layers = new Set(q.layers.split(','));
    const from = new Date(q.from);
    const to = new Date(q.to);
    const out: { bookings: Awaited<ReturnType<typeof decorate>>; tasks: unknown[]; occasions: { contactId: string; name: string | null; date: string; kind: 'birthday' | 'anniversary' }[] } = { bookings: [], tasks: [], occasions: [] };

    if (layers.has('bookings')) {
      const rows = await db
        .select()
        .from(bookings)
        .where(and(eq(bookings.workspaceId, me.workspaceId), lt(bookings.startsAt, to), gt(bookings.endsAt, from), q.userId ? eq(bookings.hostUserId, q.userId) : undefined))
        .orderBy(bookings.startsAt)
        .limit(1000);
      const visible = await visibleBookings(me, rows);
      out.bookings = await decorate(rows.filter((r) => visible.has(r.id)));
    }
    if (layers.has('tasks') && me.permissions.has('tasks.view')) {
      out.tasks = await db
        .select({ id: tasks.id, title: tasks.title, dueAt: tasks.dueAt, scheduledStart: tasks.scheduledStart, scheduledEnd: tasks.scheduledEnd, status: tasks.status, priority: tasks.priority, assigneeId: tasks.assigneeId, assigneeName: users.name, contactId: tasks.contactId })
        .from(tasks)
        .leftJoin(users, eq(users.id, tasks.assigneeId))
        .where(
          and(
            eq(tasks.workspaceId, me.workspaceId),
            inArray(tasks.status, ['open', 'done']),
            await taskScope(me),
            q.userId ? eq(tasks.assigneeId, q.userId) : undefined,
            or(and(isNotNull(tasks.scheduledStart), lt(tasks.scheduledStart, to), gt(tasks.scheduledEnd, from)), and(isNull(tasks.scheduledStart), lt(tasks.dueAt, to), gt(tasks.dueAt, from))),
          ),
        )
        .limit(1000);
    }
    if (layers.has('occasions') && me.permissions.has('contacts.view')) {
      const tz = await workspaceTz(me.workspaceId);
      const days: string[] = [];
      for (let at = q.from; at < q.to && days.length < 93; at += 86400_000) days.push(localDate(at, tz));
      const pairs: SQL = sql.join(days.map((d) => sql`(${Number(d.slice(5, 7))}::int, ${Number(d.slice(8, 10))}::int)`), sql`, `);
      const settings = await smartSettings(me.workspaceId);
      const rows = days.length
        ? await db
            .select({ id: contacts.id, name: contacts.name, dobDay: contacts.dobDay, dobMonth: contacts.dobMonth, partnerSince: contacts.partnerSince })
            .from(contacts)
            .where(
              and(
                eq(contacts.workspaceId, me.workspaceId),
                isNull(contacts.mergedIntoId),
                isNull(contacts.deletedAt),
                isNull(contacts.anonymizedAt),
                eq(contacts.isGroup, false),
                await contactScope(me),
                vipSql(settings),
                sql`((contacts.dob_month::int, contacts.dob_day::int) in (${pairs}) or (extract(month from contacts.partner_since)::int, extract(day from contacts.partner_since)::int) in (${pairs}))`,
              ),
            )
            .limit(500)
        : [];
      for (const date of days) {
        const md = date.slice(5);
        for (const c of rows) {
          if (c.dobDay && c.dobMonth && md === `${String(c.dobMonth).padStart(2, '0')}-${String(c.dobDay).padStart(2, '0')}`) out.occasions.push({ contactId: c.id, name: c.name, date, kind: 'birthday' });
          if (c.partnerSince && c.partnerSince.slice(5) === md && c.partnerSince.slice(0, 4) < date.slice(0, 4)) out.occasions.push({ contactId: c.id, name: c.name, date, kind: 'anniversary' });
        }
      }
    }
    return out;
  });

  /** Jadwal seluruh tim berdampingan. Detail di luar cakupan dan semua kalender pribadi hanya tampil "Sibuk". */
  app.get('/calendar/team', async (req) => {
    const me = requirePerm(req, 'calendar.team');
    const q = range.parse(req.query);
    const from = new Date(q.from);
    const to = new Date(q.to);
    const members = await db.select({ id: users.id, name: users.name, workHours: users.workHours }).from(users).where(and(eq(users.workspaceId, me.workspaceId), eq(users.active, true))).orderBy(users.name);
    const ids = members.map((m) => m.id);
    const booked = await db.select().from(bookings).where(and(eq(bookings.workspaceId, me.workspaceId), inArray(bookings.hostUserId, ids), eq(bookings.status, 'confirmed'), lt(bookings.startsAt, to), gt(bookings.endsAt, from))).limit(2000);
    const visible = await visibleBookings(me, booked);
    const detail = await decorate(booked.filter((b) => visible.has(b.id)));
    const mine = me.permissions.has('tasks.view') ? await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.workspaceId, me.workspaceId), isNotNull(tasks.scheduledStart), await taskScope(me))) : [];
    const scheduled = await db.select().from(tasks).where(and(eq(tasks.workspaceId, me.workspaceId), inArray(tasks.assigneeId, ids), eq(tasks.status, 'open'), isNotNull(tasks.scheduledStart), lt(tasks.scheduledStart, to), gt(tasks.scheduledEnd, from)));
    const external = await db
      .select({ userId: externalBusyBlocks.userId, start: externalBusyBlocks.startsAt, end: externalBusyBlocks.endsAt, allDay: externalBusyBlocks.allDay, status: externalBusyBlocks.busyStatus })
      .from(externalBusyBlocks)
      .innerJoin(externalCalendars, eq(externalCalendars.id, externalBusyBlocks.calendarId))
      .where(and(inArray(externalBusyBlocks.userId, ids), eq(externalCalendars.checkBusy, true), lt(externalBusyBlocks.startsAt, to), gt(externalBusyBlocks.endsAt, from)));
    return members.map((m) => ({
      id: m.id,
      name: m.name,
      hours: effectiveHours(m.workHours, null),
      items: [
        ...booked
          .filter((b) => b.hostUserId === m.id)
          .map((b) => {
            const d = detail.find((x) => x.id === b.id);
            return { kind: 'booking' as const, id: d?.id ?? null, label: d ? `${d.title} · ${d.contactName ?? ''}` : 'Sibuk', start: b.startsAt, end: b.endsAt };
          }),
        ...scheduled.filter((t) => t.assigneeId === m.id).map((t) => ({ kind: 'task' as const, id: null, label: mine.some((x) => x.id === t.id) ? t.title : 'Sibuk', start: t.scheduledStart!, end: t.scheduledEnd! })),
        ...external.filter((e) => e.userId === m.id).map((e) => ({ kind: 'external' as const, id: null, label: e.status === 'oof' ? 'Di luar kantor' : 'Sibuk', start: e.start, end: e.end })),
      ].sort((a, b) => a.start.getTime() - b.start.getTime()),
    }));
  });

  // ── Saran jeda perjalanan (tanpa AI) ──────────────────────────────────────
  app.get('/calendar/travel-suggestions', async (req) => {
    const me = requirePerm(req, 'calendar.view');
    return db
      .select({ id: externalBusyBlocks.id, start: externalBusyBlocks.startsAt, end: externalBusyBlocks.endsAt })
      .from(externalBusyBlocks)
      .where(and(eq(externalBusyBlocks.userId, me.id), eq(externalBusyBlocks.isTravel, true), eq(externalBusyBlocks.travelHandled, false), gt(externalBusyBlocks.endsAt, new Date())))
      .orderBy(externalBusyBlocks.startsAt)
      .limit(10);
  });

  app.post('/calendar/travel-suggestions/:id', async (req) => {
    const me = requirePerm(req, 'calendar.view');
    const b = z.object({ action: z.enum(['add', 'dismiss']), bufferMin: z.number().int().min(15).max(480).default(120) }).parse(req.body);
    const [block] = await db.select().from(externalBusyBlocks).where(and(eq(externalBusyBlocks.id, idOf(req)), eq(externalBusyBlocks.userId, me.id)));
    if (!block) throw new HttpError(404, 'Saran tidak ditemukan');
    if (b.action === 'add') {
      const ms = b.bufferMin * 60_000;
      for (const [side, start, label] of [
        ['before', block.startsAt.getTime() - ms, 'Waktu tempuh sebelum perjalanan'],
        ['after', block.endsAt.getTime(), 'Waktu tempuh setelah perjalanan'],
      ] as const) {
        await createOnce({ workspaceId: me.workspaceId, assigneeId: me.id, createdBy: me.id, title: label, type: 'admin', tags: [TRAVEL_TAG], scheduledStart: new Date(start), scheduledEnd: new Date(start + ms), dedupeKey: `travel:${me.id}:${block.externalId}:${side}`.slice(0, 200) });
      }
    }
    await db.update(externalBusyBlocks).set({ travelHandled: true }).where(eq(externalBusyBlocks.id, block.id));
    return { ok: true };
  });

  // ── Titik lokasi kontak (dari tautan Maps) ────────────────────────────────
  app.put('/calendar/contacts/:id/location', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const contactId = idOf(req, 'Kontak');
    await assertContactAccess(me, contactId);
    await loadContact(me.workspaceId, contactId);
    const b = z.object({ point: z.string().max(1000), addressId: z.string().uuid().optional() }).parse(req.body);
    const p = b.point.trim() ? parseMapsPoint(b.point) : { latitude: null, longitude: null };
    if (!p) throw new HttpError(400, 'Titik tidak terbaca. Tempel "lintang, bujur" atau tautan Maps panjang (bukan maps.app.goo.gl).');
    if (b.addressId) await db.update(contactAddresses).set(p).where(and(eq(contactAddresses.id, b.addressId), eq(contactAddresses.contactId, contactId)));
    else await db.update(contacts).set(p).where(eq(contacts.id, contactId));
    return p;
  });
  app.get('/calendar/contacts/:id/location', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const contactId = idOf(req, 'Kontak');
    await assertContactAccess(me, contactId);
    const c = await loadContact(me.workspaceId, contactId);
    const loc = await contactLocation(c);
    return { ...loc, maps: mapsLinks({ latitude: loc.latitude, longitude: loc.longitude, address: loc.locationText }) };
  });

  /** Jalankan pengingat & deteksi tidak hadir sekarang untuk workspace ini. */
  app.post('/calendar/run-jobs', async (req) => {
    const me = requirePerm(req, 'calendar.manage');
    return { ...(await runReminders(me.workspaceId)), ...(await runNoShow(me.workspaceId)) };
  });
}
