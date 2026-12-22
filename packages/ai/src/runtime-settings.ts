import { createSettingsService } from '@omni/db';
import { TEMPERATURE_PRESETS } from '@omni/shared';
import { ai } from './context.ts';

let svc: ReturnType<typeof createSettingsService> | undefined;
const settings = () => (svc ??= createSettingsService(ai().db));

export interface AiRuntime {
  temperature: number;
  maxAutoReplies: number;
  replyLanguage: 'auto' | 'id' | 'en';
  sessionMemoryOnly: boolean;
  /** Serahkan ke manusia bila pertanyaan harga/stok tidak punya data pendukung (ADR-0036/0043) */
  handoverNoData: boolean;
}

/** Parameter AI dari Konfigurasi Terpusat (ADR-0036/0037) — gagal baca → bawaan. */
export async function aiRuntime(workspaceId: string): Promise<AiRuntime> {
  const s = settings();
  const [preset, maxAutoReplies, lang, mem, noData] = await Promise.all([
    s.get<string>(workspaceId, 'ai.temperaturePreset'),
    s.get(workspaceId, 'ai.maxAutoReplies'),
    s.get<string>(workspaceId, 'ai.replyLanguage'),
    s.get<boolean>(workspaceId, 'ai.memoryCurrentTopic'),
    s.get<boolean>(workspaceId, 'ai.handoverNoData'),
  ]);
  return {
    temperature: TEMPERATURE_PRESETS[preset as keyof typeof TEMPERATURE_PRESETS] ?? TEMPERATURE_PRESETS.balanced,
    maxAutoReplies: Number(maxAutoReplies),
    replyLanguage: lang as AiRuntime['replyLanguage'],
    sessionMemoryOnly: mem === true,
    handoverNoData: noData !== false,
  };
}

export const languageRule = (l: AiRuntime['replyLanguage']) =>
  l === 'id' ? 'Selalu balas dalam Bahasa Indonesia.' : l === 'en' ? 'Always reply in English.' : 'Balas dalam bahasa yang dipakai pelanggan pada pesan terakhirnya.';

/** Ingatan sesi: buang pesan sebelum jeda hening ≥ gapHours (urut lama → baru). */
export function sessionSlice<T extends { createdAt: Date }>(msgs: T[], gapHours = 6): T[] {
  for (let i = msgs.length - 1; i > 0; i--) if (msgs[i]!.createdAt.getTime() - msgs[i - 1]!.createdAt.getTime() > gapHours * 3600_000) return msgs.slice(i);
  return msgs;
}
