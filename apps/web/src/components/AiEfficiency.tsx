import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { toastError, useUi } from '../lib/store';

/** Token Efficiency & Cost-Control Engine (ADR-0035): penghematan terukur + pengaturan per workspace. */
interface Stats {
  days: number;
  totals: { tokensAvoided: number; costAvoidedMicroUsd: number; callsAvoided: number; copilotCalls: number };
  cache: { hits: number; misses: number; hitRate: number | null };
  gate: { skipped: number };
  debounce: { merged: number };
  batch: { extractionSkipped: number };
  format: { repaired: number; fallback: number };
  contextTrim: { count: number; tokens: number; costMicroUsd: number };
  promptCache: { inputTokens: number; cachedTokens: number; rate: number | null };
  tiers: { tier: string; requests: number; tokens: number; costMicroUsd: number }[];
  tierSavedMicroUsd: number | null;
}
interface Config {
  features: Record<string, boolean>;
  debounceMs: number;
  debounceMaxWaitMs: number;
  cacheSimilarity: number;
  kbTopK: number;
  styleExamples: number;
  windowMessages: number;
  styleSummaryEvery: number;
  styleSummaryMaxTokens: number;
  maxWordsPerOption: number;
  extractEveryN: number;
  cacheMaxEntries: number;
  cacheMinWords: number;
  cacheMaxChars: number;
  gateMaxWords: number;
  summaryMaxWords: number;
  outputMaxTokens: number;
  customerTextMaxChars: number;
}

const FEATURES: [string, string, string][] = [
  ['autoSuggest', 'Saran Co-Pilot otomatis', 'Mati (hemat): saran hanya dibuat saat staf menekan "Minta saran AI". Nyalakan untuk saran muncul tiap pesan masuk'],
  ['debouncer', 'Debouncer pesan', 'Gabungkan pesan beruntun pelanggan sebelum AI dipicu'],
  ['zeroTokenGate', 'Zero-Token Gate', 'Basa-basi, "oke", terima kasih, stiker → saran statis tanpa AI'],
  ['semanticCache', 'Semantic Cache FAQ', 'Pertanyaan berulang dijawab dari cache (per workspace)'],
  ['microRag', 'Micro-RAG', 'Maks. TOP-N potongan pengetahuan + produk format ringkas'],
  ['styleCompression', 'Gaya terkompresi', 'Ringkasan gaya ≤60 token + contoh balasan relevan'],
  ['slidingWindow', 'Sliding window', 'Pesan terakhir verbatim + ringkasan bergulir'],
  ['compactOutput', 'Keluaran ringkas', 'JSON ringkas, batas kata per opsi, validasi & fallback'],
  ['batchExtraction', 'Ekstraksi batch', 'Hanya saat resolved atau tiap kelipatan pesan'],
  ['modelTiering', 'Model bertingkat', 'Tugas latar memakai sumber ber-tier "utility"'],
  ['promptCaching', 'Prompt caching', 'Tandai prefix statis agar di-cache penyedia'],
];
const NUMS: [keyof Config, string, number, number, number][] = [
  ['debounceMs', 'Jendela debounce (ms)', 0, 30000, 100],
  ['debounceMaxWaitMs', 'Batas tunggu debounce (ms)', 1000, 120000, 500],
  ['cacheSimilarity', 'Ambang kemiripan cache', 0.5, 1, 0.01],
  ['kbTopK', 'TOP potongan pengetahuan', 1, 10, 1],
  ['styleExamples', 'Contoh balasan gaya', 0, 5, 1],
  ['windowMessages', 'Pesan verbatim', 1, 20, 1],
  ['styleSummaryEvery', 'Perbarui gaya tiap (pesan)', 1, 1000, 1],
  ['maxWordsPerOption', 'Maks. kata per opsi', 5, 120, 1],
  ['extractEveryN', 'Ekstraksi tiap kelipatan', 1, 100, 1],
  ['cacheMaxEntries', 'Maks. entri cache', 20, 5000, 10],
  ['cacheMinWords', 'Cache: min. kata pertanyaan', 1, 10, 1],
  ['cacheMaxChars', 'Cache: maks. karakter pertanyaan', 50, 1000, 10],
  ['gateMaxWords', 'Gate: maks. kata basa-basi', 1, 12, 1],
  ['summaryMaxWords', 'Panjang ringkasan bergulir (kata)', 20, 150, 5],
  ['outputMaxTokens', 'Batas token keluaran Co-Pilot', 100, 4096, 50],
  ['customerTextMaxChars', 'Batas karakter pesan pelanggan', 100, 4000, 50],
];

const usd = (micro: number) => `$${(micro / 1e6).toFixed(4)}`;
const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const num = (n: number) => n.toLocaleString('id-ID');

function Card({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <div className="text-[11px] text-slate-500">{label}</div>
      <div className="mt-0.5 text-lg font-semibold">{value}</div>
      {sub && <div className="text-[11px] text-slate-400">{sub}</div>}
    </div>
  );
}

export function AiEfficiencyPanel({ days }: { days: number }) {
  const qc = useQueryClient();
  const stats = useQuery({ queryKey: ['ai-efficiency', days], queryFn: () => api<Stats>(`/ai/efficiency/stats?days=${days}`) });
  const cfg = useQuery({ queryKey: ['ai-efficiency-config'], queryFn: () => api<{ config: Config; defaults: Config }>('/ai/efficiency/config') });
  const [draft, setDraft] = useState<Config | null>(null);
  useEffect(() => {
    if (cfg.data) setDraft(cfg.data.config);
  }, [cfg.data]);
  const save = useMutation({
    mutationFn: (body: Partial<Config>) => api<{ config: Config }>('/ai/efficiency/config', { method: 'PATCH', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['ai-efficiency-config'] });
      useUi.getState().toast('Pengaturan efisiensi disimpan', 'info');
    },
    onError: toastError,
  });
  const s = stats.data;
  const util = s?.tiers.find((t) => t.tier === 'utility');
  return (
    <section className="mb-8" aria-label="Penghematan token">
      <h3 className="mb-1 text-sm font-semibold">Penghematan token & biaya</h3>
      <p className="mb-3 text-xs text-slate-500">Estimasi dari Token Efficiency Engine (ADR-0035). Hanya angka — isi prompt tidak pernah disimpan.</p>
      {s && (
        <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-4">
          <Card label="Token dihindari" value={num(s.totals.tokensAvoided)} sub={`${num(s.totals.callsAvoided)} panggilan AI dihindari`} />
          <Card label="Biaya dihindari (estimasi)" value={usd(s.totals.costAvoidedMicroUsd)} sub={s.totals.costAvoidedMicroUsd ? undefined : 'butuh harga di price book'} />
          <Card label="Cache hit rate" value={pct(s.cache.hitRate)} sub={`${s.cache.hits} hit / ${s.cache.misses} miss`} />
          <Card label="Gate skip (basa-basi)" value={num(s.gate.skipped)} sub={`Co-Pilot ke AI: ${num(s.totals.copilotCalls)}`} />
          <Card label="Pesan digabung debouncer" value={num(s.debounce.merged)} />
          <Card label="Pemangkasan konteks" value={num(s.contextTrim.tokens)} sub={`${num(s.contextTrim.count)} request (token)`} />
          <Card label="Prompt cache penyedia" value={pct(s.promptCache.rate)} sub={`${num(s.promptCache.cachedTokens)} token dari cache`} />
          <Card label="Tier utility" value={util ? `${num(util.requests)} req` : '0 req'} sub={s.tierSavedMicroUsd != null ? `hemat ≈ ${usd(s.tierSavedMicroUsd)}` : 'model ringan untuk tugas latar'} />
          <Card label="Ekstraksi dilewati" value={num(s.batch.extractionSkipped)} sub="pemicu per pesan tidak dijalankan" />
          <Card label="Format diperbaiki / fallback" value={`${s.format.repaired} / ${s.format.fallback}`} sub="keluaran Co-Pilot" />
        </div>
      )}
      {draft && cfg.data && (
        <details className="rounded-lg border border-slate-200 bg-white p-3">
          <summary className="cursor-pointer text-sm font-medium">Pengaturan efisiensi (per workspace)</summary>
          <div className="mt-3 grid gap-2 md:grid-cols-2">
            {FEATURES.map(([k, label, hint]) => (
              <label key={k} className="flex items-start gap-2 text-xs">
                <input type="checkbox" className="mt-0.5" checked={draft.features[k] ?? true} onChange={(e) => setDraft({ ...draft, features: { ...draft.features, [k]: e.target.checked } })} />
                <span>
                  <span className="font-medium">{label}</span>
                  <br />
                  <span className="text-slate-500">{hint}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4">
            {NUMS.map(([k, label, min, max, step]) => (
              <label key={k} className="text-xs">
                <span className="label">{label}</span>
                <input type="number" className="input py-1" min={min} max={max} step={step} value={draft[k] as number} onChange={(e) => setDraft({ ...draft, [k]: Number(e.target.value) })} />
                <span className="text-[10px] text-slate-400">bawaan {String(cfg.data.defaults[k])}</span>
              </label>
            ))}
          </div>
          <div className="mt-3 flex gap-2">
            <button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate(draft)}>Simpan</button>
            <button className="btn" onClick={() => setDraft(cfg.data.defaults)}>Kembalikan bawaan</button>
          </div>
          <QuickRepliesEditor />
        </details>
      )}
    </section>
  );
}

interface QuickReply { id: string; kind: string; variant: string; text: string; active: boolean }
const KIND_LABEL: Record<string, string> = { greeting: 'Sapaan', ack: 'Acknowledgment', thanks: 'Terima kasih', sticker: 'Stiker' };

/** Balasan cepat statis untuk Zero-Token Gate — dapat diubah/dimatikan admin. Gunakan {{nama}} untuk nama kontak. */
function QuickRepliesEditor() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['ai-quick-replies'], queryFn: () => api<QuickReply[]>('/ai/quick-replies') });
  const [edits, setEdits] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: (p: { id: string; text?: string; active?: boolean }) => api<QuickReply>(`/ai/quick-replies/${p.id}`, { method: 'PATCH', body: { text: p.text, active: p.active } }),
    onSuccess: (_r, p) => {
      setEdits((e) => Object.fromEntries(Object.entries(e).filter(([k]) => k !== p.id)));
      void qc.invalidateQueries({ queryKey: ['ai-quick-replies'] });
    },
    onError: toastError,
  });
  if (!list.data) return null;
  return (
    <div className="mt-4 border-t border-slate-100 pt-3">
      <div className="text-xs font-medium">Balasan cepat tanpa AI (Zero-Token Gate)</div>
      <p className="mb-2 text-[11px] text-slate-500">Dipakai saat pelanggan hanya berbasa-basi. Tulis {'{{nama}}'} untuk menyapa dengan nama kontak.</p>
      <div className="space-y-1.5">
        {list.data.map((q) => {
          const text = edits[q.id] ?? q.text;
          return (
            <div key={q.id} className="flex items-center gap-2 text-xs">
              <span className="w-28 shrink-0 text-slate-500">{KIND_LABEL[q.kind] ?? q.kind} · {q.variant}</span>
              <input className="input flex-1 py-1" maxLength={300} value={text} onChange={(e) => setEdits({ ...edits, [q.id]: e.target.value })} />
              <label className="flex items-center gap-1 text-slate-500">
                <input type="checkbox" checked={q.active} onChange={(e) => save.mutate({ id: q.id, active: e.target.checked })} /> aktif
              </label>
              <button className="btn py-1" disabled={save.isPending || text === q.text || text.trim().length < 2} onClick={() => save.mutate({ id: q.id, text: text.trim() })}>Simpan</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
