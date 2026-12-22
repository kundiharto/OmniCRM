import { ai } from '../context.ts';
import { loadEfficiency } from './config.ts';
import { recordEfficiency } from './events.ts';
import { shouldRunExtractionBatch } from './text.ts';

/**
 * Pemicu ekstraksi batch (ADR-0035). `schedule` disuntik pemanggil (antrian ekstraksi milik apps/api).
 *  - batching aktif : jalan hanya tiap kelipatan N pesan pelanggan (default 6) atau saat percakapan `resolved`;
 *  - batching nonaktif: perilaku lama — dijadwalkan setelah tiap pesan.
 */
export async function onInboundMessage(workspaceId: string, conversationId: string, schedule: (conversationId: string, delayMs?: number) => Promise<unknown>) {
  const cfg = await loadEfficiency(workspaceId);
  if (!cfg.features.batchExtraction) {
    await schedule(conversationId);
    return 'legacy' as const;
  }
  const { redis } = ai();
  const key = `extract:cnt:${conversationId}`;
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, 30 * 86400);
  if (shouldRunExtractionBatch({ inboundCount: n, every: cfg.extractEveryN })) {
    await schedule(conversationId);
    return 'scheduled' as const;
  }
  await recordEfficiency({ workspaceId, kind: 'batch_skip', purpose: 'extract', conversationId, tokensAvoided: 0 });
  return 'skipped' as const;
}

/** Percakapan jadi `resolved` → satu batch segera (menembus throttle 10 menit via penanda force). */
export async function onResolved(workspaceId: string, conversationId: string, schedule: (conversationId: string, delayMs?: number) => Promise<unknown>) {
  const cfg = await loadEfficiency(workspaceId);
  if (!cfg.features.batchExtraction) return 'legacy' as const;
  await ai().redis.set(`extract:force:${conversationId}`, '1', 'EX', 300);
  await schedule(conversationId, 0);
  return 'scheduled' as const;
}
