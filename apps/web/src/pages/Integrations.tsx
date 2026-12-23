import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Link2, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Empty } from '../components/ui';
import { api, type Channel } from '../lib/api';
import { toastError, useUi } from '../lib/store';

const info = (t: string) => useUi.getState().toast(t, 'info');
const copy = (t: string) => void navigator.clipboard.writeText(t).then(() => info('Disalin'));

// ── Link & widget WhatsApp ───────────────────────────────────────────────────
interface WaLink { id: string; label: string; code: string; phone: string; text: string; url: string; leads: number; widget: { position?: string; color?: string; greeting?: string }; createdAt: string }

export function LinksTab() {
  const qc = useQueryClient();
  const links = useQuery({ queryKey: ['wa-links'], queryFn: () => api<WaLink[]>('/wa-links') });
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const wa = (channels.data ?? []).filter((c) => c.type.startsWith('wa_') && c.displayIdentifier);
  const [f, setF] = useState({ label: '', code: '', phone: '', text: 'Halo, saya mau tanya', utmSource: '', utmMedium: '', utmCampaign: '', color: '#25D366', position: 'right' as 'left' | 'right', greeting: 'Chat kami' });
  const create = useMutation({
    mutationFn: () => api('/wa-links', { body: { label: f.label, code: f.code, phone: f.phone || wa[0]?.displayIdentifier || '', text: f.text, utm: { ...(f.utmSource ? { source: f.utmSource } : {}), ...(f.utmMedium ? { medium: f.utmMedium } : {}), ...(f.utmCampaign ? { campaign: f.utmCampaign } : {}) }, widget: { color: f.color, position: f.position, greeting: f.greeting } } }),
    onSuccess: () => (setF({ ...f, label: '', code: '' }), void qc.invalidateQueries({ queryKey: ['wa-links'] })),
    onError: toastError,
  });
  const del = useMutation({ mutationFn: (id: string) => api(`/wa-links/${id}`, { method: 'DELETE' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['wa-links'] }) });
  const origin = window.location.origin;
  return (
    <>
      <h1 className="text-xl font-semibold">Link & Widget WhatsApp</h1>
      <p className="mb-6 text-sm text-slate-500">Buat link wa.me dan tombol chat untuk website/toko online. Setiap link punya <b>kode sumber</b> (mis. <code>#ref:promo-desember</code>) yang otomatis tercatat sebagai sumber prospek saat pelanggan mengirim pesan pertama. Widget tidak memakai cookie pelacak.</p>
      <div className="mb-6 grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-2xl bg-slate-50 p-4">
        <div><label className="label">Nama</label><input className="input" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="Iklan Instagram Desember" /></div>
        <div><label className="label">Kode sumber</label><input className="input font-mono" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') })} placeholder="ig-desember" /></div>
        <div><label className="label">Nomor WhatsApp</label>
          <input className="input" list="wa-numbers" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder={wa[0]?.displayIdentifier ?? '62812…'} />
          <datalist id="wa-numbers">{wa.map((c) => <option key={c.id} value={c.displayIdentifier!}>{c.name}</option>)}</datalist>
        </div>
        <div><label className="label">Teks awal pesan</label><input className="input" value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} /></div>
        <div><label className="label">UTM source <span className="font-normal text-slate-400">(opsional)</span></label><input className="input" value={f.utmSource} onChange={(e) => setF({ ...f, utmSource: e.target.value })} placeholder="instagram" /></div>
        <div><label className="label">UTM medium</label><input className="input" value={f.utmMedium} onChange={(e) => setF({ ...f, utmMedium: e.target.value })} placeholder="bio" /></div>
        <div><label className="label">UTM campaign</label><input className="input" value={f.utmCampaign} onChange={(e) => setF({ ...f, utmCampaign: e.target.value })} placeholder="promo-desember" /></div>
        <div><label className="label">Teks tombol widget</label><input className="input" value={f.greeting} onChange={(e) => setF({ ...f, greeting: e.target.value })} /></div>
        <div className="flex items-end gap-3">
          <label className="text-xs">Warna <input type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} /></label>
          <select className="input w-32" value={f.position} onChange={(e) => setF({ ...f, position: e.target.value as 'left' | 'right' })}><option value="right">Kanan</option><option value="left">Kiri</option></select>
          <button className="btn-primary flex-1" disabled={!f.label || f.code.length < 2 || create.isPending} onClick={() => create.mutate()}><Link2 size={14} /> Buat</button>
        </div>
      </div>
      <UtmBuilder />
      <div className="space-y-3">
        {links.data?.length === 0 && <Empty icon={<Link2 size={32} />} title="Belum ada link" />}
        {links.data?.map((l) => {
          const snippet = `<script src="${origin}/widget/${l.id}.js" async></script>`;
          return (
            <div key={l.id} className="rounded-2xl p-4 ring-1 ring-slate-200">
              <div className="flex items-center gap-2">
                <b>{l.label}</b><code className="text-xs text-slate-400">#ref:{l.code}</code>
                <span className="ml-auto rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">{l.leads} prospek</span>
                <button className="text-slate-400 hover:text-red-600" onClick={() => confirm('Hapus link?') && del.mutate(l.id)}><Trash2 size={14} /></button>
              </div>
              <div className="mt-2 flex gap-2"><code className="flex-1 truncate rounded bg-slate-100 px-2 py-1 text-xs">{l.url}</code><button className="btn-outline px-2 py-1 text-xs" onClick={() => copy(l.url)}><Copy size={12} /> Link</button></div>
              <div className="mt-1 flex gap-2"><code className="flex-1 truncate rounded bg-slate-100 px-2 py-1 text-xs">{snippet}</code><button className="btn-outline px-2 py-1 text-xs" onClick={() => copy(snippet)}><Copy size={12} /> Widget</button></div>
            </div>
          );
        })}
      </div>
    </>
  );
}

/** Pembuat URL UTM untuk halaman website/iklan (murni di browser, tanpa menyimpan apa pun). */
function UtmBuilder() {
  const [u, setU] = useState({ url: '', source: '', medium: '', campaign: '', content: '', term: '' });
  let out = '';
  try {
    if (u.url.trim()) {
      const x = new URL(/^https?:\/\//i.test(u.url.trim()) ? u.url.trim() : `https://${u.url.trim()}`);
      for (const k of ['source', 'medium', 'campaign', 'content', 'term'] as const) if (u[k].trim()) x.searchParams.set(`utm_${k}`, u[k].trim().toLowerCase().replace(/\s+/g, '-'));
      out = x.toString();
    }
  } catch { out = ''; }
  return (
    <div className="mb-6 rounded-2xl p-4 ring-1 ring-slate-200">
      <h3 className="mb-1 text-sm font-semibold">Pembuat URL UTM</h3>
      <p className="mb-3 text-xs text-slate-500">Untuk tautan ke website/landing page. Huruf otomatis kecil dan spasi menjadi “-” agar laporan tidak pecah karena beda ejaan.</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <input className="input sm:col-span-3" placeholder="URL tujuan, mis. tokokamu.com/promo" value={u.url} onChange={(e) => setU({ ...u, url: e.target.value })} />
        {(['source', 'medium', 'campaign', 'content', 'term'] as const).map((k) => <input key={k} className="input" placeholder={`utm_${k}`} value={u[k]} onChange={(e) => setU({ ...u, [k]: e.target.value })} />)}
      </div>
      {out && <div className="mt-3 flex gap-2"><code className="flex-1 truncate rounded bg-slate-100 px-2 py-1 text-xs">{out}</code><button className="btn-outline px-2 py-1 text-xs" onClick={() => copy(out)}><Copy size={12} /> Salin</button></div>}
    </div>
  );
}
