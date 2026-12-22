import { and, desc, eq, gt, inArray, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { channels, contacts, conversations, notificationMutes, notificationPrefs, notifications, notificationSettings, pushSubscriptions } from '@omni/db';
import {
  NOTIFICATION_GROUPS,
  NOTIFICATION_TYPE_KEYS,
  notificationType,
  resolveChannels,
  WS,
  type NotificationPrefs,
  type NotificationType,
  type NotificationWorkspaceSettings,
} from '@omni/shared';
import { sha256 } from '@omni/server';
import { loadAccessibleConversation, requirePerm, requireUser, SESSION_COOKIE, visibleChannelIds, type AuthUser } from '../auth.ts';
import { HttpError, db, io } from '../context.ts';
import { audit } from '../services/audit.ts';
import { emailChannel, sendPush, userNotificationPrefs, vapidKeys, workspaceNotificationSettings } from '../services/notification-delivery.ts';
import { digestText } from '../services/notification-sources.ts';
import { canSee, markRead, maskText, toView } from '../services/notifications.ts';
import { assertContactAccess } from '../services/scope.ts';

const id = (req: FastifyRequest) => z.uuid().parse((req.params as { id: string }).id);
const PAGE = 30;

type Row = typeof notifications.$inferSelect;

/** Peran/cakupan bisa berubah setelah notifikasi dibuat → disaring ulang saat dibaca (ADR-0027). */
async function visibleOnly(me: AuthUser, rows: Row[]) {
  const unrestricted = me.dataScope === 'workspace' && me.channelAccess === 'all';
  const cache = new Map<string, boolean>();
  const out: Row[] = [];
  for (const n of rows) {
    const perm = notificationType(n.type).perm;
    if (perm && !me.permissions.has(perm)) continue;
    if (unrestricted) {
      out.push(n);
      continue;
    }
    const key = `${n.type}:${n.conversationId ?? n.contactId ?? n.channelId}`;
    let ok = cache.get(key);
    if (ok === undefined) cache.set(key, (ok = await canSee(me, n)));
    if (ok) out.push(n);
  }
  return out;
}

const visibleNow = () => or(isNull(notifications.snoozedUntil), lte(notifications.snoozedUntil, new Date()));

async function unreadCount(me: AuthUser) {
  const rows = await db.select().from(notifications).where(and(eq(notifications.userId, me.id), eq(notifications.inApp, true), isNull(notifications.readAt), visibleNow())).orderBy(desc(notifications.updatedAt)).limit(300);
  return (await visibleOnly(me, rows)).length;
}

const sync = (userId: string) => io().to(`user:${userId}`).emit(WS.notificationSync, {});

const typeEnum = z.enum(NOTIFICATION_TYPE_KEYS as [NotificationType, ...NotificationType[]]);
const channelChoice = z.object({ inapp: z.boolean().optional(), push: z.boolean().optional(), email: z.boolean().optional() });
const matrix = z.partialRecord(typeEnum, channelChoice);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Format jam HH:MM');
const quiet = z.object({ enabled: z.boolean(), from: hhmm, to: hhmm });
const timezone = z.string().max(60).refine((tz) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'Zona waktu tidak dikenal');

export async function notificationRoutes(app: FastifyInstance) {
  app.get('/notifications', async (req) => {
    const me = requireUser(req);
    const q = z
      .object({ filter: z.enum(['unread', 'all', 'snoozed']).default('all'), group: z.enum(Object.keys(NOTIFICATION_GROUPS) as [string, ...string[]]).optional(), before: z.iso.datetime().optional() })
      .parse(req.query);
    const conds: (SQL | undefined)[] = [eq(notifications.userId, me.id), eq(notifications.inApp, true)];
    if (q.filter === 'snoozed') conds.push(gt(notifications.snoozedUntil, new Date()), isNull(notifications.readAt));
    else conds.push(visibleNow());
    if (q.filter === 'unread') conds.push(isNull(notifications.readAt));
    if (q.group) conds.push(inArray(notifications.type, NOTIFICATION_TYPE_KEYS.filter((k) => notificationType(k).group === q.group)));
    if (q.before) conds.push(lt(notifications.updatedAt, new Date(q.before)));
    const rows = await db.select().from(notifications).where(and(...conds)).orderBy(desc(notifications.updatedAt)).limit(PAGE);
    return {
      // Penyamaran diterapkan ulang: peran bisa berubah setelah notifikasi dibuat
      items: (await visibleOnly(me, rows)).map((n) => ({ ...toView(n), title: maskText(n.title, me.masked), body: n.body && maskText(n.body, me.masked), snoozedUntil: n.snoozedUntil })),
      next: rows.length === PAGE ? rows.at(-1)!.updatedAt.toISOString() : null,
      unread: await unreadCount(me),
    };
  });

  app.get('/notifications/unread-count', async (req) => ({ unread: await unreadCount(requireUser(req)) }));

  app.post('/notifications/read', async (req) => {
    const me = requireUser(req);
    const b = z.object({ ids: z.array(z.uuid()).min(1).max(200).optional(), all: z.boolean().optional(), group: z.string().optional() }).parse(req.body);
    if (!b.ids && !b.all) throw new HttpError(400, 'Sebutkan ids atau all');
    const types = b.group ? NOTIFICATION_TYPE_KEYS.filter((k) => notificationType(k).group === b.group) : null;
    const updated = await markRead(and(eq(notifications.userId, me.id), b.ids ? inArray(notifications.id, b.ids) : undefined, types ? inArray(notifications.type, types.length ? types : ['-']) : undefined));
    return { updated };
  });

  app.post('/notifications/:id/unread', async (req) => {
    const me = requireUser(req);
    const [n] = await db.select().from(notifications).where(and(eq(notifications.id, id(req)), eq(notifications.userId, me.id)));
    if (!n) throw new HttpError(404, 'Notifikasi tidak ditemukan');
    // Bila sudah ada kelompok baru yang belum dibaca, yang lama diberi kunci tersendiri agar tidak bentrok
    const [clash] = await db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.userId, me.id), eq(notifications.groupKey, n.groupKey), isNull(notifications.readAt)));
    await db.update(notifications).set({ readAt: null, ...(clash && clash.id !== n.id ? { groupKey: `${n.groupKey}#${n.id}` } : {}) }).where(eq(notifications.id, n.id));
    sync(me.id);
    return { ok: true };
  });

  app.post('/notifications/:id/snooze', async (req) => {
    const me = requireUser(req);
    const b = z.object({ minutes: z.number().int().min(0).max(60 * 24 * 14) }).parse(req.body);
    const until = b.minutes ? new Date(Date.now() + b.minutes * 60_000) : null;
    const [n] = await db.update(notifications).set({ snoozedUntil: until, pushDueAt: null, emailDueAt: null, escalateAt: null }).where(and(eq(notifications.id, id(req)), eq(notifications.userId, me.id), isNull(notifications.readAt))).returning({ id: notifications.id });
    if (!n) throw new HttpError(404, 'Notifikasi tidak ditemukan atau sudah dibaca');
    sync(me.id);
    return { snoozedUntil: until };
  });

  app.delete('/notifications/:id', async (req) => {
    const me = requireUser(req);
    await db.delete(notifications).where(and(eq(notifications.id, id(req)), eq(notifications.userId, me.id)));
    sync(me.id);
    return { ok: true };
  });

  // ── Preferensi pribadi ──
  const preferences = async (me: AuthUser) => {
    const ws = await workspaceNotificationSettings(me.workspaceId);
    const prefs = await userNotificationPrefs(me.id, ws);
    return {
      prefs,
      emailAvailable: !!(await emailChannel(me.workspaceId, ws.emailChannelId)),
      types: NOTIFICATION_TYPE_KEYS.filter((k) => {
        const p = notificationType(k).perm;
        return !p || me.permissions.has(p);
      }).map((k) => {
        const d = notificationType(k);
        return { key: k, label: d.label, group: d.group, priority: d.priority, effective: resolveChannels(k, ws.defaults, prefs.matrix) };
      }),
    };
  };
  app.get('/notifications/preferences', async (req) => preferences(requireUser(req)));
  app.put('/notifications/preferences', async (req) => {
    const me = requireUser(req);
    const b = z
      .object({
        matrix: matrix.optional(),
        quiet: quiet.optional(),
        workHoursOnly: z.boolean().optional(),
        urgentBypass: z.boolean().optional(),
        timezone: timezone.nullable().optional(),
        sound: z.boolean().optional(),
        hidePreview: z.boolean().optional(),
        digest: z.enum(['off', 'daily', 'weekly']).optional(),
        digestHour: z.number().int().min(0).max(23).optional(),
        pausedUntil: z.iso.datetime().nullable().optional(),
      })
      .strict()
      .parse(req.body);
    const [row] = await db.select({ data: notificationPrefs.data }).from(notificationPrefs).where(eq(notificationPrefs.userId, me.id));
    const data = { ...row?.data, ...b } as Partial<NotificationPrefs>;
    await db.insert(notificationPrefs).values({ userId: me.id, data }).onConflictDoUpdate({ target: notificationPrefs.userId, set: { data, updatedAt: new Date() } });
    return preferences(me);
  });

  app.get('/notifications/digest/preview', async (req) => {
    const me = requireUser(req);
    return digestText(me.workspaceId, me.id, 1);
  });

  // ── Bisukan percakapan / kontak / channel ──
  const target = z.object({ kind: z.enum(['conversation', 'contact', 'channel']), targetId: z.uuid() });
  app.get('/notifications/mutes', async (req) => {
    const me = requireUser(req);
    const rows = await db.select().from(notificationMutes).where(and(eq(notificationMutes.userId, me.id), or(isNull(notificationMutes.until), gt(notificationMutes.until, new Date())))).orderBy(desc(notificationMutes.createdAt));
    return Promise.all(
      rows.map(async (m) => {
        let name: string | null = null;
        if (m.kind === 'channel') name = (await db.select({ n: channels.name }).from(channels).where(eq(channels.id, m.targetId)))[0]?.n ?? null;
        else if (m.kind === 'contact') name = (await db.select({ n: contacts.name }).from(contacts).where(eq(contacts.id, m.targetId)))[0]?.n ?? null;
        else name = (await db.select({ n: contacts.name }).from(conversations).innerJoin(contacts, eq(contacts.id, conversations.contactId)).where(eq(conversations.id, m.targetId)))[0]?.n ?? null;
        return { kind: m.kind, targetId: m.targetId, until: m.until, name };
      }),
    );
  });
  app.post('/notifications/mutes', async (req) => {
    const me = requireUser(req);
    const b = target.extend({ minutes: z.number().int().min(5).max(60 * 24 * 90).nullable().optional() }).parse(req.body);
    if (b.kind === 'conversation') await loadAccessibleConversation(me, b.targetId);
    else if (b.kind === 'contact') await assertContactAccess(me, b.targetId);
    else if (!(await visibleChannelIds(me)).includes(b.targetId)) throw new HttpError(403, 'Channel ini di luar akses Anda');
    const until = b.minutes ? new Date(Date.now() + b.minutes * 60_000) : null;
    await db.insert(notificationMutes).values({ userId: me.id, kind: b.kind, targetId: b.targetId, until }).onConflictDoUpdate({ target: [notificationMutes.userId, notificationMutes.kind, notificationMutes.targetId], set: { until } });
    return { ok: true, until };
  });
  app.delete('/notifications/mutes', async (req) => {
    const me = requireUser(req);
    const b = target.parse(req.query);
    await db.delete(notificationMutes).where(and(eq(notificationMutes.userId, me.id), eq(notificationMutes.kind, b.kind), eq(notificationMutes.targetId, b.targetId)));
    return { ok: true };
  });

  // ── Web Push ──
  app.get('/notifications/push', async (req) => {
    const me = requireUser(req);
    const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, me.id));
    return { publicKey: (await vapidKeys(me.workspaceId)).publicKey, devices: n!.n };
  });
  app.post('/notifications/push/subscribe', async (req) => {
    const me = requireUser(req);
    const b = z
      .object({
        endpoint: z.url().max(1000),
        keys: z.object({ p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}=?$/, 'Kunci tidak valid'), auth: z.string().regex(/^[A-Za-z0-9_-]{22}={0,2}$/, 'Kunci tidak valid') }),
      })
      .parse(req.body);
    const url = new URL(b.endpoint);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    // Layanan push asli selalu HTTPS dengan nama host publik; tujuan lain ditolak (anti-SSRF, dicek lagi saat kirim)
    if (url.protocol !== 'https:' || host === 'localhost' || host.endsWith('.localhost') || /^[\d.]+$/.test(host) || host.includes(':')) throw new HttpError(400, 'Alamat layanan push tidak valid');
    const values = { userId: me.id, sessionId: sha256(req.cookies[SESSION_COOKIE]!), endpoint: b.endpoint, p256dh: b.keys.p256dh, auth: b.keys.auth, userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300), failCount: 0 };
    await db.insert(pushSubscriptions).values(values).onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: values });
    return { ok: true };
  });
  app.post('/notifications/push/unsubscribe', async (req) => {
    const me = requireUser(req);
    const b = z.object({ endpoint: z.string().max(1000) }).parse(req.body);
    await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, me.id), eq(pushSubscriptions.endpoint, b.endpoint)));
    return { ok: true };
  });
  app.post('/notifications/push/test', async (req) => {
    const me = requireUser(req);
    const sent = await sendPush(me.workspaceId, me.id, { title: 'Notifikasi uji Omni CRM', body: 'Push di perangkat ini berfungsi.', link: '/notifications', tag: 'test', urgent: false });
    return { sent };
  });

  // ── Bawaan workspace (admin) ──
  app.get('/notifications/workspace', async (req) => {
    const me = requirePerm(req, 'notifications.manage');
    return {
      settings: await workspaceNotificationSettings(me.workspaceId),
      emailChannels: await db.select({ id: channels.id, name: channels.name }).from(channels).where(and(eq(channels.workspaceId, me.workspaceId), eq(channels.type, 'email'), eq(channels.active, true))),
      types: NOTIFICATION_TYPE_KEYS.map((k) => {
        const d = notificationType(k);
        return { key: k, label: d.label, group: d.group, priority: d.priority, effective: resolveChannels(k, {}, {}) };
      }),
    };
  });
  app.put('/notifications/workspace', async (req) => {
    const me = requirePerm(req, 'notifications.manage');
    const b = z
      .object({
        defaults: matrix,
        quiet,
        escalation: z.object({ enabled: z.boolean(), afterMinutes: z.number().int().min(1).max(1440), types: z.array(typeEnum).max(20) }),
        slaWarnMinutes: z.number().int().min(1).max(240),
        channelDownMinutes: z.number().int().min(0).max(1440),
        taskOverdueMinutes: z.number().int().min(1).max(10080),
        aiSpike: z.object({ factor: z.number().min(1.1).max(100), minUsd: z.number().min(0).max(100000) }),
        emailChannelId: z.uuid().nullable(),
        retentionDays: z.number().int().min(7).max(730),
      })
      .partial()
      .strict()
      .parse(req.body);
    if (b.emailChannelId && !(await emailChannel(me.workspaceId, b.emailChannelId))) throw new HttpError(400, 'Channel email tidak ditemukan');
    const [row] = await db.select({ data: notificationSettings.data }).from(notificationSettings).where(eq(notificationSettings.workspaceId, me.workspaceId));
    const data = { ...row?.data, ...b } as Partial<NotificationWorkspaceSettings>;
    await db.insert(notificationSettings).values({ workspaceId: me.workspaceId, data }).onConflictDoUpdate({ target: notificationSettings.workspaceId, set: { data, updatedAt: new Date() } });
    await audit(me, 'notification.settings', 'workspace', me.workspaceId, null, { changed: Object.keys(b) });
    return { settings: await workspaceNotificationSettings(me.workspaceId) };
  });
}
