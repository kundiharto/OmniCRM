import { ai } from '../context.ts';

/**
 * Message Debouncer (ADR-0035): pesan beruntun pelanggan digabung dalam jendela N ms sebelum AI dipicu.
 * Tiap pesan baru menggeser waktu jatuh tempo (sliding), dibatasi `maxWaitMs` sejak pesan pertama
 * agar pelanggan yang terus mengetik tidak menunda saran tanpa batas. Antrian di Redis → tahan restart & multi-instance.
 */
const NS = 'ai:debounce';

export interface ScheduleResult {
  /** true bila sudah ada pemicu tertunda untuk key ini (pesan ini digabung ke konteks yang sama) */
  merged: boolean;
  dueAt: number;
}

export async function scheduleDebounced(key: string, delayMs: number, maxWaitMs: number, now = Date.now(), ns = NS): Promise<ScheduleResult> {
  const { redis } = ai();
  const ZSET = ns;
  const FIRST = `${ns}:first`;
  const pending = await redis.zscore(ZSET, key);
  let first = Number(await redis.hget(FIRST, key));
  if (pending == null || !first) {
    first = now;
    await redis.hset(FIRST, key, String(first));
  }
  const dueAt = Math.min(now + delayMs, first + maxWaitMs);
  await redis.zadd(ZSET, dueAt, key);
  return { merged: pending != null, dueAt };
}

/** Ambil key yang jatuh tempo; ZREM atomik menjamin tiap key diproses tepat satu instance. */
export async function claimDue(now = Date.now(), limit = 20, ns = NS): Promise<string[]> {
  const { redis } = ai();
  const ZSET = ns;
  const FIRST = `${ns}:first`;
  const due = await redis.zrangebyscore(ZSET, 0, now, 'LIMIT', 0, limit);
  const claimed: string[] = [];
  for (const k of due) {
    if ((await redis.zrem(ZSET, k)) === 1) {
      await redis.hdel(FIRST, k);
      claimed.push(k);
    }
  }
  return claimed;
}

export const pendingDebounced = async (ns = NS) => ai().redis.zcard(ns);

export function startDebouncer(handler: (key: string) => Promise<void>, pollMs = 400): () => void {
  let busy = false;
  const t = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      for (const key of await claimDue()) await handler(key).catch((err) => ai().log.warn({ err: (err as Error).message, key }, 'handler debounce gagal'));
    } catch (err) {
      ai().log.error({ err }, 'debouncer gagal');
    } finally {
      busy = false;
    }
  }, pollMs);
  return () => clearInterval(t);
}
