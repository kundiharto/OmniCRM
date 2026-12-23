import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { channelMembers, channels, messageTemplates } from '@omni/db';
import { adapterTypes, encodeConfig, getAdapter, publicConfig } from '@omni/channels';
import { CHANNEL_CAPABILITIES } from '@omni/shared';
import { visibleChannelIds, requirePerm } from '../auth.ts';
import { HttpError, db, redis, waControlQueue } from '../context.ts';
import { refreshAccess } from '../realtime.ts';
import { fillGenerated, requireAdapter, runtimeFor, webhookUrl } from '../services/channel-runtime.ts';
import { invalidateChannel } from '../services/ingest.ts';

const settingsSchema = z.object({
  autoAssign: z.boolean().optional(),
  rateLimitPerMinute: z.number().int().min(1).max(120).optional(),
  typingSimulation: z.boolean().optional(),
  sendReadReceipts: z.boolean().optional(),
  forwardTyping: z.boolean().optional(),
  includeGroups: z.boolean().optional(),
  livechat: z
    .object({ title: z.string().max(60).optional(), greeting: z.string().max(240).optional(), color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), position: z.enum(['left', 'right']).optional(), requireName: z.boolean().optional(), allowedOrigins: z.array(z.string().url().max(200)).max(20).optional() })
    .optional(),
  gatekeeper: z
    .object({
      enabled: z.boolean().optional(),
      threshold: z.number().int().min(30).max(100).optional(),
      dmAction: z.enum(['quarantine', 'quarantine_block']).optional(),
      groupProtection: z.boolean().optional(),
      groupActions: z.array(z.enum(['delete', 'warn', 'kick'])).max(3).optional(),
      warnDeleteAfterSec: z.number().int().min(0).max(3600).optional(),
      warnText: z.string().max(300).optional(),
    })
    .optional(),
});

async function loadOwnChannel(workspaceId: string, id: string) {
  const [row] = await db
    .select()
    .from(channels)
    .where(and(eq(channels.id, id), eq(channels.workspaceId, workspaceId)));
  if (!row) throw new HttpError(404, 'Channel tidak ditemukan');
  return row;
}

export async function channelRoutes(app: FastifyInstance) {
  app.get('/channels', async (req) => {
    const me = requirePerm(req, 'channels.view');
    const ids = await visibleChannelIds(me);
    if (!ids.length) return [];
    const rows = await db
      .select({
        id: channels.id,
        type: channels.type,
        name: channels.name,
        displayIdentifier: channels.displayIdentifier,
        connStatus: channels.connStatus,
        connDetail: channels.connDetail,
        settings: channels.settings,
        aiDefaultMode: channels.aiDefaultMode,
        active: channels.active,
      })
      .from(channels)
      .where(inArray(channels.id, ids))
      .orderBy(asc(channels.createdAt));
    const members = await db
      .select()
      .from(channelMembers)
      .where(inArray(channelMembers.channelId, ids));
    return rows.map((c) => ({
      ...c,
      capabilities: CHANNEL_CAPABILITIES[c.type],
      memberIds: members.filter((m) => m.channelId === c.id).map((m) => m.userId),
    }));
  });

  app.post('/channels', async (req) => {
    const me = requirePerm(req, 'channels.configure');
    const body = z
      .object({
        type: z.enum(['wa_baileys', 'simulator', 'web', 'custom', ...adapterTypes()] as [string, ...string[]]),
        name: z.string().min(1).max(60),
        settings: settingsSchema.optional(),
        memberIds: z.array(z.string()).optional(),
        config: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(req.body);
    let configEncrypted: string | null = null;
    const adapter = getAdapter(body.type);
    if (adapter) {
      const cfg = adapter.configSchema.parse(fillGenerated(adapter, { ...(body.config ?? {}) }));
      configEncrypted = encodeConfig(cfg);
    }
    const [row] = await db
      .insert(channels)
      .values({
        workspaceId: me.workspaceId,
        type: body.type as typeof channels.$inferInsert.type,
        name: body.name,
        configEncrypted,
        connStatus: body.type === 'simulator' || body.type === 'web' || body.type === 'custom' ? 'connected' : 'disconnected',
        settings: { autoAssign: true, rateLimitPerMinute: 20, typingSimulation: true, ...body.settings },
      })
      .returning();
    const memberIds = body.memberIds?.length ? body.memberIds : [me.id];
    await db.insert(channelMembers).values(memberIds.map((userId) => ({ channelId: row!.id, userId })));
    await refreshAccess(me.workspaceId);
    return row;
  });

  app.patch('/channels/:id', async (req) => {
    const me = requirePerm(req, 'channels.configure');
    const { id } = req.params as { id: string };
    const current = await loadOwnChannel(me.workspaceId, id);
    const body = z
      .object({
        name: z.string().min(1).max(60).optional(),
        settings: settingsSchema.optional(),
        aiDefaultMode: z.enum(['auto', 'copilot', 'off']).optional(),
        active: z.boolean().optional(),
        memberIds: z.array(z.string()).optional(),
      })
      .parse(req.body);
    const { memberIds, settings, ...rest } = body;
    const changes = { ...rest, ...(settings ? { settings: { ...current.settings, ...settings } } : {}) };
    const row = Object.keys(changes).length
      ? (await db.update(channels).set(changes).where(eq(channels.id, id)).returning())[0]
      : current;
    if (memberIds) {
      const before = await db.select().from(channelMembers).where(eq(channelMembers.channelId, id));
      await db.delete(channelMembers).where(eq(channelMembers.channelId, id));
      if (memberIds.length) await db.insert(channelMembers).values(memberIds.map((userId) => ({ channelId: id, userId })));
      await refreshAccess(me.workspaceId, [...new Set([...before.map((m) => m.userId), ...memberIds])]);
    }
    invalidateChannel(id);
    if (row?.type === 'wa_baileys' && settings) await waControlQueue.add('reload', { type: 'reload', channelId: id });
    return row;
  });

  app.delete('/channels/:id', async (req) => {
    const me = requirePerm(req, 'channels.configure');
    const { id } = req.params as { id: string };
    const ch = await loadOwnChannel(me.workspaceId, id);
    if (ch.type === 'wa_baileys') await waControlQueue.add('logout', { type: 'logout', channelId: id });
    await db.delete(channels).where(eq(channels.id, id));
    invalidateChannel(id);
    return { ok: true };
  });

  // ── Konfigurasi channel berbasis adapter (Cloud API, Telegram, Meta, Email) ──
  /** Info penyiapan: konfigurasi (rahasia tersamar), URL webhook, verify token. */
  app.get('/channels/:id/setup', async (req) => {
    const me = requirePerm(req, 'channels.configure');
    const { id } = req.params as { id: string };
    const row = await loadOwnChannel(me.workspaceId, id);
    const { adapter, rt } = runtimeFor(row);
    const cfg = rt.config as Record<string, unknown>;
    return {
      config: publicConfig(adapter, cfg),
      secretFields: adapter.secretFields,
      usesWebhook: adapter.usesWebhook(cfg),
      webhookUrl: webhookUrl(row) ?? null,
      verifyToken: (cfg.verifyToken as string | undefined) ?? null,
      publicBaseUrlMissing: !process.env.PUBLIC_BASE_URL,
    };
  });

  /** Ubah konfigurasi; field rahasia yang dikosongkan / tersamar dianggap tidak diubah. */
  app.patch('/channels/:id/config', async (req) => {
    const me = requirePerm(req, 'channels.configure');
    const { id } = req.params as { id: string };
    const row = await loadOwnChannel(me.workspaceId, id);
    const adapter = requireAdapter(row.type);
    const input = z.record(z.string(), z.unknown()).parse(req.body);
    const current = runtimeFor(row).rt.config as Record<string, unknown>;
    const merged: Record<string, unknown> = { ...current };
    for (const [k, v] of Object.entries(input)) {
      if (adapter.secretFields.includes(k) && (v === '' || (typeof v === 'string' && v.startsWith('••••')))) continue;
      merged[k] = v;
    }
    const cfg = adapter.configSchema.parse(fillGenerated(adapter, merged));
    await db.update(channels).set({ configEncrypted: encodeConfig(cfg), connStatus: 'disconnected' }).where(eq(channels.id, id));
    invalidateChannel(id);
    return { ok: true };
  });

  /** Uji koneksi ke provider + siapkan sisi provider (mis. webhook Telegram). */
  app.post('/channels/:id/test', async (req) => {
    const me = requirePerm(req, 'channels.operate');
    const { id } = req.params as { id: string };
    const row = await loadOwnChannel(me.workspaceId, id);
    const { adapter, rt } = runtimeFor(row);
    try {
      const result = await adapter.testConnection(rt);
      if (adapter.setup) await adapter.setup(rt, { webhookUrl: webhookUrl(row) });
      await db
        .update(channels)
        .set({ connStatus: 'connected', connDetail: result.detail ?? null, displayIdentifier: result.identity ?? row.displayIdentifier })
        .where(eq(channels.id, id));
      invalidateChannel(id);
      return result;
    } catch (err) {
      const message = (err as Error).message.slice(0, 300);
      await db.update(channels).set({ connStatus: 'disconnected', connDetail: message }).where(eq(channels.id, id));
      invalidateChannel(id);
      return { ok: false, detail: message };
    }
  });

  // ── Template pesan (WhatsApp Cloud API) ────────────────────────────────────
  app.get('/channels/:id/templates', async (req) => {
    const me = requirePerm(req, 'channels.view');
    const { id } = req.params as { id: string };
    if (!(await visibleChannelIds(me)).includes(id)) throw new HttpError(403, 'Akses ditolak');
    return db
      .select()
      .from(messageTemplates)
      .where(eq(messageTemplates.channelId, id))
      .orderBy(asc(messageTemplates.name));
  });

  app.post('/channels/:id/templates/sync', async (req) => {
    const me = requirePerm(req, 'channels.operate');
    const { id } = req.params as { id: string };
    const row = await loadOwnChannel(me.workspaceId, id);
    const { adapter, rt } = runtimeFor(row);
    if (!adapter.listTemplates) throw new HttpError(400, 'Channel ini tidak memakai template');
    const list = await adapter.listTemplates(rt);
    await db.transaction(async (tx) => {
      await tx.delete(messageTemplates).where(eq(messageTemplates.channelId, id));
      if (list.length) {
        await tx.insert(messageTemplates).values(
          list.map((t) => ({ workspaceId: row.workspaceId, channelId: id, ...t, category: t.category ?? null, externalId: t.externalId ?? null })),
        );
      }
    });
    return { count: list.length };
  });

  // ── Kontrol sesi WhatsApp (Baileys) ───────────────────────────────────────
  app.post('/channels/:id/connect', async (req) => {
    const me = requirePerm(req, 'channels.operate');
    const { id } = req.params as { id: string };
    const ch = await loadOwnChannel(me.workspaceId, id);
    if (ch.type !== 'wa_baileys') throw new HttpError(400, 'Hanya untuk channel WhatsApp');
    await waControlQueue.add('start', { type: 'start', channelId: id });
    return { ok: true };
  });

  app.post('/channels/:id/logout', async (req) => {
    const me = requirePerm(req, 'channels.configure');
    const { id } = req.params as { id: string };
    const ch = await loadOwnChannel(me.workspaceId, id);
    if (ch.type !== 'wa_baileys') throw new HttpError(400, 'Hanya untuk channel WhatsApp');
    await waControlQueue.add('logout', { type: 'logout', channelId: id });
    return { ok: true };
  });

  /** QR terbaru (gateway menyimpannya ~60 detik) — dipakai saat halaman baru dibuka. */
  app.get('/channels/:id/qr', async (req) => {
    const me = requirePerm(req, 'channels.operate');
    const { id } = req.params as { id: string };
    await loadOwnChannel(me.workspaceId, id);
    return { qr: await redis.get(`wa:qr:${id}`) };
  });
}
