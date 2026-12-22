import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Loader2, RefreshCw, Smartphone, Upload } from 'lucide-react';
import { useState } from 'react';
import { api, type Channel } from '../lib/api';
import { waLimitLevel, waLimitText, type WaLimits } from '@omni/shared';
import { toastError, useUi } from '../lib/store';
import { Modal } from './ui';

const info = (t: string) => useUi.getState().toast(t, 'info');

interface Health {
  live: { status: string; openedAt: number | null; lastRecvAt: number; lastSendOkAt: number | null; consecutiveStalls: number; retry: number; updatedAt: number } | null;
  history: { at: number; kind: string; reason?: string; detail?: string; throttled?: boolean }[];
  totals: { rebuilds: number; stalls: number };
  owner: string | null;
  limits: WaLimits | null;
}
const KIND: Record<string, string> = { open: '🟢 Terhubung', close: '🔴 Terputus', stall: '⚠️ Kirim macet', rebuild: '🔧 Dirakit ulang', manual: '🔧 Rakit ulang manual', replaced: '↔️ Sesi diambil proses lain', unstable: '🚧 Tidak stabil (jeda)' };
const REASON: Record<string, string> = { send_stall: 'pengiriman macet', no_traffic: 'tidak ada data masuk', stuck_connecting: 'macet saat menyambung', manual: 'manual', lock_lost: 'kunci sesi hilang', '408': 'timeout', '428': 'koneksi ditutup', '440': 'sesi digantikan', '500': 'kesalahan server', '503': 'layanan tidak tersedia', '515': 'restart diminta', '401': 'logout' };
const ago = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s} dtk lalu` : s < 3600 ? `${Math.round(s / 60)} mnt lalu` : s < 86400 ? `${(s / 3600).toFixed(1)} jam lalu` : `${Math.round(s / 86400)} hari lalu`;
};

/** Ringkasan kesehatan di kartu channel (diperbarui tiap 15 dtk). */
export function WaHealthLine({ channel }: { channel: Channel }) {
  const q = useQuery({ queryKey: ['wa-health', channel.id], queryFn: () => api<Health>(`/channels/${channel.id}/health`), refetchInterval: 15_000, enabled: channel.connStatus !== 'logged_out' });
  const h = q.data;
  if (!h) return null;
  const limit = waLimitText(h.limits);
  const silent = h.live ? (Date.now() - h.live.lastRecvAt) / 1000 : null;
  return (
    <>
    {limit && <div className={`mt-2 rounded-lg px-3 py-2 text-xs ${waLimitLevel(h.limits) === 'warning' ? 'bg-amber-50 text-amber-900' : 'bg-red-50 text-red-800'}`} role="status"><b>{limit.title}.</b> {limit.body}</div>}
    <p className="mt-1 text-[11px] text-slate-500">
      {h.live ? (
        <>
          <span className={silent! > 75 ? 'text-amber-600' : 'text-emerald-600'}>●</span> data terakhir {Math.round(silent!)} dtk lalu
          {h.live.openedAt ? ` · tersambung ${ago(h.live.openedAt).replace(' lalu', '')}` : ''}
        </>
      ) : (
        <span className="text-amber-600">● gateway tidak melapor</span>
      )}
      {h.totals.rebuilds > 0 && ` · ${h.totals.rebuilds}× dirakit ulang`}
      {h.totals.stalls > 0 && ` · ${h.totals.stalls}× kirim macet`}
    </p>
    </>
  );
}

export function WaHealthModal({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['wa-health', channel.id], queryFn: () => api<Health>(`/channels/${channel.id}/health`), refetchInterval: 5000 });
  const rebuild = useMutation({ mutationFn: () => api(`/channels/${channel.id}/rebuild`, { method: 'POST' }), onSuccess: () => (info('Merakit ulang koneksi — sesi & pesan antrean tetap aman'), void qc.invalidateQueries({ queryKey: ['wa-health'] })), onError: toastError });
  const h = q.data;
  return (
    <Modal title={`Kesehatan koneksi — ${channel.name}`} onClose={onClose} width="max-w-xl">
      <div className="space-y-4 text-sm">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl bg-slate-50 p-2"><div className="font-semibold">{h?.live ? `${Math.round((Date.now() - h.live.lastRecvAt) / 1000)} dtk` : '—'}</div><div className="text-[11px] text-slate-500">data terakhir</div></div>
          <div className="rounded-xl bg-slate-50 p-2"><div className="font-semibold">{h?.totals.rebuilds ?? 0}</div><div className="text-[11px] text-slate-500">rakit ulang</div></div>
          <div className="rounded-xl bg-slate-50 p-2"><div className="font-semibold">{h?.totals.stalls ?? 0}</div><div className="text-[11px] text-slate-500">kirim macet</div></div>
        </div>
        {h?.limits?.cap && h.limits.cap.used != null && !!h.limits.cap.total && (
          <p className="text-xs text-slate-500">Kuota chat baru dari WhatsApp: {h.limits.cap.used} dari {h.limits.cap.total} terpakai.</p>
        )}
        <p className="rounded-lg bg-sky-50 p-3 text-xs text-sky-900">
          Sistem memantau otomatis: bila pengiriman macet &gt; 30 dtk, tidak ada data masuk &gt; 75 dtk (dan ping gagal), atau macet saat menyambung &gt; 90 dtk, socket dirakit ulang dari sesi tersimpan — <b>tanpa logout dan tanpa scan ulang</b>. Pesan yang gagal diulang otomatis tanpa terkirim ganda.
        </p>
        {channel.connStatus !== 'logged_out' && (
          <button className="btn-outline w-full" disabled={rebuild.isPending} onClick={() => rebuild.mutate()}>
            {rebuild.isPending ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Rakit ulang koneksi sekarang
          </button>
        )}
        <div>
          <div className="label">Riwayat (30 terakhir)</div>
          <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-xl ring-1 ring-slate-200">
            {!h?.history.length && <p className="p-3 text-xs text-slate-400">Belum ada kejadian.</p>}
            {h?.history.map((e, i) => (
              <div key={i} className="flex items-start gap-2 px-3 py-1.5 text-xs">
                <span className="w-44 shrink-0">{KIND[e.kind] ?? e.kind}</span>
                <span className="flex-1 text-slate-500">{[e.reason && (REASON[e.reason] ?? e.reason), e.detail].filter(Boolean).join(' — ')}{e.throttled ? ' (ditahan 60 dtk)' : ''}</span>
                <span className="shrink-0 text-slate-400">{ago(e.at)}</span>
              </div>
            ))}
          </div>
        </div>
        {h && h.owner && <p className="text-[11px] text-slate-400">Dipegang proses gateway: {h.owner}</p>}
      </div>
    </Modal>
  );
}

/** Menautkan tanpa QR: kode tautan, atau impor sesi dari server/laptop lain. */
export function WaLinkModal({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const [tab, setTab] = useState<'code' | 'import'>('code');
  const [phone, setPhone] = useState(channel.displayIdentifier?.replace(/\D/g, '') ?? '');
  const [requested, setRequested] = useState(false);
  const code = useQuery({ queryKey: ['wa-pair', channel.id], queryFn: () => api<{ code: string | null }>(`/channels/${channel.id}/pair`), refetchInterval: requested ? 1500 : false, enabled: requested });
  const start = useMutation({ mutationFn: () => api(`/channels/${channel.id}/pair`, { body: { phone } }), onSuccess: () => setRequested(true), onError: toastError });
  const [file, setFile] = useState<File | null>(null);
  const [pass, setPass] = useState('');
  const [pw, setPw] = useState('');
  const imp = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      fd.append('password', pw);
      fd.append('passphrase', pass);
      fd.append('file', file!);
      const r = await fetch(`/api/channels/${channel.id}/session/import`, { method: 'POST', body: fd, credentials: 'include' });
      const j = (await r.json()) as { error?: string; number?: string };
      if (!r.ok) throw new Error(j.error ?? 'Impor gagal');
      return j;
    },
    onSuccess: (r) => (info(`Sesi ${r.number ?? ''} diimpor — menyambung…`), onClose()),
    onError: toastError,
  });
  const tabBtn = (k: typeof tab, l: string, icon: React.ReactNode) => <button onClick={() => setTab(k)} className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-sm ${tab === k ? 'chip-on' : 'chip-off'}`}>{icon} {l}</button>;
  return (
    <Modal title={`Tautkan tanpa QR — ${channel.name}`} onClose={onClose} width="max-w-lg">
      <div className="mb-3 flex gap-2">{tabBtn('code', 'Kode tautan', <Smartphone size={14} />)}{tabBtn('import', 'Impor sesi', <Upload size={14} />)}</div>
      {tab === 'code' ? (
        <div className="space-y-3 text-sm">
          <p className="text-slate-600">Cocok untuk server/VPS yang tidak bisa menautkan lewat QR. Anda mengetik kode 8 karakter di HP — tidak perlu kamera.</p>
          <label className="block text-xs">Nomor WhatsApp yang ditautkan<input className="input mt-1" placeholder="0812xxxxxxx" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
          <button className="btn-primary w-full" disabled={phone.replace(/\D/g, '').length < 8 || start.isPending} onClick={() => start.mutate()}>{start.isPending ? 'Meminta kode…' : requested ? 'Minta kode baru' : 'Minta kode tautan'}</button>
          {requested && (
            <div className="rounded-xl bg-slate-50 p-4 text-center">
              {code.data?.code ? <div className="font-mono text-3xl font-bold tracking-widest">{code.data.code}</div> : <Loader2 className="mx-auto animate-spin text-slate-400" />}
              <ol className="mt-3 list-decimal space-y-1 pl-5 text-left text-xs text-slate-600">
                <li>Buka WhatsApp di HP nomor ini → <b>Perangkat tertaut</b></li>
                <li>Ketuk <b>Tautkan perangkat</b> → <b>Tautkan dengan nomor telepon</b></li>
                <li>Masukkan kode di atas (berlaku ±2 menit)</li>
              </ol>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          <p className="text-slate-600">Tautkan nomor di laptop/server lain yang QR-nya berhasil, ekspor sesinya (<b>Kesehatan → Ekspor sesi</b>), lalu impor berkasnya di sini. Sesi <b>dipindahkan</b>, bukan disalin: server asal otomatis berhenti.</p>
          <input type="file" accept=".omniwa,application/json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <input type="password" className="input" placeholder="Passphrase berkas" value={pass} onChange={(e) => setPass(e.target.value)} />
          <input type="password" className="input" placeholder="Password akun Anda (konfirmasi)" value={pw} onChange={(e) => setPw(e.target.value)} />
          <button className="btn-primary w-full" disabled={!file || !pass || !pw || imp.isPending} onClick={() => imp.mutate()}>{imp.isPending ? 'Mengimpor…' : 'Impor & hubungkan'}</button>
        </div>
      )}
    </Modal>
  );
}

/** Ekspor sesi untuk dipindah ke server lain (admin). */
export function WaExportModal({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const [pass, setPass] = useState('');
  const [pw, setPw] = useState('');
  const exp = useMutation({
    mutationFn: async () => {
      const r = await fetch(`/api/channels/${channel.id}/session/export`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw, passphrase: pass }), credentials: 'include' });
      if (!r.ok) throw new Error(((await r.json()) as { error?: string }).error ?? 'Ekspor gagal');
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `sesi-wa-${channel.name.replace(/[^\w-]+/g, '_')}.omniwa`;
      a.click();
      URL.revokeObjectURL(a.href);
    },
    onSuccess: () => (info('Sesi diekspor — nomor ini dihentikan di server ini'), onClose()),
    onError: toastError,
  });
  return (
    <Modal title={`Ekspor sesi — ${channel.name}`} onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p className="rounded-lg bg-amber-50 p-3 text-amber-900">Berkas berisi kunci sesi WhatsApp (setara akses penuh ke nomor ini). Dienkripsi dengan passphrase Anda — simpan aman dan hapus setelah diimpor. <b>Nomor akan dihentikan & dinonaktifkan di server ini</b>: dua server dengan sesi yang sama akan saling memutus.</p>
        <input type="password" className="input" placeholder="Passphrase berkas (min. 10 karakter)" value={pass} onChange={(e) => setPass(e.target.value)} />
        <input type="password" className="input" placeholder="Password akun Anda (konfirmasi)" value={pw} onChange={(e) => setPw(e.target.value)} />
        <button className="btn-danger w-full" disabled={pass.length < 10 || !pw || exp.isPending} onClick={() => exp.mutate()}><Download size={14} /> {exp.isPending ? 'Menyiapkan…' : 'Ekspor & hentikan di sini'}</button>
      </div>
    </Modal>
  );
}

