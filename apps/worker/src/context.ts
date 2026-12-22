import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { channels, createDb, createSettingsService } from '@omni/db';
import { decodeConfig, getAdapter, type ChannelRuntime, type HttpChannelAdapter } from '@omni/channels';
import { createLocalStorage, createLogger, createRedis, signedFileUrl } from '@omni/server';
import { QUEUES, type ChannelEvent } from '@omni/shared';

export const { db } = createDb();
/** Konfigurasi terpusat per workspace (ADR-0036) */
export const settings = createSettingsService(db);
export const redis = createRedis();
export const bullConnection = createRedis({ forBullmq: true });
export const storage = createLocalStorage();
export const log = createLogger('worker');

const events = new Queue<ChannelEvent>(QUEUES.channelEvents, {
  connection: bullConnection,
  defaultJobOptions: { attempts: 10, backoff: { type: 'exponential', delay: 1000 }, removeOnComplete: 1000, removeOnFail: 5000 },
});
export const emitEvent = (ev: ChannelEvent) => events.add(ev.type, ev);

type ChannelRow = typeof channels.$inferSelect;
const cache = new Map<string, { at: number; row: ChannelRow; adapter: HttpChannelAdapter; rt: ChannelRuntime }>();

/** Muat channel + adapter + konfigurasi terdekripsi (cache 30 dtk). */
export async function channelRuntime(channelId: string) {
  const hit = cache.get(channelId);
  if (hit && Date.now() - hit.at < 30_000) return hit;
  const [row] = await db.select().from(channels).where(eq(channels.id, channelId));
  if (!row) return undefined;
  const adapter = getAdapter(row.type);
  if (!adapter) return undefined;
  const rt: ChannelRuntime = {
    channelId: row.id,
    workspaceId: row.workspaceId,
    config: decodeConfig(adapter, row.configEncrypted),
    storage,
    log: log.child({ channel: row.id }),
    publicFileUrl: (key) => signedFileUrl(key),
  };
  const entry = { at: Date.now(), row, adapter, rt };
  cache.set(channelId, entry);
  return entry;
}
