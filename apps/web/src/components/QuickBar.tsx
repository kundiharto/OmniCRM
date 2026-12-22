/** Aksi cepat di dalam percakapan tanpa membuka panel detail (ADR-0028). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Lock, Plus, StickyNote, UserRound, X } from 'lucide-react';
import { useState } from 'react';
import { api, can, type ContactDetail, type Conversation, type LeadStatus, type Me, type Message, type PipelineStage, type Tag, type TeamUser } from '../lib/api';
import { appendMessage } from '../lib/realtime';
import { toastError, useUi } from '../lib/store';
import { menuItem, Popover } from './layout';

const chip = 'inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 max-md:min-h-10';

export function QuickBar({
  me,
  conversation,
  onAssign,
}: {
  me: Me;
  conversation: Conversation;
  onAssign: (assigneeId: string | null) => void;
}) {
  const qc = useQueryClient();
  const contactId = conversation.contact.id;
  const canView = can(me, 'contacts.view');
  const canEdit = canView && can(me, 'contacts.edit');
  const canUpdate = can(me, 'inbox.update');

  const contact = useQuery({ queryKey: ['contact', contactId], queryFn: () => api<ContactDetail>(`/contacts/${contactId}`), enabled: canView });
  const stages = useQuery({ queryKey: ['stages'], queryFn: () => api<PipelineStage[]>('/pipeline-stages'), staleTime: Infinity, enabled: canView });
  const statuses = useQuery({ queryKey: ['lead-statuses'], queryFn: () => api<LeadStatus[]>('/lead-statuses'), staleTime: Infinity, enabled: canView });
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<TeamUser[]>('/users') });

  const onDetail = (d: ContactDetail) => {
    qc.setQueryData(['contact', contactId], d);
    for (const key of ['conversations', 'contacts', 'pipeline-board']) void qc.invalidateQueries({ queryKey: [key] });
  };
  const patch = useMutation({
    mutationFn: (body: { pipelineStageId?: string | null; leadStatusId?: string | null }) => api<ContactDetail>(`/contacts/${contactId}`, { method: 'PATCH', body }),
    onSuccess: onDetail,
    onError: toastError,
  });
  const removeTag = useMutation({
    mutationFn: (tagId: string) => api<ContactDetail>(`/contacts/${contactId}/tags/${tagId}`, { method: 'DELETE' }),
    onSuccess: onDetail,
    onError: toastError,
  });

  const c = contact.data;
  const stage = stages.data?.find((s) => s.id === c?.pipelineStageId);
  const status = statuses.data?.find((s) => s.id === c?.leadStatusId);
  const assignee = conversation.assignee;

  return (
    <div className="no-scrollbar flex shrink-0 items-center gap-1.5 overflow-x-auto border-b md:flex-wrap md:overflow-visible border-slate-200 bg-white px-3 py-1.5" role="toolbar" aria-label="Aksi cepat">
      {c && (
        <>
          <PickChip
            title="Tahap pipeline"
            empty="Tahap"
            disabled={!canEdit}
            options={stages.data ?? []}
            current={stage}
            onPick={(id) => patch.mutate({ pipelineStageId: id })}
          />
          <PickChip
            title="Status prospek"
            empty="Status"
            disabled={!canEdit}
            options={statuses.data ?? []}
            current={status}
            onPick={(id) => patch.mutate({ leadStatusId: id })}
          />
        </>
      )}

      {!assignee && canUpdate && (
        <button className="btn-primary min-h-7 shrink-0 rounded-full px-3 py-0.5 text-xs max-md:min-h-10" onClick={() => onAssign(me.id)}>
          Ambil percakapan
        </button>
      )}

      <Popover
        title="Penanggung jawab"
        className={`${chip} ${assignee ? '' : 'border-amber-300 text-amber-700'} disabled:opacity-60`}
        trigger={
          <>
            <UserRound size={13} />
            <span className="max-w-28 truncate">{assignee ? (assignee.id === me.id ? 'Saya' : assignee.name) : 'Belum diambil'}</span>
            <ChevronDown size={12} className="text-slate-400" />
          </>
        }
      >
        {(close) => (
          <>
            {assignee?.id !== me.id && (
              <button className={`${menuItem} font-medium text-indigo-700`} disabled={!canUpdate} onClick={() => (onAssign(me.id), close())}>
                Ambil percakapan ini
              </button>
            )}
            <button className={menuItem} disabled={!canUpdate} onClick={() => (onAssign(null), close())}>
              <span className="flex-1 text-slate-500">— Belum diambil —</span>
              {!assignee && <Check size={14} />}
            </button>
            {users.data
              ?.filter((u) => u.active)
              .map((u) => (
                <button key={u.id} className={menuItem} disabled={!canUpdate} onClick={() => (onAssign(u.id), close())}>
                  <span className={`h-2 w-2 shrink-0 rounded-full ${u.online ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                  <span className="min-w-0 flex-1 truncate">{u.id === me.id ? `${u.name} (saya)` : u.name}</span>
                  {assignee?.id === u.id && <Check size={14} />}
                </button>
              ))}
          </>
        )}
      </Popover>

      {c?.tags.map((t) => (
        <span key={t.id} className="inline-flex min-h-7 shrink-0 items-center gap-0.5 rounded-full bg-indigo-50 pl-2.5 pr-1 text-xs text-indigo-700">
          {t.name}
          {canEdit && (
            <button className="rounded-full p-1 hover:bg-indigo-100 max-md:p-2.5" onClick={() => removeTag.mutate(t.id)} aria-label={`Hapus tag ${t.name}`}>
              <X size={11} />
            </button>
          )}
        </span>
      ))}
      {c && canEdit && <TagChip contact={c} onDetail={onDetail} />}
      {can(me, 'inbox.reply') && <NoteChip conversationId={conversation.id} />}
    </div>
  );
}

function PickChip({
  title,
  empty,
  options,
  current,
  disabled,
  onPick,
}: {
  title: string;
  empty: string;
  options: { id: string; name: string; color: string }[];
  current?: { id: string; name: string; color: string };
  disabled: boolean;
  onPick: (id: string | null) => void;
}) {
  return (
    <Popover
      title={title}
      label={`${title}: ${current?.name ?? 'belum diisi'}`}
      className={chip}
      trigger={
        <>
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: current?.color ?? '#cbd5e1' }} />
          <span className={`max-w-32 truncate ${current ? '' : 'text-slate-500'}`}>{current?.name ?? empty}</span>
          <ChevronDown size={12} className="text-slate-400" />
        </>
      }
    >
      {(close) => (
        <>
          {options.map((o) => (
            <button key={o.id} className={menuItem} disabled={disabled} onClick={() => (onPick(o.id), close())}>
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: o.color }} />
              <span className="min-w-0 flex-1 truncate">{o.name}</span>
              {current?.id === o.id && <Check size={14} />}
            </button>
          ))}
          {current && (
            <button className={`${menuItem} text-slate-500`} disabled={disabled} onClick={() => (onPick(null), close())}>
              <X size={14} /> Kosongkan
            </button>
          )}
        </>
      )}
    </Popover>
  );
}

function TagChip({ contact, onDetail }: { contact: ContactDetail; onDetail: (d: ContactDetail) => void }) {
  return (
    <Popover title="Tambah tag" className={`${chip} border-dashed text-slate-500`} trigger={<><Plus size={13} /> Tag</>}>
      {(close) => <TagForm contact={contact} onDetail={onDetail} close={close} />}
    </Popover>
  );
}

function TagForm({ contact, onDetail, close }: { contact: ContactDetail; onDetail: (d: ContactDetail) => void; close: () => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const all = useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/tags') });
  const add = useMutation({
    mutationFn: (name: string) => api<ContactDetail>(`/contacts/${contact.id}/tags`, { body: { name } }),
    onSuccess: (d) => {
      onDetail(d);
      void qc.invalidateQueries({ queryKey: ['tags'] });
      close();
    },
    onError: toastError,
  });
  const q = text.trim().toLowerCase();
  const rest = (all.data ?? []).filter((t) => !contact.tags.some((x) => x.id === t.id) && t.name.toLowerCase().includes(q));
  return (
    <div>
      <form className="px-2 py-1" onSubmit={(e) => (e.preventDefault(), text.trim() && add.mutate(text.trim()))}>
        <input className="input py-1.5" placeholder="Cari atau buat tag…" value={text} onChange={(e) => setText(e.target.value)} autoFocus aria-label="Nama tag" />
      </form>
      <div className="max-h-56 overflow-y-auto">
        {rest.map((t) => (
          <button key={t.id} className={menuItem} disabled={add.isPending} onClick={() => add.mutate(t.name)}>
            {t.name}
          </button>
        ))}
        {q && !all.data?.some((t) => t.name.toLowerCase() === q) && (
          <button className={`${menuItem} text-indigo-700`} disabled={add.isPending} onClick={() => add.mutate(text.trim())}>
            <Plus size={14} /> Buat tag “{text.trim()}”
          </button>
        )}
      </div>
    </div>
  );
}

function NoteChip({ conversationId }: { conversationId: string }) {
  return (
    <Popover title="Catatan cepat" width={300} className={`${chip} border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100`} trigger={<><StickyNote size={13} /> Catatan</>}>
      {(close) => <NoteForm conversationId={conversationId} close={close} />}
    </Popover>
  );
}

function NoteForm({ conversationId, close }: { conversationId: string; close: () => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const save = useMutation({
    mutationFn: () => api<Message>(`/conversations/${conversationId}/messages`, { body: { body: text.trim(), isPrivateNote: true } }),
    onSuccess: (msg) => {
      appendMessage(qc, msg);
      useUi.getState().toast('Catatan internal disimpan', 'info');
      close();
    },
    onError: toastError,
  });
  return (
    <form className="space-y-2 px-3 py-2" onSubmit={(e) => (e.preventDefault(), text.trim() && save.mutate())}>
      <textarea className="input" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Catatan untuk tim…" aria-label="Isi catatan" autoFocus />
      <p className="flex items-center gap-1 text-[11px] text-slate-500">
        <Lock size={11} /> Tidak terlihat pelanggan
      </p>
      <button className="btn-warning w-full" disabled={!text.trim() || save.isPending}>
        Simpan catatan
      </button>
    </form>
  );
}
