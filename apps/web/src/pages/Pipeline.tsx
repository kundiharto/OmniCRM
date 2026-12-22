import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Settings2, Trash2, X } from 'lucide-react';
import { useCallback, useState, type CSSProperties } from 'react';
import { ContactPanel } from '../components/ContactPanel';
import { SidePanel, useMediaQuery } from '../components/layout';
import { Modal } from '../components/ui';
import { api, rupiah, type LeadStatus } from '../lib/api';
import { displayName } from '../lib/format';
import { toastError, useUi } from '../lib/store';
import { Link } from 'react-router-dom';
import { ActionHint } from '../components/ActionHint';

interface Stage { id: string; name: string; kind: 'open' | 'won' | 'lost'; color: string }
interface Pipeline { id: string; name: string; isDefault: boolean; stages: Stage[] }
interface Card { id: string; stageId: string; title: string | null; value: number | null; status: string; ownerName: string | null; attribution: unknown; contact: { id: string; name: string | null; phone: string | null; company: string | null; leadStatusId: string | null } }
type Column = Stage & { total: number; cards: Card[] };

export function PipelinePage() {
  const qc = useQueryClient();
  const pipelines = useQuery({ queryKey: ['pipelines'], queryFn: () => api<Pipeline[]>('/pipelines') });
  const [pid, setPid] = useState('');
  const pl = pipelines.data?.find((p) => p.id === pid) ?? pipelines.data?.[0];
  const board = useQuery({ queryKey: ['pipeline-board', pl?.id], queryFn: () => api<Column[]>(`/pipelines/${pl!.id}/board`), enabled: !!pl });
  const leadStatuses = useQuery({ queryKey: ['lead-statuses'], queryFn: () => api<LeadStatus[]>('/lead-statuses'), staleTime: Infinity });
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const docked = useMediaQuery('(min-width: 1280px)');
  const closeDetail = useCallback(() => setSelected(null), []);
  const [editing, setEditing] = useState<Pipeline | 'new' | null>(null);
  const key = ['pipeline-board', pl?.id];

  const move = useMutation({
    mutationFn: (p: { id: string; stageId: string }) => api(`/deals/${p.id}`, { method: 'PATCH', body: { stageId: p.stageId } }),
    onMutate: async ({ id, stageId }) => {
      qc.setQueryData<Column[]>(key, (cols) => {
        if (!cols) return cols;
        const card = cols.flatMap((c) => c.cards).find((c) => c.id === id);
        if (!card) return cols;
        return cols.map((c) => {
          const cards = c.id === stageId ? [{ ...card, stageId }, ...c.cards.filter((x) => x.id !== id)] : c.cards.filter((x) => x.id !== id);
          return { ...c, cards, total: cards.reduce((n, x) => n + (x.value ?? 0), 0) };
        });
      });
    },
    onError: (err) => (toastError(err), void qc.invalidateQueries({ queryKey: key })),
    onSettled: () => (void qc.invalidateQueries({ queryKey: ['contact'] }), void qc.invalidateQueries({ queryKey: ['contact-deals'] })),
  });

  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="pt-safe flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-3 md:gap-3 md:px-6 md:py-4">
          <div className="mr-2">
            <h1 className="text-xl font-semibold">Pipeline</h1>
            <p className="text-sm text-slate-500 max-lg:hidden">Seret kartu untuk memindahkan tahap. Tambah deal dari <Link to="/contacts" className="text-indigo-600 underline">panel kontak</Link>.</p>
          </div>
          <div className="no-scrollbar flex max-w-full gap-1 overflow-x-auto md:flex-wrap">
            {pipelines.data?.map((p) => (
              <button key={p.id} onClick={() => setPid(p.id)} className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-sm max-md:min-h-10 ${pl?.id === p.id ? 'chip-on' : 'chip-off'}`}>{p.name}</button>
            ))}
          </div>
          <span className="flex-1" />
          {pl && <button className="btn-ghost text-sm" onClick={() => setEditing(pl)}><Settings2 size={14} /> Atur tahap</button>}
          <button className="btn-outline text-sm" onClick={() => setEditing('new')}><Plus size={14} /> Pipeline baru</button>
        </header>
        {pipelines.data?.length === 0 && <ActionHint tone="info" className="m-3" actions={[{ label: 'Buat pipeline', onClick: () => setEditing('new'), perm: 'pipeline.configure' }]}>Belum ada pipeline.</ActionHint>}
        {!!board.data?.length && board.data.every((c) => !c.cards.length) && <ActionHint tone="info" className="mx-3 mt-3" actions={[{ label: 'Pilih kontak untuk deal pertama', to: '/contacts', perm: 'contacts.view' }]}>Belum ada deal di pipeline ini.</ActionHint>}
        <div className="scroll-thin flex min-h-0 flex-1 gap-3 overflow-x-auto p-3 max-md:snap-x max-md:snap-mandatory md:p-4">
          {(pipelines.isLoading || board.isLoading) &&
            [0, 1, 2].map((i) => (
              <div key={i} role="status" aria-label="Memuat" className="w-[85%] shrink-0 space-y-2 rounded-2xl bg-slate-100 p-3 sm:w-72">
                <div className="skeleton h-3 w-1/2" />
                <div className="skeleton h-20 rounded-xl" />
                <div className="skeleton h-20 rounded-xl" />
              </div>
            ))}
          {board.data?.map((col) => (
            <div
              key={col.id}
              onDragOver={(e) => (e.preventDefault(), setOver(col.id))}
              onDragLeave={() => setOver(null)}
              onDrop={() => {
                if (dragId) move.mutate({ id: dragId, stageId: col.id });
                setDragId(null);
                setOver(null);
              }}
              className={`flex w-[85%] shrink-0 snap-center flex-col sm:w-72 rounded-2xl bg-slate-100 ${over === col.id ? 'ring-2 ring-indigo-300' : ''}`}
            >
              <div className="flex items-center gap-2 px-3 pb-2 pt-3">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: col.color }} />
                <span className="text-sm font-semibold">{col.name}</span>
                <span className="text-xs text-slate-400">{col.cards.length}</span>
                <span className="ml-auto text-xs font-medium text-slate-500">{col.total ? rupiah(col.total) : ''}</span>
              </div>
              <div className="scroll-thin flex-1 space-y-2 overflow-y-auto px-2 pb-3">
                {col.cards.map((card) => {
                  const ls = leadStatuses.data?.find((s) => s.id === card.contact.leadStatusId);
                  return (
                    <div
                      key={card.id}
                      draggable
                      onDragStart={() => setDragId(card.id)}
                      onClick={() => setSelected(card.contact.id)}
                      className={`cursor-grab rounded-xl bg-white p-3 ring-1 ring-slate-200 transition-all duration-150 hover:ring-indigo-300 ${dragId === card.id ? 'opacity-50' : ''}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-sm font-medium">{displayName(card.contact)}</span>
                        {ls && <span className="badge tone-custom px-1.5 py-0 text-[10px]" style={{ '--tone': ls.color } as CSSProperties}>{ls.name}</span>}
                      </div>
                      {card.title && <div className="text-xs text-slate-600">{card.title}</div>}
                      {card.contact.company && <div className="text-xs text-slate-500">{card.contact.company}</div>}
                      <div className="mt-1.5 flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-700">{card.value ? rupiah(card.value) : ''}</span>
                        <span className="text-slate-400">{card.attribution ? '📣 ' : ''}{card.ownerName}</span>
                      </div>
                      {/* Seret-lepas tidak ada di layar sentuh: pindah tahap lewat pilihan */}
                      <select
                        className="input mt-2 hidden py-1 text-xs [@media(hover:none),(max-width:767px)]:block"
                        aria-label={`Pindah tahap ${displayName(card.contact)}`}
                        value={col.id}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => move.mutate({ id: card.id, stageId: e.target.value })}
                      >
                        {board.data?.map((s) => <option key={s.id} value={s.id}>{s.id === col.id ? `Tahap: ${s.name}` : `Pindah ke ${s.name}`}</option>)}
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      {selected && (
        <SidePanel docked={docked} onClose={closeDetail} title="Detail kontak">
          <ContactPanel key={selected} contactId={selected} />
        </SidePanel>
      )}
      {editing && <PipelineModal pipeline={editing === 'new' ? null : editing} onClose={() => (setEditing(null), void qc.invalidateQueries({ queryKey: ['pipelines'] }), void qc.invalidateQueries({ queryKey: ['pipeline-board'] }))} onCreated={(id) => setPid(id)} />}
    </div>
  );
}

const PRESETS: Record<string, Omit<Stage, 'id'>[]> = {
  'Repeat Order': [
    { name: 'Perlu dihubungi', kind: 'open', color: '#3b82f6' },
    { name: 'Penawaran dikirim', kind: 'open', color: '#f59e0b' },
    { name: 'Order ulang', kind: 'won', color: '#10b981' },
    { name: 'Tidak jadi', kind: 'lost', color: '#ef4444' },
  ],
  'Komplain / Garansi': [
    { name: 'Laporan masuk', kind: 'open', color: '#ef4444' },
    { name: 'Investigasi', kind: 'open', color: '#f59e0b' },
    { name: 'Penggantian/servis', kind: 'open', color: '#8b5cf6' },
    { name: 'Selesai', kind: 'won', color: '#10b981' },
    { name: 'Ditolak', kind: 'lost', color: '#64748b' },
  ],
};

function PipelineModal({ pipeline, onClose, onCreated }: { pipeline: Pipeline | null; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState(pipeline?.name ?? '');
  const [stages, setStages] = useState<(Omit<Stage, 'id'> & { id?: string })[]>(pipeline?.stages ?? PRESETS['Repeat Order']!);
  const save = useMutation({
    mutationFn: () => (pipeline ? api(`/pipelines/${pipeline.id}`, { method: 'PUT', body: { name, stages } }) : api<{ id: string }>('/pipelines', { body: { name, stages } })),
    onSuccess: (r) => (useUi.getState().toast('Tersimpan', 'info'), !pipeline && r && onCreated((r as { id: string }).id), onClose()),
    onError: toastError,
  });
  const del = useMutation({ mutationFn: () => api(`/pipelines/${pipeline!.id}`, { method: 'DELETE' }), onSuccess: onClose, onError: toastError });
  return (
    <Modal title={pipeline ? `Atur pipeline "${pipeline.name}"` : 'Pipeline baru'} onClose={onClose}>
      <div className="space-y-3">
        <input className="input" placeholder="Nama pipeline" value={name} onChange={(e) => setName(e.target.value)} />
        {!pipeline && <div className="flex gap-1 text-xs">Contoh: {Object.keys(PRESETS).map((k) => <button key={k} className="rounded bg-slate-100 px-2 py-0.5" onClick={() => (setName(k), setStages(PRESETS[k]!))}>{k}</button>)}</div>}
        {stages.map((s, i) => (
          <div key={s.id ?? i} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
            <input type="color" value={s.color} onChange={(e) => setStages(stages.map((x, j) => (j === i ? { ...x, color: e.target.value } : x)))} />
            <input className="input flex-1 py-1 max-sm:basis-[calc(100%-4rem)]" value={s.name} onChange={(e) => setStages(stages.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
            <select className="input w-28 py-1" value={s.kind} onChange={(e) => setStages(stages.map((x, j) => (j === i ? { ...x, kind: e.target.value as Stage['kind'] } : x)))}><option value="open">Berjalan</option><option value="won">Menang</option><option value="lost">Kalah</option></select>
            <button className="text-slate-400 hover:text-red-600" onClick={() => setStages(stages.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
          </div>
        ))}
        <button className="btn-ghost text-xs" onClick={() => setStages([...stages, { name: 'Tahap baru', kind: 'open', color: '#64748b' }])}><Plus size={12} /> Tahap</button>
        <div className="flex gap-2">
          {pipeline && !pipeline.isDefault && <button className="btn-danger" onClick={() => confirm('Hapus pipeline ini?') && del.mutate()}><Trash2 size={14} /></button>}
          <button className="btn-primary flex-1" disabled={!name.trim() || stages.length < 2 || stages.some((s) => !s.name.trim()) || save.isPending} onClick={() => save.mutate()}>Simpan</button>
        </div>
      </div>
    </Modal>
  );
}
