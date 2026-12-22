import { loadPolicy } from '../policy.ts';

/**
 * Konfigurasi Token Efficiency & Cost-Control Engine (ADR-0035), per workspace.
 * Disimpan di `ai_policies.data.efficiency` (jsonb, parsial) — nilai kosong memakai default di bawah.
 */
export interface EfficiencyFeatures {
  /** Saran Co-Pilot muncul otomatis tiap pesan masuk. Mati (default) = hanya saat staf menekan "Minta saran AI" */
  autoSuggest: boolean;
  /** Gabungkan pesan beruntun pelanggan (debounce) sebelum memicu Co-Pilot */
  debouncer: boolean;
  /** Lewati AI untuk basa-basi/acknowledgment/stiker → balasan cepat statis */
  zeroTokenGate: boolean;
  /** Semantic cache FAQ per workspace */
  semanticCache: boolean;
  /** Maks. TOP-N potongan knowledge base + produk format ringkas */
  microRag: boolean;
  /** Ringkasan gaya (≤60 token) + TOP-2 contoh balasan, bukan riwayat panjang */
  styleCompression: boolean;
  /** 5 pesan terakhir verbatim + ringkasan bergulir */
  slidingWindow: boolean;
  /** Keluaran Co-Pilot JSON ringkas ≤30 kata per opsi + validasi + fallback */
  compactOutput: boolean;
  /** Ekstraksi pasif berjalan batch (resolved / kelipatan N pesan), bukan tiap pesan */
  batchExtraction: boolean;
  /** Tugas latar memilih sumber ber-tier "utility" lebih dulu */
  modelTiering: boolean;
  /** Tandai prefix statis untuk prompt caching penyedia (cache_control) */
  promptCaching: boolean;
}

export interface EfficiencyConfig {
  features: EfficiencyFeatures;
  /** Jendela debounce pesan masuk (ms) */
  debounceMs: number;
  /** Batas tunggu maksimum bila pelanggan terus mengirim (ms) */
  debounceMaxWaitMs: number;
  /** Ambang kemiripan semantic cache (0–1) */
  cacheSimilarity: number;
  /** Jumlah maksimum potongan KB (LIMIT) */
  kbTopK: number;
  /** Jumlah contoh balasan masa lalu staf */
  styleExamples: number;
  /** Jumlah pesan terakhir yang dikirim verbatim */
  windowMessages: number;
  /** Ringkasan gaya diperbarui tiap N pesan terkirim */
  styleSummaryEvery: number;
  /** Batas token ringkasan gaya */
  styleSummaryMaxTokens: number;
  /** Maks. kata per opsi jawaban Co-Pilot */
  maxWordsPerOption: number;
  /** Ekstraksi batch tiap kelipatan N pesan pelanggan */
  extractEveryN: number;
  /** Maks. entri semantic cache per workspace (yang lama dibuang) */
  cacheMaxEntries: number;
  /** Pertanyaan baru di-cache bila minimal sekian kata */
  cacheMinWords: number;
  /** ...dan paling panjang sekian karakter */
  cacheMaxChars: number;
  /** Basa-basi dianggap trivial bila paling banyak sekian kata */
  gateMaxWords: number;
  /** Panjang ringkasan bergulir (kata) */
  summaryMaxWords: number;
  /** Batas token keluaran Co-Pilot (mode ringkas) */
  outputMaxTokens: number;
  /** Batas karakter pesan pelanggan yang dikirim ke AI/cache */
  customerTextMaxChars: number;
}

export const DEFAULT_EFFICIENCY: EfficiencyConfig = {
  features: {
    autoSuggest: false,
    debouncer: true,
    zeroTokenGate: true,
    semanticCache: true,
    microRag: true,
    styleCompression: true,
    slidingWindow: true,
    compactOutput: true,
    batchExtraction: true,
    modelTiering: true,
    promptCaching: true,
  },
  debounceMs: 2500,
  debounceMaxWaitMs: 10_000,
  cacheSimilarity: 0.92,
  kbTopK: 3,
  styleExamples: 2,
  windowMessages: 5,
  styleSummaryEvery: 25,
  styleSummaryMaxTokens: 60,
  maxWordsPerOption: 30,
  extractEveryN: 6,
  cacheMaxEntries: 500,
  cacheMinWords: 3,
  cacheMaxChars: 300,
  gateMaxWords: 6,
  summaryMaxWords: 60,
  outputMaxTokens: 400,
  customerTextMaxChars: 600,
};

const clampNum = (v: unknown, min: number, max: number, dflt: number, int = true) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : dflt;
  const c = Math.min(max, Math.max(min, n));
  return int ? Math.round(c) : c;
};

/** Gabungkan nilai parsial dengan default & jepit ke rentang aman. Fungsi murni (diuji tanpa DB). */
export function resolveEfficiency(raw?: Record<string, unknown> | null): EfficiencyConfig {
  const r = (raw ?? {}) as Partial<Record<keyof EfficiencyConfig, unknown>>;
  const d = DEFAULT_EFFICIENCY;
  const rf = (r.features && typeof r.features === 'object' ? r.features : {}) as Record<string, unknown>;
  const features = Object.fromEntries(
    (Object.keys(d.features) as (keyof EfficiencyFeatures)[]).map((k) => [k, typeof rf[k] === 'boolean' ? rf[k] : d.features[k]]),
  ) as unknown as EfficiencyFeatures;
  return {
    features,
    debounceMs: clampNum(r.debounceMs, 0, 30_000, d.debounceMs),
    debounceMaxWaitMs: clampNum(r.debounceMaxWaitMs, 1000, 120_000, d.debounceMaxWaitMs),
    cacheSimilarity: clampNum(r.cacheSimilarity, 0.5, 1, d.cacheSimilarity, false),
    kbTopK: clampNum(r.kbTopK, 1, 10, d.kbTopK),
    styleExamples: clampNum(r.styleExamples, 0, 5, d.styleExamples),
    windowMessages: clampNum(r.windowMessages, 1, 20, d.windowMessages),
    styleSummaryEvery: clampNum(r.styleSummaryEvery, 1, 1000, d.styleSummaryEvery),
    styleSummaryMaxTokens: clampNum(r.styleSummaryMaxTokens, 20, 200, d.styleSummaryMaxTokens),
    maxWordsPerOption: clampNum(r.maxWordsPerOption, 5, 120, d.maxWordsPerOption),
    extractEveryN: clampNum(r.extractEveryN, 1, 100, d.extractEveryN),
    cacheMaxEntries: clampNum(r.cacheMaxEntries, 20, 5000, d.cacheMaxEntries),
    cacheMinWords: clampNum(r.cacheMinWords, 1, 10, d.cacheMinWords),
    cacheMaxChars: clampNum(r.cacheMaxChars, 50, 1000, d.cacheMaxChars),
    gateMaxWords: clampNum(r.gateMaxWords, 1, 12, d.gateMaxWords),
    summaryMaxWords: clampNum(r.summaryMaxWords, 20, 150, d.summaryMaxWords),
    outputMaxTokens: clampNum(r.outputMaxTokens, 100, 4096, d.outputMaxTokens),
    customerTextMaxChars: clampNum(r.customerTextMaxChars, 100, 4000, d.customerTextMaxChars),
  };
}

export async function loadEfficiency(workspaceId: string): Promise<EfficiencyConfig> {
  const policy = await loadPolicy(workspaceId);
  return resolveEfficiency(policy.efficiency);
}
