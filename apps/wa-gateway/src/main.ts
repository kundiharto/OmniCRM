import { Worker } from 'bullmq';
import { and, eq } from 'drizzle-orm';
import { channels, waAuthKeys } from '@omni/db';
import { QUEUES, WA_OPS, type ChannelControl, type WaOp } from '@omni/shared';
import { bullConnection, db, log } from './context.ts';
import { WaSession } from './session.ts';

/**
 * WA Gateway: proses terpisah yang memegang koneksi Baileys (stateful, long-lived).
 * Restart API tidak memutus sesi WhatsApp, dan sebaliknya.
 */
const sessions = new Map<string, WaSession>();

function session(channelId: string) {
  let s = sessions.get(channelId);
  if (!s) {
    s = new WaSession(channelId);
    sessions.set(channelId, s);
  }
  return s;
}

// Saat boot: sambungkan ulang semua nomor yang sudah pernah dipasangkan (punya creds).
const paired = await db
  .select({ id: channels.id })
  .from(channels)
  .innerJoin(waAuthKeys, and(eq(waAuthKeys.channelId, channels.id), eq(waAuthKeys.key, 'creds')))
  .where(and(eq(channels.type, 'wa_baileys'), eq(channels.active, true)));
for (const { id } of paired) {
  session(id)
    .start()
    .catch((err) => log.error({ err, ch: id }, 'gagal memulai sesi'));
}
log.info({ sessions: paired.length }, 'WA gateway siap');

const control = new Worker<ChannelControl>(
  QUEUES.waControl,
  async (job) => {
    const cmd = job.data;
    const s = session(cmd.channelId);
    switch (cmd.type) {
      case 'start':
        await s.start();
        break;
      case 'stop':
        await s.stop();
        break;
      case 'logout':
        await s.logout();
        sessions.delete(cmd.channelId);
        break;
      case 'reload':
        await s.reload();
        break;
      case 'rebuild':
        await s.rebuild('manual', true);
        break;
      case 'pair':
        await s.startPairing(cmd.phone);
        break;
      case 'read':
        await s.markRead(cmd.jid, cmd.ids);
        break;
      case 'presence':
        await s.presence(cmd.jid, cmd.state);
        break;
    }
  },
  { connection: bullConnection, concurrency: 4 },
);
/** RPC dari API: cek nomor terdaftar di WhatsApp sebelum memulai percakapan baru. */
const rpc = new Worker<{ type: 'check' | 'groups' | 'groupAction' | 'op'; channelId: string; phone?: string; action?: Parameters<WaSession['groupAction']>[0]; op?: WaOp; args?: Record<string, unknown> }>(
  QUEUES.waRpc,
  async (job) => {
    const s = sessions.get(job.data.channelId);
    if (!s) throw new Error('Sesi WhatsApp tidak aktif');
    if (job.data.type === 'groups') return s.listGroups();
    if (job.data.type === 'groupAction') return s.groupAction(job.data.action!);
    if (job.data.type === 'op') {
      if (!WA_OPS.includes(job.data.op!)) throw new Error('Operasi tidak diizinkan');
      return s.op(job.data.op!, job.data.args ?? {});
    }
    return s.checkNumber(job.data.phone!);
  },
  { connection: bullConnection, concurrency: 4 },
);
rpc.on('failed', (job, err) => log.warn({ err: err.message, data: job?.data }, 'rpc gagal'));

control.on('failed', (job, err) => log.error({ err, cmd: job?.data }, 'perintah kontrol gagal'));

async function shutdown() {
  log.info('mematikan gateway…');
  await control.close();
  await rpc.close();
  await Promise.all([...sessions.values()].map((s) => s.shutdown()));
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
