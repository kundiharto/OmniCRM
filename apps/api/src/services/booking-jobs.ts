/** Pekerjaan berkala booking (ADR-0032): pengingat H-24 & H-1 serta deteksi tidak hadir. */
import { and, eq, gt, isNull, lt, lte } from 'drizzle-orm';
import { bookings, eventTypes } from '@omni/db';
import { formatWhen } from '@omni/shared';
import { db, log, redis, settings } from '../context.ts';
import { markNoShow, notifyHost, type Booking } from './booking.ts';
import { sendBookingMessage } from './booking-messages.ts';
import { createOnce } from './smart-task.ts';

const HOUR = 3600_000;

/** Pengingat tidak terkirim otomatis → jadi tugas untuk PIC. */
async function reminderFailed(b: Booking, kind: 'h24' | 'h1', reason: string) {
  const why = reason === 'opt_out' ? 'kontak menolak pesan otomatis' : 'tidak ada saluran yang bisa dipakai';
  if (reason !== 'opt_out') {
    await createOnce({
      workspaceId: b.workspaceId,
      contactId: b.contactId,
      assigneeId: b.hostUserId,
      title: `Ingatkan manual: ${b.title}`.slice(0, 200),
      notes: `Pengingat otomatis tidak terkirim (${why}). Jadwal: ${formatWhen(b.startsAt.getTime(), b.timezone)}`,
      type: 'followup',
      priority: 'high',
      dueAt: new Date(),
      sourceKind: 'booking',
      sourceId: b.id,
      dedupeKey: `booking:remind:${b.id}:${kind}:${b.startsAt.getTime()}`,
    });
  }
  await notifyHost(b, 'booking.attention', `Pengingat tidak terkirim: ${why}`, null);
}

export async function runReminders(workspaceId?: string, now = Date.now()) {
  const result = { sent: 0, failed: 0 };
  for (const kind of ['h24', 'h1'] as const) {
    const column = kind === 'h24' ? bookings.reminder24At : bookings.reminder1At;
    const field = kind === 'h24' ? 'reminder24At' : 'reminder1At';
    const due = await db
      .select({ id: bookings.id, enabled: eventTypes.messagesEnabled })
      .from(bookings)
      .leftJoin(eventTypes, eq(eventTypes.id, bookings.eventTypeId))
      .where(and(workspaceId ? eq(bookings.workspaceId, workspaceId) : undefined, eq(bookings.status, 'confirmed'), isNull(column), isNull(bookings.pendingChange), gt(bookings.startsAt, new Date(now + (kind === 'h24' ? HOUR : 0))), lte(bookings.startsAt, new Date(now + (kind === 'h24' ? 24 * HOUR : HOUR)))))
      .limit(200);
    for (const d of due) {
      // Klaim dulu agar tidak terkirim dua kali bila penjadwal tumpang tindih
      const [b] = await db.update(bookings).set({ [field]: new Date() }).where(and(eq(bookings.id, d.id), isNull(column))).returning();
      if (!b || d.enabled === false) continue;
      const r = await sendBookingMessage(b.id, kind).catch((err) => (log.error({ err, booking: b.id }, 'pengingat gagal'), { sent: false as const, reason: 'no_channel' as const }));
      if (r.sent) result.sent++;
      else {
        result.failed++;
        await reminderFailed(b, kind, r.reason);
      }
    }
  }
  return result;
}

export async function runNoShow(workspaceId?: string, now = Date.now()) {
  // Batas "tidak hadir" per workspace (booking.noShowAfterMin) — kandidat diambil dgn batas terlama lalu disaring per workspace
  const wsIds = workspaceId ? [workspaceId] : (await db.selectDistinct({ w: bookings.workspaceId }).from(bookings).where(eq(bookings.status, 'confirmed'))).map((r) => r.w);
  let noShow = 0;
  for (const ws of wsIds) {
    const after = await settings.get(ws, 'booking.noShowAfterMin');
    const late = await db
      .select()
      .from(bookings)
      // Yang jadwalnya baru digeser/dihapus dari kalender menunggu konfirmasi staf, bukan dianggap tidak hadir
      .where(and(eq(bookings.workspaceId, ws), eq(bookings.status, 'confirmed'), isNull(bookings.pendingChange), lt(bookings.endsAt, new Date(now - after * 60_000))))
      .limit(200);
    for (const b of late) await markNoShow(b, null);
    noShow += late.length;
  }
  return { noShow };
}

export function startBookingJobs() {
  setInterval(async () => {
    try {
      if (!(await redis.set('lock:cal:booking-jobs', '1', 'EX', 55, 'NX'))) return;
      await runReminders();
      await runNoShow();
    } catch (err) {
      log.error({ err }, 'pekerjaan booking gagal');
    }
  }, 60_000);
}
