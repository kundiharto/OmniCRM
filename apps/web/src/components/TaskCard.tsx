/** Kartu tugas yang bisa dieksekusi (ADR-0031): tombol saluran, catatan penting kontak, status pintar. */
import { useMutation } from '@tanstack/react-query';
import { BellRing, CheckCircle2, Circle, Hourglass, Link2, Mail, MessageCircle, MoreHorizontal, Phone, Pin, Repeat, Sparkles, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import { SNOOZE_ALERT, TASK_PRIORITIES, TASK_TYPES } from '@omni/shared';
import { api, can, type Me, type Task } from '../lib/api';
import { toastError } from '../lib/store';
import type { useContactChat } from './ContactActions';
import { menuItem, Popover } from './layout';
import { useTaskRefresh } from './TaskModals';

const PRIORITY_STYLE: Record<string, string> = { urgent: 'tone-red', high: 'tone-orange', low: 'tone-slate' };
const when = (iso: string) => new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });

/** Tanggal baru dihitung dari hari ini, jam mengikuti tenggat lama (bawaan 09.00). */
function postpone(t: Task, days: number) {
  const d = new Date();
  const old = t.dueAt ? new Date(t.dueAt) : null;
  d.setDate(d.getDate() + days);
  d.setHours(old?.getHours() ?? 9, old?.getMinutes() ?? 0, 0, 0);
  return d.toISOString();
}

export function TaskCard({ t, me, chat, highlight, showAssignee, onEdit, onWait, onSplit }: {
  t: Task;
  me: Me;
  chat: ReturnType<typeof useContactChat>;
  highlight?: boolean;
  showAssignee?: boolean;
  onEdit: (t: Task) => void;
  onWait: (t: Task) => void;
  onSplit?: (t: Task) => void;
}) {
  const refresh = useTaskRefresh();
  const update = useMutation({ mutationFn: (body: Record<string, unknown>) => api(`/tasks/${t.id}`, { method: 'PATCH', body }), onSuccess: refresh, onError: toastError });
  const remove = useMutation({ mutationFn: () => api(`/tasks/${t.id}`, { method: 'DELETE' }), onSuccess: refresh, onError: toastError });
  const open = t.status === 'open';
  const editable = can(me, 'tasks.edit');
  const overdue = open && !!t.dueAt && new Date(t.dueAt) < new Date() && !t.waitingSince;
  const stuck = open && t.snoozeCount > SNOOZE_ALERT;
  const expired = open && !!t.waitingUntil && new Date(t.waitingUntil) <= new Date();
  const phone = t.contactPhone && !t.contactPhone.includes('•') ? t.contactPhone : null;
  const channel = t.contactPreferredChannel;
  const action = 'btn-outline px-2 py-1 text-xs';
  return (
    <div ref={highlight ? (el) => el?.scrollIntoView({ block: 'center' }) : undefined} className={`flex items-start gap-3 px-3 py-3 md:px-4 ${highlight ? 'bg-amber-50' : ''}`}>
      <button className="-m-2 shrink-0 p-2 text-slate-300 hover:text-emerald-600 disabled:opacity-40" aria-label={open ? 'Tandai selesai' : 'Buka kembali'} disabled={!editable || update.isPending}
        onClick={() => update.mutate({ status: open ? 'done' : 'open' })}>
        {t.status === 'done' ? <CheckCircle2 size={18} className="text-emerald-600" /> : <Circle size={18} />}
      </button>
      <div className="min-w-0 flex-1">
        <button type="button" className={`text-left text-sm [overflow-wrap:anywhere] ${t.status === 'done' ? 'text-slate-400 line-through' : 'font-medium text-slate-900'}`} onClick={() => editable && onEdit(t)}>{t.title}</button>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
          {t.priority && PRIORITY_STYLE[t.priority] && <span className={`rounded px-1.5 text-[11px] font-medium ${PRIORITY_STYLE[t.priority]}`}>{TASK_PRIORITIES[t.priority]}</span>}
          {t.type && <span className="rounded bg-slate-100 px-1.5 text-[11px]">{TASK_TYPES[t.type]}</span>}
          {t.sourceRef && (t.sourceUrl ? <a href={t.sourceUrl} target="_blank" rel="noreferrer" className="rounded bg-indigo-50 px-1.5 text-[11px] text-indigo-700 hover:underline" title="Buka sumber">{t.sourceSystem} · {t.sourceModel} #{t.sourceRef}</a> : <span className="rounded bg-slate-100 px-1.5 text-[11px]" title="Sumber tugas">{t.sourceSystem} · {t.sourceModel} #{t.sourceRef}</span>)}
          {t.dueAt && <span className={`inline-flex items-center gap-1 ${overdue ? 'text-red-600' : ''}`}><BellRing size={11} />{when(t.dueAt)}</span>}
          {t.recurrence && <span title="Berulang" className="inline-flex"><Repeat size={11} /></span>}
          {t.contactId && t.contactName && (
            <Link to={`/contacts?id=${t.contactId}`} className="inline-flex items-center gap-1 hover:text-indigo-600">
              👤 {t.contactName}{t.contactVip && <span className="rounded tone-amber px-1 text-[10px] font-medium">VIP</span>}
            </Link>
          )}
          {t.companyName && <span>· {t.companyName}</span>}
          {t.tags?.map((x) => <span key={x} className="text-indigo-600">#{x}</span>)}
          {showAssignee && t.assigneeName && <span>→ {t.assigneeName}</span>}
        </div>
        {open && t.waitingSince && (
          <p className={`mt-1 inline-flex items-center gap-1 text-xs ${expired ? 'text-red-600' : 'text-sky-700'}`}>
            <Hourglass size={12} /> {expired ? 'Belum ada kabar dari' : 'Menunggu balasan'} {t.waitingOnLabel ?? t.contactName ?? 'pihak lain'}{t.waitingUntil && ` · batas ${when(t.waitingUntil)}`}
          </p>
        )}
        {open && t.blocked && <p className="mt-1 flex items-center gap-1 text-xs text-slate-500"><Link2 size={12} /> Setelah “{t.blockedByTitle}” selesai</p>}
        {open && t.pinnedNote && (
          <p className="mt-1.5 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-900 [overflow-wrap:anywhere]">
            <Pin size={12} className="mt-0.5 shrink-0 text-amber-600" /><span className="line-clamp-2">{t.pinnedNote}</span>
          </p>
        )}
        {stuck && (
          <div role="alert" className="mt-1.5 flex flex-wrap items-center gap-2 rounded-lg bg-red-50 px-2 py-1 text-xs text-red-700">
            <TriangleAlert size={12} /> <b>Tertunda {Math.max(t.lateDays ?? 0, 1)} hari</b> · ditunda {t.snoozeCount}×
            {editable && (
              <>
                <button className="font-medium underline" onClick={() => onEdit(t)}>Jadwalkan ulang / delegasikan</button>
                <button className="font-medium underline" onClick={() => update.mutate({ status: 'cancelled' })}>Batalkan tugas</button>
              </>
            )}
          </div>
        )}
        {open && t.contactId && (channel || t.contactEmail || phone) && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {channel === 'whatsapp' && <button className={`${action} text-emerald-700`} onClick={() => void chat.run(t.contactId!, 'chat', 'whatsapp')}><MessageCircle size={13} /> Chat WA</button>}
            {t.contactEmail && <button className={action} onClick={() => void chat.run(t.contactId!, 'chat', 'email')}><Mail size={13} /> Email</button>}
            {phone && <a className={action} href={`tel:+${phone}`}><Phone size={13} /> Telepon</a>}
          </div>
        )}
      </div>
      {editable && (
        <Popover title="Aksi tugas" className="-m-1 shrink-0 rounded-lg p-2 text-slate-400 hover:bg-slate-100" trigger={<MoreHorizontal size={16} />}>
          {(close) => (
            <>
              <button className={menuItem} onClick={() => (close(), onEdit(t))}>Ubah…</button>
              {open && <button className={menuItem} onClick={() => (close(), update.mutate({ dueAt: postpone(t, 1) }))}>Tunda ke besok</button>}
              {open && <button className={menuItem} onClick={() => (close(), update.mutate({ dueAt: postpone(t, 7) }))}>Tunda 1 minggu</button>}
              {open && <button className={menuItem} onClick={() => (close(), onWait(t))}>Menunggu balasan…</button>}
              {open && onSplit && <button className={`${menuItem} text-violet-700`} onClick={() => (close(), onSplit(t))}><Sparkles size={14} /> Pecah jadi langkah kecil</button>}
              {open && t.waitingSince && <button className={menuItem} onClick={() => (close(), update.mutate({ waiting: null }))}>Lanjut kerjakan</button>}
              {t.conversationId && <Link className={menuItem} to={`/inbox/${t.conversationId}`} onClick={close}>Buka percakapan</Link>}
              {open && <button className={menuItem} onClick={() => (close(), update.mutate({ status: 'cancelled' }))}>Batalkan tugas</button>}
              {can(me, 'tasks.delete') && <button className={`${menuItem} text-red-600`} onClick={() => (close(), confirm('Hapus tugas ini?') && remove.mutate())}>Hapus</button>}
            </>
          )}
        </Popover>
      )}
    </div>
  );
}
