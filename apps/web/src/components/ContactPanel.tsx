import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Building2, CheckCircle2, Circle, GitMerge, Mail, MessageSquarePlus, Phone, Plus, ShieldCheck, ShieldOff, Trash2, UserRound, UserX, Compass, X } from 'lucide-react';
import { NewConversationModal } from './NewConversation';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, rupiah, type ContactDetail, type ContactRow, type LeadStatus, type Me, type PipelineStage, type Tag, type Task, type TeamUser, can } from '../lib/api';
import { PasswordConfirm } from '../pages/Governance';
import { DecisionCard } from './ContactDecision';
import { DealsSection, OrdersSection, RelationshipsSection } from './ContactExtras';
import { ExtractionCards } from './ExtractionCards';
import { ProfileFields } from './ProfileFields';
import { ContactAddressSection, type AddressedContact } from './ContactAddress';
import { displayName, relativeTime } from '../lib/format';
import { AiButton, ContactAiSummary, PasteExtractModal, applyToContact, useAiAllowed } from './AiAssist';
import { useContactChat } from './ContactActions';
import { TaskModal } from './TaskModals';
import { BestTime, CompanySection, ExtraAddresses, IdentitySection, NotesSection, PinnedBanner, Section, SmartHeader, Timeline } from './ContactSmart';
import { toastError, useUi } from '../lib/store';
import { Avatar, ChannelBadge, Modal } from './ui';

type ContactPatch = Partial<Pick<ContactDetail, 'name' | 'email' | 'phone' | 'company' | 'notes' | 'pipelineStageId' | 'leadStatusId' | 'dealValue' | 'consentStatus' | 'transactionalOptOut'>> & { source?: string | null; ownerUserId?: string | null };
import { ContactBookings } from './calendar/ContactBookings';

const PANEL_TABS = ['Ringkasan', 'Profil', 'Transaksi', 'Aktivitas'] as const;

async function exportVcard(id: string) {
  const res = await fetch('/api/contacts/export-selected', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ format: 'vcf', ids: [id] }) });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Gagal mengekspor');
  const url = URL.createObjectURL(await res.blob());
  Object.assign(document.createElement('a'), { href: url, download: 'kontak.vcf' }).click();
  URL.revokeObjectURL(url);
}

export function ContactPanel({ contactId, conversationId }: { contactId: string; conversationId?: string }) {
  const qc = useQueryClient();
  const contact = useQuery({ queryKey: ['contact', contactId], queryFn: () => api<ContactDetail>(`/contacts/${contactId}`) });
  const stages = useQuery({ queryKey: ['stages'], queryFn: () => api<PipelineStage[]>('/pipeline-stages'), staleTime: Infinity });
  const allTags = useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/tags') });
  const leadStatuses = useQuery({ queryKey: ['lead-statuses'], queryFn: () => api<LeadStatus[]>('/lead-statuses'), staleTime: Infinity });
  const [mergeOpen, setMergeOpen] = useState(false);
  const [anonOpen, setAnonOpen] = useState(false);
  const team = useQuery({ queryKey: ['users'], queryFn: () => api<TeamUser[]>('/users'), staleTime: 60_000 });
  const me = qc.getQueryData<Me>(['me']);
  const [startOpen, setStartOpen] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [tab, setTab] = useState<(typeof PANEL_TABS)[number]>('Ringkasan');
  const chat = useContactChat(me);
  const aiAllowed = useAiAllowed();
  const [pasteOpen, setPasteOpen] = useState(false);

  const onDetail = (d: ContactDetail) => {
    qc.setQueryData(['contact', contactId], d);
    void qc.invalidateQueries({ queryKey: ['conversations'] });
    void qc.invalidateQueries({ queryKey: ['contacts'] });
  };
  const patch = useMutation({
    mutationFn: (body: ContactPatch) => api<ContactDetail>(`/contacts/${contactId}`, { method: 'PATCH', body }),
    onSuccess: onDetail,
    onError: toastError,
  });
  const addTag = useMutation({
    mutationFn: (name: string) => api<ContactDetail>(`/contacts/${contactId}/tags`, { body: { name } }),
    onSuccess: (d) => {
      onDetail(d);
      setTagInput('');
      void qc.invalidateQueries({ queryKey: ['tags'] });
    },
    onError: toastError,
  });
  const removeTag = useMutation({
    mutationFn: (tagId: string) => api<ContactDetail>(`/contacts/${contactId}/tags/${tagId}`, { method: 'DELETE' }),
    onSuccess: onDetail,
    onError: toastError,
  });

  const c = contact.data;
  if (!c) return <aside className="h-full w-full bg-white" />;
  const name = displayName(c);

  return (
    <aside className="scroll-thin h-full w-full overflow-y-auto overflow-x-hidden bg-white">
      <div className="flex flex-col items-center border-b border-slate-100 px-5 py-6 text-center">
        <Avatar name={name} size={64} />
        <InlineEdit
          value={c.name ?? ''}
          placeholder="Tambah nama"
          className="mt-3 text-center text-base font-semibold"
          onSave={(v) => patch.mutate({ name: v || null })}
        />
        <div className="mt-1 flex flex-wrap justify-center gap-1">
          {c.identities.map((i) => (
            <span key={i.id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
              <ChannelBadge type={i.channelType} /> {i.channelName}
            </span>
          ))}
        </div>
        <SmartHeader c={c} me={me} chat={chat} onComplete={() => setTab('Profil')} />
        {can(me, 'contacts.export') && c.verificationStatus !== 'pending' && (
          <button type="button" className="mt-2 text-[11px] text-slate-400 underline hover:text-indigo-600 max-md:min-h-9" onClick={() => void exportVcard(c.id).catch(toastError)}>Ekspor sebagai vCard</button>
        )}
      </div>
      {(c.verificationStatus === 'pending' || c.verificationStatus === 'needs_review') && can(me, 'contacts.edit') && (
        <div className="border-b border-amber-100 px-3 py-2"><DecisionCard contact={{ id: c.id, name: c.name, channelDisplayName: c.channelDisplayName, phone: c.phone, email: c.email, verificationStatus: c.verificationStatus }} /></div>
      )}
      <PinnedBanner notes={c.smart.pinnedNotes} />
      <div role="tablist" className="sticky top-0 z-10 flex border-b border-slate-200 bg-white px-2">
        {PANEL_TABS.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={`min-h-10 flex-1 border-b-2 text-xs font-medium ${tab === t ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
            {t}
          </button>
        ))}
      </div>
      {chat.modal}

      {tab === 'Ringkasan' && (
      <>
      <ContactBookings contactId={contactId} contactName={name} conversationId={conversationId} />
      <Section title="Status prospek">
        <div className="flex flex-wrap gap-1.5">
          {leadStatuses.data?.map((ls) => {
            const active = c.leadStatusId === ls.id;
            return (
              <button
                key={ls.id}
                onClick={() => patch.mutate({ leadStatusId: active ? null : ls.id })}
                className="rounded-full px-2.5 py-1 text-xs font-medium ring-1 transition max-md:min-h-10 max-md:px-3.5"
                style={active ? { backgroundColor: ls.color, color: 'white', boxShadow: 'none' } : { color: ls.color, ['--tw-ring-color' as string]: `${ls.color}55` }}
              >
                {ls.name}
              </button>
            );
          })}
        </div>
      </Section>

      <Section title="Pipeline">
        <div className="flex flex-wrap gap-1.5">
          {stages.data?.map((s) => {
            const active = c.pipelineStageId === s.id;
            return (
              <button
                key={s.id}
                onClick={() => patch.mutate({ pipelineStageId: active ? null : s.id })}
                className="rounded-full px-2.5 py-1 text-xs font-medium ring-1 transition max-md:min-h-10 max-md:px-3.5"
                style={
                  active
                    ? { backgroundColor: s.color, color: 'white', borderColor: s.color, boxShadow: 'none' }
                    : { color: s.color, ['--tw-ring-color' as string]: `${s.color}55` }
                }
              >
                {s.name}
              </button>
            );
          })}
        </div>
        {c.pipelineStageId && (
          <label className="mt-2 flex items-center gap-2 text-xs text-slate-500">
            Nilai deal
            <input
              key={c.dealValue ?? 'none'}
              type="number"
              min={0}
              defaultValue={c.dealValue ?? ''}
              placeholder="0"
              className="input w-36 py-1 text-xs"
              onBlur={(e) => {
                const v = e.target.value === '' ? null : Number(e.target.value);
                if (v !== c.dealValue) patch.mutate({ dealValue: v });
              }}
            />
            <span className="text-slate-400">{c.dealValue ? rupiah(c.dealValue) : ''}</span>
          </label>
        )}
      </Section>

      <Section title="Tag">
        <div className="flex flex-wrap gap-1.5">
          {c.tags.map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1 rounded-full bg-indigo-50 py-0.5 pl-2.5 pr-1 text-xs text-indigo-700">
              {t.name}
              <button className="rounded-full p-0.5 hover:bg-indigo-100 max-md:p-2.5" onClick={() => removeTag.mutate(t.id)} aria-label={`Hapus tag ${t.name}`}>
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
        <form
          className="mt-2 flex gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (tagInput.trim()) addTag.mutate(tagInput.trim());
          }}
        >
          <input
            list="tag-options"
            className="input py-1 text-xs"
            placeholder="Tambah tag…"
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
          />
          <datalist id="tag-options">
            {allTags.data?.filter((t) => !c.tags.some((x) => x.id === t.id)).map((t) => <option key={t.id} value={t.name} />)}
          </datalist>
          <button className="btn-outline px-2 py-1" disabled={!tagInput.trim()}>
            <Plus size={14} />
          </button>
        </form>
      </Section>

      <NotesSection c={c} me={me} />
      <ExtractionCards contactId={c.id} conversationId={conversationId} />
      <TasksSection contactId={c.id} contactName={name} conversationId={conversationId} />
      <Section title="Kontak">
        <Field icon={<Phone size={14} />} value={c.phone ?? ''} placeholder="Nomor telepon" onSave={(v) => patch.mutate({ phone: v || null })} />
        <Field icon={<Mail size={14} />} value={c.email ?? ''} placeholder="Email" onSave={(v) => patch.mutate({ email: v || null })} />
        <Field icon={<Building2 size={14} />} value={c.company ?? ''} placeholder="Perusahaan" onSave={(v) => patch.mutate({ company: v || null })} />
        <Field icon={<Compass size={14} />} value={(c as unknown as { source?: string | null }).source ?? ''} placeholder="Sumber prospek (mis. iklan IG, referensi)" onSave={(v) => patch.mutate({ source: v || null })} />
        <label className="flex items-center gap-2 py-1 text-xs text-slate-500">
          <UserRound size={14} className="shrink-0 text-slate-400" />
          <select className="input py-1 text-xs" value={(c as unknown as { ownerUserId?: string | null }).ownerUserId ?? ''} onChange={(e) => patch.mutate({ ownerUserId: e.target.value || null })} title="Pemilik kontak (account owner)">
            <option value="">— Tanpa pemilik —</option>
            {team.data?.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </label>
        <BestTime contactId={c.id} />
        <div className="mt-2 flex items-center gap-2 text-xs">
          {c.consentStatus === 'opted_in' ? (
            <span className="inline-flex items-center gap-1 text-emerald-700"><ShieldCheck size={14} /> Setuju menerima pesan promosi</span>
          ) : c.transactionalOptOut ? (
            <span className="inline-flex items-center gap-1 text-red-600"><ShieldOff size={14} /> Berhenti dari semua pesan otomatis (STOP)</span>
          ) : c.consentStatus === 'opted_out' ? (
            <span className="inline-flex items-center gap-1 text-red-600"><ShieldOff size={14} /> Berhenti dari promosi</span>
          ) : (
            <span className="text-slate-400">Persetujuan promosi belum diketahui</span>
          )}
          <select
            className="ml-auto rounded border border-slate-200 bg-white px-1 py-0.5 text-[11px]"
            value={c.transactionalOptOut ? 'all' : c.consentStatus}
            onChange={(e) => patch.mutate(e.target.value === 'all' ? { consentStatus: 'opted_out', transactionalOptOut: true } : { consentStatus: e.target.value as ContactDetail['consentStatus'], transactionalOptOut: false })}
            title="Berhenti promosi: pesanan & tagihan tetap dikirim. Berhenti total: semua pesan otomatis dan ERP diblokir, kecuali kode OTP yang diminta pelanggan; staf tetap bisa membalas chat."
          >
            <option value="unknown">Belum diketahui</option>
            <option value="opted_in">Setuju (opt-in)</option>
            <option value="opted_out">Berhenti promosi</option>
            <option value="all">Berhenti total</option>
          </select>
        </div>
      </Section>
      </>
      )}

      {tab === 'Profil' && (
      <>
      {aiAllowed && can(me, 'contacts.edit') && (
        <div className="border-b border-slate-100 px-5 py-3">
          <AiButton onClick={() => setPasteOpen(true)}>Tempel teks / alamat bebas</AiButton>
        </div>
      )}
      {pasteOpen && (
        <PasteExtractModal contactId={c.id} onClose={() => setPasteOpen(false)}
          onApply={async (v) => {
            await applyToContact(c.id, v).finally(() => (void qc.invalidateQueries({ queryKey: ['contact', c.id] }), void qc.invalidateQueries({ queryKey: ['contacts'] })));
          }} />
      )}
      <IdentitySection c={c} me={me} />
      <CompanySection c={c} me={me} />
      <ContactAddressSection contact={c as unknown as AddressedContact} me={me} />
      <ExtraAddresses c={c} me={me} />
      <ProfileFields contactId={c.id} values={c.customAttrs ?? {}} me={me} />
      <RelationshipsSection contactId={c.id} />
      </>
      )}

      {tab === 'Transaksi' && (
      <>
      <OrdersSection contactId={c.id} conversationId={conversationId} />
      <DealsSection contactId={c.id} />
      </>
      )}

      {tab === 'Aktivitas' && (
      <>
      <ContactAiSummary c={c} me={me} />
      <Timeline contactId={c.id} />
      <Section title={`Riwayat percakapan (${c.conversations.length})`}>
        <div className="space-y-1">
          {c.conversations.map((h) => (
            <Link key={h.id} to={`/inbox/${h.id}`} className="block rounded-lg px-2 py-1.5 hover:bg-slate-50">
              <div className="flex items-center gap-1.5 text-xs">
                <ChannelBadge type={h.channelType} />
                <span className="font-medium">{h.channelName}</span>
                <span className="ml-auto text-slate-400">{relativeTime(h.lastMessageAt)}</span>
              </div>
              <p className="mt-0.5 truncate text-xs text-slate-500">
                {h.status === 'resolved' ? '✓ ' : ''}
                {h.lastMessagePreview || '—'}
              </p>
            </Link>
          ))}
        </div>
      </Section>
      </>
      )}
      <div className="space-y-1 px-5 py-4">
        <button className="btn-outline w-full text-xs" onClick={() => setStartOpen(true)}>
          <MessageSquarePlus size={14} /> Hubungi lewat channel lain…
        </button>
        <button className="btn-ghost w-full text-xs" onClick={() => setMergeOpen(true)}>
          <GitMerge size={14} /> Gabungkan dengan kontak lain…
        </button>
        {can(me, 'contacts.delete') && (
          <>
            <button
              className="btn-ghost w-full text-xs text-red-600"
              onClick={() => {
                const reason = prompt('Alasan memindahkan kontak ke Sampah (wajib):');
                if (reason && reason.trim().length >= 5) void api(`/contacts/${c.id}/trash`, { body: { reason } }).then(() => (useUi.getState().toast('Kontak dipindahkan ke Sampah', 'info'), qc.invalidateQueries({ queryKey: ['contacts'] }), qc.invalidateQueries({ queryKey: ['conversations'] }))).catch(toastError);
                else if (reason !== null) toastError(new Error('Alasan minimal 5 karakter'));
              }}
            >
              <Trash2 size={14} /> Pindahkan kontak ke Sampah
            </button>
            {can(me, 'contacts.anonymize') && (
              <button className="btn-ghost w-full text-xs text-red-600" onClick={() => setAnonOpen(true)}>
                <UserX size={14} /> Anonimkan (hapus data pribadi)…
              </button>
            )}
          </>
        )}
        {anonOpen && (
          <PasswordConfirm
            title={`Anonimkan ${c.name ?? c.phone ?? 'kontak'}`}
            warning="Nama, nomor, email, catatan, field kustom, relasi keluarga, identitas channel, dan isi semua chat dihapus permanen. Angka pesanan & deal tetap tersimpan di bawah label anonim agar laporan omzet benar. Tidak dapat dibatalkan."
            needReason
            onClose={() => setAnonOpen(false)}
            onConfirm={({ password, reason }) => api(`/contacts/${c.id}/anonymize`, { body: { password, reason } }).then(() => (useUi.getState().toast('Kontak dianonimkan', 'info'), qc.invalidateQueries({ queryKey: ['contact', contactId] }), qc.invalidateQueries({ queryKey: ['conversations'] })))}
          />
        )}
      </div>
      {mergeOpen && <MergeModal survivor={c} onClose={() => setMergeOpen(false)} />}
      {startOpen && <NewConversationModal contact={c} onClose={() => setStartOpen(false)} />}
    </aside>
  );
}

function TasksSection({ contactId, contactName, conversationId }: { contactId: string; contactName: string; conversationId?: string }) {
  const qc = useQueryClient();
  const [detail, setDetail] = useState(false);
  const list = useQuery({ queryKey: ['tasks', 'contact', contactId], queryFn: () => api<Task[]>(`/tasks?scope=all&contactId=${contactId}`) });
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['tasks'] });
  };
  const add = useMutation({
    mutationFn: () => api('/tasks', { body: { title, contactId, ...(conversationId ? { conversationId } : {}), ...(due ? { dueAt: new Date(due).toISOString() } : {}) } }),
    onSuccess: () => {
      setTitle('');
      setDue('');
      refresh();
    },
    onError: toastError,
  });
  const done = useMutation({
    mutationFn: (id: string) => api(`/tasks/${id}`, { method: 'PATCH', body: { status: 'done' } }),
    onSuccess: refresh,
    onError: toastError,
  });
  return (
    <Section title="Tindak lanjut">
      <div className="space-y-1">
        {list.data?.map((t) => {
          const overdue = t.dueAt && new Date(t.dueAt) < new Date();
          return (
            <div key={t.id} className="group flex items-start gap-2 rounded-lg px-1 py-1 hover:bg-slate-50">
              <button onClick={() => done.mutate(t.id)} className="mt-0.5 text-slate-300 hover:text-emerald-600" title="Tandai selesai">
                <Circle size={15} className="group-hover:hidden" />
                <CheckCircle2 size={15} className="hidden group-hover:block" />
              </button>
              <div className="min-w-0 flex-1 text-xs">
                <Link to={`/tasks?id=${t.id}`} className="block text-slate-700 hover:text-indigo-600">{t.title}</Link>
                {t.waitingSince && <div className="text-sky-700">Menunggu {t.waitingOnLabel ?? 'balasan'}</div>}
                {t.dueAt && (
                  <div className={`flex items-center gap-1 ${overdue ? 'text-red-600' : 'text-slate-400'}`}>
                    <BellRing size={10} /> {new Date(t.dueAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <form
        className="mt-2 space-y-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) add.mutate();
        }}
      >
        <input className="input py-1 text-xs" placeholder="Tambah tindak lanjut…" value={title} onChange={(e) => setTitle(e.target.value)} />
        <button type="button" className="text-xs text-indigo-600 hover:underline" onClick={() => setDetail(true)}>Buat tugas lengkap…</button>
        {title && (
          <div className="flex gap-1.5">
            <input type="datetime-local" className="input py-1 text-xs" value={due} onChange={(e) => setDue(e.target.value)} />
            <button className="btn-primary px-2 py-1 text-xs">Simpan</button>
          </div>
        )}
      </form>
      {detail && <TaskModal defaults={{ title, contactId, contactName, conversationId }} onClose={() => (setDetail(false), setTitle(''))} />}
    </Section>
  );
}

function MergeModal({ survivor, onClose }: { survivor: ContactDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const results = useQuery({
    queryKey: ['contacts', 'merge-search', q],
    queryFn: () => api<{ items: ContactRow[] }>(`/contacts?q=${encodeURIComponent(q)}`),
    enabled: q.trim().length >= 2,
  });
  const merge = useMutation({
    mutationFn: (sourceId: string) => api(`/contacts/${survivor.id}/merge`, { body: { sourceId } }),
    onSuccess: () => {
      void qc.invalidateQueries();
      onClose();
    },
    onError: toastError,
  });
  return (
    <Modal title={`Gabungkan ke "${displayName(survivor)}"`} onClose={onClose}>
      <p className="mb-3 text-xs text-slate-500">
        Identitas channel, percakapan, tag, dan tugas dari kontak yang dipilih dipindahkan ke kontak ini. Field kosong diisi dari kontak tersebut.
        Penggabungan dapat dibatalkan dari halaman Kontak.
      </p>
      <input className="input" placeholder="Cari nama, nomor, atau email…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="mt-2 max-h-72 space-y-1 overflow-y-auto">
        {results.data?.items
          .filter((r) => r.id !== survivor.id)
          .map((r) => (
            <div key={r.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-50">
              <div className="min-w-0 flex-1 text-sm">
                <div className="truncate font-medium">{displayName(r)}</div>
                <div className="truncate text-xs text-slate-500">{[r.phone, r.email, r.company].filter(Boolean).join(' · ')}</div>
              </div>
              <button className="btn-outline px-2 py-1 text-xs" disabled={merge.isPending} onClick={() => confirm(`Gabungkan "${displayName(r)}" ke kontak ini?`) && merge.mutate(r.id)}>
                Gabungkan
              </button>
            </div>
          ))}
      </div>
    </Modal>
  );
}

function Field({ icon, value, placeholder, onSave }: { icon: ReactNode; value: string; placeholder: string; onSave: (v: string) => void }) {
  return (
    <div className="flex items-center gap-2 py-0.5 text-slate-400">
      {icon}
      <InlineEdit value={value} placeholder={placeholder} onSave={onSave} className="text-sm text-slate-700" />
    </div>
  );
}

function InlineEdit({ value, placeholder, onSave, className = '' }: { value: string; placeholder: string; onSave: (v: string) => void; className?: string }) {
  return (
    <input
      key={value}
      defaultValue={value}
      placeholder={placeholder}
      className={`w-full rounded-md border border-transparent bg-transparent px-1.5 py-0.5 outline-none hover:border-slate-200 focus:border-indigo-300 focus:bg-white ${className}`}
      onBlur={(e) => e.target.value.trim() !== value && onSave(e.target.value.trim())}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}
