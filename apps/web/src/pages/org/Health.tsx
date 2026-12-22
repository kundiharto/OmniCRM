import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Info, RefreshCw, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { toastError, useUi } from '../../lib/store';

type CapState = { s: 'yes' | 'na' | 'gap'; note: string };
interface Finding { id: string; level: 'error' | 'warn' | 'info'; area: string; title: string; detail: string; fix?: { id: string; label: string }; to?: string; risk?: 'low' | 'medium' | 'high' | null; actionable?: boolean }
interface DevRequest { id: string; key: string; title: string; text: string; createdAt: string; done: boolean }
export interface HealthReport {
  generatedAt: string;
  status: 'ok' | 'warn' | 'error';
  totals: { features: number; permissions: number; tables: number; routesSeen: number; publicDeclared: number; sessionDeclared: number };
  findings: Finding[];
  capabilities: { key: string; label: string; adr: string; hint: string; guide: { meaning: string; to: string; toLabel: string } }[];
  matrix: { id: string; label: string; kind: string; to: string | null; caps: Record<string, CapState> }[];
  gaps: { feature: string; featureLabel: string; cap: string; note: string }[];
  dismissed: { id: string; title: string; by: string; at: string; note: string }[];
  requests: DevRequest[];
  autoFixed: { id: string; at: string; changed: number }[];
  lastRun: string | null;
}
const RISK = { low: ['Rendah · otomatis', 'bg-emerald-100 text-emerald-700'], medium: ['Sedang · perlu persetujuan admin', 'bg-amber-100 text-amber-700'], high: ['Tinggi · butuh pengembang', 'bg-red-100 text-red-700'] } as const;

const LEVEL = {
  error: { icon: XCircle, cls: 'text-red-600', label: 'Perlu diperbaiki' },
  warn: { icon: AlertTriangle, cls: 'text-amber-600', label: 'Perlu ditinjau' },
  info: { icon: Info, cls: 'text-slate-500', label: 'Informasi' },
} as const;
const CELL = { yes: 'bg-emerald-50 text-emerald-700', na: 'bg-slate-50 text-slate-400', gap: 'bg-amber-50 text-amber-700' } as const;
const CELL_TEXT = { yes: 'Ya', na: '—', gap: 'Celah' } as const;

/** Pengaturan → Kesehatan izin & integrasi (ADR-0041): drift antara registry fitur, izin, rute, data, dan integrasi — live. */
export function HealthTab() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['system-health'], queryFn: () => api<HealthReport>('/system/health'), refetchInterval: 60_000 });
  const refresh = async () => { await qc.invalidateQueries({ queryKey: ['system-health'] }); await qc.invalidateQueries({ queryKey: ['perm-review'] }); await qc.invalidateQueries({ queryKey: ['org-roles'] }); };
  const fix = useMutation({
    mutationFn: (id: string) => api<{ changed: number }>('/system/health/fix', { body: { id } }),
    onSuccess: async (r) => (useUi.getState().toast(r.changed ? `Selesai: ${r.changed} perubahan diterapkan (tercatat di audit log)` : 'Tidak ada yang perlu diubah', 'info'), await refresh()),
    onError: toastError,
  });
  const dismiss = useMutation({ mutationFn: (b: { id: string; note: string }) => api('/system/health/dismiss', { body: b }), onSuccess: refresh, onError: toastError });
  const restore = useMutation({ mutationFn: (id: string) => api('/system/health/restore', { body: { id } }), onSuccess: refresh, onError: toastError });
  const request = useMutation({ mutationFn: (b: { key: string; title: string; text: string }) => api('/system/health/requests', { body: b }), onSuccess: async () => (useUi.getState().toast('Permintaan dibuat', 'info'), await refresh()), onError: toastError });
  const reqDone = useMutation({ mutationFn: (b: { id: string; done: boolean }) => api(`/system/health/requests/${b.id}`, { method: 'PATCH', body: { done: b.done } }), onSuccess: refresh, onError: toastError });
  const runNow = useMutation({ mutationFn: () => api('/system/health/run', { body: {} }), onSuccess: refresh, onError: toastError });
  const copyText = (t: string) => void navigator.clipboard.writeText(t).then(() => useUi.getState().toast('Disalin', 'info'));
  const devText = (f: Finding) => `Mohon perbaiki temuan Kesehatan izin & integrasi di Omni CRM.\nTemuan: ${f.title}\nDetail: ${f.detail}\nIkuti docs/feature-checklist.md; daftarkan/perbaiki di packages/shared/src/features.ts, jalankan apps/api/test/features-unit.test.ts, dan jangan melonggarkan keamanan.`;
  const [sel, setSel] = useState<{ f: string; c: string } | null>(null);
  const h = q.data;
  if (q.isLoading) return <p className="text-sm text-slate-500">Memeriksa…</p>;
  if (!h) return null;
  const headline = h.status === 'ok' ? 'Semua fitur terdaftar dan dijaga izin.' : h.status === 'warn' ? 'Ada yang perlu ditinjau.' : 'Ada drift yang perlu segera diperbaiki.';
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">Kesehatan izin & integrasi</h1>
          <p className="text-sm text-slate-500">Membandingkan registry fitur dengan izin, rute, tabel, dan integrasi yang benar-benar berjalan. Tes otomatis di CI memeriksa hal yang sama sebelum rilis.</p>
        </div>
        <button className="btn-outline" onClick={() => runNow.mutate()} disabled={runNow.isPending || q.isFetching}><RefreshCw size={14} /> Periksa sekarang</button>
      </div>

      <section className={`flex items-center gap-3 rounded-2xl p-4 ring-1 ${h.status === 'ok' ? 'bg-emerald-50 ring-emerald-200' : h.status === 'warn' ? 'bg-amber-50 ring-amber-200' : 'bg-red-50 ring-red-200'}`}>
        {h.status === 'ok' ? <CheckCircle2 className="text-emerald-600" /> : h.status === 'warn' ? <AlertTriangle className="text-amber-600" /> : <XCircle className="text-red-600" />}
        <div>
          <div className="font-medium">{headline}</div>
          <div className="text-xs text-slate-600">Pemeriksaan otomatis tiap hari{h.lastRun ? ` (terakhir ${new Date(h.lastRun).toLocaleString('id-ID')})` : ''}; perbaikan berisiko rendah dilakukan sendiri, sisanya menunggu persetujuan. <Link to="/settings/config" className="underline">Atur</Link></div>
          <div className="text-xs text-slate-600">{h.totals.features} fitur · {h.totals.permissions} izin · {h.totals.tables} tabel · {h.totals.routesSeen} rute terpantau · {h.totals.publicDeclared} rute publik & {h.totals.sessionDeclared} rute cukup-login dideklarasikan</div>
        </div>
      </section>

      <section className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {h.findings.length === 0 && <p className="p-4 text-sm text-slate-500">Tidak ada temuan.</p>}
        {h.findings.map((f) => {
          const L = LEVEL[f.level];
          return (
            <div key={f.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-start">
              <L.icon size={18} className={`mt-0.5 shrink-0 ${L.cls}`} aria-label={L.label} />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{f.title} {f.risk && <span className={`mr-1 rounded px-1.5 py-0.5 text-[10px] font-normal ${RISK[f.risk][1]}`}>{RISK[f.risk][0]}</span>}<span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-normal uppercase text-slate-500">{f.area}</span></div>
                <p className="mt-0.5 break-words text-xs text-slate-600">{f.detail}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                {f.to && <Link to={f.to} className="btn-outline text-xs">Buka</Link>}
                {f.fix && <button className="btn-primary text-xs" disabled={fix.isPending} onClick={() => (f.risk !== 'medium' || confirm(`${f.fix!.label}\n\nIni mengubah pengaturan dan tercatat di audit log. Lanjutkan?`)) && fix.mutate(f.fix!.id)}>{f.fix.label}</button>}
                {f.risk === 'high' && <button className="btn-outline text-xs" disabled={request.isPending} onClick={() => request.mutate({ key: f.id, title: f.title, text: devText(f) })}>Buat permintaan perbaikan</button>}
                {f.actionable && <button className="btn-ghost text-xs" onClick={() => { const note = prompt('Kenapa ini disengaja? (tercatat; temuan disembunyikan)'); if (note && note.trim().length >= 3) dismiss.mutate({ id: f.id, note }); }}>Sengaja, abaikan</button>}
              </div>
            </div>
          );
        })}
      </section>

      <section className="rounded-2xl ring-1 ring-slate-200">
        <div className="border-b border-slate-100 px-4 py-3">
          <h2 className="font-semibold">Keterkaitan fitur ↔ integrasi</h2>
          <p className="text-xs text-slate-500"><b>Ya</b> = sudah terhubung · <b>—</b> = memang tidak relevan · <b>Celah</b> = belum terhubung (perlu pengembangan). <b>Klik sel</b> untuk melihat artinya, melihat kondisinya di menu terkait, dan menyalin permintaan perbaikan untuk tim pengembang.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-xs">
            <thead>
              <tr className="text-left text-slate-500">
                <th className="sticky left-0 bg-white px-3 py-2 font-medium">Fitur</th>
                {h.capabilities.map((c) => <th key={c.key} title={`${c.hint} (ADR-${c.adr})`} className="px-2 py-2 font-medium">{c.label}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {h.matrix.map((m) => (
                <tr key={m.id}>
                  <td className="sticky left-0 bg-white px-3 py-1.5 font-medium">{m.label}</td>
                  {h.capabilities.map((c) => {
                    const st = m.caps[c.key];
                    const on = sel?.f === m.id && sel.c === c.key;
                    return <td key={c.key} className="px-1 py-1">{st ? <button type="button" title={st.note} onClick={() => setSel(on ? null : { f: m.id, c: c.key })} className={`w-full rounded px-2 py-1 text-center ${CELL[st.s]} ${on ? 'ring-2 ring-indigo-400' : 'hover:ring-1 hover:ring-slate-300'}`}>{CELL_TEXT[st.s]}</button> : <div className="text-center text-slate-200">·</div>}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {sel && (() => {
        const f = h.matrix.find((x) => x.id === sel.f);
        const c = h.capabilities.find((x) => x.key === sel.c);
        const st = f?.caps[sel.c];
        if (!f || !c || !st) return null;
        const ask = `Mohon hubungkan fitur "${f.label}" dengan "${c.label}" (ADR-${c.adr}). Kondisi sekarang: ${st.note}. Ikuti docs/feature-checklist.md lalu ubah status di packages/shared/src/features.ts.`;
        return (
          <section className="rounded-2xl bg-indigo-50 p-4 ring-1 ring-indigo-200">
            <div className="flex items-start justify-between gap-2">
              <h2 className="font-semibold">{f.label} · {c.label} <span className={`ml-1 rounded px-1.5 py-0.5 text-xs font-normal ${CELL[st.s]}`}>{st.s === 'yes' ? 'Sudah terhubung' : st.s === 'na' ? 'Tidak relevan' : 'Belum terhubung'}</span></h2>
              <button className="btn-ghost text-xs" onClick={() => setSel(null)}>Tutup</button>
            </div>
            <dl className="mt-2 space-y-1.5 text-sm">
              <div><dt className="inline font-medium">Artinya: </dt><dd className="inline text-slate-700">{c.guide.meaning}</dd></div>
              <div><dt className="inline font-medium">Kondisi: </dt><dd className="inline text-slate-700">{st.note}</dd></div>
              <div><dt className="inline font-medium">Yang bisa dilakukan: </dt><dd className="inline text-slate-700">{st.s === 'gap' ? 'Ini butuh pengembangan (bukan pengaturan). Lihat kondisi saat ini lewat tombol di bawah, lalu salin permintaan untuk tim pengembang.' : st.s === 'yes' ? 'Tidak perlu tindakan. Gunakan menu di bawah untuk mengaturnya.' : 'Tidak perlu tindakan.'}</dd></div>
            </dl>
            <div className="mt-3 flex flex-wrap gap-2">
              {f.to && <Link to={f.to} className="btn-outline text-xs">Buka menu {f.label.split(/[,&(]/)[0]!.trim()}</Link>}
              <Link to={c.guide.to} className="btn-outline text-xs">{c.guide.toLabel}</Link>
              {st.s === 'gap' && <button className="btn-primary text-xs" disabled={request.isPending} onClick={() => request.mutate({ key: `gap:${f.id}.${c.key}`, title: `${f.label} · ${c.label}`, text: ask })}>Buat permintaan perbaikan</button>}
              {st.s === 'gap' && <button className="btn-outline text-xs" onClick={() => copyText(ask)}>Salin teks</button>}
            </div>
          </section>
        );
      })()}

      {h.gaps.length > 0 && (
        <section className="rounded-2xl p-4 ring-1 ring-slate-200">
          <h2 className="mb-2 font-semibold">Daftar celah yang diketahui ({h.gaps.length})</h2>
          <ul className="space-y-1 text-xs text-slate-600">
            {h.gaps.map((g) => <li key={`${g.feature}.${g.cap}`}><button type="button" className="mr-1 text-indigo-600 underline" onClick={() => setSel({ f: g.feature, c: g.cap })}>lihat</button><span className="font-medium text-slate-800">{g.featureLabel}</span> · {h.capabilities.find((c) => c.key === g.cap)?.label}: {g.note}</li>)}
          </ul>
        </section>
      )}
      {h.requests.length > 0 && (
        <section className="rounded-2xl p-4 ring-1 ring-slate-200">
          <h2 className="mb-1 font-semibold">Permintaan perbaikan untuk pengembang ({h.requests.filter((r) => !r.done).length} terbuka)</h2>
          <p className="mb-2 text-xs text-slate-500">Teks siap tempel (mis. ke sesi Claude Code). Aplikasi tidak mengubah kodenya sendiri; setelah diperbaiki, tandai selesai.</p>
          <ul className="space-y-2">
            {h.requests.map((r) => (
              <li key={r.id} className={`rounded-xl p-3 text-xs ring-1 ring-slate-200 ${r.done ? 'opacity-50' : ''}`}>
                <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{r.title}</span>
                  <span className="flex gap-2"><button className="btn-outline text-xs" onClick={() => copyText(r.text)}>Salin</button><button className="btn-ghost text-xs" onClick={() => reqDone.mutate({ id: r.id, done: !r.done })}>{r.done ? 'Buka lagi' : 'Tandai selesai'}</button></span></div>
                <p className="mt-1 whitespace-pre-wrap text-slate-600">{r.text}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {(h.dismissed.length > 0 || h.autoFixed.length > 0) && (
        <section className="rounded-2xl p-4 text-xs text-slate-600 ring-1 ring-slate-200">
          {h.autoFixed.length > 0 && <p className="mb-2"><b>Diperbaiki otomatis:</b> {h.autoFixed.map((a) => `${a.id} (${a.changed}) ${new Date(a.at).toLocaleDateString('id-ID')}`).join(' · ')}</p>}
          {h.dismissed.length > 0 && (
            <div><b>Dikecualikan (disengaja):</b>
              <ul className="mt-1 space-y-1">{h.dismissed.map((d) => <li key={d.id}>{d.title} — "{d.note}" oleh {d.by} <button className="ml-1 text-indigo-600 underline" onClick={() => restore.mutate(d.id)}>Tampilkan lagi</button></li>)}</ul>
            </div>
          )}
        </section>
      )}
      <p className="text-xs text-slate-400">Diperbarui {new Date(h.generatedAt).toLocaleTimeString('id-ID')}. Menambah fitur baru: ikuti docs/feature-checklist.md.</p>
    </div>
  );
}
