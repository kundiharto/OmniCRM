import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, Wrench } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Empty, ListSkeleton, Modal } from '../components/ui';
import { api } from '../lib/api';
import { toastError, useUi } from '../lib/store';

interface Tool { id: string; name: string; description: string; method: 'GET' | 'POST'; url: string; params: { name: string; type: 'string' | 'number'; required: boolean; description: string }[]; active: boolean; hasHeaders: boolean }
const BUILTIN = [
  ['cek_ongkir', 'Hitung ongkir dari berat + tujuan (tanpa wajib produk); data kurang → AI bertanya.', 'Hanya baca'],
  ['buat_pesanan', 'Buat pesanan dari katalog; harga & stok selalu dari katalog, batas nilai dapat diatur.', 'Menulis data'],
  ['kirim_qris', 'Buat & kirim QRIS pembayaran untuk pesanan terakhir yang belum dibayar.', 'Mengirim ke pelanggan'],
] as const;

/** AI → Alat (Function Calling, ADR-0039): alat bawaan + alat HTTP kustom milik admin. */
export function AiToolsPage() {
  const qc = useQueryClient();
  const tools = useQuery({ queryKey: ['ai-tools'], queryFn: () => api<Tool[]>('/ai/tools') });
  const [edit, setEdit] = useState<Partial<Tool> | null>(null);
  const del = useMutation({ mutationFn: (id: string) => api(`/ai/tools/${id}`, { method: 'DELETE' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['ai-tools'] }), onError: toastError });
  return (
    <div className="scroll-thin h-full overflow-y-auto bg-slate-50">
      <div className="page mx-auto max-w-4xl">
        <div className="mb-4 flex items-center gap-3"><Wrench className="text-violet-500" />
          <div className="min-w-0 flex-1"><h1 className="text-xl font-semibold">Alat AI</h1><p className="text-sm text-slate-500">Biarkan Auto-Pilot bertindak, bukan hanya menjawab: cek ongkir, buat pesanan, kirim QRIS, atau memanggil sistem Anda. Semua <b>mati secara bawaan</b>; aktifkan satu per satu di <Link className="text-indigo-600" to="/settings/config">Konfigurasi → Alat AI</Link>.</p></div>
        </div>
        <div className="card mb-4 p-4">
          <h2 className="mb-2 text-sm font-semibold">Alat bawaan</h2>
          <div className="divide-y divide-slate-100 text-sm">{BUILTIN.map(([n, d, t]) => <div key={n} className="flex flex-wrap items-center gap-2 py-2"><code className="text-xs">{n}</code><span className="min-w-0 flex-1 text-slate-600">{d}</span><span className="badge tone-slate">{t}</span></div>)}</div>
          <p className="mt-2 text-xs text-slate-500">Butuh <Link className="text-indigo-600" to="/settings/commerce">Ongkir & QRIS</Link> terkonfigurasi. AI tidak pernah menentukan harga, URL, atau kunci — hanya memilih alat dan argumen; server memvalidasi semuanya.</p>
        </div>
        <div className="mb-2 flex items-center"><h2 className="flex-1 text-sm font-semibold">Alat HTTP kustom</h2><button className="btn-primary" onClick={() => setEdit({ method: 'GET', active: true, params: [] })}><Plus size={16} /> Alat</button></div>
        {!tools.data ? <ListSkeleton /> : tools.data.length === 0 ? <Empty icon={<Wrench size={32} />} title="Belum ada alat kustom" hint="Contoh: cek stok gudang, status pesanan di sistem lain, atau cek jadwal. Alamat harus dapat dijangkau sesuai kebijakan keluar (egress) AI." /> : (
          <div className="space-y-2">{tools.data.map((t) => (
            <div key={t.id} className="card p-3 text-sm"><div className="flex flex-wrap items-center gap-2"><b className="font-mono text-xs">http_{t.name}</b><span className="badge tone-slate">{t.method}</span>{!t.active && <span className="badge tone-slate">Nonaktif</span>}{t.hasHeaders && <span className="badge tone-amber">Header rahasia</span>}<span className="ml-auto flex gap-1"><button className="btn-outline px-2 py-1 text-xs" onClick={() => setEdit(t)}>Ubah</button><button className="btn-ghost px-2 py-1 text-slate-400 hover:text-red-600" aria-label="Hapus" onClick={() => confirm(`Hapus alat ${t.name}?`) && del.mutate(t.id)}><Trash2 size={14} /></button></span></div>
              <p className="mt-1 text-slate-600">{t.description}</p><p className="mt-1 truncate font-mono text-xs text-slate-400">{t.url}</p></div>
          ))}</div>
        )}
      </div>
      {edit && <ToolModal tool={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void qc.invalidateQueries({ queryKey: ['ai-tools'] }); }} />}
    </div>
  );
}

function ToolModal({ tool, onClose, onSaved }: { tool: Partial<Tool>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: tool.name ?? '', description: tool.description ?? '', method: tool.method ?? 'GET', url: tool.url ?? '', params: tool.params ?? [], active: tool.active ?? true });
  const [hdr, setHdr] = useState('');
  const [testArgs, setTestArgs] = useState<Record<string, string>>({});
  const [result, setResult] = useState('');
  const headers = (() => { const o: Record<string, string> = {}; for (const line of hdr.split('\n')) { const i = line.indexOf(':'); if (i > 0) o[line.slice(0, i).trim()] = line.slice(i + 1).trim(); } return o; })();
  const save = useMutation({ mutationFn: () => api<Tool>(tool.id ? `/ai/tools/${tool.id}` : '/ai/tools', { method: tool.id ? 'PUT' : 'POST', body: { ...f, ...(hdr.trim() ? { headers } : {}) } }), onSuccess: onSaved, onError: toastError });
  const test = useMutation({ mutationFn: () => api<{ ok: boolean; text: string }>(`/ai/tools/${tool.id}/test`, { body: { args: testArgs } }), onSuccess: (r) => setResult(`${r.ok ? '✅' : '⚠️'} ${r.text}`), onError: toastError });
  const setParam = (i: number, patch: Partial<Tool['params'][number]>) => setF({ ...f, params: f.params.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  return (
    <Modal title={tool.id ? 'Ubah alat' : 'Alat baru'} onClose={onClose} width="max-w-2xl">
      <div className="space-y-3 text-sm">
        <div className="grid gap-3 sm:grid-cols-3"><div className="sm:col-span-2"><label className="label">Nama (snake_case)</label><input className="input font-mono" value={f.name} maxLength={30} onChange={(e) => setF({ ...f, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })} placeholder="cek_stok" /></div>
          <div><label className="label">Metode</label><select className="input" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value as 'GET' | 'POST' })}><option>GET</option><option>POST</option></select></div></div>
        <div><label className="label">Deskripsi untuk AI (kapan alat ini dipakai)</label><input className="input" value={f.description} maxLength={300} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Cek stok gudang pusat berdasarkan SKU" /></div>
        <div><label className="label">URL <span className="font-normal text-slate-400">— sisipkan argumen dengan {'{nama}'}</span></label><input className="input font-mono text-xs" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://api.tokoanda.com/stok/{sku}" /></div>
        <div>
          <div className="mb-1 flex items-center"><label className="label m-0 flex-1">Argumen</label><button className="btn-ghost px-2 py-0.5 text-xs" onClick={() => setF({ ...f, params: [...f.params, { name: '', type: 'string', required: true, description: '' }] })}>+ Argumen</button></div>
          {f.params.map((p, i) => <div key={i} className="mb-1 flex flex-wrap items-center gap-1"><input className="input w-32 font-mono text-xs" placeholder="sku" value={p.name} onChange={(e) => setParam(i, { name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })} /><select className="input w-24 text-xs" value={p.type} onChange={(e) => setParam(i, { type: e.target.value as 'string' | 'number' })}><option value="string">teks</option><option value="number">angka</option></select><label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={p.required} onChange={(e) => setParam(i, { required: e.target.checked })} /> wajib</label><input className="input min-w-24 flex-1 text-xs" placeholder="keterangan" value={p.description} onChange={(e) => setParam(i, { description: e.target.value })} /><button className="text-slate-400 hover:text-red-600" onClick={() => setF({ ...f, params: f.params.filter((_, j) => j !== i) })} aria-label="Hapus argumen">×</button></div>)}
        </div>
        <div><label className="label">Header rahasia {tool.hasHeaders && <span className="font-normal text-slate-400">(tersimpan; isi untuk mengganti)</span>}</label><textarea className="input min-h-14 font-mono text-xs" placeholder={'Authorization: Bearer …'} value={hdr} onChange={(e) => setHdr(e.target.value)} /><p className="mt-1 text-xs text-slate-500">Disimpan terenkripsi dan tidak pernah ditampilkan lagi.</p></div>
        <label className="flex items-center gap-2"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Aktif</label>
        {tool.id && (
          <div className="rounded-md bg-slate-50 p-2">
            <div className="mb-1 text-xs font-semibold text-slate-500">Uji panggil</div>
            <div className="flex flex-wrap gap-1">{f.params.map((p) => <input key={p.name} className="input w-32 text-xs" placeholder={p.name} value={testArgs[p.name] ?? ''} onChange={(e) => setTestArgs({ ...testArgs, [p.name]: e.target.value })} />)}<button className="btn-outline px-2 py-1 text-xs" disabled={test.isPending} onClick={() => test.mutate()}>Uji</button></div>
            {result && <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-white p-1.5 text-[11px]">{result}</pre>}
          </div>
        )}
        <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={onClose}>Batal</button><button className="btn-primary" disabled={save.isPending || f.name.length < 2 || f.description.length < 10 || !f.url} onClick={() => save.mutate()}>Simpan</button></div>
      </div>
    </Modal>
  );
}
