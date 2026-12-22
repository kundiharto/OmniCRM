/** Koneksi kalender per staf, OAuth, push dari penyedia, dan ICS feed privat (ADR-0032). */
import { and, eq, gt, inArray, isNotNull, lt } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { bookings, calendarConnections, calendarFeeds, contacts, externalCalendars, tasks, users } from '@omni/db';
import { buildIcs, mapsLinks, salutationOf, type IcsEvent } from '@omni/shared';
import { encrypt, newToken, sha256 } from '@omni/server';
import { loadUserAccess, requirePerm } from '../auth.ts';
import { HttpError, db, log, redis } from '../context.ts';
import { audit } from '../services/audit.ts';
import { webBaseUrl } from '../services/booking-token.ts';
import { ICLOUD_CALDAV, caldavProvider } from '../services/calendar-providers/caldav.ts';
import { CalendarAuthError, CalendarError } from '../services/calendar-providers/types.ts';
import {
  authorizeUrl,
  disconnect,
  exchangeCode,
  http,
  oauthClient,
  redirectUri,
  refreshCalendars,
  requeueBookings,
  setWriteTarget,
  simulatorAllowed,
  syncConnection,
  type OauthProvider,
  type ProviderName,
} from '../services/calendar-sync.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOf = (req: FastifyRequest) => {
  const id = (req.params as { id: string }).id;
  if (!UUID.test(id)) throw new HttpError(404, 'Data tidak ditemukan');
  return id;
};
const oauthParam = (req: FastifyRequest) => z.enum(['google', 'microsoft']).parse((req.params as { provider: string }).provider) as OauthProvider;

async function ownConnection(userId: string, id: string) {
  const [c] = await db.select().from(calendarConnections).where(and(eq(calendarConnections.id, id), eq(calendarConnections.userId, userId)));
  if (!c) throw new HttpError(404, 'Koneksi kalender tidak ditemukan');
  return c;
}

/** Simpan koneksi, baca daftar kalender, lalu sinkron pertama. */
async function connect(me: { id: string; workspaceId: string; name: string; roleName: string }, provider: ProviderName, label: string, accountEmail: string | null, credentials: unknown, ip: string) {
  const [same] = accountEmail ? await db.select().from(calendarConnections).where(and(eq(calendarConnections.userId, me.id), eq(calendarConnections.provider, provider), eq(calendarConnections.accountEmail, accountEmail))) : [];
  const values = { label: label.slice(0, 100), accountEmail, credentialsEnc: encrypt(JSON.stringify(credentials)), status: 'active', lastError: null };
  const [conn] = same
    ? await db.update(calendarConnections).set(values).where(eq(calendarConnections.id, same.id)).returning()
    : await db.insert(calendarConnections).values({ ...values, workspaceId: me.workspaceId, userId: me.id, provider }).returning();
  await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'calendar.connect', 'calendar_connection', conn!.id, null, { provider }, ip);
  try {
    await refreshCalendars(conn!);
    await syncConnection(conn!.id);
  } catch (err) {
    log.warn({ connection: conn!.id }, 'sinkron awal kalender gagal');
    await db.update(calendarConnections).set({ status: 'error', lastError: err instanceof CalendarAuthError || err instanceof CalendarError ? err.message : 'Gagal membaca daftar kalender' }).where(eq(calendarConnections.id, conn!.id));
  }
  return conn!.id;
}

async function connectionsOf(userId: string) {
  const conns = await db.select().from(calendarConnections).where(eq(calendarConnections.userId, userId)).orderBy(calendarConnections.createdAt);
  const cals = await db.select().from(externalCalendars).where(eq(externalCalendars.userId, userId)).orderBy(externalCalendars.name);
  return conns.map(({ credentialsEnc: _c, workspaceId: _w, userId: _u, ...c }) => ({
    ...c,
    calendars: cals.filter((x) => x.connectionId === c.id).map((x) => ({ id: x.id, name: x.name, canWrite: x.canWrite, checkBusy: x.checkBusy, isWriteTarget: x.isWriteTarget, push: !!x.pushExpiresAt && x.pushExpiresAt.getTime() > Date.now() })),
  }));
}

export async function calendarSyncRoutes(app: FastifyInstance) {
  app.get('/calendar/connections', async (req) => {
    const me = requirePerm(req, 'calendar.sync');
    return {
      providers: { google: !!oauthClient('google'), microsoft: !!oauthClient('microsoft'), caldav: true, simulator: simulatorAllowed() },
      redirectUris: { google: redirectUri('google'), microsoft: redirectUri('microsoft') },
      connections: await connectionsOf(me.id),
    };
  });

  app.post('/calendar/connections/caldav', async (req) => {
    const me = requirePerm(req, 'calendar.sync');
    const b = z.object({ username: z.string().trim().min(3).max(200), password: z.string().min(4).max(200), serverUrl: z.url({ protocol: /^https$/ }).max(500).optional(), label: z.string().max(100).optional() }).parse(req.body);
    const creds = { serverUrl: b.serverUrl ?? ICLOUD_CALDAV, username: b.username, password: b.password };
    try {
      // Dicoba dulu: kredensial salah tidak disimpan
      await caldavProvider(creds, http, 'Asia/Jakarta').listCalendars();
    } catch (err) {
      throw new HttpError(400, err instanceof CalendarAuthError ? 'Apple/CalDAV menolak. Pakai app-specific password, bukan password Apple ID.' : err instanceof CalendarError ? err.message : 'Server CalDAV tidak dapat dihubungi');
    }
    await connect(me, 'caldav', b.label || (b.serverUrl ? 'CalDAV' : 'Apple iCloud'), b.username, creds, req.ip);
    return { connections: await connectionsOf(me.id) };
  });

  app.post('/calendar/connections/simulator', async (req) => {
    const me = requirePerm(req, 'calendar.sync');
    if (!simulatorAllowed()) throw new HttpError(404, 'Simulator tidak tersedia');
    const b = z.object({ label: z.string().max(100).default('Kalender Simulator') }).parse(req.body ?? {});
    await connect(me, 'simulator', b.label, null, { calendars: [{ id: 'kerja', name: 'Kerja', canWrite: true, primary: true }, { id: 'pribadi', name: 'Pribadi', canWrite: true, primary: false }] }, req.ip);
    return { connections: await connectionsOf(me.id) };
  });

  app.get('/calendar/oauth/:provider/start', async (req) => {
    const me = requirePerm(req, 'calendar.sync');
    const provider = oauthParam(req);
    const state = newToken(24);
    const url = authorizeUrl(provider, state);
    await redis.set(`cal:oauth:${sha256(state)}`, `${provider}:${me.id}`, 'EX', 600);
    return { url };
  });

  app.get('/calendar/oauth/:provider/callback', { logLevel: 'warn' }, async (req, reply) => {
    const me = requirePerm(req, 'calendar.sync');
    const provider = oauthParam(req);
    const q = z.object({ code: z.string().max(4000).optional(), state: z.string().max(200).default('') }).parse(req.query);
    const key = `cal:oauth:${sha256(q.state)}`;
    const expected = await redis.get(key);
    await redis.del(key);
    const back = (params: string) => reply.redirect(`${webBaseUrl()}/calendar/sync?${params}`);
    if (expected !== `${provider}:${me.id}` || !q.code) return back('error=1');
    try {
      const { credentials, email } = await exchangeCode(provider, q.code);
      await connect(me, provider, `${provider === 'google' ? 'Google' : 'Outlook'}${email ? ` · ${email}` : ''}`, email, credentials, req.ip);
    } catch {
      return back('error=1');
    }
    return back('connected=1');
  });

  app.post('/calendar/connections/:id/sync', async (req) => {
    const me = requirePerm(req, 'calendar.sync');
    const conn = await ownConnection(me.id, idOf(req));
    await refreshCalendars(conn).catch(() => {});
    const result = await syncConnection(conn.id);
    return { result, connections: await connectionsOf(me.id) };
  });

  app.delete('/calendar/connections/:id', async (req) => {
    const me = requirePerm(req, 'calendar.sync');
    const conn = await ownConnection(me.id, idOf(req));
    await disconnect(conn);
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'calendar.disconnect', 'calendar_connection', conn.id, null, { provider: conn.provider }, req.ip);
    return { connections: await connectionsOf(me.id) };
  });

  app.patch('/calendar/external/:id', async (req) => {
    const me = requirePerm(req, 'calendar.sync');
    const [cal] = await db.select().from(externalCalendars).where(and(eq(externalCalendars.id, idOf(req)), eq(externalCalendars.userId, me.id)));
    if (!cal) throw new HttpError(404, 'Kalender tidak ditemukan');
    const b = z.object({ checkBusy: z.boolean().optional(), isWriteTarget: z.boolean().optional() }).parse(req.body);
    if (b.isWriteTarget && !cal.canWrite) throw new HttpError(400, 'Kalender ini hanya bisa dibaca');
    if (b.checkBusy !== undefined) await db.update(externalCalendars).set({ checkBusy: b.checkBusy }).where(eq(externalCalendars.id, cal.id));
    if (b.isWriteTarget !== undefined && (b.isWriteTarget || cal.isWriteTarget)) await setWriteTarget(me.id, b.isWriteTarget ? cal.id : null);
    else if (b.checkBusy !== undefined) await requeueBookings(me.id);
    await syncConnection(cal.connectionId);
    return { connections: await connectionsOf(me.id) };
  });

  // ── Push dari penyedia: hanya memicu sinkron; isi notifikasi tidak dipercaya ──
  const trigger = async (channelId: string, secret: string) => {
    const [cal] = await db.select().from(externalCalendars).where(eq(externalCalendars.pushChannelId, channelId));
    if (!cal || cal.pushSecretHash !== sha256(secret)) return;
    if (await redis.set(`cal:push:${cal.connectionId}`, '1', 'EX', 5, 'NX')) void syncConnection(cal.connectionId).catch((err) => log.warn({ err }, 'sinkron dari push gagal'));
  };

  app.post('/calendar/push/google', async (req) => {
    await trigger(String(req.headers['x-goog-channel-id'] ?? ''), String(req.headers['x-goog-channel-token'] ?? ''));
    return { ok: true };
  });

  app.post('/calendar/push/microsoft', { logLevel: 'warn' }, async (req, reply) => {
    const validation = (req.query as { validationToken?: string }).validationToken;
    if (validation) return reply.header('content-type', 'text/plain; charset=utf-8').send(String(validation).slice(0, 2000));
    const items = (req.body as { value?: { subscriptionId?: string; clientState?: string }[] } | undefined)?.value;
    for (const n of Array.isArray(items) ? items.slice(0, 100) : []) await trigger(String(n.subscriptionId ?? ''), String(n.clientState ?? ''));
    return reply.code(202).send({ ok: true });
  });

  // ── ICS feed privat (langganan satu arah untuk iPhone/Mac) ────────────────
  app.get('/calendar/feed', async (req) => {
    const me = requirePerm(req, 'calendar.sync');
    const [f] = await db.select({ createdAt: calendarFeeds.createdAt, lastAccessAt: calendarFeeds.lastAccessAt }).from(calendarFeeds).where(eq(calendarFeeds.userId, me.id));
    return { enabled: !!f, ...f };
  });
  /** Tautan hanya ditampilkan sekali; membuat ulang membatalkan yang lama. */
  app.post('/calendar/feed', async (req) => {
    const me = requirePerm(req, 'calendar.sync');
    const token = newToken(24);
    const values = { workspaceId: me.workspaceId, tokenHash: sha256(token), createdAt: new Date(), lastAccessAt: null };
    await db.insert(calendarFeeds).values({ userId: me.id, ...values }).onConflictDoUpdate({ target: calendarFeeds.userId, set: values });
    const url = `${webBaseUrl()}/api/calendar/feed/${token}.ics`;
    return { url, webcal: url.replace(/^https?:/, 'webcal:') };
  });
  app.delete('/calendar/feed', async (req) => {
    const me = requirePerm(req, 'calendar.sync');
    await db.delete(calendarFeeds).where(eq(calendarFeeds.userId, me.id));
    return { ok: true };
  });

  app.get('/calendar/feed/:file', { logLevel: 'warn' }, async (req, reply) => {
    const token = (req.params as { file: string }).file.replace(/\.ics$/, '');
    const [feed] = await db
      .select({ userId: calendarFeeds.userId, workspaceId: calendarFeeds.workspaceId })
      .from(calendarFeeds)
      .innerJoin(users, and(eq(users.id, calendarFeeds.userId), eq(users.active, true)))
      .where(eq(calendarFeeds.tokenHash, sha256(token)));
    const user = feed && (await loadUserAccess(feed.userId, feed.workspaceId));
    if (!feed || !user?.permissions.has('calendar.sync')) throw new HttpError(404, 'Feed tidak ditemukan');
    await db.update(calendarFeeds).set({ lastAccessAt: new Date() }).where(eq(calendarFeeds.userId, feed.userId));
    const from = new Date(Date.now() - 30 * 86400_000);
    const to = new Date(Date.now() + 180 * 86400_000);
    const rows = await db.select().from(bookings).where(and(eq(bookings.hostUserId, feed.userId), gt(bookings.startsAt, from), lt(bookings.startsAt, to), inArray(bookings.status, ['confirmed', 'completed', 'no_show'])));
    const cIds = rows.map((r) => r.contactId).filter((x): x is string => !!x);
    const names = cIds.length ? await db.select({ id: contacts.id, name: contacts.name, salutation: contacts.salutation, customAttrs: contacts.customAttrs }).from(contacts).where(inArray(contacts.id, cIds)) : [];
    const scheduled = await db.select().from(tasks).where(and(eq(tasks.assigneeId, feed.userId), eq(tasks.status, 'open'), isNotNull(tasks.scheduledStart), gt(tasks.scheduledStart, from), lt(tasks.scheduledStart, to)));
    const events: IcsEvent[] = [
      ...rows.map((b) => {
        const c = names.find((n) => n.id === b.contactId);
        const maps = b.kind === 'online' ? null : mapsLinks({ latitude: b.latitude, longitude: b.longitude, address: b.locationText });
        return {
          uid: `${b.id}@omni-crm`,
          start: b.startsAt.getTime(),
          end: b.endsAt.getTime(),
          summary: c ? `${b.title} — ${salutationOf(c)} ${c.name ?? ''}`.trim() : b.title,
          description: [b.meetingUrl && `Tautan rapat: ${b.meetingUrl}`, maps && `Google Maps: ${maps.google}`, maps && `Apple Maps: ${maps.apple}`, b.notes && `Kebutuhan pelanggan:\n${b.notes}`, `${webBaseUrl()}/calendar?booking=${b.id}`].filter(Boolean).join('\n'),
          location: b.kind === 'online' ? b.meetingUrl : b.locationText,
          updatedAt: b.updatedAt.getTime(),
        };
      }),
      ...scheduled.map((t) => ({ uid: `task-${t.id}@omni-crm`, start: t.scheduledStart!.getTime(), end: t.scheduledEnd!.getTime(), summary: `Tugas: ${t.title}` })),
    ];
    return reply.header('content-type', 'text/calendar; charset=utf-8').header('cache-control', 'private, max-age=300').send(buildIcs(events, { name: 'Omni CRM', method: 'PUBLISH' }));
  });
}
