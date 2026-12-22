import { and, eq, gt, sql } from 'drizzle-orm';
import { channels, notificationPrefs, notificationSettings, pushSubscriptions, sessions, users } from '@omni/db';
import { decrypt, DEFAULT_EGRESS_POLICY, egressRequest, encrypt, encryptPushPayload, generateVapidKeys, vapidAuthorization, type EgressPolicy, type NetworkMode, type VapidKeys } from '@omni/server';
import { DEFAULT_NOTIFICATION_PREFS, DEFAULT_NOTIFICATION_SETTINGS, type NotificationPrefs, type NotificationWorkspaceSettings } from '@omni/shared';
import { securityPolicy } from '../auth.ts';
import { db, log } from '../context.ts';
import { runtimeFor } from './channel-runtime.ts';

/** Pengaturan & pengiriman luar aplikasi (Web Push, email ke staf) — ADR-0030. */

export async function workspaceNotificationSettings(workspaceId: string): Promise<NotificationWorkspaceSettings> {
  const [row] = await db.select({ data: notificationSettings.data }).from(notificationSettings).where(eq(notificationSettings.workspaceId, workspaceId));
  const d = row?.data ?? {};
  return {
    ...DEFAULT_NOTIFICATION_SETTINGS,
    ...d,
    escalation: { ...DEFAULT_NOTIFICATION_SETTINGS.escalation, ...d.escalation },
    aiSpike: { ...DEFAULT_NOTIFICATION_SETTINGS.aiSpike, ...d.aiSpike },
  };
}

export async function userNotificationPrefs(userId: string, ws: NotificationWorkspaceSettings): Promise<NotificationPrefs> {
  const [row] = await db.select({ data: notificationPrefs.data }).from(notificationPrefs).where(eq(notificationPrefs.userId, userId));
  return { ...DEFAULT_NOTIFICATION_PREFS, quiet: ws.quiet, ...row?.data };
}

// ── Web Push ────────────────────────────────────────────────────────────────
/** Endpoint push dikirim oleh browser (bisa dipalsukan) → hanya host publik (ADR-0010). */
export function pushPolicy(): EgressPolicy {
  const mode = (process.env.PUSH_EGRESS_MODE as NetworkMode | undefined) ?? 'public_only';
  return { ...DEFAULT_EGRESS_POLICY, mode, allowPlainHttp: 'private_only', maxResponseBytes: 16 * 1024, defaultTimeoutMs: 10_000 };
}

/** VAPID: dari env bila diset, selain itu dibuat sekali per workspace (privat disimpan terenkripsi). */
export async function vapidKeys(workspaceId: string): Promise<VapidKeys> {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  const read = async () => {
    const [row] = await db.select().from(notificationSettings).where(eq(notificationSettings.workspaceId, workspaceId));
    return row?.vapidPublicKey && row.vapidPrivateKeyEnc ? { publicKey: row.vapidPublicKey, privateKey: decrypt(row.vapidPrivateKeyEnc) } : null;
  };
  const existing = await read();
  if (existing) return existing;
  const k = generateVapidKeys();
  const values = { workspaceId, vapidPublicKey: k.publicKey, vapidPrivateKeyEnc: encrypt(k.privateKey) };
  await db
    .insert(notificationSettings)
    .values(values)
    .onConflictDoUpdate({ target: notificationSettings.workspaceId, set: { vapidPublicKey: values.vapidPublicKey, vapidPrivateKeyEnc: values.vapidPrivateKeyEnc }, setWhere: sql`${notificationSettings.vapidPublicKey} is null` });
  return (await read())!;
}

export interface PushPayload {
  title: string;
  body: string;
  link: string;
  tag: string;
  urgent: boolean;
}

/** Kirim ke semua perangkat user yang sesinya masih berlaku. Mengembalikan jumlah yang diterima layanan push. */
export async function sendPush(workspaceId: string, userId: string, payload: PushPayload): Promise<number> {
  // Sesi yang sudah kedaluwarsa karena diam tidak boleh terus menerima isi notifikasi (ADR-0027)
  const { idleTimeoutMinutes: idle } = await securityPolicy(workspaceId);
  const subs = await db
    .select({ s: pushSubscriptions })
    .from(pushSubscriptions)
    .innerJoin(sessions, eq(sessions.id, pushSubscriptions.sessionId))
    .innerJoin(users, eq(users.id, pushSubscriptions.userId))
    .where(and(eq(pushSubscriptions.userId, userId), eq(users.active, true), gt(sessions.expiresAt, new Date()), idle ? gt(sessions.lastSeenAt, new Date(Date.now() - idle * 60_000)) : undefined));
  if (!subs.length) return 0;
  const keys = await vapidKeys(workspaceId);
  const subject = process.env.VAPID_SUBJECT || (process.env.PUBLIC_BASE_URL?.startsWith('https://') ? process.env.PUBLIC_BASE_URL : 'mailto:admin@example.com');
  const data = Buffer.from(JSON.stringify(payload));
  let sent = 0;
  for (const { s } of subs) {
    let status = 0;
    try {
      const res = await egressRequest(s.endpoint, {
        method: 'POST',
        policy: pushPolicy(),
        headers: {
          'content-type': 'application/octet-stream',
          'content-encoding': 'aes128gcm',
          ttl: '86400',
          urgency: payload.urgent ? 'high' : 'normal',
          authorization: vapidAuthorization(s.endpoint, keys, subject),
        },
        body: encryptPushPayload(data, s.p256dh, s.auth),
      });
      status = res.status;
    } catch (err) {
      log.warn({ err: (err as Error).message, subscription: s.id }, 'push gagal');
    }
    if (status >= 200 && status < 300) {
      sent++;
      await db.update(pushSubscriptions).set({ lastSuccessAt: new Date(), failCount: 0 }).where(eq(pushSubscriptions.id, s.id));
    } else if (status === 404 || status === 410 || s.failCount >= 9) {
      await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
    } else await db.update(pushSubscriptions).set({ failCount: s.failCount + 1 }).where(eq(pushSubscriptions.id, s.id));
  }
  return sent;
}

// ── Email ke staf (lewat konfigurasi SMTP channel Email) ─────────────────────
export async function emailChannel(workspaceId: string, channelId: string | null) {
  if (!channelId) return null;
  const [row] = await db.select().from(channels).where(and(eq(channels.id, channelId), eq(channels.workspaceId, workspaceId), eq(channels.type, 'email'), eq(channels.active, true)));
  return row ?? null;
}

/**
 * Satu-satunya jalur email notifikasi. Penerima diambil dari tabel `users` (staf workspace) —
 * tidak pernah dari kontak, sehingga tidak mungkin terkirim ke pelanggan.
 */
export async function emailStaff(workspaceId: string, userId: string, subject: string, text: string): Promise<boolean> {
  const settings = await workspaceNotificationSettings(workspaceId);
  const channel = await emailChannel(workspaceId, settings.emailChannelId);
  if (!channel) return false;
  const [user] = await db.select({ email: users.email }).from(users).where(and(eq(users.id, userId), eq(users.workspaceId, workspaceId), eq(users.active, true)));
  if (!user) return false;
  const { adapter, rt } = runtimeFor(channel);
  const base = process.env.PUBLIC_BASE_URL?.replace(/\/$/, '');
  await adapter.send(
    { messageId: `notif:${Date.now()}`, channelId: channel.id, to: user.email, email: { subject }, text: `${text}\n\n—\n${base ? `Buka Omni CRM: ${base}\n` : ''}Email otomatis Omni CRM. Atur di Pengaturan → Notifikasi${base ? `: ${base}/settings/notifications` : '.'}` },
    rt,
  );
  return true;
}
