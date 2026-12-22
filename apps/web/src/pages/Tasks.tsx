import { useMutation, useQuery } from '@tanstack/react-query';
import { ListTodo, Plus, SlidersHorizontal, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { TASK_PRIORITIES, TASK_TYPES, parseQuickTask, type TaskTab } from '@omni/shared';
import { AiButton, DetectTasksModal, PlanDayModal, SplitTaskModal, useAiAllowed } from '../components/AiAssist';
import { useContactChat } from '../components/ContactActions';
import { TaskCard } from '../components/TaskCard';
import { TaskModal, WaitingModal, useTaskRefresh } from '../components/TaskModals';
import { Empty, ListSkeleton } from '../components/ui';
import { api, can, type Me, type Task, type TeamUser } from '../lib/api';
import { toastError } from '../lib/store';
import { useDeepLink } from '../components/ActionHint';

type View = TaskTab | 'all' | 'done';
const VIEWS: { key: View; label: string; empty: string }[] = [
  { key: 'focus', label: 'Fokus Hari Ini', empty: 'Tidak ada yang mendesak hari ini' },
  { key: 'waiting', label: 'Menunggu Balasan', empty: 'Tidak ada tugas yang menunggu pihak lain' },
  { key: 'attention', label: 'Perlu Perhatian', empty: 'Tidak ada tugas terlewat atau berulang kali ditunda' },
  { key: 'backlog', label: 'Tanpa Jadwal / Backlog', empty: 'Backlog kosong' },
  { key: 'all', label: 'Semua Aktif', empty: 'Tidak ada tugas aktif' },
  { key: 'done', label: 'Selesai', empty: 'Belum ada tugas selesai' },
];

const GROUPS = { none: 'Tanpa kelompok', contact: 'Kontak / Perusahaan', type: 'Jenis aksi', area: 'Area / Kota' } as const;
type GroupBy = keyof typeof GROUPS;

function timeBucket(t: Task) {
  if (!t.dueAt) return 'Tanpa tenggat';
  const due = new Date(t.dueAt);
  const now = new Date();
  if (due < now) return 'Terlambat';
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  return due <= end ? 'Hari ini' : 'Mendatang';
}
const TIME_ORDER = ['Terlambat', 'Hari ini', 'Mendatang', 'Tanpa tenggat'];

function grouped(items: Task[], by: GroupBy, view: View): { name: string; items: Task[] }[] {
  const key =
    by === 'contact' ? (t: Task) => t.companyName || t.contactName || 'Tanpa kontak'
    : by === 'type' ? (t: Task) => (t.type ? TASK_TYPES[t.type] : 'Lainnya')
    : by === 'area' ? (t: Task) => t.contactCity || 'Area belum diketahui'
    : view === 'all' ? timeBucket
    : () => '';
  const map = new Map<string, Task[]>();
  for (const t of items) map.set(key(t), [...(map.get(key(t)) ?? []), t]);
  const out = [...map].map(([name, list]) => ({ name, items: list }));
  return by === 'none' && view === 'all' ? out.sort((a, b) => TIME_ORDER.indexOf(a.name) - TIME_ORDER.indexOf(b.name)) : out;
}

export function TasksPage({ me }: { me: Me }) {
  // Tautan dari notifikasi: /tasks?id=… menyorot & menggulir ke tugasnya
  const highlight = useSearchParams()[0].get('id');
  const [view, setView] = useState<View>(highlight ? 'all' : 'focus');
  useEffect(() => {
    if (highlight) setView('all');
  }, [highlight]);
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [groupBy, setGroupBy] = useState<GroupBy>('none');
  const [editing, setEditing] = useState<Task | 'new' | null>(null);
  useDeepLink('new-task', () => can(me, 'tasks.create') && setEditing('new'));
  const [waiting, setWaiting] = useState<Task | null>(null);
  const [splitting, setSplitting] = useState<Task | null>(null);
  const [ai, setAi] = useState<'detect' | 'plan' | null>(null);
  const aiAllowed = useAiAllowed();
  const chat = useContactChat(me);
  const manager = can(me, 'tasks.view_all');

  const openList = useQuery({ queryKey: ['tasks', scope, 'smart'], queryFn: () => api<Task[]>(`/tasks?scope=${scope}&sort=smart`), refetchInterval: 60_000 });
  const doneList = useQuery({ queryKey: ['tasks', scope, 'done'], queryFn: () => api<Task[]>(`/tasks?scope=${scope}&status=done`), enabled: view === 'done' });
  const all = openList.data ?? [];
  const items = view === 'done' ? (doneList.data ?? []) : view === 'all' ? all : all.filter((t) => t.tabs?.includes(view));
  const current = VIEWS.find((v) => v.key === view)!;
  const loaded = view === 'done' ? doneList.isSuccess : openList.isSuccess;

  return (
    <div className="scroll-thin h-full overflow-y-auto bg-slate-50">
      <div className="page mx-auto max-w-3xl">
        <div className="mb-3 flex flex-wrap items-center gap-2 md:gap-3">
          <h1 className="text-xl font-semibold">Tugas & tindak lanjut</h1>
          <div className="ml-auto flex items-center gap-2">
            {manager && (
              <select className="input w-36 py-1 text-xs" aria-label="Cakupan tugas" value={scope} onChange={(e) => setScope(e.target.value as 'mine' | 'all')}>
                <option value="mine">Milik saya</option>
                <option value="all">Seluruh tim</option>
              </select>
            )}
            {can(me, 'tasks.create') && <button className="btn-primary text-xs" onClick={() => setEditing('new')}><Plus size={14} /> Tugas baru</button>}
          </div>
        </div>

        {can(me, 'tasks.create') && <QuickCapture me={me} />}
        {aiAllowed && (
          <div className="mb-3 flex flex-wrap gap-2">
            {can(me, 'tasks.create') && <AiButton onClick={() => setAi('detect')}>Deteksi rencana kerja</AiButton>}
            {all.filter((t) => t.tabs?.includes('focus') && t.assigneeId === me.id).length >= 2 && <AiButton onClick={() => setAi('plan')}>Susun rencana hari ini</AiButton>}
          </div>
        )}

        <nav className="no-scrollbar mb-3 flex gap-1 overflow-x-auto border-b border-slate-200 md:flex-wrap" aria-label="Tab tugas">
          {VIEWS.map((v) => {
            const n = v.key === 'done' ? 0 : v.key === 'all' ? all.length : all.filter((t) => t.tabs?.includes(v.key as TaskTab)).length;
            return (
              <button key={v.key} type="button" onClick={() => setView(v.key)} aria-current={view === v.key ? 'page' : undefined}
                className={`flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-2 text-xs font-medium ${view === v.key ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
                {v.label}
                {n > 0 && <span className={`rounded-full px-1.5 text-[10px] ${v.key === 'attention' ? 'tone-red' : view === v.key ? 'bg-indigo-100' : 'bg-slate-100'}`}>{n}</span>}
              </button>
            );
          })}
        </nav>

        <label className="mb-3 flex items-center justify-end gap-2 text-xs text-slate-500">
          <SlidersHorizontal size={13} /> Kelompokkan
          <select className="rounded-lg border border-slate-200 bg-white px-2 py-1" value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)}>
            {Object.entries(GROUPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>

        {view === 'focus' && <Suggestions me={me} />}

        {!loaded && !(view === 'done' ? doneList : openList).isError && <div className="card"><ListSkeleton rows={4} /></div>}
        {loaded && items.length === 0 && <Empty icon={<ListTodo size={40} />} title={current.empty} actions={view === 'done' ? undefined : [{ label: 'Buat tugas', onClick: () => setEditing('new'), perm: 'tasks.create' }, ...(view !== 'all' ? [{ label: 'Lihat semua tugas', onClick: () => setView('all') }] : [])]} />}
        {grouped(items, groupBy, view).map((g) => (
          <section key={g.name || 'semua'} className="mb-5">
            {g.name && <h3 className={`mb-2 text-xs font-semibold uppercase tracking-wide ${g.name === 'Terlambat' ? 'text-red-600' : 'text-slate-400'}`}>{g.name} · {g.items.length}</h3>}
            <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
              {g.items.map((t) => <TaskCard key={t.id} t={t} me={me} chat={chat} highlight={t.id === highlight} showAssignee={scope === 'all'} onEdit={setEditing} onWait={setWaiting} onSplit={aiAllowed && can(me, 'tasks.create') ? setSplitting : undefined} />)}
            </div>
          </section>
        ))}
      </div>
      {editing && <TaskModal task={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      {waiting && <WaitingModal task={waiting} onClose={() => setWaiting(null)} />}
      {chat.modal}
      {ai === 'detect' && <DetectTasksModal onClose={() => setAi(null)} />}
      {ai === 'plan' && <PlanDayModal onClose={() => setAi(null)} />}
      {splitting && <SplitTaskModal task={splitting} onClose={() => setSplitting(null)} />}
    </div>
  );
}

/** "Kirim revisi penawaran @Andi #sales !tinggi besok 10:00" */
function QuickCapture({ me }: { me: Me }) {
  const refresh = useTaskRefresh();
  const [line, setLine] = useState('');
  const [typed, setTyped] = useState('');
  const [picked, setPicked] = useState<{ id: string; name: string | null } | null>(null);
  const [assignee, setAssignee] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setTyped(line), 350);
    return () => clearTimeout(t);
  }, [line]);
  const utcOffsetMinutes = -new Date().getTimezoneOffset();
  const parsed = parseQuickTask(line, { now: new Date(), utcOffsetMinutes });
  const mention = parseQuickTask(typed, { now: new Date(), utcOffsetMinutes }).mention;
  useEffect(() => setPicked(null), [mention]);
  const lookup = useQuery({
    queryKey: ['task-mention', mention],
    queryFn: () => api<{ contactId: string | null; candidates: { id: string; name: string | null }[] }>('/tasks/quick', { body: { line: `x @"${mention}"`, dryRun: true } }),
    enabled: !!mention,
  });
  const candidates = parsed.mention ? (lookup.data?.candidates ?? []) : [];
  const contact = picked ?? candidates.find((c) => c.id === lookup.data?.contactId) ?? null;
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<TeamUser[]>('/users'), enabled: can(me, 'tasks.view_all') });
  const add = useMutation({
    mutationFn: () => api('/tasks/quick', { body: { line, utcOffsetMinutes, ...(contact ? { contactId: contact.id } : {}), ...(assignee ? { assigneeId: assignee } : {}) } }),
    onSuccess: () => (setLine(''), setPicked(null), refresh()),
    onError: toastError,
  });
  const chip = 'rounded bg-slate-100 px-1.5 py-0.5';
  return (
    <div className="mb-4 rounded-2xl bg-slate-50 p-3">
      <form className="flex flex-wrap gap-2" onSubmit={(e) => (e.preventDefault(), parsed.title && add.mutate())}>
        <div className="relative min-w-0 flex-1 basis-full">
          <Zap size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-indigo-400" />
          <input className="input pl-9" aria-label="Tugas cepat" placeholder="Kirim revisi penawaran @Andi #sales !tinggi besok 10:00 ↵" value={line} onChange={(e) => setLine(e.target.value)} />
        </div>
        {can(me, 'tasks.view_all') && line.trim() && (
          <select className="input w-40 py-1 text-xs" aria-label="Untuk" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">Untuk saya</option>
            {users.data?.filter((u) => u.active && u.id !== me.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        )}
        {line.trim() && <button className="btn-primary ml-auto py-1 text-xs" disabled={!parsed.title || add.isPending}><Plus size={14} /> Tambah</button>}
      </form>
      {line.trim() && (
        <div className="mt-2 flex flex-wrap items-center gap-1 text-[11px] text-slate-600">
          <span className={chip}>Judul: <b>{parsed.title || '—'}</b></span>
          {parsed.dueAt && <span className={chip}>⏰ {new Date(parsed.dueAt).toLocaleString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>}
          {parsed.priority !== 'normal' && <span className={chip}>Prioritas {TASK_PRIORITIES[parsed.priority]}</span>}
          {parsed.type && <span className={chip}>{TASK_TYPES[parsed.type]}</span>}
          {parsed.tags.map((t) => <span key={t} className="rounded bg-indigo-50 px-1.5 py-0.5 text-indigo-700">#{t}</span>)}
          {contact && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-800">👤 {contact.name}</span>}
          {parsed.mention && !contact && candidates.length > 1 && (
            <>
              <span className="text-amber-700">Pilih kontak:</span>
              {candidates.map((c) => <button type="button" key={c.id} className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-900 underline" onClick={() => setPicked(c)}>{c.name}</button>)}
            </>
          )}
          {parsed.mention && !contact && lookup.isSuccess && !candidates.length && <span className="text-amber-700">Kontak “{parsed.mention}” tidak ditemukan; tugas dibuat tanpa kontak.</span>}
        </div>
      )}
    </div>
  );
}

/** Antrean saran follow-up (Kontak → Tugas): dibuat hanya bila disetujui. */
function Suggestions({ me }: { me: Me }) {
  const refresh = useTaskRefresh();
  const [all, setAll] = useState(false);
  const data = useQuery({ queryKey: ['task-suggestions'], queryFn: () => api<{ contactId: string; title: string }[]>('/smart-crm/suggestions'), enabled: can(me, 'contacts.view') && can(me, 'tasks.create') });
  const act = useMutation({
    mutationFn: (p: { contactId: string; action: 'create' | 'dismiss' }) => api(`/smart-crm/suggestions/${p.contactId}`, { body: { action: p.action } }),
    onSuccess: refresh,
    onError: toastError,
  });
  if (!data.data?.length) return null;
  return (
    <section className="mb-4 rounded-2xl bg-indigo-50/60 p-3" aria-label="Saran follow-up">
      <h3 className="mb-1 text-xs font-semibold text-indigo-900">Saran follow-up · {data.data.length}</h3>
      {data.data.slice(0, all ? 50 : 3).map((s) => (
        <div key={s.contactId} className="flex flex-wrap items-center gap-2 py-1 text-sm">
          <span className="min-w-0 flex-1 truncate">{s.title}</span>
          <button className="btn-outline px-2 py-1 text-xs" disabled={act.isPending} onClick={() => act.mutate({ contactId: s.contactId, action: 'create' })}>Buat tugas</button>
          <button className="btn-ghost px-2 py-1 text-xs" disabled={act.isPending} onClick={() => act.mutate({ contactId: s.contactId, action: 'dismiss' })}>Abaikan</button>
        </div>
      ))}
      {data.data.length > 3 && <button className="text-xs text-indigo-700 underline" onClick={() => setAll((v) => !v)}>{all ? 'Ringkas' : `Lihat semua (${data.data.length})`}</button>}
    </section>
  );
}
