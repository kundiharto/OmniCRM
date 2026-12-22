import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, rupiah } from '../lib/api';
import { toastError, useUi } from '../lib/store';

interface Roas { days: number; rows: { platform: string; spend: number; revenue: number; orders: number; buyers: number; roas: number | null; cac: number | null }[]; campaigns: { platform: string; campaign: string; spend: number }[]; totalSpend: number; attributedRevenue: number; roas: number | null }
interface Spend { id: string; day: string; platform: string; campaign: string; amount: number }
const PLATFORM: Record<string, string> = { meta: 'Meta (FB/IG)', tiktok: 'TikTok', google: 'Google', other: 'Lainnya', lainnya: 'Tidak teratribusi' };

/** Biaya iklan (input manual / tempel CSV) + ROAS per platform (ADR-0039). */
export function RoasReports({ days }: { days: number }) {
  const qc = useQueryClient();
  const roas = useQuery({ queryKey: ['an-roas', days], queryFn: () => api<Roas>(`/analytics/roas?days=${days}`) });
  const spend = useQuery({ queryKey: ['ad-spend', days], queryFn: () => api<Spend[]>(`/ads/spend?days=${days}`) });
  const [f, setF] = useState({ day: new Date().toISOString().slice(0, 10), platform: 'meta', campaign: '', amount: '' });
  const [csv, setCsv] = useState('');
  const [open, setOpen] = useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['an-roas'] }); void qc.invalidateQueries({ queryKey: ['ad-spend'] }); };
  const add = useMutation({ mutationFn: () => api('/ads/spend', { body: { day: f.day, platform: f.platform, campaign: f.campaign, amount: Number(f.amount.replace(/\D/g, '')) } }), onSuccess: () => { setF({ ...f, amount: '' }); refresh(); }, onError: toastError });
  const imp = useMutation({ mutationFn: () => api<{ imported: number; errorCount: number; errors: { line: number; error: string }[] }>('/ads/spend/import', { body: { csv } }), onSuccess: (r) => { useUi.getState().toast(`${r.imported} baris diimpor${r.errorCount ? `, ${r.errorCount} baris salah (mis. baris ${r.errors[0]?.line}: ${r.errors[0]?.error})` : ''}`, r.errorCount ? 'error' : 'info'); if (!r.errorCount) setCsv(''); refresh(); }, onError: toastError });
  const del = useMutation({ mutationFn: (id: string) => api(`/ads/spend/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const r = roas.data;
  return (
    <div className="mb-8">
      <h3 className="font-semibold">Biaya iklan & ROAS</h3>
      <p className="mb-2 text-xs text-slate-500">Masukkan biaya iklan (manual atau tempel CSV) untuk melihat ROAS. Omzet diatribusikan dari sentuhan pertama kontak (iklan Click-to-WhatsApp, UTM). Mengirim konversi balik ke Meta/TikTok: <Link className="text-indigo-600" to="/settings/ads">Integrasi iklan</Link>.</p>
      <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="card p-3"><div className="text-xs text-slate-500">Biaya iklan</div><div className="text-xl font-semibold tabular-nums">{rupiah(r?.totalSpend ?? 0)}</div></div>
        <div className="card p-3"><div className="text-xs text-slate-500">Omzet teratribusi</div><div className="text-xl font-semibold tabular-nums">{rupiah(r?.attributedRevenue ?? 0)}</div></div>
        <div className="card p-3"><div className="text-xs text-slate-500">ROAS</div><div className="text-xl font-semibold tabular-nums">{r?.roas != null ? `${r.roas}×` : '—'}</div></div>
      </div>
      <div className="mb-3 overflow-x-auto rounded-2xl ring-1 ring-slate-200"><table className="w-full text-sm"><thead className="bg-slate-50 text-left text-xs text-slate-500"><tr><th className="px-3 py-2 font-medium">Platform</th><th className="px-3 py-2 text-right font-medium">Biaya</th><th className="px-3 py-2 text-right font-medium">Omzet</th><th className="px-3 py-2 text-right font-medium">Pembeli</th><th className="px-3 py-2 text-right font-medium">ROAS</th><th className="px-3 py-2 text-right font-medium">Biaya/pembeli</th></tr></thead>
        <tbody>{r?.rows.map((x) => <tr key={x.platform} className="border-t border-slate-100"><td className="px-3 py-2">{PLATFORM[x.platform] ?? x.platform}</td><td className="px-3 py-2 text-right tabular-nums">{rupiah(x.spend)}</td><td className="px-3 py-2 text-right tabular-nums">{rupiah(x.revenue)}</td><td className="px-3 py-2 text-right tabular-nums">{x.buyers}</td><td className="px-3 py-2 text-right tabular-nums">{x.roas != null ? `${x.roas}×` : '—'}</td><td className="px-3 py-2 text-right tabular-nums">{x.cac != null ? rupiah(x.cac) : '—'}</td></tr>)}
          {r && !r.rows.length && <tr><td colSpan={6} className="px-3 py-4 text-center text-xs text-slate-400">Belum ada biaya iklan atau penjualan pada rentang ini.</td></tr>}</tbody></table></div>
      <form className="card flex flex-wrap items-end gap-2 p-3" onSubmit={(e) => (e.preventDefault(), Number(f.amount.replace(/\D/g, '')) > 0 && add.mutate())}>
        <div><label className="label">Tanggal</label><input type="date" className="input" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} /></div>
        <div><label className="label">Platform</label><select className="input" value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}><option value="meta">Meta</option><option value="tiktok">TikTok</option><option value="google">Google</option><option value="other">Lainnya</option></select></div>
        <div className="min-w-32 flex-1"><label className="label">Kampanye (opsional)</label><input className="input" value={f.campaign} maxLength={120} onChange={(e) => setF({ ...f, campaign: e.target.value })} /></div>
        <div><label className="label">Biaya (Rp)</label><input className="input w-32" inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></div>
        <button className="btn-primary" disabled={add.isPending}>Simpan</button>
        <button type="button" className="btn-ghost text-xs" onClick={() => setOpen(!open)}>{open ? 'Tutup CSV' : 'Tempel CSV'}</button>
      </form>
      {open && <div className="card mt-2 p-3"><textarea className="input min-h-24 font-mono text-xs" placeholder={'tanggal,platform,kampanye,jumlah\n2026-12-01,meta,Promo Desember,150000'} value={csv} onChange={(e) => setCsv(e.target.value)} /><div className="mt-2 flex justify-end"><button className="btn-outline" disabled={!csv.trim() || imp.isPending} onClick={() => imp.mutate()}>Impor</button></div></div>}
      {!!spend.data?.length && <details className="mt-2 text-xs"><summary className="cursor-pointer text-slate-500">Riwayat input ({spend.data.length})</summary><div className="mt-1 divide-y divide-slate-100">{spend.data.map((s) => <div key={s.id} className="flex items-center gap-2 py-1"><span className="w-20 text-slate-400">{s.day}</span><span className="w-20">{PLATFORM[s.platform] ?? s.platform}</span><span className="min-w-0 flex-1 truncate">{s.campaign || '—'}</span><span className="tabular-nums">{rupiah(s.amount)}</span><button className="text-slate-400 hover:text-red-600" onClick={() => del.mutate(s.id)} aria-label="Hapus">×</button></div>)}</div></details>}
    </div>
  );
}
