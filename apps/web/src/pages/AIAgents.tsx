import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Empty, ListSkeleton, Modal } from '../components/ui';
import { api, type Channel } from '../lib/api';
import { toastError, useUi } from '../lib/store';

interface Agent { id: string; name: string; role: string; persona: string; tone: string; replyLength: 'short' | 'medium' | 'long'; instructions: string; forbiddenTopics: string; handoverRules: string; intents: string[]; keywords: string[]; kbDocumentIds: string[]; channelIds: string[]; priority: number; active: boolean }
interface Doc { id: string; title: string; status: string }
const ROLES: Record<string, string> = { sales: 'Sales', support: 'Support', billing: 'Billing', custom: 'Lainnya' };
const INTENT_LABEL: Record<string, string> = { produk: 'Tanya produk', grosir_b2b: 'Grosir / B2B', komplain_teknis: 'Komplain teknis', konfirmasi_bayar: 'Konfirmasi bayar', lainnya: 'Lainnya' };
const blank = (): Omit<Agent, 'id'> => ({ name: '', role: 'sales', persona: '', tone: 'ramah, sopan, ringkas', replyLength: 'short', instructions: '', forbiddenTopics: '', handoverRules: '', intents: [], keywords: [], kbDocumentIds: [], channelIds: [], priority: 100, active: true });
const TEMPLATES: Record<string, Partial<Agent>> = {
  sales: { name: 'Agen Sales', role: 'sales', persona: 'Asisten penjualan yang membantu memilih produk dan mengarahkan ke pemesanan.', intents: ['produk', 'grosir_b2b'], keywords: ['harga', 'beli', 'order', 'pesan', 'stok'] },
  support: { name: 'Agen Support', role: 'support', persona: 'Asisten layanan pelanggan yang tenang dan solutif untuk kendala penggunaan dan keluhan.', intents: ['komplain_teknis'], keywords: ['rusak', 'error', 'tidak bisa', 'bantuan', 'komplain'] },
  billing: { name: 'Agen Billing', role: 'billing', persona: 'Asisten tagihan yang menjelaskan pembayaran, invoice, dan konfirmasi transfer.', intents: ['konfirmasi_bayar'], keywords: ['bayar', 'transfer', 'invoice', 'tagihan', 'bukti'] },
};

/** Agen AI spesialis (ADR-0038): persona + pengetahuan + pemicu sendiri; tak cocok → profil asisten utama. */
export function AiAgentsPage() {
  const qc = useQueryClient();
  const agents = useQuery({ queryKey: ['ai-agents'], queryFn: () => api<Agent[]>('/ai/agents') });
  const [edit, setEdit] = useState<(Omit<Agent, 'id'> & { id?: string }) | null>(null);
  const del = useMutation({ mutationFn: (id: string) => api(`/ai/agents/${id}`, { method: 'DELETE' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['ai-agents'] }), onError: toastError });
  const toggle = useMutation({ mutationFn: (a: Agent) => api(`/ai/agents/${a.id}`, { method: 'PUT', body: { ...a, active: !a.active } }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['ai-agents'] }), onError: toastError });
  return (
    <div className="scroll-thin h-full overflow-y-auto bg-slate-50">
      <div className="page mx-auto max-w-4xl">
        <div className="mb-4 flex items-center gap-3">
          <Bot className="text-violet-500" />
          <div className="min-w-0 flex-1"><h1 className="text-xl font-semibold">Agen spesialis</h1><p className="text-sm text-slate-500">Satu AI tidak harus menjawab semuanya. Buat agen untuk sales, support, atau billing — masing-masing dengan persona dan pengetahuan sendiri. Pesan yang tidak cocok dijawab profil asisten utama.</p></div>
          <button className="btn-primary" onClick={() => setEdit(blank())}><Plus size={16} /> Agen</button>
        </div>
        {!agents.data ? <ListSkeleton /> : agents.data.length === 0 ? (
          <Empty icon={<Bot size={36} />} title="Belum ada agen spesialis" hint="Mulai dari kerangka siap pakai, lalu sesuaikan." actions={Object.entries(TEMPLATES).map(([k, t]) => ({ label: `Mulai: ${t.name}`, onClick: () => setEdit({ ...blank(), ...t } as never), key: k }))} />
        ) : (
          <div className="space-y-3">
            {agents.data.map((a) => (
              <div key={a.id} className="card p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <b>{a.name}</b><span className="badge tone-violet">{ROLES[a.role]}</span>
                  {!a.active && <span className="badge tone-slate">Nonaktif</span>}
                  <span className="ml-auto flex gap-1">
                    <button className="btn-ghost px-2 py-1 text-xs" onClick={() => toggle.mutate(a)}>{a.active ? 'Nonaktifkan' : 'Aktifkan'}</button>
                    <button className="btn-outline px-2 py-1 text-xs" onClick={() => setEdit(a)}>Ubah</button>
                    <button className="btn-ghost px-2 py-1 text-slate-400 hover:text-red-600" aria-label="Hapus" onClick={() => confirm(`Hapus agen "${a.name}"?`) && del.mutate(a.id)}><Trash2 size={14} /></button>
                  </span>
                </div>
                <p className="mt-1 text-sm text-slate-600">{a.persona || '—'}</p>
                <div className="mt-2 flex flex-wrap gap-1 text-xs text-slate-500">
                  {a.intents.map((i) => <span key={i} className="badge tone-indigo">{INTENT_LABEL[i] ?? i}</span>)}
                  {a.keywords.slice(0, 8).map((k) => <span key={k} className="badge tone-slate">“{k}”</span>)}
                  <span className="badge tone-slate">{a.kbDocumentIds.length ? `${a.kbDocumentIds.length} dokumen khusus` : 'Semua pengetahuan'}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {edit && <AgentModal agent={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void qc.invalidateQueries({ queryKey: ['ai-agents'] }); }} />}
    </div>
  );
}

function AgentModal({ agent, onClose, onSaved }: { agent: Omit<Agent, 'id'> & { id?: string }; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState(agent);
  const [kw, setKw] = useState(agent.keywords.join(', '));
  const docs = useQuery({ queryKey: ['kb', 'published'], queryFn: () => api<Doc[]>('/ai/kb/documents?status=published') });
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const save = useMutation({
    mutationFn: () => { const body = { ...f, keywords: kw.split(',').map((x) => x.trim()).filter((x) => x.length >= 2) }; delete (body as { id?: string }).id; return api(f.id ? `/ai/agents/${f.id}` : '/ai/agents', { method: f.id ? 'PUT' : 'POST', body }); },
    onSuccess: () => { useUi.getState().toast('Agen disimpan', 'info'); onSaved(); },
    onError: toastError,
  });
  return (
    <Modal title={f.id ? 'Ubah agen' : 'Agen baru'} onClose={onClose} width="max-w-2xl">
      <div className="space-y-3 text-sm">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2"><label className="label">Nama</label><input className="input" value={f.name} maxLength={60} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div><label className="label">Peran</label><select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        </div>
        <div><label className="label">Persona</label><textarea className="input min-h-16" value={f.persona} maxLength={2000} onChange={(e) => setF({ ...f, persona: e.target.value })} /></div>
        <div><label className="label">Instruksi</label><textarea className="input min-h-20" value={f.instructions} maxLength={8000} onChange={(e) => setF({ ...f, instructions: e.target.value })} /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label">Hindari topik</label><textarea className="input min-h-14" value={f.forbiddenTopics} maxLength={2000} onChange={(e) => setF({ ...f, forbiddenTopics: e.target.value })} /></div>
          <div><label className="label">Serahkan ke staf bila</label><textarea className="input min-h-14" value={f.handoverRules} maxLength={2000} onChange={(e) => setF({ ...f, handoverRules: e.target.value })} /></div>
        </div>
        <div>
          <label className="label">Pemicu — agen ini menjawab bila…</label>
          <div className="mb-2 flex flex-wrap gap-1">{Object.entries(INTENT_LABEL).map(([k, v]) => <button key={k} type="button" className={f.intents.includes(k) ? 'chip-on' : 'chip-off'} onClick={() => setF({ ...f, intents: toggle(f.intents, k) })}>{v}</button>)}</div>
          <input className="input" placeholder="…atau pesan memuat kata: harga, stok, order" value={kw} onChange={(e) => setKw(e.target.value)} />
        </div>
        <div>
          <label className="label">Pengetahuan khusus <span className="font-normal text-slate-400">(kosong = semua dokumen terbit)</span></label>
          <div className="max-h-32 space-y-1 overflow-y-auto rounded-md border border-slate-200 p-2">
            {docs.data?.length ? docs.data.map((d) => <label key={d.id} className="flex items-center gap-2 text-xs"><input type="checkbox" checked={f.kbDocumentIds.includes(d.id)} onChange={() => setF({ ...f, kbDocumentIds: toggle(f.kbDocumentIds, d.id) })} /> {d.title}</label>) : <span className="text-xs text-slate-400">Belum ada dokumen terbit.</span>}
          </div>
        </div>
        <div>
          <label className="label">Channel <span className="font-normal text-slate-400">(kosong = semua)</span></label>
          <div className="flex flex-wrap gap-1">{channels.data?.map((c) => <button key={c.id} type="button" className={f.channelIds.includes(c.id) ? 'chip-on' : 'chip-off'} onClick={() => setF({ ...f, channelIds: toggle(f.channelIds, c.id) })}>{c.name}</button>)}</div>
        </div>
        <div className="flex items-center gap-3"><label className="label m-0">Prioritas</label><input className="input w-24" type="number" min={1} max={1000} value={f.priority} onChange={(e) => setF({ ...f, priority: Number(e.target.value) || 100 })} /><span className="text-xs text-slate-500">Angka kecil dicek lebih dulu.</span></div>
        <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={onClose}>Batal</button><button className="btn-primary" disabled={save.isPending || f.name.trim().length < 2 || (!f.intents.length && !kw.trim())} onClick={() => save.mutate()}>Simpan</button></div>
      </div>
    </Modal>
  );
}
