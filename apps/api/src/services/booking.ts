/**
 * Siklus hidup booking (ADR-0032): buat, ubah jadwal, batal, hasil. Semua jalur (staf, tautan, publik) lewat sini.
 * Efek lintas menu bersifat deterministik: tugas persiapan, status kontak, notifikasi, kalender, pesan.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { bookings, contactAddresses, contacts, eventTypeHosts, eventTypes, tasks, users } from '@omni/db';
import { addDays, effectiveHours, formatWhen, isTimeZone, localDate, pickHost, salutationOf, zonedToUtc } from '@omni/shared';
import { HttpError, db, log, hintError } from '../context.ts';
import { addressOf } from './address.ts';
import { availability, eventHosts, eventResources, lockCalendars, type EventType } from './availability.ts';
import { sendBookingMessage } from './booking-messages.ts';
import { pushBooking } from './calendar-sync.ts';
import { notify } from './notifications.ts';
import { createOnce } from './smart-task.ts';

export type Booking = typeof bookings.$inferSelect;
type Contact = typeof contacts.$inferSelect;

export interface BookingActor {
  userId: string | null;
  by: 'staff' | 'customer';
}

export const SLOT_TAKEN = 'Jadwal tersebut sudah tidak tersedia. Silakan pilih waktu lain.';

export const contactName = (c: Pick<Contact, 'name' | 'salutation' | 'customAttrs'> | null | undefined) => (c?.name ? `${salutationOf(c)} ${c.name}` : 'pelanggan');

export async function loadEventType(workspaceId: string, id: string) {
  const [type] = await db.select().from(eventTypes).where(and(eq(eventTypes.id, id), eq(eventTypes.workspaceId, workspaceId)));
  if (!type) throw new HttpError(404, 'Jenis acara tidak ditemukan');
  return type;
}

export async function loadContact(workspaceId: string, id: string) {
  const [c] = await db.select().from(contacts).where(and(eq(contacts.id, id), eq(contacts.workspaceId, workspaceId), isNull(contacts.deletedAt), isNull(contacts.mergedIntoId), isNull(contacts.anonymizedAt)));
  if (!c || c.isGroup) throw new HttpError(404, 'Kontak tidak ditemukan');
  return c;
}

const addressText = (attrs: Record<string, unknown>) => {
  const a = addressOf(attrs);
  return [a.alamat, a.patokan && `(${a.patokan})`, a.kelurahan, a.kecamatan, a.kota, a.provinsi, a.kode_pos].filter(Boolean).join(', ');
};

/** Alamat & titik dari Smart Contact (alamat utama, lalu alamat tambahan pertama). */
export async function contactLocation(contact: Contact) {
  const main = addressText(contact.customAttrs);
  if (main || contact.regionCode || contact.latitude != null) {
    return { locationText: main || null, regionCode: contact.regionCode, latitude: contact.latitude, longitude: contact.longitude };
  }
  const [extra] = await db.select().from(contactAddresses).where(eq(contactAddresses.contactId, contact.id)).orderBy(contactAddresses.createdAt).limit(1);
  return {
    locationText: extra ? addressText(extra.address) || null : null,
    regionCode: extra?.regionCode ?? null,
    latitude: extra?.latitude ?? null,
    longitude: extra?.longitude ?? null,
  };
}

const blocks = (type: Pick<EventType, 'bufferBeforeMin' | 'bufferAfterMin' | 'durationMin'>, start: number) => ({
  startsAt: new Date(start),
  endsAt: new Date(start + type.durationMin * 60_000),
  blockStart: new Date(start - type.bufferBeforeMin * 60_000),
  blockEnd: new Date(start + (type.durationMin + type.bufferAfterMin) * 60_000),
});

/** Pengingat yang waktunya sudah lewat ditandai agar tidak terkirim mendadak. */
const reminderMarks = (start: number, now = Date.now()) => ({
  reminder24At: start - now <= 24 * 3600_000 ? new Date(now) : null,
  reminder1At: start - now <= 3600_000 ? new Date(now) : null,
});

async function prepDueAt(booking: Pick<Booking, 'startsAt' | 'hostUserId'>, type: EventType) {
  const [host] = booking.hostUserId ? await db.select({ hours: users.workHours }).from(users).where(eq(users.id, booking.hostUserId)) : [];
  const tz = effectiveHours(host?.hours, type.hours).timezone;
  const date = addDays(localDate(booking.startsAt.getTime(), tz), -type.prepTaskDaysBefore);
  return new Date(Math.max(zonedToUtc(date, '09:00', tz), Date.now()));
}

async function createPrepTask(booking: Booking, type: EventType, contact: Contact) {
  if (!type.prepTaskEnabled) return;
  const title = (type.prepTaskTitle || 'Siapkan materi/penawaran untuk {{nama}}').replace(/\{\{\s*nama\s*\}\}/gi, contactName(contact)).replace(/\{\{\s*acara\s*\}\}/gi, type.name);
  const task = await createOnce({
    workspaceId: booking.workspaceId,
    contactId: contact.id,
    conversationId: booking.conversationId,
    assigneeId: booking.hostUserId,
    createdBy: booking.createdBy,
    title: title.slice(0, 200),
    notes: `${type.name} — ${formatWhen(booking.startsAt.getTime(), booking.timezone)}`,
    type: 'admin',
    priority: 'high',
    dueAt: await prepDueAt(booking, type),
    sourceKind: 'booking',
    sourceId: booking.id,
    dedupeKey: `booking:prep:${booking.id}`,
  });
  if (task) await db.update(bookings).set({ prepTaskId: task.id }).where(eq(bookings.id, booking.id));
}

/** Jadwal berubah → tugas persiapan ikut bergeser (hanya bila belum selesai). */
export async function movePrepTask(booking: Booking) {
  if (!booking.prepTaskId || !booking.eventTypeId) return;
  const [type] = await db.select().from(eventTypes).where(eq(eventTypes.id, booking.eventTypeId));
  if (!type) return;
  await db
    .update(tasks)
    .set({ dueAt: await prepDueAt(booking, type), assigneeId: booking.hostUserId, notes: `${type.name} — ${formatWhen(booking.startsAt.getTime(), booking.timezone)}`, remindedAt: null })
    .where(and(eq(tasks.id, booking.prepTaskId), eq(tasks.status, 'open')));
}

async function closeTask(id: string | null) {
  if (id) await db.update(tasks).set({ status: 'cancelled' }).where(and(eq(tasks.id, id), eq(tasks.status, 'open')));
}

export async function notifyHost(booking: Booking, type: 'booking.new' | 'booking.changed' | 'booking.confirm_change' | 'booking.attention', title: string, actorId: string | null, body?: string) {
  if (!booking.hostUserId) return;
  await notify({
    workspaceId: booking.workspaceId,
    type,
    userIds: [booking.hostUserId],
    actorId,
    title,
    body: body ?? `${booking.title} — ${formatWhen(booking.startsAt.getTime(), booking.timezone)}`,
    link: `/calendar?booking=${booking.id}`,
    contactId: booking.contactId,
    groupKey: `booking:${type}:${booking.id}`,
  }).catch((err) => log.error({ err, booking: booking.id }, 'notifikasi booking gagal'));
}

/** Tulis ke kalender kerja staf lalu (opsional) kirim pesan ke pelanggan. Kegagalan tidak membatalkan booking. */
async function propagate(bookingId: string, message: 'confirm' | 'changed' | 'cancelled' | null) {
  await pushBooking(bookingId).catch((err) => log.error({ err, booking: bookingId }, 'tulis kalender gagal'));
  if (message) await sendBookingMessage(bookingId, message).catch((err) => log.error({ err, booking: bookingId }, 'pesan booking gagal'));
}

export interface CreateBookingInput {
  workspaceId: string;
  eventTypeId: string;
  contactId: string;
  start: number;
  timezone?: string | null;
  source: 'staff' | 'link' | 'public';
  actor: BookingActor;
  conversationId?: string | null;
  hostUserId?: string | null;
  notes?: string | null;
  sendMessage?: boolean;
  /** Alamat yang diketik pelanggan. Wajib dipakai pada halaman umum: identitas di sana belum terbukti. */
  addressText?: string;
}

export async function createBooking(input: CreateBookingInput) {
  const type = await loadEventType(input.workspaceId, input.eventTypeId);
  if (!type.active) throw hintError(409, 'calendar.type_inactive', { id: type.id });
  const contact = await loadContact(input.workspaceId, input.contactId);
  const blank = { regionCode: null, latitude: null, longitude: null };
  const location =
    type.kind === 'online'
      ? { locationText: type.locationText, ...blank }
      : input.source === 'public' || input.addressText
        ? { locationText: input.addressText?.trim().slice(0, 500) || null, ...blank }
        : await contactLocation(contact);
  const members = await eventHosts(type.id);
  const units = (await eventResources(type.id)) ?? [];
  if (!members.length) throw hintError(409, 'calendar.type_no_host', { id: type.id });

  const booking = await db.transaction(async (tx) => {
    await lockCalendars(tx, [...members.map((m) => m.userId), ...units.map((u) => u.id)]);
    const found = await availability({
      eventType: type,
      from: input.start,
      to: input.start + 1,
      // Halaman umum: nomor/email belum terverifikasi → tanpa sticky PIC (slot yang tampil harus bisa diambil)
      ownerUserId: input.source === 'public' ? null : contact.ownerUserId,
      regionCode: location.regionCode,
      hostUserId: input.hostUserId,
      ignoreNotice: input.source === 'staff',
      exec: tx,
    });
    const slot = found.slots.find((s) => s.start === input.start);
    if (!slot) throw new HttpError(409, SLOT_TAKEN);
    const hostUserId = pickHost(slot.hosts, Object.fromEntries(found.members.map((m) => [m.userId, m.lastAssignedAt?.getTime()])))!;
    const [row] = await tx
      .insert(bookings)
      .values({
        workspaceId: input.workspaceId,
        eventTypeId: type.id,
        contactId: contact.id,
        conversationId: input.conversationId ?? null,
        hostUserId,
        resourceId: slot.resourceIds[0] ?? null,
        kind: type.kind,
        title: type.name,
        ...blocks(type, input.start),
        ...reminderMarks(input.start),
        timezone: isTimeZone(input.timezone) ? input.timezone : 'Asia/Jakarta',
        source: input.source,
        ...location,
        meetingUrl: type.kind === 'online' && type.meetingProvider !== 'none' ? type.meetingUrl : null,
        notes: input.notes?.trim().slice(0, 2000) || null,
        syncPending: true,
        createdBy: input.actor.userId,
      })
      .returning();
    if (!found.sticky) await tx.update(eventTypeHosts).set({ lastAssignedAt: new Date() }).where(and(eq(eventTypeHosts.eventTypeId, type.id), eq(eventTypeHosts.userId, hostUserId)));
    return row!;
  });

  await createPrepTask(booking, type, contact);
  // Dari halaman umum, status kontak lama tidak diubah (siapa pun bisa mengetik nomornya)
  if (type.contactStatusId && (input.source !== 'public' || contact.source === 'booking')) await db.update(contacts).set({ leadStatusId: type.contactStatusId }).where(eq(contacts.id, contact.id));
  await notifyHost(booking, 'booking.new', `Booking baru: ${contactName(contact)}`, input.actor.userId);
  await propagate(booking.id, input.sendMessage === false || !type.messagesEnabled ? null : 'confirm');
  return reload(booking.id);
}

export async function reload(id: string) {
  const [row] = await db.select().from(bookings).where(eq(bookings.id, id));
  if (!row) throw new HttpError(404, 'Booking tidak ditemukan');
  return row;
}

/** Aturan jenis acara; booking tetap bisa diatur ulang walau jenisnya sudah dihapus (durasi lama dipertahankan). */
async function rulesFor(booking: Booking) {
  const type = booking.eventTypeId ? (await db.select().from(eventTypes).where(eq(eventTypes.id, booking.eventTypeId)))[0] : undefined;
  if (!type) throw new HttpError(409, 'Jenis acara booking ini sudah dihapus. Batalkan lalu buat booking baru.');
  return type;
}

/** Slot untuk memindahkan booking: tetap dengan PIC yang sama selama ia masih melayani acara ini. */
export async function rescheduleSlots(booking: Booking, from: number, to: number, opts: { hostUserId?: string | null; ignoreNotice?: boolean; exec?: Parameters<typeof availability>[0]['exec'] } = {}) {
  const type = await rulesFor(booking);
  const members = await eventHosts(type.id);
  const keep = opts.hostUserId ?? (members.some((m) => m.userId === booking.hostUserId) ? booking.hostUserId : null);
  const found = await availability({
    eventType: type,
    from,
    to,
    hostUserId: keep,
    regionCode: booking.regionCode,
    excludeBookingId: booking.id,
    excludeTaskIds: booking.prepTaskId ? [booking.prepTaskId] : [],
    ignoreNotice: opts.ignoreNotice,
    exec: opts.exec,
  });
  return { ...found, type };
}

export async function rescheduleBooking(booking: Booking, input: { start: number; hostUserId?: string | null; timezone?: string | null; actor: BookingActor; sendMessage?: boolean }) {
  if (booking.status !== 'confirmed') throw new HttpError(409, 'Hanya booking terkonfirmasi yang bisa diubah jadwalnya');
  const type = await rulesFor(booking);
  const members = await eventHosts(type.id);
  const units = (await eventResources(type.id)) ?? [];
  const updated = await db.transaction(async (tx) => {
    await lockCalendars(tx, [...members.map((m) => m.userId), ...units.map((u) => u.id)]);
    const found = await rescheduleSlots(booking, input.start, input.start + 1, { hostUserId: input.hostUserId, ignoreNotice: input.actor.by === 'staff', exec: tx });
    const slot = found.slots.find((s) => s.start === input.start);
    if (!slot) throw new HttpError(409, SLOT_TAKEN);
    const hostUserId = slot.hosts.some((h) => h.userId === booking.hostUserId) ? booking.hostUserId : slot.hosts[0]!.userId;
    const [row] = await tx
      .update(bookings)
      .set({
        ...blocks(type, input.start),
        ...reminderMarks(input.start),
        hostUserId,
        resourceId: booking.resourceId && slot.resourceIds.includes(booking.resourceId) ? booking.resourceId : (slot.resourceIds[0] ?? null),
        timezone: isTimeZone(input.timezone) ? input.timezone : booking.timezone,
        previousStartsAt: booking.startsAt,
        rescheduleCount: booking.rescheduleCount + 1,
        pendingChange: null,
        syncPending: true,
        updatedAt: new Date(),
      })
      .where(and(eq(bookings.id, booking.id), eq(bookings.status, 'confirmed')))
      .returning();
    if (!row) throw new HttpError(409, 'Booking sudah berubah. Muat ulang halaman.');
    return row;
  });
  await movePrepTask(updated);
  await notifyHost(updated, 'booking.changed', input.actor.by === 'customer' ? 'Pelanggan mengubah jadwal' : 'Jadwal booking diubah', input.actor.userId);
  await propagate(updated.id, input.sendMessage === false || !type.messagesEnabled ? null : 'changed');
  return reload(updated.id);
}

export async function cancelBooking(booking: Booking, input: { actor: BookingActor; reason?: string | null; sendMessage?: boolean }) {
  const [row] = await db
    .update(bookings)
    .set({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: input.actor.by, cancelReason: input.reason?.trim().slice(0, 500) || null, pendingChange: null, syncPending: true, updatedAt: new Date() })
    .where(and(eq(bookings.id, booking.id), eq(bookings.status, 'confirmed')))
    .returning();
  if (!row) throw new HttpError(409, 'Hanya booking terkonfirmasi yang bisa dibatalkan');
  await closeTask(row.prepTaskId);
  await notifyHost(row, 'booking.changed', input.actor.by === 'customer' ? 'Pelanggan membatalkan booking' : 'Booking dibatalkan', input.actor.userId);
  const [type] = row.eventTypeId ? await db.select().from(eventTypes).where(eq(eventTypes.id, row.eventTypeId)) : [];
  await propagate(row.id, input.sendMessage === false || !type?.messagesEnabled ? null : 'cancelled');
  return reload(row.id);
}

/** Hasil pertemuan. "Hadir" setelah ditandai tidak hadir otomatis juga membatalkan tugas tindak lanjutnya. */
export async function setOutcome(booking: Booking, status: 'completed' | 'no_show', actor: BookingActor) {
  if (booking.status === 'cancelled') throw new HttpError(409, 'Booking sudah dibatalkan');
  if (booking.startsAt.getTime() > Date.now()) throw new HttpError(409, 'Acara belum dimulai');
  if (status === 'no_show') return markNoShow(booking, actor.userId);
  const [row] = await db
    .update(bookings)
    .set({ status: 'completed', completedAt: new Date(), noShowAt: null, pendingChange: null, updatedAt: new Date() })
    .where(eq(bookings.id, booking.id))
    .returning();
  await closeTask(row!.followupTaskId);
  return row!;
}

export async function markNoShow(booking: Booking, actorId: string | null) {
  const [row] = await db
    .update(bookings)
    .set({ status: 'no_show', noShowAt: new Date(), completedAt: null, updatedAt: new Date() })
    .where(and(eq(bookings.id, booking.id), eq(bookings.status, booking.status)))
    .returning();
  if (!row || booking.status === 'no_show') return row ?? reload(booking.id);
  const [contact] = row.contactId ? await db.select().from(contacts).where(eq(contacts.id, row.contactId)) : [];
  const draft = `Halo ${contactName(contact)}, sepertinya kita belum sempat bertemu untuk ${row.title} pada ${formatWhen(row.startsAt.getTime(), row.timezone)}. Tidak apa-apa. Apakah berkenan kami jadwalkan ulang? Silakan balas dengan waktu yang nyaman.`;
  const task = await createOnce({
    workspaceId: row.workspaceId,
    contactId: row.contactId,
    conversationId: row.conversationId,
    assigneeId: row.hostUserId,
    title: `Tindak lanjut tidak hadir: ${contactName(contact)}`.slice(0, 200),
    notes: `Draf pesan (belum dikirim):\n${draft}`,
    type: 'followup',
    priority: 'high',
    dueAt: new Date(),
    sourceKind: 'booking',
    sourceId: row.id,
    dedupeKey: `booking:noshow:${row.id}`,
  });
  if (task) await db.update(bookings).set({ followupTaskId: task.id }).where(eq(bookings.id, row.id));
  await notifyHost(row, 'booking.attention', `Tidak hadir? ${contactName(contact)}`, actorId);
  return reload(row.id);
}
