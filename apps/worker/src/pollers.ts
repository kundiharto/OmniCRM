import { and, eq, inArray } from 'drizzle-orm';
import { channels } from '@omni/db';
import { getAdapter } from '@omni/channels';
import { channelRuntime, db, log, redis } from './context.ts';
import { emitParsed } from './inbound.ts';

/**
 * Menjalankan loop polling untuk channel yang membutuhkannya (Telegram mode polling, Email IMAP).
 * Disinkronkan berkala dengan DB: channel baru dimulai, yang dihapus/nonaktif dihentikan.
 */
export function startPollers() {
  const running = new Map<string, { abort: AbortController; configStamp: string }>();
  let stopped = false;

  async function reconcile() {
    const pollTypes = ['telegram', 'email'] as const;
    const rows = await db
      .select({ id: channels.id, type: channels.type, config: channels.configEncrypted })
      .from(channels)
      .where(and(eq(channels.active, true), inArray(channels.type, [...pollTypes])));
    const wanted = new Set<string>();
    for (const r of rows) {
      const adapter = getAdapter(r.type);
      if (!adapter?.poll || !r.config) continue;
      const ch = await channelRuntime(r.id).catch(() => undefined);
      if (!ch || !(adapter.needsPolling?.(ch.rt.config) ?? true)) continue;
      wanted.add(r.id);
      const current = running.get(r.id);
      if (current && current.configStamp === r.config) continue;
      current?.abort.abort();
      const abort = new AbortController();
      running.set(r.id, { abort, configStamp: r.config });
      void loop(r.id, abort.signal);
    }
    for (const [id, p] of running) {
      if (!wanted.has(id)) {
        p.abort.abort();
        running.delete(id);
      }
    }
  }

  async function loop(channelId: string, signal: AbortSignal) {
    let backoff = 2000;
    while (!signal.aborted && !stopped) {
      try {
        const ch = await channelRuntime(channelId);
        if (!ch?.adapter.poll) return;
        const cursorKey = `poll:cursor:${channelId}`;
        await ch.adapter.poll({
          ...ch.rt,
          signal,
          emit: (parsed) => emitParsed(ch.adapter, ch.rt, parsed),
          cursor: { get: () => redis.get(cursorKey), set: (v) => redis.set(cursorKey, v).then(() => undefined) },
        });
        backoff = 2000;
      } catch (err) {
        if (signal.aborted) return;
        log.warn({ err: (err as Error).message, channelId }, `polling gagal, ulang dalam ${backoff / 1000} dtk`);
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 60_000);
      }
    }
  }

  void reconcile();
  const timer = setInterval(() => void reconcile().catch((err) => log.error({ err }, 'reconcile pollers gagal')), 30_000);
  return () => {
    stopped = true;
    clearInterval(timer);
    for (const p of running.values()) p.abort.abort();
  };
}
