/** Jam Kerja AI (Fase 29, ADR-0037): AI jaga di luar jam kerja tim, percakapan dikembalikan ke tim saat jam kerja mulai. */
import { eq } from 'drizzle-orm';
import { aiHoursShift, type AiHoursCfg } from '@omni/shared';
import { conversations, workspaces } from '@omni/db';
import { db, redis, settings } from '../context.ts';
import { activeHandover } from './handover.ts';

const flagKey = (convId: string) => `aihours:flag:${convId}`;
const FLAG_TTL = 7 * 86400;

export async function loadAiHours(workspaceId: string): Promise<AiHoursCfg & { tz: string }> {
  const [mode, startHour, endHour, days] = await Promise.all([
    settings.get<string>(workspaceId, 'jamai.mode'),
    settings.get(workspaceId, 'jamai.startHour'),
    settings.get(workspaceId, 'jamai.endHour'),
    settings.get<string>(workspaceId, 'jamai.days'),
  ]);
  const [w] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const tz = (w?.settings as { timezone?: string } | undefined)?.timezone ?? 'Asia/Jakarta';
  return { mode: mode as AiHoursCfg['mode'], startHour: Number(startHour), endHour: Number(endHour), days: days as AiHoursCfg['days'], tz };
}

export interface ShiftChange { aiMode: 'auto' | 'copilot'; note: string }

/**
 * Tentukan apakah mode AI percakapan harus berpindah karena jadwal. Mengembalikan perubahan (atau null).
 * Percakapan dengan aiMode 'off' (dimatikan sengaja / grup) tidak pernah diubah.
 */
export async function evaluateAiHours(conv: { id: string; workspaceId: string; aiMode: string }, now = new Date()): Promise<ShiftChange | null> {
  if (conv.aiMode === 'off') return null;
  const cfg = await loadAiHours(conv.workspaceId);
  const shift = aiHoursShift(cfg, cfg.tz, now);
  if (!shift) return null;
  if (shift === 'ai' && conv.aiMode === 'copilot') {
    // Sudah diserahkan ke manusia → AI tetap diam di luar jam kerja sampai staf menyalakannya lagi (ADR-0049)
    if (await activeHandover(conv.id)) return null;
    await redis.set(flagKey(conv.id), '1', 'EX', FLAG_TTL);
    return { aiMode: 'auto', note: '🌙 Jam Kerja AI: di luar jam kerja tim, AI mengambil alih percakapan ini.' };
  }
  if (shift === 'team' && conv.aiMode === 'auto' && (await redis.get(flagKey(conv.id)))) {
    await redis.del(flagKey(conv.id));
    return { aiMode: 'copilot', note: '☀️ Jam Kerja AI: jam kerja tim dimulai, percakapan dikembalikan ke tim.' };
  }
  return null;
}

export async function applyShiftChange(convId: string, ch: ShiftChange) {
  await db.update(conversations).set({ aiMode: ch.aiMode, handledBy: ch.aiMode === 'auto' ? 'ai' : 'human' }).where(eq(conversations.id, convId));
}
