import { UnrecoverableError, Worker } from 'bullmq';
import { ChannelError } from '@omni/channels';
import { QUEUES, type OutboundJob } from '@omni/shared';
import { bullConnection, channelRuntime, emitEvent, log } from './context.ts';
import { emitParsed } from './inbound.ts';
import { startPollers } from './pollers.ts';
import { startScheduler } from './scheduler.ts';

/**
 * apps/worker — pekerjaan latar untuk channel berbasis HTTP & penjadwalan.
 * Tidak memegang state yang tidak bisa dipulihkan: semua kursor di Redis, semua data di Postgres.
 */
const webhookWorker = new Worker<{ channelId: string; payload: unknown }>(
  QUEUES.webhookRaw,
  async (job) => {
    const ch = await channelRuntime(job.data.channelId);
    if (!ch?.adapter.parseWebhook) return;
    const parsed = await ch.adapter.parseWebhook(job.data.payload, ch.rt);
    await emitParsed(ch.adapter, ch.rt, parsed);
  },
  { connection: bullConnection, concurrency: 8 },
);
webhookWorker.on('failed', (job, err) => log.error({ err: err.message, channel: job?.data.channelId }, 'proses webhook gagal'));

const outWorker = new Worker<OutboundJob>(
  QUEUES.channelOut,
  async (job) => {
    const ch = await channelRuntime(job.data.channelId);
    if (!ch) throw new ChannelError('Channel tidak ditemukan / tidak dikonfigurasi', false);
    try {
      const { externalId } = await ch.adapter.send(job.data, ch.rt);
      if (job.data.action) return;
      await emitEvent({ type: 'message.status', payload: { channelId: job.data.channelId, messageId: job.data.messageId, externalId, status: 'sent' } });
    } catch (err) {
      // Error yang tidak bisa diulang (400/401/403): langsung gagal, tidak perlu retry.
      if (err instanceof ChannelError && !err.retryable) throw new UnrecoverableError(err.message);
      throw err;
    }
  },
  { connection: bullConnection, concurrency: 8 },
);
outWorker.on('failed', (job, err) => {
  if (!job) return;
  const final = job.attemptsMade >= (job.opts.attempts ?? 1) || err instanceof UnrecoverableError;
  log.warn({ err: err.message, messageId: job.data.messageId, final }, 'kirim gagal');
  if (final && !job.data.action) {
    void emitEvent({
      type: 'message.status',
      payload: { channelId: job.data.channelId, messageId: job.data.messageId, externalId: '', status: 'failed', error: err.message.slice(0, 300) },
    });
  }
});

const stopPollers = startPollers();
const stopScheduler = startScheduler();
log.info('worker siap');

async function shutdown() {
  log.info('mematikan worker…');
  stopPollers();
  stopScheduler();
  await Promise.all([webhookWorker.close(), outWorker.close()]);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
