import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, QrCode, Truck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { toastError, useUi } from '../lib/store';

interface Conf {
  couriers: { code: string; label: string }[];
  rajaongkir: { configured: boolean; apiKey: string | null; originId: number | null; originLabel: string; couriers: string[]; defaultWeightGram: number };
  qrisly: { configured: boolean; apiKey: string | null; env: 'sandbox' | 'production'; qrisReady: boolean; merchantName: string; uniqueAmount: boolean; webhookUrl: string | null };
}
interface Dest { id: number; label: string }
const info = (t: string) => useUi.getState().toast(t, 'info');
const copy = (t: string) => void navigator.clipboard.writeText(t).then(() => info('Disalin'));

/** Pengaturan → Ongkir & QRIS (ADR-0039): RajaOngkir (cek ongkir) dan Qrisly (QRIS pembayaran). Kunci tersimpan terenkripsi, tak pernah ditampilkan ulang. */
export function CommerceSettingsTab() {
  const q = useQuery({ queryKey: ['commerce-conf'], queryFn: () => api<Conf>('/integrations/commerce') });
  if (!q.data) return <p className="text-sm text-slate-500">Memuat…</p>;
  return (
    <>
      <h1 className="text-xl font-semibold">Ongkir & QRIS</h1>
      <p className="mb-5 text-sm text-slate-500">Hubungkan akun RajaOngkir (Komerce) Anda agar ongkir dan pembayaran QRIS bisa dilakukan langsung dari percakapan — oleh staf maupun oleh AI (bila diizinkan di Konfigurasi → Alat AI).</p>
      <ShippingCard conf={q.data} />
      <QrisCard conf={q.data} />
    </>
  );
}

function ShippingCard({ conf }: { conf: Conf }) {
  const qc = useQueryClient();
  const c = conf.rajaongkir;
  const [key, setKey] = useState('');
  const [couriers, setCouriers] = useState(c.couriers);
  const [weight, setWeight] = useState(c.defaultWeightGram);
  const [origin, setOrigin] = useState<{ id: number | null; label: string }>({ id: c.originId, label: c.originLabel });
  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<Dest[]>([]);
  useEffect(() => { setCouriers(c.couriers); setWeight(c.defaultWeightGram); setOrigin({ id: c.originId, label: c.originLabel }); }, [c.couriers.join(), c.defaultWeightGram, c.originId, c.originLabel]);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['commerce-conf'] });
  const save = useMutation({ mutationFn: () => api('/integrations/rajaongkir', { method: 'PUT', body: { ...(key ? { apiKey: key } : {}), ...(origin.id ? { originId: origin.id, originLabel: origin.label } : {}), couriers, defaultWeightGram: weight } }), onSuccess: () => { setKey(''); info('Tersimpan'); refresh(); }, onError: toastError });
  const test = useMutation({ mutationFn: () => api<{ ok: boolean; destination: string | null; sample: { cost: number; courier: string; service: string }[] | null }>('/integrations/rajaongkir/test', { method: 'POST', body: {} }), onSuccess: (r) => info(r.ok ? `Koneksi berhasil${Array.isArray(r.sample) && r.sample[0] ? ` — contoh ongkir 1 kg ke ${r.destination}: Rp${r.sample[0].cost.toLocaleString('id-ID')}` : ''}` : 'Terhubung, tetapi pencarian kosong'), onError: toastError });
  const search = useMutation({ mutationFn: () => api<Dest[]>(`/shipping/destinations?q=${encodeURIComponent(term)}`), onSuccess: setHits, onError: toastError });
  const del = useMutation({ mutationFn: () => api('/integrations/rajaongkir', { method: 'DELETE' }), onSuccess: () => { info('Integrasi dihapus'); refresh(); }, onError: toastError });
  return (
    <div className="card mb-5 p-4">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold"><Truck size={16} className="text-indigo-500" /> Cek ongkir — RajaOngkir {c.configured && <span className="badge tone-emerald">Terhubung</span>}</h2>
      <ol className="mb-3 list-decimal space-y-0.5 pl-5 text-xs text-slate-500">
        <li>Masuk <b>collaborator.komerce.id</b> → <b>Developer → Settings → API Key</b>.</li>
        <li>Salin API key <b>Shipping Cost</b> (bukan key layanan lain) ke kolom di bawah.</li>
        <li>Pilih kota/kecamatan <b>asal pengiriman</b> gudang Anda, lalu kurir yang dipakai.</li>
      </ol>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="label"><KeyRound size={12} className="inline" /> API key Shipping Cost {c.apiKey && <span className="font-normal text-slate-400">(tersimpan {c.apiKey})</span>}</label><input className="input font-mono" type="password" autoComplete="off" placeholder={c.apiKey ? 'Kosongkan untuk mempertahankan' : 'Tempel API key'} value={key} onChange={(e) => setKey(e.target.value)} /></div>
        <div><label className="label">Berat bawaan per produk (gram)</label><input className="input" type="number" min={1} value={weight} onChange={(e) => setWeight(Number(e.target.value) || 1)} /><p className="mt-1 text-xs text-slate-500">Dipakai bila berat produk belum diisi di Katalog.</p></div>
        <div className="sm:col-span-2">
          <label className="label">Asal pengiriman {origin.id && <span className="font-normal text-emerald-700">— {origin.label}</span>}</label>
          <div className="flex gap-2"><input className="input" placeholder="Cari kecamatan / kota / kode pos asal, mis. Kemayoran" value={term} onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), term.trim().length >= 3 && c.configured && search.mutate())} /><button className="btn-outline shrink-0" disabled={!c.configured || term.trim().length < 3 || search.isPending} onClick={() => search.mutate()}>Cari</button></div>
          {!c.configured && <p className="mt-1 text-xs text-amber-600">Simpan API key dulu agar pencarian lokasi aktif.</p>}
          {hits.length > 0 && <div className="mt-1 max-h-40 overflow-y-auto rounded-md border border-slate-200">{hits.map((h) => <button key={h.id} type="button" className="block w-full px-2 py-1.5 text-left text-xs hover:bg-indigo-50" onClick={() => (setOrigin({ id: h.id, label: h.label }), setHits([]), setTerm(''))}>{h.label}</button>)}</div>}
        </div>
        <div className="sm:col-span-2"><label className="label">Kurir aktif</label><div className="flex flex-wrap gap-1">{conf.couriers.map((k) => <button key={k.code} type="button" className={couriers.includes(k.code) ? 'chip-on' : 'chip-off'} onClick={() => setCouriers(couriers.includes(k.code) ? couriers.filter((x) => x !== k.code) : [...couriers, k.code])}>{k.label}</button>)}</div><p className="mt-1 text-xs text-slate-500">Semua kurir terpilih dicek dalam satu permintaan; hasil diurutkan dari termurah.</p></div>
      </div>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {c.configured && <button className="btn-ghost text-red-600" onClick={() => confirm('Hapus integrasi RajaOngkir?') && del.mutate()}>Hapus</button>}
        {c.configured && <button className="btn-outline" disabled={test.isPending} onClick={() => test.mutate()}>Uji koneksi</button>}
        <button className="btn-primary" disabled={save.isPending || (!c.configured && !key)} onClick={() => save.mutate()}>Simpan</button>
      </div>
    </div>
  );
}

function QrisCard({ conf }: { conf: Conf }) {
  const qc = useQueryClient();
  const c = conf.qrisly;
  const [key, setKey] = useState('');
  const [env, setEnv] = useState(c.env);
  const [unique, setUnique] = useState(c.uniqueAmount);
  const [name, setName] = useState('');
  useEffect(() => { setEnv(c.env); setUnique(c.uniqueAmount); }, [c.env, c.uniqueAmount]);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['commerce-conf'] });
  const save = useMutation({ mutationFn: () => api('/integrations/qrisly', { method: 'PUT', body: { ...(key ? { apiKey: key } : {}), env, uniqueAmount: unique } }), onSuccess: () => { setKey(''); info('Tersimpan'); refresh(); }, onError: toastError });
  const upload = useMutation({ mutationFn: (f: File) => { const form = new FormData(); form.append('name', name || 'QRIS Toko'); form.append('file', f); return api<{ merchantName: string }>('/integrations/qrisly/upload', { form }); }, onSuccess: (r) => { info(`QRIS "${r.merchantName}" terdaftar`); refresh(); }, onError: toastError });
  const del = useMutation({ mutationFn: () => api('/integrations/qrisly', { method: 'DELETE' }), onSuccess: () => { info('Integrasi dihapus'); refresh(); }, onError: toastError });
  return (
    <div className="card mb-5 p-4">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold"><QrCode size={16} className="text-indigo-500" /> Pembayaran QRIS — Qrisly {c.configured && <span className="badge tone-emerald">Terhubung</span>} {c.qrisReady && <span className="badge tone-indigo">QRIS: {c.merchantName || 'siap'}</span>}</h2>
      <ol className="mb-3 list-decimal space-y-0.5 pl-5 text-xs text-slate-500">
        <li>Di dashboard Komerce → <b>Developer → API Settings</b> buat API key Qrisly dan tempel di bawah. Mulai dari <b>Sandbox</b> untuk uji coba.</li>
        <li>Unggah <b>gambar QRIS statis</b> toko Anda (PNG/JPG ≤ 5 MB, dari bank/e-wallet merchant). Cukup sekali.</li>
        <li>Daftarkan <b>URL webhook</b> di bawah pada dashboard: <b>Webhook → QRISLY → Outbound Webhook</b>. Status pembayaran tetap diverifikasi ulang ke Qrisly.</li>
        <li>Setiap QR yang dibuat dikenai biaya Qrisly <b>Rp100</b> (saldo dompet Komerce). Pembayaran terdeteksi lewat aplikasi listener Qrisly di HP Anda.</li>
      </ol>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="label"><KeyRound size={12} className="inline" /> API key Qrisly {c.apiKey && <span className="font-normal text-slate-400">(tersimpan {c.apiKey})</span>}</label><input className="input font-mono" type="password" autoComplete="off" placeholder={c.apiKey ? 'Kosongkan untuk mempertahankan' : 'Tempel API key'} value={key} onChange={(e) => setKey(e.target.value)} /></div>
        <div><label className="label">Lingkungan</label><select className="input" value={env} onChange={(e) => setEnv(e.target.value as typeof env)}><option value="sandbox">Sandbox (uji coba)</option><option value="production">Produksi (uang nyata)</option></select>{env === 'production' && <p className="mt-1 text-xs text-amber-600">Produksi: QR yang dikirim ke pelanggan berlaku sebagai tagihan nyata.</p>}</div>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={unique} onChange={(e) => setUnique(e.target.checked)} /> Tambahkan kode unik pada nominal (disarankan: membedakan pembayaran bernilai sama)</label>
        <div className="sm:col-span-2">
          <label className="label">Gambar QRIS toko</label>
          <div className="flex flex-wrap items-center gap-2">
            <input className="input w-48" placeholder="Nama (mis. QRIS Toko)" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
            <label className={`btn-outline cursor-pointer ${!c.configured ? 'pointer-events-none opacity-50' : ''}`}>{upload.isPending ? 'Mengunggah…' : c.qrisReady ? 'Ganti gambar QRIS' : 'Unggah gambar QRIS'}<input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ''; }} /></label>
            {!c.configured && <span className="text-xs text-amber-600">Simpan API key dulu.</span>}
          </div>
        </div>
        {c.webhookUrl && (
          <div className="sm:col-span-2"><label className="label">URL webhook (daftarkan di dashboard Komerce)</label><div className="flex gap-2"><code className="flex-1 truncate rounded bg-slate-100 px-2 py-1.5 text-xs">{c.webhookUrl}</code><button className="btn-outline px-2 text-xs" onClick={() => copy(c.webhookUrl!)}><Copy size={12} /> Salin</button></div><p className="mt-1 text-xs text-slate-500">Butuh alamat publik (HTTPS). Di komputer lokal, gunakan tunnel atau andalkan pengecekan otomatis tiap menit.</p></div>
        )}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        {c.configured && <button className="btn-ghost text-red-600" onClick={() => confirm('Hapus integrasi Qrisly?') && del.mutate()}>Hapus</button>}
        <button className="btn-primary" disabled={save.isPending || (!c.configured && !key)} onClick={() => save.mutate()}>Simpan</button>
      </div>
    </div>
  );
}
