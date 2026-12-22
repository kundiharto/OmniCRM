import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, LifeBuoy, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { TICKET_CATEGORIES, TICKET_PRIORITIES, TICKET_PRIORITY_LABEL, TICKET_STATUSES, TICKET_STATUS_LABEL, type TicketPriority, type TicketStatus } from '@omni/shared';
import { Empty, ListSkeleton, Modal } from '../components/ui';
import { api, can, type Me } from '../lib/api';
import { relativeTime } from '../lib/format';
import { toastError, useUi } from '../lib/store';

interface Ticket { id: string; number: string; title: string; description: string | null; category: string; priority: TicketPriority; status: TicketStatus; assigneeId: string | null; assigneeName: string | null; contactName: string | null; conversationId: string | null; dueAt: string | null; overdue: boolean; source: string; createdAt: string }
interface Detail extends Ticket { events: { id: string; type: string; actorName: string | null; data: Record<string, any>; createdAt: string }[] }
interface Summary { active: number; overdue: number; mine: number; unassigned: number; resolved: number }
const PRIO_TONE: Record<TicketPriority, string> = { normal: 'tone-slate', high: 'tone-amber', urgent: 'tone-red' };
const STATUS_TONE: Record<TicketStatus, string> = { open: 'tone-indigo', in_progress: 'tone-sky', waiting: 'tone-amber', resolved: 'tone-emerald', closed: 'tone-slate' };
const FILTERS = [['active', 'Aktif'], ['mine', 'Milik saya'], ['resolved', 'Selesai'], ['closed', 'Ditutup'], ['all', 'Semua']] as const;

function eventText(e: Detail['events'][number]) {
  const d = e.data;
  if (e.type === 'created') return d.source === 'auto' ? 'Dibuat otomatis dari percakapan' : 'Tiket dibuat';
  if (e.type === 'status') return `Status: ${TICKET_STATUS_LABEL[d.from as TicketStatus] ?? d.from} → ${TICKET_STATUS_LABEL[d.to as TicketStatus] ?? d.to}`;
  if (e.type === 'priority') return `Prioritas: ${TICKET_PRIORITY_LABEL[d.from as TicketPriority] ?? d.from} → ${TICKET_PRIORITY_LABEL[d.to as TicketPriority] ?? d.to}`;
  if (e.type === 'assign') return d.to ? `Ditugaskan ke ${d.to}` : 'Penanggung jawab dilepas';
  return String(d.text ?? '');
}

/** Tiket & komplain (ADR-0038). */
export function TicketsPage({ me }: { me: Me }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('active');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const manage = can(me, 'tickets.manage');
  const qs = new URLSearchParams({ ...(filter === 'mine' ? { status: 'active', mine: 'true' } : filter === 'all' ? {} : { status: filter }), ...(search ? { q: search } : {}) }).toString();
  const list = useQuery({ queryKey: ['tickets', qs], queryFn: () => api<Ticket[]>(`/tickets?${qs}`) });
  const sum = useQuery({ queryKey: ['tickets-summary'], queryFn: () => api<Summary>('/tickets/summary') });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['tickets'] }); void qc.invalidateQueries({ queryKey: ['tickets-summary'] }); void qc.invalidateQueries({ queryKey: ['ticket'] }); };
  return (
    <div className="scroll-thin h-full overflow-y-auto bg-slate-50">
      <div className="page mx-auto max-w-5xl">
        <div className="mb-4 flex items-center gap-3">
          <LifeBuoy className="text-indigo-500" />
          <div className="min-w-0 flex-1"><h1 className="text-xl font-semibold">Tiket & komplain</h1><p className="text-sm text-slate-500">Komplain terdeteksi otomatis dari chat; lacak sampai selesai dengan batas waktu dan riwayat.</p></div>
          {manage && <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> Tiket</button>}
        </div>
        {sum.data && (
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            {([['Aktif', sum.data.active], ['Terlambat', sum.data.overdue], ['Milik saya', sum.data.mine], ['Belum ditugaskan', sum.data.unassigned]] as const).map(([l, v]) => <div key={l} className="card p-3"><div className="text-xs text-slate-500">{l}</div><div className={`text-xl font-semibold tabular-nums ${l === 'Terlambat' && v ? 'text-red-600' : ''}`}>{v}</div></div>)}
          </div>
        )}
        <div className="mb-3 flex flex-wrap items-center gap-1">
          {FILTERS.map(([k, l]) => <button key={k} className={filter === k ? 'chip-on' : 'chip-off'} onClick={() => setFilter(k)}>{l}</button>)}
          <input className="input ml-auto w-full py-1 text-xs sm:w-56" placeholder="Cari nomor, judul, pelanggan…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {!list.data ? <ListSkeleton /> : list.data.length === 0 ? (
          <Empty icon={<LifeBuoy size={36} />} title="Tidak ada tiket" hint="Pesan berisi keluhan, refund, atau barang bermasalah akan otomatis dibuatkan tiket." />
        ) : (
          <div className="card divide-y divide-slate-100">
            {list.data.map((t) => (
              <button key={t.id} type="button" onClick={() => setOpen(t.id)} className="flex w-full flex-wrap items-center gap-2 px-4 py-3 text-left hover:bg-slate-50">
                <span className="w-20 shrink-0 font-mono text-xs text-slate-400">{t.number}</span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{t.title}</span>
                <span className={`badge ${PRIO_TONE[t.priority]}`}>{TICKET_PRIORITY_LABEL[t.priority]}</span>
                <span className={`badge ${STATUS_TONE[t.status]}`}>{TICKET_STATUS_LABEL[t.status]}</span>
                {t.overdue && <span className="badge tone-red"><AlertTriangle size={11} /> Terlambat</span>}
                <span className="w-full text-xs text-slate-500 sm:w-auto">{t.contactName ?? 'Tanpa kontak'} · {t.assigneeName ?? 'Belum ditugaskan'} · {relativeTime(t.createdAt)}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {open && <TicketModal id={open} me={me} onClose={() => setOpen(null)} onChanged={refresh} />}
      {creating && <NewTicketModal me={me} onClose={() => setCreating(false)} onDone={() => (setCreating(false), refresh())} />}
    </div>
  );
}

function TicketModal({ id, me, onClose, onChanged }: { id: string; me: Me; onClose: () => void; onChanged: () => void }) {
  const q = useQuery({ queryKey: ['ticket', id], queryFn: () => api<Detail>(`/tickets/${id}`) });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<{ id: string; name: string }[]>('/users') });
  const [comment, setComment] = useState('');
  const manage = can(me, 'tickets.manage');
  const patch = useMutation({ mutationFn: (b: Record<string, unknown>) => api(`/tickets/${id}`, { method: 'PATCH', body: b }), onSuccess: onChanged, onError: toastError });
  const add = useMutation({ mutationFn: () => api(`/tickets/${id}/comments`, { body: { text: comment } }), onSuccess: () => { setComment(''); onChanged(); }, onError: toastError });
  const t = q.data;
  return (
    <Modal title={t ? `${t.number} · ${t.title}` : 'Tiket'} onClose={onClose} width="max-w-xl">
      {!t ? <p className="text-sm text-slate-500">Memuat…</p> : (
        <div className="space-y-3 text-sm">
          {t.description && <p className="rounded-md bg-slate-50 p-2 text-slate-600 [overflow-wrap:anywhere]">{t.description}</p>}
          <div className="grid gap-2 sm:grid-cols-3">
            <div><label className="label">Status</label><select className="input" disabled={!manage} value={t.status} onChange={(e) => patch.mutate({ status: e.target.value })}>{TICKET_STATUSES.map((s) => <option key={s} value={s}>{TICKET_STATUS_LABEL[s]}</option>)}</select></div>
            <div><label className="label">Prioritas</label><select className="input" disabled={!manage} value={t.priority} onChange={(e) => patch.mutate({ priority: e.target.value })}>{TICKET_PRIORITIES.map((s) => <option key={s} value={s}>{TICKET_PRIORITY_LABEL[s]}</option>)}</select></div>
            <div><label className="label">Penanggung jawab</label><select className="input" disabled={!manage} value={t.assigneeId ?? ''} onChange={(e) => patch.mutate({ assigneeId: e.target.value || null })}><option value="">— belum —</option>{users.data?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
            {t.dueAt && <span className={t.overdue ? 'text-red-600' : ''}>Batas: {new Date(t.dueAt).toLocaleString('id-ID')}</span>}
            {t.conversationId && <Link className="text-indigo-600" to={`/inbox/${t.conversationId}`}>Buka percakapan</Link>}
            {t.contactName && <span>Pelanggan: {t.contactName}</span>}
          </div>
          {manage && (
            <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), comment.trim() && add.mutate())}>
              <input className="input flex-1" placeholder="Tambah catatan…" value={comment} maxLength={2000} onChange={(e) => setComment(e.target.value)} />
              <button className="btn-outline" disabled={add.isPending || !comment.trim()}>Kirim</button>
            </form>
          )}
          <ol className="space-y-2 border-l border-slate-200 pl-3">
            {t.events.map((e) => <li key={e.id} className="text-xs"><div className="text-slate-700 [overflow-wrap:anywhere]">{eventText(e)}</div><div className="text-slate-400">{e.actorName ?? 'Sistem'} · {relativeTime(e.createdAt)}</div></li>)}
          </ol>
        </div>
      )}
    </Modal>
  );
}

export function NewTicketModal({ me, conversationId, onClose, onDone }: { me: Me; conversationId?: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: '', description: '', category: 'komplain', priority: 'normal' });
  const create = useMutation({ mutationFn: () => api('/tickets', { body: { ...f, ...(conversationId ? { conversationId } : {}) } }), onSuccess: () => { useUi.getState().toast('Tiket dibuat', 'info'); onDone(); }, onError: toastError });
  void me;
  return (
    <Modal title="Tiket baru" onClose={onClose}>
      <div className="space-y-3 text-sm">
        <div><label className="label">Judul</label><input className="input" value={f.title} maxLength={200} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus /></div>
        <div><label className="label">Keterangan</label><textarea className="input min-h-20" value={f.description} maxLength={2000} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
        <div className="grid grid-cols-2 gap-2">
          <div><label className="label">Kategori</label><select className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{TICKET_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></div>
          <div><label className="label">Prioritas</label><select className="input" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{TICKET_PRIORITIES.map((p) => <option key={p} value={p}>{TICKET_PRIORITY_LABEL[p]}</option>)}</select></div>
        </div>
        <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={onClose}>Batal</button><button className="btn-primary" disabled={create.isPending || f.title.trim().length < 3} onClick={() => create.mutate()}>Buat tiket</button></div>
      </div>
    </Modal>
  );
}
