import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Megaphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { relativeTime } from '../lib/format';
import { toastError, useUi } from '../lib/store';

interface Ads {
  meta: { configured: boolean; accessToken: string | null; datasetId: string; wabaId: string; apiVersion: string; testEventCode: string; enabled: boolean };
  tiktok: { configured: boolean; accessToken: string | null; eventSourceId: string; testEventCode: string; enabled: boolean };
}
interface Log { id: string; platform: string; eventName: string; status: string; httpStatus: number | null; error: string | null; createdAt: string }
const info = (t: string) => useUi.getState().toast(t, 'info');

/** Pengaturan → Integrasi iklan (ADR-0039). Semua opsional; kosong = tidak ada data yang dikirim ke platform iklan. */
export function AdsSettingsTab() {
  const q = useQuery({ queryKey: ['ads-conf'], queryFn: () => api<Ads>('/integrations/ads') });
  const logs = useQuery({ queryKey: ['ads-log'], queryFn: () => api<Log[]>('/ads/conversions') });
  if (!q.data) return <p className="text-sm text-slate-500">Memuat…</p>;
  return (
    <>
      <h1 className="text-xl font-semibold">Integrasi iklan</h1>
      <p className="mb-5 text-sm text-slate-500">Opsional. Kirim konversi nyata (lead dari iklan Click-to-WhatsApp dan pesanan lunas) ke Meta dan TikTok agar iklan belajar dari penjualan, bukan klik. Nomor telepon & email di-hash (SHA-256) sebelum dikirim. Mulai dengan <b>kode uji</b> dari akun iklan, lalu tekan “Kirim event uji”.</p>
      <MetaCard c={q.data.meta} />
      <TiktokCard c={q.data.tiktok} />
      <div className="card p-4">
        <h2 className="mb-2 text-sm font-semibold">Log pengiriman terakhir</h2>
        {!logs.data?.length ? <p className="text-xs text-slate-500">Belum ada pengiriman.</p> : (
          <div className="divide-y divide-slate-100 text-xs">{logs.data.map((l) => <div key={l.id} className="flex flex-wrap items-center gap-2 py-1.5"><span className="badge tone-slate">{l.platform}</span><b>{l.eventName}</b><span className={`badge ${l.status === 'sent' ? 'tone-emerald' : l.status === 'test' ? 'tone-sky' : 'tone-red'}`}>{l.status}</span>{l.httpStatus && <span className="text-slate-400">HTTP {l.httpStatus}</span>}{l.error && <span className="min-w-0 flex-1 truncate text-red-600" title={l.error}>{l.error}</span>}<span className="ml-auto text-slate-400">{relativeTime(l.createdAt)}</span></div>)}</div>
        )}
      </div>
    </>
  );
}

function useSave(path: string, platform: 'meta' | 'tiktok') {
  const qc = useQueryClient();
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['ads-conf'] }); void qc.invalidateQueries({ queryKey: ['ads-log'] }); };
  return {
    save: useMutation({ mutationFn: (b: Record<string, unknown>) => api(path, { method: 'PUT', body: b }), onSuccess: () => { info('Tersimpan'); refresh(); }, onError: toastError }),
    test: useMutation({ mutationFn: () => api<{ ok: boolean; message: string }>('/integrations/ads/test', { body: { platform } }), onSuccess: (r) => { useUi.getState().toast(r.message, r.ok ? 'info' : 'error'); refresh(); }, onError: toastError }),
    del: useMutation({ mutationFn: () => api(`/integrations/${platform === 'meta' ? 'meta-ads' : 'tiktok-ads'}`, { method: 'DELETE' }), onSuccess: () => { info('Dihapus'); refresh(); }, onError: toastError }),
  };
}

function MetaCard({ c }: { c: Ads['meta'] }) {
  const [f, setF] = useState({ token: '', datasetId: c.datasetId, wabaId: c.wabaId, testEventCode: c.testEventCode, enabled: c.enabled });
  useEffect(() => setF((p) => ({ ...p, datasetId: c.datasetId, wabaId: c.wabaId, testEventCode: c.testEventCode, enabled: c.enabled })), [c.datasetId, c.wabaId, c.testEventCode, c.enabled]);
  const { save, test, del } = useSave('/integrations/meta-ads', 'meta');
  return (
    <div className="card mb-5 p-4">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold"><Megaphone size={16} className="text-indigo-500" /> Meta (Conversions API) {c.configured && <span className={`badge ${c.enabled ? 'tone-emerald' : 'tone-slate'}`}>{c.enabled ? 'Aktif' : 'Tersimpan, nonaktif'}</span>}</h2>
      <p className="mb-3 text-xs text-slate-500">Dari Events Manager: pilih <b>Dataset/Pixel</b> → Settings → <i>Conversions API</i> → buat access token. Untuk lead Click-to-WhatsApp isi juga <b>WhatsApp Business Account ID</b>.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="label">Dataset / Pixel ID</label><input className="input font-mono" value={f.datasetId} onChange={(e) => setF({ ...f, datasetId: e.target.value.replace(/\D/g, '') })} placeholder="1234567890" /></div>
        <div><label className="label">Access token {c.accessToken && <span className="font-normal text-slate-400">(tersimpan {c.accessToken})</span>}</label><input className="input font-mono" type="password" autoComplete="off" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} placeholder={c.accessToken ? 'Kosongkan untuk mempertahankan' : 'Tempel token'} /></div>
        <div><label className="label">WhatsApp Business Account ID <span className="font-normal text-slate-400">(opsional)</span></label><input className="input font-mono" value={f.wabaId} onChange={(e) => setF({ ...f, wabaId: e.target.value.replace(/\D/g, '') })} /></div>
        <div><label className="label">Kode event uji <span className="font-normal text-slate-400">(opsional)</span></label><input className="input font-mono" value={f.testEventCode} onChange={(e) => setF({ ...f, testEventCode: e.target.value })} placeholder="TEST12345" /></div>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Kirim konversi otomatis (lead iklan & pesanan lunas)</label>
      </div>
      {f.enabled && f.testEventCode && <p className="mt-2 text-xs text-amber-600">Kode uji terisi: event masuk ke tab “Test events” dan tidak dioptimalkan. Kosongkan saat siap produksi.</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {c.configured && <button className="btn-ghost text-red-600" onClick={() => confirm('Hapus kredensial Meta?') && del.mutate()}>Hapus</button>}
        {c.configured && <button className="btn-outline" disabled={test.isPending} onClick={() => test.mutate()}>Kirim event uji</button>}
        <button className="btn-primary" disabled={save.isPending || (!c.configured && (!f.token || !f.datasetId))} onClick={() => save.mutate({ ...(f.token ? { accessToken: f.token } : {}), datasetId: f.datasetId || undefined, wabaId: f.wabaId, testEventCode: f.testEventCode, enabled: f.enabled })}>Simpan</button>
      </div>
    </div>
  );
}

function TiktokCard({ c }: { c: Ads['tiktok'] }) {
  const [f, setF] = useState({ token: '', eventSourceId: c.eventSourceId, testEventCode: c.testEventCode, enabled: c.enabled });
  useEffect(() => setF((p) => ({ ...p, eventSourceId: c.eventSourceId, testEventCode: c.testEventCode, enabled: c.enabled })), [c.eventSourceId, c.testEventCode, c.enabled]);
  const { save, test, del } = useSave('/integrations/tiktok-ads', 'tiktok');
  return (
    <div className="card mb-5 p-4">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold"><Megaphone size={16} className="text-rose-500" /> TikTok (Events API) {c.configured && <span className={`badge ${c.enabled ? 'tone-emerald' : 'tone-slate'}`}>{c.enabled ? 'Aktif' : 'Tersimpan, nonaktif'}</span>}</h2>
      <p className="mb-3 text-xs text-slate-500">Dari TikTok Ads Manager → Events → buat <b>CRM event set</b>, lalu salin ID-nya dan buat access token Events API. Format event mengikuti dokumentasi publik; verifikasi dulu dengan event uji.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="label">Event source ID (CRM)</label><input className="input font-mono" value={f.eventSourceId} onChange={(e) => setF({ ...f, eventSourceId: e.target.value })} /></div>
        <div><label className="label">Access token {c.accessToken && <span className="font-normal text-slate-400">(tersimpan {c.accessToken})</span>}</label><input className="input font-mono" type="password" autoComplete="off" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} placeholder={c.accessToken ? 'Kosongkan untuk mempertahankan' : 'Tempel token'} /></div>
        <div><label className="label">Kode event uji <span className="font-normal text-slate-400">(opsional)</span></label><input className="input font-mono" value={f.testEventCode} onChange={(e) => setF({ ...f, testEventCode: e.target.value })} /></div>
        <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Kirim konversi otomatis</label>
      </div>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {c.configured && <button className="btn-ghost text-red-600" onClick={() => confirm('Hapus kredensial TikTok?') && del.mutate()}>Hapus</button>}
        {c.configured && <button className="btn-outline" disabled={test.isPending} onClick={() => test.mutate()}>Kirim event uji</button>}
        <button className="btn-primary" disabled={save.isPending || (!c.configured && (!f.token || !f.eventSourceId))} onClick={() => save.mutate({ ...(f.token ? { accessToken: f.token } : {}), eventSourceId: f.eventSourceId || undefined, testEventCode: f.testEventCode, enabled: f.enabled })}>Simpan</button>
      </div>
    </div>
  );
}
