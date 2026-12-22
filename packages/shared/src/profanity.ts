/**
 * Filter kata kasar (ADR-0042) — konstanta bersama API & web. Murni data (tanpa dependensi).
 * Mesin pencocokan ada di apps/api/src/services/profanity-engine.ts (paket `indonesian-badwords`, MIT).
 */
export const PROFANITY_LEVELS = ['ringan', 'sedang', 'berat'] as const;
export type ProfanityLevel = (typeof PROFANITY_LEVELS)[number];
export const PROFANITY_LEVEL_LABEL: Record<ProfanityLevel, string> = { ringan: 'Ringan', sedang: 'Sedang', berat: 'Berat' };
/** Tingkat keparahan pustaka (1–4) → tingkat Omni CRM. 3 (kuat) & 4 (ekstrem) digabung "berat". */
export const levelOfSeverity = (s: number): ProfanityLevel => (s >= 3 ? 'berat' : s === 2 ? 'sedang' : 'ringan');
export const levelRank = (l: ProfanityLevel) => PROFANITY_LEVELS.indexOf(l);

export const PROFANITY_SOURCES = ['inbound', 'agent', 'ai', 'system', 'group', 'campaign', 'test'] as const;
export type ProfanitySource = (typeof PROFANITY_SOURCES)[number];
export const PROFANITY_SOURCE_LABEL: Record<ProfanitySource, string> = { inbound: 'Pesan pelanggan', agent: 'Balasan agen', ai: 'Balasan AI', system: 'Pesan sistem/otomasi', group: 'Grup WhatsApp', campaign: 'Kampanye', test: 'Uji' };

export const PROFANITY_CATEGORY_LABEL: Record<string, string> = {
  insult: 'Hinaan', 'sexual-vulgarity': 'Vulgar seksual', 'excretion-vulgarity': 'Vulgar ekskresi', 'identity-slur': 'Hinaan identitas', 'coarse-exclamation': 'Seruan kasar', blasphemy: 'Penistaan',
};

export type ProfanityTermKind = 'custom' | 'allow';
export type ProfanityTermScope = 'in' | 'out' | 'both';
export const PROFANITY_SCOPE_LABEL: Record<ProfanityTermScope, string> = { in: 'Pesan masuk', out: 'Pesan keluar', both: 'Keduanya' };

/** Kode galat yang dikembalikan API saat kirim keluar ditahan dan menunggu konfirmasi agen. */
export const PROFANITY_CONFIRM_CODE = 'profanity_confirm';
export interface ProfanityConfirmInfo { code: typeof PROFANITY_CONFIRM_CODE; level: ProfanityLevel; count: number; custom: boolean }
