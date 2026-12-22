/** Unified busy-check (ADR-0032): booking CRM + Smart Task berjam + blok sibuk kalender eksternal. */
import { and, eq, gt, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { bookingResources, bookings, contacts, eventTypeHosts, eventTypeResources, eventTypes, externalBusyBlocks, externalCalendars, tasks, users } from '@omni/db';
import { TRAVEL_TAG, computeSlots, effectiveHours, routeHosts, type Busy, type HostInput, type Visit } from '@omni/shared';
import { db } from '../context.ts';

export type EventType = typeof eventTypes.$inferSelect;
export type Executor = Pick<typeof db, 'select'>;

const DAY = 86400_000;

export async function eventHosts(eventTypeId: string, exec: Executor = db) {
  return exec
    .select({ userId: users.id, name: users.name, workHours: users.workHours, lastAssignedAt: eventTypeHosts.lastAssignedAt })
    .from(eventTypeHosts)
    .innerJoin(users, eq(users.id, eventTypeHosts.userId))
    .where(and(eq(eventTypeHosts.eventTypeId, eventTypeId), eq(eventTypeHosts.active, true), eq(users.active, true)))
    .orderBy(users.name);
}

/** null = jenis acara tidak memakai unit. */
export async function eventResources(eventTypeId: string, exec: Executor = db) {
  const rows = await exec
    .select({ id: bookingResources.id, name: bookingResources.name, active: bookingResources.active })
    .from(eventTypeResources)
    .innerJoin(bookingResources, eq(bookingResources.id, eventTypeResources.resourceId))
    .where(eq(eventTypeResources.eventTypeId, eventTypeId));
  return rows.length ? rows.filter((r) => r.active) : null;
}

/** Semua kesibukan staf pada rentang waktu. */
export async function busyFor(userIds: string[], from: number, to: number, opts: { exec?: Executor; excludeBookingId?: string; excludeTaskIds?: string[]; online?: boolean } = {}) {
  const exec = opts.exec ?? db;
  const out = new Map<string, { busy: Busy[]; visits: Visit[] }>(userIds.map((id) => [id, { busy: [], visits: [] }]));
  if (!userIds.length) return out;
  // Longgarkan sehari agar jeda, acara panjang, dan pengelompokan area per hari ikut terbaca
  const lo = new Date(from - 2 * DAY);
  const hi = new Date(to + 2 * DAY);

  const booked = await exec
    .select()
    .from(bookings)
    .where(and(inArray(bookings.hostUserId, userIds), eq(bookings.status, 'confirmed'), gt(bookings.blockEnd, lo), lt(bookings.blockStart, hi), opts.excludeBookingId ? ne(bookings.id, opts.excludeBookingId) : undefined));
  for (const b of booked) {
    const u = out.get(b.hostUserId!)!;
    u.busy.push({ start: b.startsAt.getTime(), end: b.endsAt.getTime(), blockStart: b.blockStart.getTime(), blockEnd: b.blockEnd.getTime() });
    if (b.kind !== 'online') u.visits.push({ start: b.startsAt.getTime(), end: b.endsAt.getTime(), regionCode: b.regionCode });
  }

  const scheduled = await exec
    .select({ id: tasks.id, userId: tasks.assigneeId, start: tasks.scheduledStart, end: tasks.scheduledEnd, tags: tasks.tags, type: tasks.type, region: contacts.regionCode })
    .from(tasks)
    .leftJoin(contacts, eq(contacts.id, tasks.contactId))
    .where(and(inArray(tasks.assigneeId, userIds), eq(tasks.status, 'open'), isNotNull(tasks.scheduledStart), gt(tasks.scheduledEnd, lo), lt(tasks.scheduledStart, hi)));
  for (const t of scheduled) {
    if (opts.excludeTaskIds?.includes(t.id) || (opts.online && t.tags.includes(TRAVEL_TAG))) continue;
    const u = out.get(t.userId!)!;
    u.busy.push({ start: t.start!.getTime(), end: t.end!.getTime() });
    if (t.type === 'visit') u.visits.push({ start: t.start!.getTime(), end: t.end!.getTime(), regionCode: t.region });
  }

  const external = await exec
    .select({ userId: externalBusyBlocks.userId, start: externalBusyBlocks.startsAt, end: externalBusyBlocks.endsAt })
    .from(externalBusyBlocks)
    .innerJoin(externalCalendars, eq(externalCalendars.id, externalBusyBlocks.calendarId))
    .where(and(inArray(externalBusyBlocks.userId, userIds), eq(externalCalendars.checkBusy, true), gt(externalBusyBlocks.endsAt, lo), lt(externalBusyBlocks.startsAt, hi)));
  for (const e of external) out.get(e.userId)!.busy.push({ start: e.start.getTime(), end: e.end.getTime() });
  return out;
}

export interface AvailabilityQuery {
  eventType: EventType;
  from: number;
  to: number;
  now?: number;
  /** Pemilik kontak (sticky PIC) */
  ownerUserId?: string | null;
  regionCode?: string | null;
  /** Batasi ke satu staf (pilihan staf, atau mempertahankan PIC saat reschedule) */
  hostUserId?: string | null;
  excludeBookingId?: string;
  excludeTaskIds?: string[];
  /** Staf boleh membuat jadwal mendadak tanpa jeda minimum */
  ignoreNotice?: boolean;
  exec?: Executor;
}

export async function availability(q: AvailabilityQuery) {
  const exec = q.exec ?? db;
  const type = q.eventType;
  const members = await eventHosts(type.id, exec);
  const routed = q.hostUserId
    ? { hostIds: members.some((m) => m.userId === q.hostUserId) ? [q.hostUserId] : [], sticky: true }
    : routeHosts(members.map((m) => m.userId), q.ownerUserId);
  const resources = await eventResources(type.id, exec);
  const busy = await busyFor(routed.hostIds, q.from, q.to, { exec, excludeBookingId: q.excludeBookingId, excludeTaskIds: q.excludeTaskIds, online: type.kind === 'online' });
  const hosts: HostInput[] = members
    .filter((m) => routed.hostIds.includes(m.userId))
    .map((m) => ({ userId: m.userId, hours: effectiveHours(m.workHours, type.hours), ...busy.get(m.userId)! }));

  let units: { id: string; busy: Busy[] }[] | null = null;
  if (resources) {
    const ids = resources.map((r) => r.id);
    const used = ids.length
      ? await exec
          .select()
          .from(bookings)
          .where(and(inArray(bookings.resourceId, ids), eq(bookings.status, 'confirmed'), gt(bookings.blockEnd, new Date(q.from - 2 * DAY)), lt(bookings.blockStart, new Date(q.to + 2 * DAY)), q.excludeBookingId ? ne(bookings.id, q.excludeBookingId) : undefined))
      : [];
    units = ids.map((id) => ({ id, busy: used.filter((b) => b.resourceId === id).map((b) => ({ start: b.startsAt.getTime(), end: b.endsAt.getTime(), blockStart: b.blockStart.getTime(), blockEnd: b.blockEnd.getTime() })) }));
  }

  const slots = computeSlots({
    rules: { ...type, minNoticeMin: q.ignoreNotice ? 0 : type.minNoticeMin },
    now: q.now ?? Date.now(),
    from: q.from,
    to: q.to,
    hosts,
    resources: units,
    regionCode: type.kind === 'online' ? null : q.regionCode,
  });
  return { slots, sticky: routed.sticky, members: members.filter((m) => routed.hostIds.includes(m.userId)) };
}

/** Kunci transaksi per staf & unit agar dua permintaan bersamaan tidak mengambil slot yang sama. */
export async function lockCalendars(tx: Pick<typeof db, 'execute'>, ids: string[]) {
  for (const id of [...new Set(ids)].sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`booking:${id}`}, 0))`);
}
