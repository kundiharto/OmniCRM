/** Form tugas & "menunggu balasan" (ADR-0031) — dipakai halaman Tugas, detail kontak, chat, pesanan, dan deal. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, X } from 'lucide-react';
import { useState } from 'react';
import { COMMUNICATION_TASK_TYPES, TASK_PRIORITIES, TASK_TYPES, nextAtHour, timezoneOfRegion, type TaskType } from '@omni/shared';
import { api, can, type ContactRow, type Me, type Task, type TeamUser } from '../lib/api';
import { displayName } from '../lib/format';
import { toastError, useUi } from '../lib/store';
import { Modal } from './ui';

/** Nilai <input type="datetime-local"> dalam jam perangkat. */
export const toLocalInput = (iso: string | Date | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function useTaskRefresh() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['tasks'] });
    void qc.invalidateQueries({ queryKey: ['task-suggestions'] });
    void qc.invalidateQueries({ queryKey: ['contacts'] });
    void qc.invalidateQueries({ queryKey: ['contact'] });
  };
}

export interface TaskDefaults {
  title?: string;
  contactId?: string;
  contactName?: string | null;
  conversationId?: string;
  sourceKind?: 'order' | 'deal';
  sourceId?: string;
  type?: TaskType;
}

function ContactPicker({ value, name, locked, onPick }: { value: string; name: string; locked?: boolean; onPick: (id: string, name: string) => void }) {
  const [q, setQ] = useState('');
  const results = useQuery({ queryKey: ['contacts', 'task-picker', q], queryFn: () => api<{ items: ContactRow[] }>(`/contacts?q=${encodeURIComponent(q)}`), enabled: q.trim().length >= 2 });
  if (value) {
    return (
      <p className="flex items-center gap-2 text-sm">
        <span className="min-w-0 truncate rounded-full bg-indigo-50 px-2.5 py-1 text-indigo-800">{name || 'Kontak terpilih'}</span>
        {!locked && <button type="button" className="text-slate-400 hover:text-red-600" aria-label="Lepas kontak" onClick={() => onPick('', '')}><X size={14} /></button>}
      </p>
    );
  }
  return (
    <div className="relative">
      <input className="input" aria-label="Cari kontak" placeholder="Cari kontak… (opsional)" value={q} onChange={(e) => setQ(e.target.value)} />
      {q.trim().length >= 2 && !!results.data?.items.length && (
        <div className="absolute inset-x-0 z-10 mt-1 max-h-44 overflow-y-auto rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
          {results.data.items.slice(0, 8).map((c) => (
            <button type="button" key={c.id} className="block w-full truncate px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={() => (setQ(''), onPick(c.id, displayName(c)))}>{displayName(c)}{c.company ? ` · ${c.company}` : ''}</button>
          ))}
        </div>
      )}
    </div>
  );
}

export function TaskModal({ task, defaults = {}, onClose }: { task?: Task; defaults?: TaskDefaults; onClose: () => void }) {
  const qc = useQueryClient();
  const refresh = useTaskRefresh();
  const me = qc.getQueryData<Me>(['me']);
  const manager = can(me, 'tasks.view_all');
  const initial = {
    title: task?.title ?? defaults.title ?? '',
    due: toLocalInput(task?.dueAt),
    start: toLocalInput(task?.scheduledStart),
    end: toLocalInput(task?.scheduledEnd),
    type: (task?.type ?? defaults.type ?? '') as string,
    priority: (task?.priority ?? 'normal') as string,
    tags: (task?.tags ?? []).join(', '),
    assigneeId: task?.assigneeId ?? '',
    notes: task?.notes ?? '',
    contactId: task?.contactId ?? defaults.contactId ?? '',
    contactName: task?.contactName ?? defaults.contactName ?? '',
    blockedByTaskId: task?.blockedByTaskId ?? '',
    repeat: task?.recurrence?.mode ?? '',
    every: String(task?.recurrence?.every ?? 7),
    unit: task?.recurrence?.unit ?? 'day',
  };
  const [f, setF] = useState(initial);
  const set = (k: keyof typeof initial) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<TeamUser[]>('/users'), enabled: manager });
  const others = useQuery({ queryKey: ['tasks', 'blockers', manager], queryFn: () => api<Task[]>(`/tasks?scope=${manager ? 'all' : 'mine'}`) });
  // Rekomendasi jam pengingat untuk tugas komunikasi: zona waktu & jam responsif kontak
  const communication = !!f.contactId && COMMUNICATION_TASK_TYPES.includes(f.type as TaskType);
  const best = useQuery({
    queryKey: ['contact', f.contactId, 'best-time'],
    queryFn: () => api<{ hour: number; timezone: string; basis: string }>(`/contacts/${f.contactId}/best-time`),
    enabled: communication,
    retry: false,
  });
  const zoneLabel = (iana: string) => ['32', '51', '81'].map((c) => timezoneOfRegion(c)!).find((z) => z.iana === iana)?.label ?? iana;

  const save = useMutation({
    mutationFn: () => {
      const common = {
        title: f.title.trim(),
        type: f.type || null,
        priority: f.priority,
        tags: f.tags.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean).slice(0, 10),
        recurrence: f.repeat ? { mode: f.repeat, every: Math.max(1, Number(f.every) || 1), unit: f.unit } : null,
        blockedByTaskId: f.blockedByTaskId || null,
      };
      const dueAt = f.due ? new Date(f.due).toISOString() : null;
      if (!!f.start !== !!f.end) throw new Error('Isi jam mulai dan jam selesai sekaligus, atau kosongkan keduanya');
      const schedule = f.start && f.end ? { start: new Date(f.start).toISOString(), end: new Date(f.end).toISOString() } : null;
      if (task) {
        return api(`/tasks/${task.id}`, {
          method: 'PATCH',
          body: {
            ...common,
            notes: f.notes || null,
            // Tenggat hanya dikirim bila diubah, agar pengingat tidak diulang
            ...(f.due !== initial.due ? { dueAt } : {}),
            ...(f.start !== initial.start || f.end !== initial.end ? { schedule } : {}),
            ...(f.assigneeId !== initial.assigneeId ? { assigneeId: f.assigneeId || null } : {}),
            ...(f.contactId !== initial.contactId ? { contactId: f.contactId || null } : {}),
          },
        });
      }
      return api('/tasks', {
        body: {
          ...common,
          blockedByTaskId: common.blockedByTaskId ?? undefined,
          ...(f.notes ? { notes: f.notes } : {}),
          ...(dueAt ? { dueAt } : {}),
          ...(schedule ? { schedule } : {}),
          ...(f.assigneeId ? { assigneeId: f.assigneeId } : {}),
          ...(f.contactId ? { contactId: f.contactId } : {}),
          ...(defaults.conversationId ? { conversationId: defaults.conversationId } : {}),
          ...(defaults.sourceKind ? { sourceKind: defaults.sourceKind, sourceId: defaults.sourceId } : {}),
        },
      });
    },
    onSuccess: () => {
      refresh();
      if (!task) useUi.getState().toast('Tugas dibuat', 'info');
      onClose();
    },
    onError: toastError,
  });

  return (
    <Modal title={task ? 'Ubah tugas' : 'Tugas baru'} onClose={onClose} width="max-w-lg">
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), f.title.trim() && save.mutate())}>
        <label className="block"><span className="label">Judul</span><input className="input" value={f.title} onChange={set('title')} required autoFocus /></label>
        <div><span className="label">Kontak</span><ContactPicker value={f.contactId} name={f.contactName} locked={!!defaults.contactId} onPick={(contactId, contactName) => setF({ ...f, contactId, contactName })} /></div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="label">Jenis aksi</span>
            <select className="input" value={f.type} onChange={set('type')}>
              <option value="">—</option>
              {Object.entries(TASK_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="label">Prioritas</span>
            <select className="input" value={f.priority} onChange={set('priority')}>
              {Object.entries(TASK_PRIORITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
        </div>
        <label className="block"><span className="label">Tenggat</span><input type="datetime-local" className="input" value={f.due} onChange={set('due')} /></label>
        <fieldset>
          <legend className="label">Jam pengerjaan (opsional — menutup slot booking Anda)</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <input type="datetime-local" className="input" aria-label="Mulai dikerjakan" value={f.start} onChange={set('start')} />
            <input type="datetime-local" className="input" aria-label="Selesai dikerjakan" value={f.end} min={f.start} onChange={set('end')} />
          </div>
        </fieldset>
        {communication && best.data && (
          <button type="button" className="inline-flex items-center gap-1.5 rounded-lg bg-sky-50 px-2.5 py-1.5 text-left text-xs text-sky-800 hover:bg-sky-100"
            onClick={() => setF({ ...f, due: toLocalInput(nextAtHour(best.data.hour, best.data.timezone, new Date())) })}>
            <Clock size={13} className="shrink-0" /> Pakai jam {String(best.data.hour).padStart(2, '0')}.00 {zoneLabel(best.data.timezone)} ({best.data.basis === 'riwayat' ? 'paling responsif' : best.data.basis === 'preferensi' ? 'pilihan kontak' : 'jam kerja kontak'})
          </button>
        )}
        {manager && (
          <label className="block">
            <span className="label">Penanggung jawab</span>
            <select className="input" value={f.assigneeId} onChange={set('assigneeId')}>
              <option value="">{task ? 'Tanpa penanggung jawab' : 'Saya'}</option>
              {users.data?.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </label>
        )}
        <label className="block"><span className="label">Tag (pisah koma)</span><input className="input" value={f.tags} onChange={set('tags')} /></label>
        <label className="block">
          <span className="label">Baru muncul setelah tugas ini selesai</span>
          <select className="input" value={f.blockedByTaskId} onChange={set('blockedByTaskId')}>
            <option value="">— tidak bergantung —</option>
            {others.data?.filter((t) => t.id !== task?.id).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
        </label>
        <div>
          <label className="label" htmlFor="task-repeat">Pengulangan</label>
          <select id="task-repeat" className="input" value={f.repeat} onChange={set('repeat')}>
            <option value="">Tidak berulang</option>
            <option value="after_completion">Sekian waktu setelah diselesaikan</option>
            <option value="schedule">Sesuai jadwal kalender</option>
          </select>
          {f.repeat && (
            <div className="mt-1.5 flex items-center gap-2 text-sm">
              Setiap
              <input className="input w-20" type="number" min={1} max={365} aria-label="Selang pengulangan" value={f.every} onChange={set('every')} />
              <select className="input w-32" aria-label="Satuan" value={f.unit} onChange={set('unit')}>
                <option value="day">hari</option><option value="week">minggu</option><option value="month">bulan</option>
              </select>
            </div>
          )}
        </div>
        <label className="block"><span className="label">Catatan</span><textarea className="input" rows={3} value={f.notes} onChange={set('notes')} /></label>
        <button className="btn-primary w-full" disabled={!f.title.trim() || save.isPending}>Simpan</button>
      </form>
    </Modal>
  );
}

export function WaitingModal({ task, onClose }: { task: Task; onClose: () => void }) {
  const refresh = useTaskRefresh();
  const [label, setLabel] = useState(task.waitingOnLabel ?? task.contactName ?? '');
  const [until, setUntil] = useState(() => toLocalInput(task.waitingUntil ?? new Date(Date.now() + 2 * 86400_000)));
  const save = useMutation({
    mutationFn: () => {
      // Bila yang ditunggu adalah kontak tugas, simpan tautannya; selain itu nama PIC bebas
      const isContact = !!task.contactId && label.trim() === (task.contactName ?? '');
      return api(`/tasks/${task.id}`, { method: 'PATCH', body: { waiting: { ...(isContact ? { contactId: task.contactId } : {}), label: label.trim() || undefined, until: new Date(until).toISOString() } } });
    },
    onSuccess: () => (refresh(), onClose()),
    onError: toastError,
  });
  return (
    <Modal title="Menunggu pihak lain" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), until && save.mutate())}>
        <p className="text-xs text-slate-500">Tugas turun dari daftar kerja hari ini, lalu naik kembali bila lewat batas tanpa pembaruan.</p>
        <label className="block"><span className="label">Menunggu balasan dari</span><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Nama kontak atau PIC" /></label>
        <label className="block"><span className="label">Pantau sampai</span><input type="datetime-local" className="input" value={until} onChange={(e) => setUntil(e.target.value)} required /></label>
        <button className="btn-primary w-full" disabled={!until || save.isPending}>Simpan</button>
      </form>
    </Modal>
  );
}
