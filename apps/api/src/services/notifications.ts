import { randomUUID } from 'node:crypto';
import { and, eq, gt, inArray, isNull, like, lte, or, sql, type SQL } from 'drizzle-orm';
import { notificationMutes, notifications, users } from '@omni/db';
import {
  nextDeliverableAt,
  notificationType,
  resolveChannels,
  WS,
  type MaskableField,
  type NotificationEvent,
  type NotificationPriority,
  type NotificationType,
  type NotificationView,
} from '@omni/shared';
import { loadAccessibleConversation, loadUserAccess, visibleChannelIds, type AuthUser } from '../auth.ts';
import { db, io, log, redis, settings } from '../context.ts';
import { emailChannel, sendPush, userNotificationPrefs, workspaceNotificationSettings } from './notification-delivery.ts';
import { assertContactAccess } from './scope.ts';

/**
 * Mesin notifikasi (ADR-0030). Semua notifikasi staf WAJIB lewat `notify()`:
 * izin & cakupan data → preferensi → pembisuan → sedang dilihat → penyamaran → dedup → jadwal → anti-banjir → kirim.
 */
export interface NotifyInput {
  workspaceId: string;
  type: NotificationType;
  userIds: (string | null | undefined)[];
  title: string;
  body?: string | null;
  link?: string | null;
  priority?: NotificationPriority;
  conversationId?: string | null;
  contactId?: string | null;
  channelId?: string | null;
  /** Peristiwa dengan kunci sama digabung (hitungan naik) selama belum dibaca */
  groupKey?: string;
  /** Pelaku tidak diberi tahu tentang perbuatannya sendiri */
  actorId?: string | null;
}

export type SkipReason = 'actor' | 'inactive' | 'no_access' | 'muted' | 'disabled' | 'viewing';
export interface NotifyResult {
  delivered: string[];
  skipped: Record<string, SkipReason>;
}

// Anti-banjir & jeda email: menu Konfigurasi (notif.floodLimit / floodLimitUrgent / floodWindowSec / emailDelaySec)

/** Hanya tautan internal: tautan dari aturan/format lain tidak boleh membawa user keluar aplikasi. */
export const safeLink = (link: string | null | undefined) => (link && /^\/(?![/\\])/.test(link) ? link.slice(0, 500) : null);

export function maskText(text: string, masked: ReadonlySet<MaskableField>) {
  let out = text;
  if (masked.has('email')) out = out.replace(/[^\s@<>()]+@[^\s@<>()]+\.[A-Za-z]{2,}/g, '••••@••••');
  if (masked.has('phone')) out = out.replace(/(?<![\w-])\+?\d[\d\s.-]{7,}\d(?![\w-])/g, (m) => `••••${m.replace(/\D/g, '').slice(-3)}`);
  if (masked.has('deal_value')) out = out.replace(/Rp\s?[\d.,]+/gi, 'Rp ••••');
  return out;
}

/** Cakupan data (ADR-0027): apakah user boleh melihat objek yang dibicarakan notifikasi. */
export async function canSee(user: AuthUser, target: { type: string; conversationId?: string | null; contactId?: string | null; channelId?: string | null }) {
  const def = notificationType(target.type);
  if (def.perm && !user.permissions.has(def.perm)) return false;
  try {
    if (target.conversationId) await loadAccessibleConversation(user, target.conversationId);
    else if (target.contactId) await assertContactAccess(user, target.contactId);
    else if (target.channelId && user.channelAccess !== 'all') return (await visibleChannelIds(user)).includes(target.channelId);
    return true;
  } catch {
    return false;
  }
}

async function isMuted(userId: string, i: NotifyInput) {
  const targets = [
    i.conversationId && and(eq(notificationMutes.kind, 'conversation'), eq(notificationMutes.targetId, i.conversationId)),
    i.contactId && and(eq(notificationMutes.kind, 'contact'), eq(notificationMutes.targetId, i.contactId)),
    i.channelId && and(eq(notificationMutes.kind, 'channel'), eq(notificationMutes.targetId, i.channelId)),
  ].filter(Boolean) as SQL[];
  if (!targets.length) return false;
  const [row] = await db
    .select({ k: notificationMutes.kind })
    .from(notificationMutes)
    .where(and(eq(notificationMutes.userId, userId), or(isNull(notificationMutes.until), gt(notificationMutes.until, new Date())), or(...targets)))
    .limit(1);
  return !!row;
}

/** Percakapan sedang terbuka di tab yang terlihat. */
export function isViewing(userId: string, conversationId: string) {
  for (const socketId of io().sockets.adapter.rooms.get(`conv:${conversationId}`) ?? []) {
    const s = io().sockets.sockets.get(socketId);
    if (s && s.data.userId === userId && s.data.viewing === conversationId && s.data.visible !== false) return true;
  }
  return false;
}

export function toView(n: typeof notifications.$inferSelect): NotificationView {
  return {
    id: n.id,
    type: n.type as NotificationType,
    priority: n.priority as NotificationPriority,
    title: n.title,
    body: n.body,
    link: n.link,
    count: n.count,
    conversationId: n.conversationId,
    contactId: n.contactId,
    channelId: n.channelId,
    readAt: n.readAt?.toISOString() ?? null,
    createdAt: n.createdAt.toISOString(),
    updatedAt: n.updatedAt.toISOString(),
  };
}

export const pushPayloadOf = (n: { title: string; body: string | null; link: string | null; groupKey: string; priority: string; count: number }, hidePreview: boolean) => ({
  title: n.count > 1 ? `${n.title} (${n.count})` : n.title,
  body: hidePreview ? 'Buka aplikasi untuk melihat.' : (n.body ?? '').slice(0, 200),
  link: n.link ?? '/',
  tag: n.groupKey,
  urgent: n.priority === 'urgent',
});

async function deliverTo(userId: string, input: NotifyInput, ws: Awaited<ReturnType<typeof workspaceNotificationSettings>>, hasEmail: boolean): Promise<SkipReason | null> {
  if (userId === input.actorId) return 'actor';
  const [row] = await db.select({ active: users.active, hours: users.workHours }).from(users).where(and(eq(users.id, userId), eq(users.workspaceId, input.workspaceId)));
  const user = row?.active ? await loadUserAccess(userId, input.workspaceId) : undefined;
  if (!user) return 'inactive';
  if (!(await canSee(user, input))) return 'no_access';

  const def = notificationType(input.type);
  const prefs = await userNotificationPrefs(userId, ws);
  const ch = resolveChannels(input.type, ws.defaults, prefs.matrix);
  if (!hasEmail) ch.email = false;
  if (!ch.inapp && !ch.push && !ch.email) return 'disabled';
  if (!def.unmutable && (await isMuted(userId, input))) return 'muted';
  if (def.quietWhenViewing && input.conversationId && isViewing(userId, input.conversationId)) return 'viewing';

  const priority = input.priority ?? def.priority;
  const urgent = priority === 'urgent';
  const now = new Date();
  const timezone = prefs.timezone ?? row!.hours?.timezone ?? 'Asia/Jakarta';
  const paused = !!prefs.pausedUntil && new Date(prefs.pausedUntil) > now;
  const bypass = urgent && prefs.urgentBypass;
  const deliverableAt = bypass ? now : nextDeliverableAt(prefs, timezone, row!.hours, paused ? new Date(prefs.pausedUntil!) : now);
  const heldBack = deliverableAt > now;

  const groupKey = input.groupKey ?? `${input.type}:${randomUUID()}`;
  const [existing] = await db.select({ snoozed: notifications.snoozedUntil }).from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.groupKey, groupKey), isNull(notifications.readAt)));
  const snoozed = !!existing?.snoozed && existing.snoozed > now;

  // Anti-banjir: setelah batas per 10 menit, tetap tercatat tetapi diam
  const FLOOD_WINDOW_SEC = await settings.get(input.workspaceId, 'notif.floodWindowSec');
  const bucket = `notif:rate:${userId}:${Math.floor(Date.now() / (FLOOD_WINDOW_SEC * 1000))}`;
  const n = await redis.incr(bucket);
  if (n === 1) await redis.expire(bucket, FLOOD_WINDOW_SEC * 2);
  const flooded = n > (await settings.get(input.workspaceId, urgent ? 'notif.floodLimitUrgent' : 'notif.floodLimit'));

  const escalates = ws.escalation.enabled && ws.escalation.types.includes(input.type) && input.type !== 'escalation';
  const title = maskText(input.title, user.masked).slice(0, 200);
  const body = input.body ? maskText(input.body, user.masked).slice(0, 400) : null;
  const values = {
    workspaceId: input.workspaceId,
    userId,
    type: input.type,
    priority,
    title,
    body,
    link: safeLink(input.link),
    conversationId: input.conversationId ?? null,
    contactId: input.contactId ?? null,
    channelId: input.channelId ?? null,
    groupKey,
    inApp: ch.inapp,
    // Ditahan (jam tenang/jeda) → dikirim penjadwal bila saat itu masih belum dibaca
    pushDueAt: ch.push && heldBack && !flooded && !snoozed ? deliverableAt : null,
    // Email tidak terkena anti-banjir: sudah dikumpulkan jadi satu per user oleh penjadwal
    emailDueAt: ch.email ? new Date(Math.max(deliverableAt.getTime(), now.getTime() + (await settings.get(input.workspaceId, 'notif.emailDelaySec')) * 1000)) : null,
    escalateAt: escalates ? new Date(now.getTime() + ws.escalation.afterMinutes * 60_000) : null,
    updatedAt: now,
  };
  const [saved] = await db
    .insert(notifications)
    .values(values)
    .onConflictDoUpdate({
      target: [notifications.userId, notifications.groupKey],
      targetWhere: sql`read_at is null`,
      set: {
        count: sql`${notifications.count} + 1`,
        // Jenis bisa naik tingkat dalam kelompok yang sama (SLA hampir → lewat): eskalasi & email dihitung ulang
        type: input.type,
        title,
        body,
        link: values.link,
        priority,
        inApp: values.inApp,
        pushDueAt: values.pushDueAt,
        emailDueAt: sql`case when ${notifications.emailedAt} is null or ${notifications.type} <> excluded.type then coalesce(${notifications.emailDueAt}, excluded.email_due_at) end`,
        emailedAt: sql`case when ${notifications.type} = excluded.type then ${notifications.emailedAt} end`,
        escalateAt: sql`case when ${notifications.escalatedAt} is null then coalesce(${notifications.escalateAt}, excluded.escalate_at) end`,
        updatedAt: now,
      },
    })
    .returning();

  const alert = ch.inapp && !heldBack && !flooded && !snoozed && priority !== 'low';
  if (ch.inapp) {
    const event: NotificationEvent = { notification: toView(saved!), alert, sound: alert && prefs.sound };
    io().to(`user:${userId}`).emit(WS.notification, event);
  }

  if (ch.push && !heldBack && !snoozed) {
    if (flooded) {
      if (await redis.set(`${bucket}:summary`, '1', 'EX', FLOOD_WINDOW_SEC, 'NX')) {
        void sendPush(input.workspaceId, userId, { title: 'Banyak notifikasi baru', body: 'Notifikasi berikutnya dikumpulkan di aplikasi.', link: '/notifications', tag: 'flood', urgent: false }).catch((err) => log.warn({ err }, 'push gagal'));
      }
    } else if (await redis.set(`notif:pushg:${userId}:${groupKey}`, '1', 'EX', 60, 'NX')) {
      await db.update(notifications).set({ pushedAt: now }).where(eq(notifications.id, saved!.id));
      void sendPush(input.workspaceId, userId, pushPayloadOf(saved!, prefs.hidePreview)).catch((err) => log.warn({ err }, 'push gagal'));
    }
  }
  return null;
}

export async function notify(input: NotifyInput): Promise<NotifyResult> {
  const result: NotifyResult = { delivered: [], skipped: {} };
  const ids = [...new Set(input.userIds.filter((u): u is string => !!u && /^[0-9a-f-]{36}$/i.test(u)))];
  if (!ids.length) return result;
  const ws = await workspaceNotificationSettings(input.workspaceId);
  const hasEmail = !!(await emailChannel(input.workspaceId, ws.emailChannelId));
  for (const id of ids) {
    try {
      const skip = await deliverTo(id, input, ws, hasEmail);
      if (skip) result.skipped[id] = skip;
      else result.delivered.push(id);
    } catch (err) {
      log.error({ err, type: input.type, userId: id }, 'notifikasi gagal');
    }
  }
  return result;
}

/** Untuk pemanggil yang tidak boleh gagal/tertahan karena notifikasi (ingest, kirim pesan). */
export function notifyLater(input: NotifyInput) {
  void notify(input).catch((err) => log.error({ err, type: input.type }, 'notifikasi gagal'));
}

// ── Status baca ──────────────────────────────────────────────────────────────
export async function markRead(where: SQL | undefined) {
  const rows = await db
    .update(notifications)
    .set({ readAt: new Date(), pushDueAt: null, emailDueAt: null, escalateAt: null })
    .where(and(isNull(notifications.readAt), where))
    .returning({ userId: notifications.userId });
  for (const userId of new Set(rows.map((r) => r.userId))) io().to(`user:${userId}`).emit(WS.notificationSync, {});
  return rows.length;
}

const SEEN_ON_OPEN: NotificationType[] = ['message.mine', 'message.unassigned', 'mention', 'note.added', 'whisper', 'conversation.assigned', 'conversation.snooze_ended'];
const DONE_ON_REPLY: NotificationType[] = ['message.mine', 'message.unassigned', 'conversation.assigned', 'conversation.snooze_ended', 'sla.warning', 'sla.breached'];

/** User membuka percakapan → yang sekadar "ada hal baru" dianggap terbaca. */
export const markSeen = (userId: string, conversationId: string) =>
  markRead(and(eq(notifications.userId, userId), eq(notifications.conversationId, conversationId), inArray(notifications.type, SEEN_ON_OPEN)));

/** Percakapan sudah dibalas / diselesaikan → hilang dari semua penerima, eskalasi batal. */
export const resolveConversationNotifications = (conversationId: string) =>
  markRead(and(eq(notifications.conversationId, conversationId), or(inArray(notifications.type, DONE_ON_REPLY), like(notifications.groupKey, `esc:conv:${conversationId}%`))));

export const resolveGroup = (pattern: string) => markRead(like(notifications.groupKey, pattern));

// ── Pelaku perubahan (untuk outbox: jangan beri tahu orang yang mengubahnya sendiri) ──
export const markActor = (table: string, rowId: string, userId: string | null | undefined) =>
  userId ? redis.set(`notif:actor:${table}:${rowId}`, userId, 'EX', 30) : Promise.resolve(null);
export const actorOf = (table: string, rowId: string) => redis.get(`notif:actor:${table}:${rowId}`);

/** Notifikasi snooze yang sudah waktunya muncul lagi. */
export async function wakeSnoozed() {
  const rows = await db
    .update(notifications)
    .set({ snoozedUntil: null, updatedAt: new Date() })
    .where(and(lte(notifications.snoozedUntil, new Date()), isNull(notifications.readAt)))
    .returning();
  for (const n of rows) {
    const event: NotificationEvent = { notification: toView(n), alert: true, sound: false };
    io().to(`user:${n.userId}`).emit(WS.notification, event);
  }
}
