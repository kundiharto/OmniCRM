import { useQuery } from '@tanstack/react-query';
import { STAGE_HINT, STAGE_LABEL, type CustomerStage } from '@omni/shared';
import { api, rupiah } from '../lib/api';

interface Stages { visitor: { count: number; dormant: number }; lead: { count: number; dormant: number }; buyer: { count: number; dormant: number } }
interface Csat { days: number; sent: number; answered: number; avg: number | null; responseRate: number | null; distribution: { score: number; count: number }[]; byAgent: { id: string | null; name: string | null; answered: number; avg: number }[]; byHandler: { handled_by: string | null; answered: number; avg: number }[]; recent: { score: number; comment: string; at: string }[] }
interface Sources { rows: { type: string; label: string; leads: number; buyers: number; revenue: number }[] }
const TYPE_LABEL: Record<string, string> = { ctwa: 'Iklan Click-to-WhatsApp', link: 'Tautan bersumber', organic: 'Organik / langsung' };

/** Laporan pertumbuhan (ADR-0037): corong tahapan customer, CSAT, dan sumber kontak. */
export function GrowthReports({ days }: { days: number }) {
  const st = useQuery({ queryKey: ['an-stages'], queryFn: () => api<Stages>('/analytics/stages') });
  const cs = useQuery({ queryKey: ['an-csat', days], queryFn: () => api<Csat>(`/analytics/csat?days=${days}`) });
  const src = useQuery({ queryKey: ['an-sources', days], queryFn: () => api<Sources>(`/analytics/sources?days=${days}`) });
  const max = Math.max(1, ...(st.data ? [st.data.visitor.count, st.data.lead.count, st.data.buyer.count] : [1]));
  const maxDist = Math.max(1, ...(cs.data?.distribution.map((d) => d.count) ?? [1]));
  return (
    <>
      <div className="mb-8">
        <h3 className="font-semibold">Corong tahapan customer</h3>
        <p className="mb-2 text-xs text-slate-500">Visitor → Lead → Buyer diturunkan otomatis dari perilaku nyata (balasan masuk dan pesanan dibayar). “Perlu disapa” = diam melewati batas tahapnya.</p>
        <div className="card space-y-2 p-4">
          {(['visitor', 'lead', 'buyer'] as CustomerStage[]).map((k) => (
            <div key={k} className="flex items-center gap-3 text-sm">
              <div className="w-20 shrink-0"><div className="font-medium">{STAGE_LABEL[k]}</div><div className="hidden text-[10px] text-slate-400 sm:block">{STAGE_HINT[k]}</div></div>
              <div className="h-5 flex-1 overflow-hidden rounded bg-slate-100"><div className="h-full bg-indigo-500" style={{ width: `${((st.data?.[k].count ?? 0) / max) * 100}%` }} /></div>
              <div className="w-28 shrink-0 text-right tabular-nums">{st.data?.[k].count ?? '…'} <span className="text-xs text-amber-600">({st.data?.[k].dormant ?? 0} perlu disapa)</span></div>
            </div>
          ))}
        </div>
      </div>

      <div className="mb-8">
        <h3 className="font-semibold">Kepuasan pelanggan (CSAT)</h3>
        <p className="mb-2 text-xs text-slate-500">Survei skor 1–5 setelah percakapan selesai. Aktifkan di Pengaturan → Konfigurasi → Survei kepuasan.</p>
        {cs.data && cs.data.sent === 0 ? <div className="card p-4 text-sm text-slate-500">Belum ada survei terkirim pada rentang ini.</div> : cs.data && (
          <div className="grid gap-3 md:grid-cols-3">
            <div className="card p-4"><div className="text-xs text-slate-500">Rata-rata skor</div><div className="text-2xl font-semibold tabular-nums">{cs.data.avg ?? '—'}<span className="text-sm text-slate-400"> / 5</span></div><div className="text-xs text-slate-500">{cs.data.answered} jawaban dari {cs.data.sent} survei{cs.data.responseRate != null ? ` (${cs.data.responseRate}%)` : ''}</div>
              {cs.data.byHandler.map((h) => <div key={h.handled_by ?? 'x'} className="mt-1 text-xs text-slate-500">{h.handled_by === 'ai' ? 'Dilayani AI' : 'Dilayani staf'}: <b>{h.avg}</b> ({h.answered})</div>)}</div>
            <div className="card p-4"><div className="mb-1 text-xs text-slate-500">Sebaran skor</div>{[5, 4, 3, 2, 1].map((s) => { const c = cs.data!.distribution.find((d) => d.score === s)?.count ?? 0; return <div key={s} className="flex items-center gap-2 text-xs"><span className="w-3">{s}</span><div className="h-3 flex-1 overflow-hidden rounded bg-slate-100"><div className="h-full bg-emerald-500" style={{ width: `${(c / maxDist) * 100}%` }} /></div><span className="w-6 text-right tabular-nums">{c}</span></div>; })}</div>
            <div className="card p-4"><div className="mb-1 text-xs text-slate-500">Per agen</div>{cs.data.byAgent.length ? cs.data.byAgent.map((a) => <div key={a.id ?? 'ai'} className="flex justify-between text-sm"><span>{a.name ?? 'Tanpa agen / AI'}</span><span className="tabular-nums">{a.avg} <span className="text-xs text-slate-400">({a.answered})</span></span></div>) : <div className="text-xs text-slate-400">Belum ada.</div>}</div>
          </div>
        )}
        {cs.data && cs.data.recent.length > 0 && <div className="card mt-3 divide-y divide-slate-100 text-sm">{cs.data.recent.map((r, i) => <div key={i} className="px-4 py-2"><b className="tabular-nums">{r.score}/5</b> <span className="text-slate-600">{r.comment}</span></div>)}</div>}
      </div>

      <div className="mb-8">
        <h3 className="font-semibold">Sumber kontak baru</h3>
        <p className="mb-2 text-xs text-slate-500">Dari iklan Click-to-WhatsApp, tautan bersumber (Integrasi → Link & Widget), atau organik. Omzet = pesanan dibayar dari kontak tersebut.</p>
        <div className="overflow-x-auto rounded-2xl ring-1 ring-slate-200"><table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="px-3 py-2 font-medium">Sumber</th><th className="px-3 py-2 text-right font-medium">Kontak</th><th className="px-3 py-2 text-right font-medium">Pembeli</th><th className="px-3 py-2 text-right font-medium">Omzet</th></tr></thead>
          <tbody>
            {src.data?.rows.map((r, i) => <tr key={i} className="border-t border-slate-100"><td className="px-3 py-2"><div>{TYPE_LABEL[r.type] ?? r.type}</div><div className="text-xs text-slate-400">{r.label}</div></td><td className="px-3 py-2 text-right tabular-nums">{r.leads}</td><td className="px-3 py-2 text-right tabular-nums">{r.buyers}</td><td className="px-3 py-2 text-right tabular-nums">{rupiah(r.revenue)}</td></tr>)}
            {src.data && !src.data.rows.length && <tr><td colSpan={4} className="px-3 py-4 text-center text-xs text-slate-400">Belum ada data pada rentang ini.</td></tr>}
          </tbody></table></div>
      </div>
    </>
  );
}
