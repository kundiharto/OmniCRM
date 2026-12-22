import { RoasReports } from '../components/RoasReports';
import { FunnelReports } from '../components/FunnelReports';
import { GrowthReports } from '../components/GrowthReports';
import { useQuery } from '@tanstack/react-query';
import { BarChart3 } from 'lucide-react';
import { useState } from 'react';
import { ChannelBadge, PageSkeleton } from '../components/ui';
import type { ChannelType } from '@omni/shared';
import { api, rupiah } from '../lib/api';

interface Overview {
  days: number;
  kpi: { new_conversations: number; inbound: number; outbound: number; revenue: number; paid_orders: number; attributed_revenue: number; spam_blocked: number };
  campaigns: { id: string; name: string; sent: number; delivered: number; read: number; replied: number; orders: number; revenue: number; won_deals: number }[];
  lifecycle: { id: string; name: string; mode: string; sent: number; delivered: number; replied: number; orders: number; revenue: number }[];
  agents: { id: string; name: string; conversations: number; messages: number; frt_median_s: number | null; responses: number; resolution_median_s: number | null; resolved: number; won_value: number; order_value: number }[];
  channels: { id: string; name: string; type: ChannelType; new_conversations: number; inbound: number; frt_median_s: number | null; resolution_median_s: number | null; revenue: number; spam_blocked: number }[];
  trend: { day: string; inbound: number; revenue: number }[];
}

export const dur = (s: number | null | undefined) => (s == null ? '—' : s < 60 ? `${s} dtk` : s < 3600 ? `${Math.round(s / 60)} mnt` : s < 86400 ? `${(s / 3600).toFixed(1)} jam` : `${(s / 86400).toFixed(1)} hari`);
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');

/** Fase 15: atribusi omzet kampanye & performa tim/channel. */
export function AnalyticsPage() {
  const [days, setDays] = useState(30);
  const q = useQuery({ queryKey: ['analytics', days], queryFn: () => api<Overview>(`/analytics/overview?days=${days}`) });
  const d = q.data;
  const maxIn = Math.max(1, ...(d?.trend.map((t) => t.inbound) ?? [1]));
  const maxRev = Math.max(1, ...(d?.trend.map((t) => t.revenue) ?? [1]));
  return (
    <div className="scroll-thin h-full overflow-y-auto bg-slate-50">
      <div className="page mx-auto max-w-6xl">
        <div className="mb-6 flex flex-wrap items-center gap-2 md:gap-3">
          <BarChart3 className="text-indigo-500" />
          <div className="min-w-48 flex-1"><h1 className="text-xl font-semibold">Analitik</h1><p className="text-sm text-slate-500">Omzet dari kampanye & otomasi, serta kecepatan dan hasil kerja tim per channel.</p></div>
          <div className="flex gap-1 max-sm:w-full">{[7, 30, 90].map((n) => <button key={n} onClick={() => setDays(n)} className={`rounded-full px-3 py-1 text-sm max-md:min-h-10 ${days === n ? 'chip-on' : 'chip-off'}`}>{n} hari</button>)}</div>
        </div>
        {!d ? <PageSkeleton /> : (
          <>
            <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
              {[
                ['Omzet (dibayar)', rupiah(d.kpi.revenue), `${d.kpi.paid_orders} pesanan`],
                ['Omzet dari kampanye & otomasi', rupiah(d.kpi.attributed_revenue), pct(d.kpi.attributed_revenue, d.kpi.revenue) + ' dari total'],
                ['Percakapan baru', d.kpi.new_conversations.toLocaleString('id-ID'), `${d.kpi.inbound.toLocaleString('id-ID')} pesan masuk`],
                ['Spam ditahan', d.kpi.spam_blocked.toLocaleString('id-ID'), 'oleh Anti-Spam Shield'],
              ].map(([l, v, s]) => (
                <div key={l} className="rounded-2xl p-4 ring-1 ring-slate-200"><div className="text-xs text-slate-500">{l}</div><div className="text-xl font-semibold">{v}</div><div className="text-xs text-slate-400">{s}</div></div>
              ))}
            </div>

            <div className="mb-8 rounded-2xl p-4 ring-1 ring-slate-200">
              <div className="mb-2 flex items-center gap-4 text-xs text-slate-500"><span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-indigo-400" /> Pesan masuk</span><span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-emerald-500" /> Omzet</span></div>
              <div className="flex h-32 items-end gap-px">
                {d.trend.map((t) => (
                  <div key={t.day} className="flex h-full flex-1 items-end gap-px" title={`${t.day}: ${t.inbound} pesan · ${rupiah(t.revenue)}`}>
                    <div className="flex-1 rounded-t-sm bg-indigo-300" style={{ height: `${(t.inbound / maxIn) * 100}%` }} />
                    <div className="flex-1 rounded-t-sm bg-emerald-500" style={{ height: `${(t.revenue / maxRev) * 100}%` }} />
                  </div>
                ))}
              </div>
              <div className="mt-1 flex justify-between text-[10px] text-slate-400"><span>{d.trend[0]?.day}</span><span>{d.trend.at(-1)?.day}</span></div>
            </div>

            <Table
              title="Atribusi kampanye (blast)"
              note="Dibalas = pelanggan membalas ≤ 3 hari. Pesanan & deal = last-touch ≤ 14 hari setelah pesan kampanye."
              head={['Kampanye', 'Terkirim', 'Sampai', 'Dibaca', 'Dibalas', 'Pesanan', 'Deal menang', 'Omzet']}
              rows={d.campaigns.map((c) => [c.name, c.sent, pct(c.delivered, c.sent), pct(c.read, c.sent), pct(c.replied, c.sent), c.orders, c.won_deals, rupiah(c.revenue)])}
            />
            <Table
              title="Atribusi otomasi siklus hidup"
              head={['Aturan', 'Mode', 'Terkirim', 'Sampai', 'Dibalas', 'Pesanan', 'Omzet']}
              rows={d.lifecycle.map((l) => [l.name, l.mode === 'auto' ? 'Otomatis' : 'Persetujuan', l.sent, pct(l.delivered, l.sent), pct(l.replied, l.sent), l.orders, rupiah(l.revenue)])}
            />
            <Table
              title="Performa agen"
              note="FRT = median waktu sejak pelanggan mulai bicara sampai balasan staf pertama. Waktu selesai = median dari dibuka sampai diselesaikan."
              head={['Agen', 'Percakapan', 'Pesan', 'FRT', 'Selesai', 'Waktu selesai', 'Deal menang', 'Pesanan dibuat']}
              rows={d.agents.map((a) => [a.name, a.conversations, a.messages, dur(a.frt_median_s), a.resolved, dur(a.resolution_median_s), rupiah(a.won_value), rupiah(a.order_value)])}
            />
            <Table
              title="Performa channel"
              head={['Channel', 'Percakapan baru', 'Pesan masuk', 'FRT', 'Waktu selesai', 'Omzet', 'Spam ditahan']}
              rows={d.channels.map((c) => [<span key="n" className="flex items-center gap-1.5"><ChannelBadge type={c.type} /> {c.name}</span>, c.new_conversations, c.inbound, dur(c.frt_median_s), dur(c.resolution_median_s), rupiah(c.revenue), c.spam_blocked])}
            />
            <FunnelReports days={days} />
            <RoasReports days={days} />
            <GrowthReports days={days} />
          </>
        )}
      </div>
    </div>
  );
}

function Table({ title, note, head, rows }: { title: string; note?: string; head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="mb-8">
      <h3 className="font-semibold">{title}</h3>
      {note && <p className="mb-2 text-xs text-slate-500">{note}</p>}
      <div className="overflow-x-auto rounded-2xl ring-1 ring-slate-200">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr>{head.map((h, i) => <th key={h} className={`px-3 py-2 font-medium ${i ? 'text-right' : ''}`}>{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r, i) => <tr key={i} className="border-t border-slate-100">{r.map((c, j) => <td key={j} className={`px-3 py-2 ${j ? 'text-right' : ''}`}>{c}</td>)}</tr>)}
            {!rows.length && <tr><td colSpan={head.length} className="px-3 py-4 text-center text-xs text-slate-400">Belum ada data pada rentang ini.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
