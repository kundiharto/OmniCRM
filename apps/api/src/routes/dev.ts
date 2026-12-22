import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePerm, requireUser } from '../auth.ts';
import { HttpError } from '../context.ts';
import { getChannel, ingestInbound } from '../services/ingest.ts';
import { processOutbox, runScans } from '../services/notification-sources.ts';

/**
 * Channel "Simulator": mensimulasikan pesan masuk dari pelanggan tanpa akun WA/Meta.
 * Memakai jalur ingest yang sama persis dengan channel sungguhan.
 */
export async function devRoutes(app: FastifyInstance) {
  /** Jalankan outbox & pemindai notifikasi sekarang (untuk pengujian, tanpa menunggu penjadwal). */
  app.post('/dev/notifications/tick', async (req) => {
    requirePerm(req, 'notifications.manage');
    await processOutbox();
    await runScans();
    return { ok: true };
  });
  app.post('/simulator/inbound', async (req) => {
    const me = requireUser(req);
    const body = z
      .object({
        channelId: z.string(),
        phone: z.string().regex(/^\d{6,16}$/, 'Nomor hanya angka, mis. 6281234567890'),
        name: z.string().max(80).optional(),
        text: z.string().min(1).max(4096),
      })
      .parse(req.body);
    const channel = await getChannel(body.channelId);
    if (!channel || channel.workspaceId !== me.workspaceId) throw new HttpError(404, 'Channel tidak ditemukan');
    if (channel.type !== 'simulator') throw new HttpError(400, 'Hanya untuk channel simulator');
    await ingestInbound({
      channelId: channel.id,
      externalId: `sim-in-${randomUUID()}`,
      identifier: body.phone,
      replyAddress: body.phone,
      phone: body.phone,
      displayName: body.name,
      fromMe: false,
      text: body.text,
      timestamp: Date.now(),
    });
    return { ok: true };
  });
}
