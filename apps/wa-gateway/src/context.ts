import { Queue } from 'bullmq';
import { createDb } from '@omni/db';
import { createLocalStorage, createLogger, createRedis } from '@omni/server';
import { PUBSUB, QUEUES, type ChannelEvent } from '@omni/shared';

export const { db, client: pgClient } = createDb();
export const redis = createRedis();
export const bullConnection = createRedis({ forBullmq: true });
export const storage = createLocalStorage();
export const log = createLogger('wa-gateway');
/** Logger untuk internal Baileys (sangat cerewet) — cukup warn ke atas. */
export const baileysLogger = log.child({ mod: 'baileys' }, { level: process.env.BAILEYS_LOG_LEVEL ?? 'warn' });

const events = new Queue<ChannelEvent>(QUEUES.channelEvents, {
  connection: bullConnection,
  defaultJobOptions: { attempts: 10, backoff: { type: 'exponential', delay: 1000 }, removeOnComplete: 1000, removeOnFail: 5000 },
});

export function emitEvent(ev: ChannelEvent, delayMs = 0) {
  return events.add(ev.type, ev, delayMs ? { delay: delayMs } : undefined);
}

export function publishLive(data: { channelId: string; qr?: string | null; pairingCode?: string | null }) {
  return redis.publish(PUBSUB.waLive, JSON.stringify(data));
}
