import { useQuery } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { SOURCE_LABEL, type VisitSource } from '@omni/shared';
import { api } from '../lib/api';
import { useUi } from '../lib/store';

interface Funnel { days: number; steps: { key: string; label: string; n: number }[]; bySource: { source: VisitSource; visitors: number; chatted: number; buyers: number }[]; topPages: { path: string; views: number; visitors: number }[]; events: { event: string; n: number; visitors: number }[]; perDay: { day: string; visitors: number; events: number }[] }

/** Funnel website → chat → pembeli dari Tracker (ADR-0038). */
export function FunnelReports({ days }: { days: number }) {
  const f = useQuery({ queryKey: ['an-funnel', days], queryFn: () => api<Funnel>(`/analytics/funnel?days=${days}`) });
  const cfg = useQuery({ queryKey: ['tracker-config'], queryFn: () => api<{ snippet: string }>('/tracker/config') });
  const copy = (t: string) => void navigator.clipboard.writeText(t).then(() => useUi.getState().toast('Disalin', 'info'));
  const d = f.data;
  const top = d?.steps[0]?.n || 1;
  const maxDay = Math.max(1, ...(d?.perDay.map((x) => x.visitors) ?? [1]));
  const empty = d && d.steps[0]!.n === 0;
  return (
    <div className="mb-8">
      <h3 className="font-semibold">Funnel website & Tracker</h3>
      <p className="mb-2 text-xs text-slate-500">Satu script mencatat asal kunjungan, klik CTA, kirim form, dan event kustom; chat dari Live Chat otomatis menautkan pengunjung ke kontak.</p>
      {cfg.data && (
        <div className="card mb-3 p-3 text-sm">
          <div className="mb-1 text-xs text-slate-500">Tempel di &lt;head&gt; website Anda</div>
          <div className="flex gap-2"><code className="flex-1 truncate rounded bg-slate-100 px-2 py-1.5 text-xs">{cfg.data.snippet}</code><button className="btn-outline px-2 text-xs" onClick={() => copy(cfg.data.snippet)}><Copy size={12} /> Salin</button></div>
          <p className="mt-2 text-xs text-slate-500">Tandai tombol dengan <code>data-omni-cta="Daftar"</code>. Event kustom: <code>omni.track('order_completed', {'{'} nilai: 150000 {'}'})</code> — nama snake_case, maks. 10 properti (teks/angka/boolean).</p>
        </div>
      )}
      {empty && <div className="card p-4 text-sm text-slate-500">Belum ada data kunjungan pada rentang ini. Pasang script di atas untuk mulai mencatat.</div>}
      {d && !empty && (
        <div className="space-y-3">
          <div className="card space-y-2 p-4">
            {d.steps.map((s, i) => (
              <div key={s.key} className="flex items-center gap-3 text-sm">
                <div className="w-40 shrink-0 text-xs sm:w-56 sm:text-sm">{s.label}</div>
                <div className="h-5 flex-1 overflow-hidden rounded bg-slate-100"><div className="h-full bg-indigo-500" style={{ width: `${(s.n / top) * 100}%` }} /></div>
                <div className="w-24 shrink-0 text-right tabular-nums">{s.n} <span className="text-xs text-slate-400">{i ? `${top ? Math.round((s.n / (d.steps[i - 1]!.n || 1)) * 100) : 0}%` : ''}</span></div>
              </div>
            ))}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="card overflow-x-auto p-0"><table className="w-full text-sm"><thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="px-3 py-2 font-medium">Sumber (kunjungan pertama)</th><th className="px-3 py-2 text-right font-medium">Pengunjung</th><th className="px-3 py-2 text-right font-medium">Chat</th><th className="px-3 py-2 text-right font-medium">Beli</th></tr></thead>
              <tbody>{d.bySource.map((r) => <tr key={r.source} className="border-t border-slate-100"><td className="px-3 py-2">{SOURCE_LABEL[r.source] ?? r.source}</td><td className="px-3 py-2 text-right tabular-nums">{r.visitors}</td><td className="px-3 py-2 text-right tabular-nums">{r.chatted}</td><td className="px-3 py-2 text-right tabular-nums">{r.buyers}</td></tr>)}</tbody></table></div>
            <div className="card overflow-x-auto p-0"><table className="w-full text-sm"><thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="px-3 py-2 font-medium">Halaman teratas</th><th className="px-3 py-2 text-right font-medium">Tayangan</th><th className="px-3 py-2 text-right font-medium">Unik</th></tr></thead>
              <tbody>{d.topPages.map((r) => <tr key={r.path} className="border-t border-slate-100"><td className="max-w-48 truncate px-3 py-2">{r.path}</td><td className="px-3 py-2 text-right tabular-nums">{r.views}</td><td className="px-3 py-2 text-right tabular-nums">{r.visitors}</td></tr>)}</tbody></table></div>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="card p-3"><div className="mb-2 text-xs text-slate-500">Event</div>{d.events.map((e) => <div key={e.event} className="flex justify-between text-sm"><code className="text-xs">{e.event}</code><span className="tabular-nums">{e.n} <span className="text-xs text-slate-400">({e.visitors} unik)</span></span></div>)}</div>
            <div className="card p-3"><div className="mb-2 text-xs text-slate-500">Pengunjung per hari</div><div className="flex h-20 items-end gap-0.5">{d.perDay.map((x) => <div key={x.day} title={`${x.day}: ${x.visitors}`} className="flex-1 rounded-t bg-indigo-400" style={{ height: `${(x.visitors / maxDay) * 100}%`, minHeight: 2 }} />)}</div></div>
          </div>
        </div>
      )}
    </div>
  );
}
