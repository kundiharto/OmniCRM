import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type Channel } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { Modal } from './ui';

interface Cfg { title: string; greeting: string; color: string; position: 'left' | 'right'; requireName: boolean; allowedOrigins: string[] }

/** Atur & pasang widget Live Chat Website (ADR-0038). */
export function LiveChatSetup({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['livechat', channel.id], queryFn: () => api<{ config: Cfg; snippet: string; scriptUrl: string }>(`/channels/${channel.id}/livechat`) });
  const [f, setF] = useState<Cfg | null>(null);
  const [origins, setOrigins] = useState('');
  useEffect(() => { if (q.data) { setF(q.data.config); setOrigins(q.data.config.allowedOrigins.join('\n')); } }, [q.data]);
  const save = useMutation({
    mutationFn: () => api(`/channels/${channel.id}`, { method: 'PATCH', body: { settings: { livechat: { ...f, allowedOrigins: origins.split(/\s+/).map((x) => x.trim().replace(/\/$/, '')).filter(Boolean) } } } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['livechat', channel.id] }); useUi.getState().toast('Pengaturan widget disimpan', 'info'); },
    onError: toastError,
  });
  const copy = (t: string) => void navigator.clipboard.writeText(t).then(() => useUi.getState().toast('Disalin', 'info'));
  return (
    <Modal title="Live Chat Website" onClose={onClose} width="max-w-xl">
      {!f || !q.data ? <p className="text-sm text-slate-500">Memuat…</p> : (
        <div className="space-y-3 text-sm">
          <div>
            <label className="label">1. Tempel di website (sebelum &lt;/body&gt;)</label>
            <div className="flex gap-2"><code className="flex-1 truncate rounded bg-slate-100 px-2 py-1.5 text-xs">{q.data.snippet}</code><button className="btn-outline px-2 text-xs" onClick={() => copy(q.data.snippet)}><Copy size={12} /> Salin</button></div>
            <p className="mt-1 text-xs text-slate-500">Widget otomatis ikut jawaban AI, jam kerja AI, tiket, dan CSAT seperti channel lain. Mode AI channel ini diatur di kartu channel.</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className="label">Judul</label><input className="input" value={f.title} maxLength={60} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
            <div><label className="label">Warna</label><input type="color" className="h-9 w-full rounded border border-slate-200" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} /></div>
            <div className="sm:col-span-2"><label className="label">Sapaan awal</label><input className="input" value={f.greeting} maxLength={240} onChange={(e) => setF({ ...f, greeting: e.target.value })} /></div>
            <div><label className="label">Posisi</label><select className="input" value={f.position} onChange={(e) => setF({ ...f, position: e.target.value as 'left' | 'right' })}><option value="right">Kanan bawah</option><option value="left">Kiri bawah</option></select></div>
            <label className="mt-6 flex items-center gap-2"><input type="checkbox" checked={f.requireName} onChange={(e) => setF({ ...f, requireName: e.target.checked })} /> Minta nama sebelum chat pertama</label>
          </div>
          <div>
            <label className="label">Batasi ke website tertentu (opsional)</label>
            <textarea className="input min-h-16 font-mono text-xs" placeholder={'https://tokokamu.com\nhttps://www.tokokamu.com'} value={origins} onChange={(e) => setOrigins(e.target.value)} />
            <p className="mt-1 text-xs text-slate-500">Satu origin per baris. Kosong = widget boleh dipasang di mana saja.</p>
          </div>
          <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={onClose}>Tutup</button><button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>Simpan</button></div>
        </div>
      )}
    </Modal>
  );
}
