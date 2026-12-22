/** Bagian drawer Smart Contact (ADR-0031): banner tersemat, catatan, identitas, perusahaan, alamat tambahan, linimasa. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase, CheckSquare, Clock, Eye, MapPin, MessageSquare, Pin, PinOff, Plus, ShoppingBag, StickyNote, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ADDRESS_LABELS, DECISION_ROLES, SALUTATIONS, STAGE_HINT, STAGE_LABEL, formatNik, formatNpwp, type StageResult } from '@omni/shared';
import { api, can, type ContactDetail, type ContactRow, type Me } from '../lib/api';
import { relativeTime } from '../lib/format';
import { toastError, useUi } from '../lib/store';
import { addressLines, emptyAddress, toAddressInput } from './AddressFields';
import { AddressModal } from './ContactAddress';
import { PartialDate } from './ContactList';
import { Badges, type useContactChat } from './ContactActions';

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="border-b border-slate-100 px-5 py-4">
      <div className="mb-2 flex items-center gap-2">
        <h4 className="flex-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{title}</h4>
        {action}
      </div>
      {children}
    </div>
  );
}

const useRefresh = (contactId: string) => {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['contact', contactId] });
    void qc.invalidateQueries({ queryKey: ['contacts'] });
  };
};

function LocalClock({ zone }: { zone: { label: string; iana: string; differs: boolean } }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!zone.differs) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-[11px] text-sky-800" title="Jam lokal kontak berbeda dengan jam bisnis Anda">
      <Clock size={11} /> {now.toLocaleTimeString('id-ID', { timeZone: zone.iana, hour: '2-digit', minute: '2-digit' })} {zone.label}
    </span>
  );
}

/** Ringkasan di bawah nama: lencana, kelengkapan, jam lokal, aksi cepat. */
export function SmartHeader({ c, me, chat, onComplete }: { c: ContactDetail; me?: Me; chat: ReturnType<typeof useContactChat>; onComplete: () => void }) {
  const refresh = useRefresh(c.id);
  const qc = useQueryClient();
  const s = c.smart;
  const task = useMutation({
    mutationFn: () => api(`/smart-crm/suggestions/${c.id}`, { body: { action: 'create' } }),
    onSuccess: () => (useUi.getState().toast('Tugas follow-up dibuat', 'info'), void qc.invalidateQueries({ queryKey: ['tasks'] }), refresh()),
    onError: toastError,
  });
  const birthday = s.birthdayInDays != null && s.birthdayInDays <= 7;
  const stage = useQuery({ queryKey: ['contact-stage', c.id], queryFn: () => api<StageResult>(`/contacts/${c.id}/stage`), staleTime: 60_000 });
  return (
    <div className="mt-2 w-full space-y-2">
      {stage.data && (
        <div className="rounded-lg bg-slate-50 px-2.5 py-2 text-left text-xs" title={STAGE_HINT[stage.data.stage]}>
          <div className="flex items-center gap-1.5">
            <span className={`badge ${stage.data.stage === 'buyer' ? 'tone-emerald' : stage.data.stage === 'lead' ? 'tone-indigo' : 'tone-slate'}`}>{STAGE_LABEL[stage.data.stage]}</span>
            {stage.data.dormant && <span className="badge tone-amber">Perlu disapa</span>}
          </div>
          <div className="mt-1 text-slate-600">Langkah berikut: {stage.data.next.label}</div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-center gap-1">
        <Badges badges={s.badges} needsFollowUp={s.needsFollowUp} birthdayInDays={s.birthdayInDays} />
        {s.anniversaryInDays != null && s.anniversaryInDays <= 7 && <span className="rounded-full bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700">Anniversary {s.anniversaryInDays === 0 ? 'hari ini' : `H-${s.anniversaryInDays}`}</span>}
        {s.timezone && <LocalClock zone={s.timezone} />}
      </div>
      <button type="button" className="flex w-full items-center gap-2 text-[11px] text-slate-500" onClick={onComplete} title={s.completeness.missing.length ? `Belum diisi: ${s.completeness.missing.join(', ')}` : 'Data lengkap'}>
        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"><span className={`block h-full ${s.completeness.percent >= 80 ? 'bg-emerald-500' : s.completeness.percent >= 40 ? 'bg-amber-400' : 'bg-red-400'}`} style={{ width: `${s.completeness.percent}%` }} /></span>
        Data {s.completeness.percent}%
      </button>
      <div className="flex flex-wrap justify-center gap-1.5">
        {s.preferredChannel && (
          <button className="btn-primary px-2.5 py-1 text-xs" onClick={() => void chat.run(c.id, 'chat')}>
            <MessageSquare size={13} /> {s.preferredChannel === 'email' ? 'Email' : s.preferredChannel === 'phone' ? 'Telepon' : 'Chat WA'}
          </button>
        )}
        {s.preferredChannel && s.preferredChannel !== 'phone' && (s.needsFollowUp || birthday) && (
          <button className="btn-outline px-2.5 py-1 text-xs" onClick={() => void chat.run(c.id, birthday ? 'birthday' : 'followup')}>{birthday ? 'Ucapkan selamat' : 'Sapa ulang'}</button>
        )}
        {s.needsFollowUp && can(me, 'tasks.create') && (
          <button className="btn-outline px-2.5 py-1 text-xs" disabled={task.isPending} onClick={() => task.mutate()}><CheckSquare size={13} /> Buat tugas</button>
        )}
      </div>
    </div>
  );
}

export function PinnedBanner({ notes }: { notes: ContactDetail['smart']['pinnedNotes'] }) {
  if (!notes.length) return null;
  return (
    <div role="note" aria-label="Catatan penting" className="border-b border-amber-200 bg-amber-50 px-5 py-3 text-sm text-amber-950">
      {notes.map((n) => (
        <p key={n.id} className="flex items-start gap-2 [overflow-wrap:anywhere]"><Pin size={14} className="mt-0.5 shrink-0 text-amber-600" />{n.body}</p>
      ))}
    </div>
  );
}

interface Note {
  id: string;
  body: string;
  isPinned: boolean;
  createdAt: string;
}

export function NotesSection({ c, me }: { c: ContactDetail; me?: Me }) {
  const qc = useQueryClient();
  const refresh = useRefresh(c.id);
  const key = ['contact', c.id, 'notes'];
  const list = useQuery({ queryKey: key, queryFn: () => api<Note[]>(`/contacts/${c.id}/notes`) });
  const [body, setBody] = useState('');
  const [pin, setPin] = useState(false);
  const editable = can(me, 'contacts.edit');
  const done = () => (void qc.invalidateQueries({ queryKey: key }), refresh());
  const add = useMutation({ mutationFn: () => api(`/contacts/${c.id}/notes`, { body: { body, isPinned: pin } }), onSuccess: () => (setBody(''), setPin(false), done()), onError: toastError });
  const toggle = useMutation({ mutationFn: (n: Note) => api(`/contact-notes/${n.id}`, { method: 'PATCH', body: { isPinned: !n.isPinned } }), onSuccess: done, onError: toastError });
  const remove = useMutation({ mutationFn: (id: string) => api(`/contact-notes/${id}`, { method: 'DELETE' }), onSuccess: done, onError: toastError });
  return (
    <Section title="Catatan">
      <div className="space-y-1.5">
        {list.data?.map((n) => (
          <div key={n.id} className={`flex items-start gap-1 rounded-lg px-2 py-1.5 text-xs ${n.isPinned ? 'bg-amber-50' : 'bg-slate-50'}`}>
            <p className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{n.body}</p>
            {editable && (
              <>
                <button className="p-1 text-slate-400 hover:text-amber-600" aria-label={n.isPinned ? 'Lepas sematan' : 'Sematkan'} title={n.isPinned ? 'Lepas sematan' : 'Sematkan'} onClick={() => toggle.mutate(n)}>{n.isPinned ? <PinOff size={13} /> : <Pin size={13} />}</button>
                <button className="p-1 text-slate-300 hover:text-red-600" aria-label="Hapus catatan" onClick={() => confirm('Hapus catatan ini?') && remove.mutate(n.id)}><Trash2 size={13} /></button>
              </>
            )}
          </div>
        ))}
      </div>
      {editable && (
        <form className="mt-2 space-y-1.5" onSubmit={(e) => (e.preventDefault(), body.trim() && add.mutate())}>
          <textarea className="input resize-none text-xs" rows={2} aria-label="Catatan baru" placeholder="Catatan tentang pelanggan ini…" value={body} onChange={(e) => setBody(e.target.value)} />
          {body.trim() && (
            <div className="flex items-center gap-2">
              <label className="flex flex-1 items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} /> Sematkan sebagai catatan penting</label>
              <button className="btn-primary px-2 py-1 text-xs" disabled={add.isPending}>Simpan</button>
            </div>
          )}
        </form>
      )}
      {c.notes && (
        <div className="mt-2">
          <p className="text-[11px] text-slate-400">Catatan lama</p>
          <textarea key={c.notes} defaultValue={c.notes} rows={3} readOnly={!editable} aria-label="Catatan lama" className="input resize-none text-xs"
            onBlur={(e) => e.target.value !== c.notes && void api(`/contacts/${c.id}`, { method: 'PATCH', body: { notes: e.target.value || null } }).then(refresh, toastError)} />
        </div>
      )}
    </Section>
  );
}

const row = 'flex items-center gap-2 py-0.5';
const rowLabel = 'w-24 shrink-0 text-xs text-slate-500';

/** Identitas pintar: sapaan, tanggal lahir parsial, kemitraan, peran, rujukan, legal, saluran. */
export function IdentitySection({ c, me }: { c: ContactDetail; me?: Me }) {
  const refresh = useRefresh(c.id);
  const editable = can(me, 'contacts.edit');
  const patch = useMutation({ mutationFn: (body: Record<string, unknown>) => api(`/contacts/${c.id}`, { method: 'PATCH', body }), onSuccess: refresh, onError: toastError });
  const status = useMutation({ mutationFn: (body: Record<string, unknown>) => api(`/contacts/${c.id}/channel-status`, { method: 'PATCH', body }), onSuccess: refresh, onError: toastError });
  const fromProps = () => ({ day: String(c.dobDay ?? ''), month: String(c.dobMonth ?? ''), year: String(c.dobYear ?? '') });
  const [dob, setDob] = useState(fromProps);
  useEffect(() => setDob(fromProps()), [c.dobDay, c.dobMonth, c.dobYear]);
  const dirty = JSON.stringify(dob) !== JSON.stringify(fromProps());
  const [npwp, setNpwp] = useState(c.npwp ?? '');
  useEffect(() => setNpwp(c.npwp ?? ''), [c.npwp]);
  return (
    <Section title="Identitas & relasi">
      <fieldset disabled={!editable}>
        <label className={row}>
          <span className={rowLabel}>Sapaan</span>
          <select className="input py-1 text-xs" value={c.salutation ?? ''} onChange={(e) => patch.mutate({ salutation: e.target.value || null })}>
            <option value="">Otomatis ({c.smart.salutation})</option>
            {SALUTATIONS.map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
        <div className="py-1">
          <span className="text-xs text-slate-500">Tanggal lahir {c.smart.age != null && <b className="text-slate-700">· {c.smart.age} th</b>}{c.smart.birthdayInDays != null && <span className="text-slate-400"> · ulang tahun {c.smart.birthdayInDays === 0 ? 'hari ini' : `${c.smart.birthdayInDays} hari lagi`}</span>}</span>
          <div className="mt-1"><PartialDate value={dob} onChange={setDob} /></div>
          {dirty && (
            <button type="button" className="btn-primary mt-1 px-2 py-1 text-xs" disabled={patch.isPending || !!dob.day !== !!dob.month || (!!dob.year && dob.year.length !== 4)}
              onClick={() => patch.mutate({ dobDay: Number(dob.day) || null, dobMonth: Number(dob.month) || null, dobYear: Number(dob.year) || null })}>
              Simpan tanggal lahir
            </button>
          )}
        </div>
        <label className={row}>
          <span className={rowLabel}>Mitra sejak</span>
          <input key={c.partnerSince ?? ''} type="date" className="input py-1 text-xs" defaultValue={c.partnerSince ?? ''} onBlur={(e) => e.target.value !== (c.partnerSince ?? '') && patch.mutate({ partnerSince: e.target.value || null })} />
        </label>
        <label className={row}>
          <span className={rowLabel}>Tandai VIP</span>
          <input type="checkbox" checked={c.isVip} onChange={(e) => patch.mutate({ isVip: e.target.checked })} />
        </label>
        <label className={row}>
          <span className={rowLabel}>Peran</span>
          <select className="input py-1 text-xs" value={c.decisionRole ?? ''} onChange={(e) => patch.mutate({ decisionRole: e.target.value || null })}>
            <option value="">—</option>
            {Object.entries(DECISION_ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <Referral c={c} onPick={(id) => patch.mutate({ referredByContactId: id })} />
        <label className={row}>
          <span className={rowLabel}>NPWP</span>
          <input className="input py-1 text-xs" inputMode="numeric" value={npwp} onChange={(e) => setNpwp(formatNpwp(e.target.value))} onBlur={() => npwp !== (c.npwp ?? '') && patch.mutate({ npwp: npwp || null })} />
        </label>
        {c.smart.npwpWarning && <p className="mt-1 flex items-center gap-1.5 text-[11px] text-amber-700"><TriangleAlert size={12} /> Kontak bisnis tanpa NPWP. Tetap bisa disimpan.</p>}
        {can(me, 'contacts.sensitive') && <NikRow c={c} onSaved={refresh} />}
        {c.phone && (
          <label className="mt-1 flex items-center gap-2 text-xs text-slate-600">
            <input type="checkbox" checked={c.smart.waStatus === 'none'} onChange={(e) => status.mutate({ waStatus: e.target.checked ? 'none' : null })} /> Nomor ini tidak punya WhatsApp
          </label>
        )}
        {c.email && (
          <label className="flex items-center gap-2 text-xs text-slate-600">
            <input type="checkbox" checked={c.smart.emailStatus === 'bounced'} onChange={(e) => status.mutate({ emailStatus: e.target.checked ? 'bounced' : null })} /> Email ini terpental (bounced)
          </label>
        )}
      </fieldset>
    </Section>
  );
}

function Referral({ c, onPick }: { c: ContactDetail; onPick: (id: string | null) => void }) {
  const [q, setQ] = useState('');
  const results = useQuery({ queryKey: ['contacts', 'referral', q], queryFn: () => api<{ items: ContactRow[] }>(`/contacts?q=${encodeURIComponent(q)}`), enabled: q.trim().length >= 2 });
  return (
    <div className={row}>
      <span className={rowLabel}>Rujukan dari</span>
      {c.referredByContactId ? (
        <span className="flex min-w-0 flex-1 items-center gap-2 text-xs">
          <Link className="truncate text-indigo-600 hover:underline" to={`/contacts?id=${c.referredByContactId}`}>{c.smart.referredBy?.name ?? 'Kontak'}</Link>
          <button type="button" className="text-slate-400 hover:text-red-600" onClick={() => onPick(null)}>hapus</button>
        </span>
      ) : (
        <div className="relative min-w-0 flex-1">
          <input className="input py-1 text-xs" aria-label="Cari kontak perujuk" placeholder="Cari kontak…" value={q} onChange={(e) => setQ(e.target.value)} />
          {q.trim().length >= 2 && !!results.data?.items.length && (
            <div className="absolute inset-x-0 z-10 mt-1 max-h-40 overflow-y-auto rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
              {results.data.items.filter((r) => r.id !== c.id).slice(0, 6).map((r) => (
                <button type="button" key={r.id} className="block w-full truncate px-2 py-1.5 text-left text-xs hover:bg-slate-50" onClick={() => (setQ(''), onPick(r.id))}>{r.name ?? r.phone}</button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** NIK terenkripsi: baru dibuka atas permintaan (tercatat di audit). */
function NikRow({ c, onSaved }: { c: ContactDetail; onSaved: () => void }) {
  const [nik, setNik] = useState<string | null>(null);
  const show = useMutation({ mutationFn: () => api<{ nik: string | null }>(`/contacts/${c.id}/nik`), onSuccess: (r) => setNik(r.nik ?? ''), onError: toastError });
  const save = useMutation({ mutationFn: () => api(`/contacts/${c.id}/nik`, { method: 'PUT', body: { nik: nik || null } }), onSuccess: () => (setNik(null), onSaved()), onError: toastError });
  return (
    <div className={row}>
      <span className={rowLabel}>NIK</span>
      {nik === null ? (
        <button type="button" className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:underline" onClick={() => (c.smart.hasNik ? show.mutate() : setNik(''))}>
          <Eye size={12} /> {c.smart.hasNik ? 'Tersimpan · lihat' : 'Isi NIK'}
        </button>
      ) : (
        <>
          <input className="input py-1 text-xs" inputMode="numeric" aria-label="NIK 16 digit" placeholder="16 digit" value={nik} onChange={(e) => setNik(formatNik(e.target.value))} />
          <button type="button" className="btn-outline px-2 py-1 text-xs" disabled={save.isPending || (!!nik && nik.length !== 16)} onClick={() => save.mutate()}>Simpan</button>
        </>
      )}
    </div>
  );
}

export function CompanySection({ c, me }: { c: ContactDetail; me?: Me }) {
  const refresh = useRefresh(c.id);
  const id = c.smart.company?.id;
  const data = useQuery({
    queryKey: ['company', id],
    queryFn: () => api<{ name: string; npwp: string | null; address: Record<string, string> | null; members: { id: string; name: string | null; decisionRole: string | null }[] }>(`/companies/${id}`),
    enabled: !!id,
  });
  const qc = useQueryClient();
  const [editAddress, setEditAddress] = useState(false);
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(`/companies/${id}`, { method: 'PATCH', body }),
    onSuccess: () => (setEditAddress(false), void qc.invalidateQueries({ queryKey: ['company', id] }), refresh()),
    onError: toastError,
  });
  if (!id || !data.data) return null;
  const co = data.data;
  const editable = can(me, 'contacts.edit');
  return (
    <Section title={`Perusahaan · ${co.name}`}>
      <label className={row}>
        <span className={rowLabel}>NPWP kantor</span>
        <input key={co.npwp ?? ''} className="input py-1 text-xs" readOnly={!editable} defaultValue={co.npwp ?? ''} inputMode="numeric" onChange={(e) => (e.target.value = formatNpwp(e.target.value))} onBlur={(e) => e.target.value !== (co.npwp ?? '') && save.mutate({ npwp: e.target.value || null })} />
      </label>
      <div className="py-1 text-xs text-slate-700">
        {addressLines(co.address).map((l, i) => <p key={i}>{l}</p>)}
        {editable && <button className="text-indigo-600 hover:underline" onClick={() => setEditAddress(true)}>{co.address ? 'Ubah alamat kantor' : '+ Alamat kantor'}</button>}
      </div>
      <p className="mt-1 text-[11px] text-slate-400">Data kantor dipakai bersama oleh semua anggota.</p>
      <ul className="mt-1 space-y-0.5 text-xs">
        {co.members.filter((m) => m.id !== c.id).map((m) => (
          <li key={m.id}><Link className="text-indigo-600 hover:underline" to={`/contacts?id=${m.id}`}>{m.name ?? 'Tanpa nama'}</Link>{m.decisionRole && <span className="text-slate-400"> · {DECISION_ROLES[m.decisionRole as keyof typeof DECISION_ROLES]}</span>}</li>
        ))}
      </ul>
      {editAddress && <AddressModal title="Alamat kantor" initial={emptyAddress} saving={save.isPending} onSave={(f) => save.mutate({ address: toAddressInput(f) })} onClose={() => setEditAddress(false)} />}
    </Section>
  );
}

export function ExtraAddresses({ c, me }: { c: ContactDetail; me?: Me }) {
  const qc = useQueryClient();
  const key = ['contact', c.id, 'addresses'];
  const list = useQuery({ queryKey: key, queryFn: () => api<{ id: string; label: string; address: Record<string, string> }[]>(`/contacts/${c.id}/addresses`) });
  const [label, setLabel] = useState<string | null>(null);
  const editable = can(me, 'contacts.edit');
  const refresh = () => void qc.invalidateQueries({ queryKey: key });
  const add = useMutation({ mutationFn: (address: unknown) => api(`/contacts/${c.id}/addresses`, { body: { label, address } }), onSuccess: () => (setLabel(null), refresh()), onError: toastError });
  const remove = useMutation({ mutationFn: (id: string) => api(`/contact-addresses/${id}`, { method: 'DELETE' }), onSuccess: refresh, onError: toastError });
  const regionCode = (c as ContactDetail & { regionCode?: string | null }).regionCode;
  return (
    <Section title="Alamat lain" action={regionCode && <Link to={`/contacts?area=${c.id}`} className="inline-flex items-center gap-1 text-[11px] text-indigo-600 hover:underline"><MapPin size={11} /> Kontak se-kota</Link>}>
      {list.data?.map((a) => (
        <div key={a.id} className="flex items-start gap-2 py-1 text-xs">
          <div className="min-w-0 flex-1">
            <b className="text-slate-600">{a.label}</b>
            {addressLines(a.address).map((l, i) => <p key={i} className="text-slate-700 [overflow-wrap:anywhere]">{l}</p>)}
          </div>
          {editable && <button className="p-1 text-slate-300 hover:text-red-600" aria-label={`Hapus alamat ${a.label}`} onClick={() => confirm(`Hapus alamat ${a.label}?`) && remove.mutate(a.id)}><Trash2 size={13} /></button>}
        </div>
      ))}
      {editable && (
        <label className="flex items-center gap-2 text-xs text-indigo-600">
          <Plus size={13} />
          <select className="rounded border border-slate-200 bg-white px-1 py-1 text-xs" aria-label="Tambah alamat berlabel" value="" onChange={(e) => setLabel(e.target.value || null)}>
            <option value="">Tambah alamat…</option>
            {ADDRESS_LABELS.map((l) => <option key={l}>{l}</option>)}
          </select>
        </label>
      )}
      {label && <AddressModal title={`Alamat ${label}`} initial={emptyAddress} saving={add.isPending} onSave={(f) => add.mutate(toAddressInput(f))} onClose={() => setLabel(null)} />}
    </Section>
  );
}

const KIND_ICON = { message: MessageSquare, task: CheckSquare, order: ShoppingBag, deal: Briefcase, note: StickyNote } as const;

export function Timeline({ contactId }: { contactId: string }) {
  const data = useQuery({ queryKey: ['contact', contactId, 'timeline'], queryFn: () => api<{ kind: keyof typeof KIND_ICON; id: string; at: string; title: string; link: string | null }[]>(`/contacts/${contactId}/timeline`) });
  return (
    <Section title="Linimasa aktivitas">
      {data.data?.length === 0 && <p className="text-xs text-slate-400">Belum ada aktivitas.</p>}
      <ol className="space-y-2">
        {data.data?.map((x) => {
          const Icon = KIND_ICON[x.kind];
          const body = (
            <span className="flex items-start gap-2 text-xs">
              <Icon size={13} className="mt-0.5 shrink-0 text-slate-400" />
              <span className="min-w-0 flex-1 text-slate-700 [overflow-wrap:anywhere]">{x.title}</span>
              <span className="shrink-0 text-[11px] text-slate-400">{relativeTime(x.at)}</span>
            </span>
          );
          return <li key={`${x.kind}-${x.id}`}>{x.link ? <Link to={x.link} className="block rounded hover:bg-slate-50">{body}</Link> : body}</li>;
        })}
      </ol>
    </Section>
  );
}

export function BestTime({ contactId }: { contactId: string }) {
  const data = useQuery({ queryKey: ['contact', contactId, 'best-time'], queryFn: () => api<{ hour: number; basis: 'riwayat' | 'preferensi' | 'bawaan' }>(`/contacts/${contactId}/best-time`), staleTime: 5 * 60_000 });
  if (!data.data || data.data.basis === 'bawaan') return null;
  return (
    <p className="flex items-center gap-1.5 pt-1 text-[11px] text-slate-500">
      <Clock size={12} /> Paling responsif sekitar {String(data.data.hour).padStart(2, '0')}.00 (dari {data.data.basis})
    </p>
  );
}
