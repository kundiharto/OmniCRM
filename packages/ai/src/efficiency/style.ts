import type { StyleTraits } from '@omni/db';
import { clampTokens } from './text.ts';

/**
 * Ringkasan gaya bahasa staf yang ringkas (ADR-0035): deterministik dari ciri gaya — 0 token LLM —
 * dan dijepit ≤ maxTokens (default 60). Hanya ciri gaya, tidak pernah fakta/angka.
 */
export function summarizeStyle(traits: StyleTraits, manualNotes?: string | null, maxTokens = 60): string {
  const parts: string[] = [];
  if (traits.tone) parts.push(`nada ${traits.tone}`);
  if (traits.greeting) parts.push(`sapaan "${traits.greeting}"`);
  if (traits.addressTerm) parts.push(`panggil "${traits.addressTerm}"`);
  if (traits.medianLength) parts.push(`±${traits.medianLength} karakter${traits.lengthVsAiPct && traits.lengthVsAiPct < 85 ? ' (lebih ringkas dari AI)' : ''}`);
  if (traits.emojiRate != null) parts.push(traits.emojiRate >= 0.3 ? `emoji sering${traits.topEmojis?.length ? ` ${traits.topEmojis.slice(0, 2).join('')}` : ''}` : traits.emojiRate > 0.05 ? `emoji sesekali${traits.topEmojis?.length ? ` ${traits.topEmojis.slice(0, 2).join('')}` : ''}` : 'tanpa emoji');
  if (traits.particles?.length) parts.push(`partikel ${traits.particles.slice(0, 3).join('/')}`);
  if (traits.signOff) parts.push(`penutup "${traits.signOff}"`);
  if (manualNotes?.trim()) parts.push(`catatan: ${manualNotes.trim().replace(/\s+/g, ' ').slice(0, 80)}`);
  if (!parts.length) return '';
  return clampTokens(`Gaya penulisan staf: ${parts.join('; ')}.`, maxTokens);
}
