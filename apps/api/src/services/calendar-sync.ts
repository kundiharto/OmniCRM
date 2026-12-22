/**
 * Sinkronisasi dua arah kalender staf (ADR-0032).
 * Masuk: hanya WAKTU & status yang disimpan (privacy guard). Keluar: booking CRM ditulis ke SATU kalender kerja.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { bookingExternalEvents, bookings, calendarConnections, contacts, eventTypes, externalBusyBlocks, externalCalendars, users } from '@omni/db';
import { isTimeZone, isTravelTitle, mapsLinks, formatWhen, isFree } from '@omni/shared';
import { decrypt, egressRequest, encrypt, infraDenyEntries, sha256, type EgressPolicy } from '@omni/server';
import { HttpError, db, log, redis } from '../context.ts';
import { busyFor } from './availability.ts';
import { contactName, movePrepTask, notifyHost } from './booking.ts';
import { webBaseUrl } from './booking-token.ts';
import { caldavProvider, type CaldavCredentials } from './calendar-providers/caldav.ts';
import { googleProvider } from './calendar-providers/google.ts';
import { microsoftProvider } from './calendar-providers/microsoft.ts';
import { simulatorProvider, type SimulatorCredentials } from './calendar-providers/simulator.ts';
import { CalendarAuthError, CalendarError, type EventPayload, type ExternalEvent, type Http, type Provider } from './calendar-providers/types.ts';

export type Connection = typeof calendarConnections.$inferSelect;
export type ExternalCalendar = typeof externalCalendars.$inferSelect;
export type ProviderName = 'google' | 'microsoft' | 'caldav' | 'simulator';

const DAY = 86400_000;
const PAST_MS = DAY;
const AHEAD_MS = 90 * DAY;
const POLL_MS = 5 * 60_000;

export const simulatorAllowed = () => process.env.NODE_ENV !== 'production' || process.env.ENABLE_SIMULATOR === '1';

const policy = (): EgressPolicy => ({ mode: 'public_only', allowedHosts: [], deniedHosts: infraDenyEntries(), allowPlainHttp: 'never', maxResponseBytes: 8 * 1024 * 1024, defaultTimeoutMs: 20_000 });

export const http: Http = async (url, init = {}) => {
  const res = await egressRequest(url, { method: init.method, headers: init.headers, body: init.body, policy: policy() });
  return { status: res.status, text: res.body.toString('utf8') };
};

// ── OAuth (Google & Microsoft) ──────────────────────────────────────────────
interface OauthCredentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

const OAUTH = {
  google: {
    env: 'GOOGLE',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly',
    extra: { access_type: 'offline', prompt: 'consent' },
  },
  microsoft: {
    env: 'MICROSOFT',
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'openid email offline_access User.Read Calendars.ReadWrite',
    extra: { prompt: 'select_account' },
  },
} as const;
export type OauthProvider = keyof typeof OAUTH;

export function oauthClient(provider: OauthProvider) {
  const prefix = OAUTH[provider].env;
  const id = process.env[`${prefix}_CLIENT_ID`];
  const secret = process.env[`${prefix}_CLIENT_SECRET`];
  return id && secret ? { id, secret } : null;
}
export const redirectUri = (provider: OauthProvider) => `${webBaseUrl()}/api/calendar/oauth/${provider}/callback`;

export function authorizeUrl(provider: OauthProvider, state: string) {
  const client = oauthClient(provider);
  if (!client) throw new HttpError(409, `Isi ${OAUTH[provider].env}_CLIENT_ID dan ${OAUTH[provider].env}_CLIENT_SECRET di .env server lebih dulu`);
  const q = new URLSearchParams({ client_id: client.id, redirect_uri: redirectUri(provider), response_type: 'code', scope: OAUTH[provider].scope, state, ...OAUTH[provider].extra });
  return `${OAUTH[provider].authorize}?${q}`;
}

async function tokenRequest(provider: OauthProvider, params: Record<string, string>) {
  const client = oauthClient(provider);
  if (!client) throw new CalendarAuthError('Kredensial OAuth server belum diisi');
  const res = await http(OAUTH[provider].token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, ...params }).toString(),
  });
  // Isi respons token tidak pernah dicatat ke log
  if (res.status !== 200) throw new CalendarAuthError(`Otorisasi ditolak penyedia (${res.status}). Hubungkan ulang.`);
  return JSON.parse(res.text) as { access_token: string; refresh_token?: string; expires_in?: number; id_token?: string };
}

export async function exchangeCode(provider: OauthProvider, code: string) {
  const t = await tokenRequest(provider, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(provider) });
  if (!t.refresh_token) throw new CalendarAuthError('Penyedia tidak memberi refresh token. Cabut akses lama lalu hubungkan lagi.');
  let email: string | null = null;
  try {
    const claims = JSON.parse(Buffer.from(t.id_token!.split('.')[1]!, 'base64url').toString()) as { email?: string; preferred_username?: string };
    email = claims.email ?? claims.preferred_username ?? null;
  } catch {
    /* tanpa id_token */
  }
  return { credentials: { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000 }, email };
}

function oauthToken(conn: Connection, provider: OauthProvider) {
  let creds = JSON.parse(decrypt(conn.credentialsEnc)) as OauthCredentials;
  return async () => {
    if (creds.expiresAt > Date.now() + 60_000) return creds.accessToken;
    const t = await tokenRequest(provider, { grant_type: 'refresh_token', refresh_token: creds.refreshToken });
    creds = { accessToken: t.access_token, refreshToken: t.refresh_token ?? creds.refreshToken, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000 };
    await db.update(calendarConnections).set({ credentialsEnc: encrypt(JSON.stringify(creds)) }).where(eq(calendarConnections.id, conn.id));
    return creds.accessToken;
  };
}

async function userZone(userId: string) {
  const [u] = await db.select({ hours: users.workHours }).from(users).where(eq(users.id, userId));
  return isTimeZone(u?.hours?.timezone) ? u!.hours!.timezone : 'Asia/Jakarta';
}

export async function providerFor(conn: Connection): Promise<Provider> {
  const tz = await userZone(conn.userId);
  if (conn.provider === 'google') return googleProvider(oauthToken(conn, 'google'), http, tz);
  if (conn.provider === 'microsoft') return microsoftProvider(oauthToken(conn, 'microsoft'), http, tz);
  const creds = JSON.parse(decrypt(conn.credentialsEnc)) as unknown;
  if (conn.provider === 'caldav') return caldavProvider(creds as CaldavCredentials, http, tz);
  if (conn.provider === 'simulator' && simulatorAllowed()) return simulatorProvider(conn.id, creds as SimulatorCredentials, redis);
  throw new CalendarError('Penyedia kalender tidak didukung');
}

const describe = (err: unknown) => (err instanceof CalendarAuthError || err instanceof CalendarError || err instanceof HttpError ? err.message : 'Gagal menghubungi penyedia kalender').slice(0, 300);

// ── Koneksi ─────────────────────────────────────────────────────────────────

/** Baca ulang daftar kalender; kalender kerja pertama otomatis dipilih bila staf belum punya. */
export async function refreshCalendars(conn: Connection) {
  const remote = await (await providerFor(conn)).listCalendars();
  const existing = await db.select().from(externalCalendars).where(eq(externalCalendars.connectionId, conn.id));
  for (const c of remote) {
    await db
      .insert(externalCalendars)
      .values({ connectionId: conn.id, userId: conn.userId, externalId: c.id, name: c.name.slice(0, 200), canWrite: c.canWrite })
      .onConflictDoUpdate({ target: [externalCalendars.connectionId, externalCalendars.externalId], set: { name: c.name.slice(0, 200), canWrite: c.canWrite } });
  }
  const gone = existing.filter((e) => !remote.some((r) => r.id === e.externalId));
  if (gone.length) await db.delete(externalCalendars).where(inArray(externalCalendars.id, gone.map((g) => g.id)));
  const [target] = await db.select().from(externalCalendars).where(and(eq(externalCalendars.userId, conn.userId), eq(externalCalendars.isWriteTarget, true)));
  if (!target) {
    const first = remote.find((c) => c.primary && c.canWrite) ?? remote.find((c) => c.canWrite);
    if (first) await setWriteTarget(conn.userId, (await db.select().from(externalCalendars).where(and(eq(externalCalendars.connectionId, conn.id), eq(externalCalendars.externalId, first.id))))[0]!.id);
  }
}

/** Tepat satu kalender kerja per staf; booking mendatang dipindahkan ke sana. */
export async function setWriteTarget(userId: string, calendarId: string | null) {
  await db.transaction(async (tx) => {
    await tx.update(externalCalendars).set({ isWriteTarget: false }).where(and(eq(externalCalendars.userId, userId), eq(externalCalendars.isWriteTarget, true)));
    if (calendarId) await tx.update(externalCalendars).set({ isWriteTarget: true }).where(and(eq(externalCalendars.id, calendarId), eq(externalCalendars.userId, userId)));
  });
  await requeueBookings(userId);
}

export const requeueBookings = (userId: string) =>
  db.update(bookings).set({ syncPending: true }).where(and(eq(bookings.hostUserId, userId), eq(bookings.status, 'confirmed'), sql`${bookings.endsAt} > now()`));

export async function disconnect(conn: Connection) {
  const calendars = await db.select().from(externalCalendars).where(eq(externalCalendars.connectionId, conn.id));
  try {
    const provider = await providerFor(conn);
    for (const c of calendars) if (c.pushChannelId) await provider.unwatch?.(c.pushChannelId, c.pushResourceId);
  } catch (err) {
    log.warn({ err: describe(err), connection: conn.id }, 'unwatch kalender gagal');
  }
  await db.delete(calendarConnections).where(eq(calendarConnections.id, conn.id));
  await redis.del(`calsim:${conn.id}`);
  await requeueBookings(conn.userId);
}

// ── Kalender → CRM ──────────────────────────────────────────────────────────

async function applyExternalChange(link: typeof bookingExternalEvents.$inferSelect, event: ExternalEvent | null) {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, link.bookingId));
  if (!b || b.status !== 'confirmed' || b.syncPending || b.endsAt.getTime() < Date.now()) return false;
  const previous = b.pendingChange?.previousStartsAt ?? b.startsAt.toISOString();

  if (!event) {
    if (b.pendingChange?.type === 'deleted') return false;
    const [row] = await db
      .update(bookings)
      .set({ pendingChange: { type: 'deleted', previousStartsAt: previous, at: new Date().toISOString() }, updatedAt: new Date() })
      .where(eq(bookings.id, b.id))
      .returning();
    await notifyHost(row!, 'booking.confirm_change', 'Acara dihapus dari kalender: batalkan booking?', null);
    return true;
  }

  const same = (a: Date, ms: number) => Math.abs(a.getTime() - ms) < 60_000;
  if (same(link.syncedStart, event.start) && same(link.syncedEnd, event.end)) {
    if (b.pendingChange?.type === 'deleted') await db.update(bookings).set({ pendingChange: null }).where(eq(bookings.id, b.id));
    return false;
  }
  const before = b.startsAt.getTime() - b.blockStart.getTime();
  const after = b.blockEnd.getTime() - b.endsAt.getTime();
  const busy = b.hostUserId ? (await busyFor([b.hostUserId], event.start, event.end, { excludeBookingId: b.id, excludeTaskIds: b.prepTaskId ? [b.prepTaskId] : [] })).get(b.hostUserId)!.busy : [];
  const conflict = !isFree(event.start, event.end, { bufferBeforeMin: before / 60_000, bufferAfterMin: after / 60_000 }, busy);
  const backToOriginal = same(new Date(previous), event.start);
  const [row] = await db
    .update(bookings)
    .set({
      startsAt: new Date(event.start),
      endsAt: new Date(event.end),
      blockStart: new Date(event.start - before),
      blockEnd: new Date(event.end + after),
      previousStartsAt: new Date(previous),
      reminder24At: event.start - Date.now() <= DAY ? new Date() : null,
      reminder1At: event.start - Date.now() <= 3600_000 ? new Date() : null,
      pendingChange: backToOriginal ? null : { type: 'moved', startsAt: new Date(event.start).toISOString(), endsAt: new Date(event.end).toISOString(), previousStartsAt: previous, conflict, at: new Date().toISOString() },
      updatedAt: new Date(),
    })
    .where(eq(bookings.id, b.id))
    .returning();
  await db.update(bookingExternalEvents).set({ syncedStart: new Date(event.start), syncedEnd: new Date(event.end) }).where(and(eq(bookingExternalEvents.bookingId, b.id), eq(bookingExternalEvents.calendarId, link.calendarId)));
  await movePrepTask(row!);
  if (!backToOriginal) {
    await notifyHost(row!, 'booking.confirm_change', conflict ? 'Jadwal digeser dari kalender (BENTROK): beri tahu pelanggan?' : 'Jadwal digeser dari kalender: beri tahu pelanggan?', null, `${row!.title} → ${formatWhen(event.start, row!.timezone)}`);
  }
  return true;
}

async function syncCalendar(cal: ExternalCalendar, conn: Connection, provider: Provider) {
  const from = Date.now() - PAST_MS;
  const to = Date.now() + AHEAD_MS;
  const events = await provider.listEvents(cal.externalId, from, to);
  const links = await db.select().from(bookingExternalEvents).where(eq(bookingExternalEvents.calendarId, cal.id));
  // Acara yang ditulis CRM (di kalender mana pun milik staf ini) tidak dihitung ganda sebagai blok sibuk
  const own = new Set(
    (
      await db
        .select({ id: bookingExternalEvents.externalId })
        .from(bookingExternalEvents)
        .innerJoin(externalCalendars, eq(externalCalendars.id, bookingExternalEvents.calendarId))
        .where(eq(externalCalendars.userId, conn.userId))
    ).map((r) => r.id),
  );

  const blocks = cal.checkBusy ? events.filter((e) => e.status !== 'free' && !own.has(e.id) && e.end > e.start) : [];
  const keep = new Set(blocks.map((e) => e.id));
  const stored = await db.select({ id: externalBusyBlocks.id, externalId: externalBusyBlocks.externalId }).from(externalBusyBlocks).where(eq(externalBusyBlocks.calendarId, cal.id));
  const stale = stored.filter((s) => !keep.has(s.externalId)).map((s) => s.id);
  if (stale.length) await db.delete(externalBusyBlocks).where(inArray(externalBusyBlocks.id, stale));
  for (const e of blocks) {
    const values = { startsAt: new Date(e.start), endsAt: new Date(e.end), allDay: e.allDay, busyStatus: e.status, isTravel: isTravelTitle(e.title) };
    await db
      .insert(externalBusyBlocks)
      .values({ workspaceId: conn.workspaceId, userId: conn.userId, calendarId: cal.id, externalId: e.id, ...values })
      .onConflictDoUpdate({ target: [externalBusyBlocks.calendarId, externalBusyBlocks.externalId], set: values });
  }

  let changed = 0;
  for (const link of links) {
    // Tidak ada di rentang → pastikan langsung; kegagalan jaringan melempar, bukan dianggap terhapus
    const event = events.find((e) => e.id === link.externalId) ?? (await provider.getEvent(cal.externalId, link.externalId));
    if (await applyExternalChange(link, event)) changed++;
  }
  await db.update(externalCalendars).set({ lastSyncedAt: new Date() }).where(eq(externalCalendars.id, cal.id));
  return { blocks: blocks.length, changed };
}

async function ensureWatch(cal: ExternalCalendar, provider: Provider, providerName: string) {
  const base = process.env.PUBLIC_BASE_URL?.replace(/\/$/, '');
  if (!provider.watch || !base?.startsWith('https://') || (cal.pushExpiresAt && cal.pushExpiresAt.getTime() > Date.now() + DAY)) return;
  const secret = randomBytes(24).toString('base64url');
  try {
    if (cal.pushChannelId) await provider.unwatch?.(cal.pushChannelId, cal.pushResourceId);
    const w = await provider.watch(cal.externalId, { url: `${base}/api/calendar/push/${providerName}`, channelId: randomUUID(), secret });
    await db.update(externalCalendars).set({ pushChannelId: w.channelId, pushResourceId: w.resourceId, pushSecretHash: sha256(secret), pushExpiresAt: new Date(w.expiresAt) }).where(eq(externalCalendars.id, cal.id));
  } catch (err) {
    // Push hanya percepatan; polling tetap berjalan
    log.warn({ err: describe(err), calendar: cal.id }, 'daftar push kalender gagal');
  }
}

export async function syncConnection(connectionId: string) {
  const lock = `lock:calsync:${connectionId}`;
  if (!(await redis.set(lock, '1', 'EX', 120, 'NX'))) return { busy: true as const };
  try {
    const [conn] = await db.select().from(calendarConnections).where(eq(calendarConnections.id, connectionId));
    if (!conn) return { busy: false as const, blocks: 0, changed: 0 };
    const total = { busy: false as const, blocks: 0, changed: 0, error: undefined as string | undefined };
    try {
      const provider = await providerFor(conn);
      const calendars = await db.select().from(externalCalendars).where(eq(externalCalendars.connectionId, conn.id));
      for (const cal of calendars) {
        if (!cal.checkBusy && !cal.isWriteTarget) {
          await db.delete(externalBusyBlocks).where(eq(externalBusyBlocks.calendarId, cal.id));
          continue;
        }
        const r = await syncCalendar(cal, conn, provider);
        total.blocks += r.blocks;
        total.changed += r.changed;
        await ensureWatch(cal, provider, conn.provider);
      }
      await db.update(calendarConnections).set({ status: 'active', lastError: null, lastSyncedAt: new Date() }).where(eq(calendarConnections.id, conn.id));
    } catch (err) {
      total.error = describe(err);
      log.warn({ err: total.error, connection: conn.id }, 'sinkron kalender gagal');
      await db.update(calendarConnections).set({ status: 'error', lastError: total.error, lastSyncedAt: new Date() }).where(eq(calendarConnections.id, conn.id));
    }
    return total;
  } finally {
    await redis.del(lock);
  }
}

// ── CRM → kalender ──────────────────────────────────────────────────────────

async function payloadFor(b: typeof bookings.$inferSelect): Promise<EventPayload> {
  const [contact] = b.contactId ? await db.select().from(contacts).where(and(eq(contacts.id, b.contactId), isNull(contacts.anonymizedAt))) : [];
  const [type] = b.eventTypeId ? await db.select().from(eventTypes).where(eq(eventTypes.id, b.eventTypeId)) : [];
  const maps = b.kind === 'online' ? null : mapsLinks({ latitude: b.latitude, longitude: b.longitude, address: b.locationText });
  const description = [
    contact && `Pelanggan: ${contactName(contact)}`,
    b.meetingUrl && `Tautan rapat: ${b.meetingUrl}`,
    maps && `Google Maps: ${maps.google}`,
    maps && `Apple Maps: ${maps.apple}`,
    b.notes && `Kebutuhan pelanggan:\n${b.notes}`,
    `Detail di CRM: ${webBaseUrl()}/calendar?booking=${b.id}`,
  ]
    .filter(Boolean)
    .join('\n');
  return {
    // Tanpa karakter khusus agar URL berkas CalDAV sama persis saat dibaca kembali
    uid: `omni-${b.id.replace(/-/g, '')}`,
    summary: contact ? `${b.title} — ${contactName(contact)}` : b.title,
    description,
    location: b.kind === 'online' ? (b.meetingUrl ?? b.locationText) : b.locationText,
    start: b.startsAt.getTime(),
    end: b.endsAt.getTime(),
    requestMeeting: b.kind === 'online' && type?.meetingProvider === 'auto' && !b.meetingUrl,
  };
}

async function targetOf(userId: string) {
  const [row] = await db
    .select({ cal: externalCalendars, conn: calendarConnections })
    .from(externalCalendars)
    .innerJoin(calendarConnections, eq(calendarConnections.id, externalCalendars.connectionId))
    .where(and(eq(externalCalendars.userId, userId), eq(externalCalendars.isWriteTarget, true)));
  return row;
}

async function removeEvent(link: typeof bookingExternalEvents.$inferSelect) {
  const [row] = await db
    .select({ cal: externalCalendars, conn: calendarConnections })
    .from(externalCalendars)
    .innerJoin(calendarConnections, eq(calendarConnections.id, externalCalendars.connectionId))
    .where(eq(externalCalendars.id, link.calendarId));
  if (row) await (await providerFor(row.conn)).deleteEvent(row.cal.externalId, link.externalId);
  await db.delete(bookingExternalEvents).where(and(eq(bookingExternalEvents.bookingId, link.bookingId), eq(bookingExternalEvents.calendarId, link.calendarId)));
}

/** Samakan kalender kerja staf dengan keadaan booking. Aman diulang. */
export async function pushBooking(bookingId: string) {
  const lock = `lock:calpush:${bookingId}`;
  if (!(await redis.set(lock, '1', 'EX', 60, 'NX'))) return;
  try {
    const [b] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    if (!b) return;
    // Bila booking berubah selagi ditulis, tanda "perlu tulis" dibiarkan agar diulang
    const done = (error: string | null = null) =>
      db
        .update(bookings)
        .set({ syncPending: !!error, syncError: error })
        .where(and(eq(bookings.id, b.id), eq(bookings.status, b.status), eq(bookings.startsAt, b.startsAt)));
    if (b.status === 'completed' || b.status === 'no_show') return void (await done());
    try {
      const links = await db.select().from(bookingExternalEvents).where(eq(bookingExternalEvents.bookingId, b.id));
      const target = b.status === 'confirmed' && b.hostUserId ? await targetOf(b.hostUserId) : undefined;
      for (const link of links) if (link.calendarId !== target?.cal.id) await removeEvent(link);
      if (target) {
        const provider = await providerFor(target.conn);
        const payload = await payloadFor(b);
        const link = links.find((l) => l.calendarId === target.cal.id);
        const written = (link && (await provider.updateEvent(target.cal.externalId, link.externalId, payload))) || (await provider.createEvent(target.cal.externalId, payload));
        const synced = { externalId: written.id, syncedStart: b.startsAt, syncedEnd: b.endsAt };
        await db.insert(bookingExternalEvents).values({ bookingId: b.id, calendarId: target.cal.id, ...synced }).onConflictDoUpdate({ target: [bookingExternalEvents.bookingId, bookingExternalEvents.calendarId], set: synced });
        if (written.meetingUrl && !b.meetingUrl) {
          await db.update(bookings).set({ meetingUrl: written.meetingUrl }).where(eq(bookings.id, b.id));
          // Tautan baru ada setelah acara dibuat → tulis sekali lagi agar ikut di deskripsi & lokasi
          await provider.updateEvent(target.cal.externalId, written.id, await payloadFor({ ...b, meetingUrl: written.meetingUrl }));
        }
        // Bila sinkron masuk mendahului pencatatan di atas, buang bayangannya sebagai blok sibuk
        await db.delete(externalBusyBlocks).where(and(eq(externalBusyBlocks.calendarId, target.cal.id), eq(externalBusyBlocks.externalId, written.id)));
      }
      await done();
    } catch (err) {
      log.warn({ err: describe(err), booking: b.id }, 'tulis kalender gagal, akan diulang');
      await done(describe(err));
    }
  } finally {
    await redis.del(lock);
  }
}

// ── Penjadwal ───────────────────────────────────────────────────────────────
export function startCalendarSync() {
  const guard = (key: string, ttl: number, fn: () => Promise<unknown>) => async () => {
    try {
      if (!(await redis.set(`lock:cal:${key}`, '1', 'EX', ttl, 'NX'))) return;
      await fn();
    } catch (err) {
      log.error({ err, job: key }, 'pekerjaan kalender gagal');
    }
  };
  setInterval(
    guard('poll', 55, async () => {
      const due = await db
        .select({ id: calendarConnections.id })
        .from(calendarConnections)
        .innerJoin(users, and(eq(users.id, calendarConnections.userId), eq(users.active, true)))
        .where(or(isNull(calendarConnections.lastSyncedAt), lt(calendarConnections.lastSyncedAt, new Date(Date.now() - POLL_MS))))
        .limit(200);
      for (const c of due) await syncConnection(c.id);
      const pending = await db.select({ id: bookings.id }).from(bookings).where(eq(bookings.syncPending, true)).limit(100);
      for (const b of pending) await pushBooking(b.id);
    }),
    60_000,
  );
}
