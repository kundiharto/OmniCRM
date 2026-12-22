import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { channels } from '@omni/db';
import { getAdapter } from '@omni/channels';
import { verifySignedFile } from '@omni/server';
import { db, log, storage, webhookRawQueue } from '../context.ts';
import { runtimeFor } from '../services/channel-runtime.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Webhook masuk dari provider channel.
 * API hanya memverifikasi (handshake & tanda tangan atas body mentah) lalu mengantrikan payload;
 * parsing & unduh media dilakukan apps/worker agar respons ke provider selalu cepat.
 */
export async function webhookRoutes(app: FastifyInstance) {
  // Parser body mentah hanya di dalam plugin ini (tanda tangan dihitung atas byte asli).
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 5 * 1024 * 1024 }, (_req, body, done) => done(null, body));

  async function load(type: string, id: string) {
    if (!UUID.test(id) || !getAdapter(type)) return undefined;
    const [row] = await db
      .select()
      .from(channels)
      .where(and(eq(channels.id, id), eq(channels.type, type as typeof channels.$inferSelect.type), eq(channels.active, true)));
    return row;
  }

  app.get('/webhooks/:type/:id', async (req, reply) => {
    const { type, id } = req.params as { type: string; id: string };
    const row = await load(type, id);
    if (!row) return reply.code(404).send('not found');
    const { adapter, rt } = runtimeFor(row);
    const challenge = adapter.verifyHandshake?.({ query: req.query as Record<string, string>, headers: req.headers }, rt.config);
    if (challenge == null) return reply.code(403).send('forbidden');
    return reply.type('text/plain').send(challenge);
  });

  app.post('/webhooks/:type/:id', async (req, reply) => {
    const { type, id } = req.params as { type: string; id: string };
    const row = await load(type, id);
    if (!row) return reply.code(404).send({ error: 'not found' });
    const { adapter, rt } = runtimeFor(row);
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    const webhookReq = { query: req.query as Record<string, string>, headers: req.headers, rawBody };
    if (adapter.verifySignature && !adapter.verifySignature(webhookReq, rt.config)) {
      log.warn({ channel: id, type }, 'tanda tangan webhook tidak valid');
      return reply.code(401).send({ error: 'invalid signature' });
    }
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return reply.code(400).send({ error: 'invalid json' });
    }
    await webhookRawQueue.add(type, { channelId: id, payload });
    return reply.code(200).send({ ok: true });
  });

  /** Lampiran untuk provider yang hanya menerima media via URL (bertanda tangan, berbatas waktu). */
  app.get('/public-files/:exp/:sig/*', async (req, reply) => {
    const { exp, sig } = req.params as { exp: string; sig: string };
    const key = (req.params as { '*': string })['*'];
    if (!verifySignedFile(key, Number(exp), sig)) return reply.code(403).send('forbidden');
    try {
      const file = await storage.stream(key);
      return reply
        .header('Content-Length', file.size)
        .header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(path.basename(key).replace(/^[0-9a-f-]{36}-/, ''))}`)
        .header('X-Content-Type-Options', 'nosniff')
        .send(file.stream);
    } catch {
      return reply.code(404).send('not found');
    }
  });
}
