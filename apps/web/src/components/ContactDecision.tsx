/** Kartu keputusan kontak baru dari chat masuk (ADR-0040): tambah / gabung / abaikan / bukan pelanggan. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Check, GitMerge, Loader2, UserCheck, UserPlus, UserX } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { SALUTATIONS } from '@omni/shared';
import { ApiError, api, type ContactRow, type Tag, type VerificationStatus } from '../lib/api';
import { displayName } from '../lib/format';
import { toastError, useUi } from '../lib/store';
import { AddressFields, emptyAddress, isAddressEmpty, toAddressInput } from './AddressFields';
import { Modal } from './ui';

export interface DecisionContact {
  id: string;
  name: string | null;
  channelDisplayName?: string | null;
  phone: string | null;
  email?: string | null;
  verificationStatus?: VerificationStatus;
}
interface Suggestion { id: string; name: string | null; phone: string | null; email: string | null; reason: string }

const REASON_TONE: Record<string, string> = { 'nomor sama': 'tone-emerald', 'email sama': 'tone-emerald', 'nama mirip': 'tone-amber' };

function useDecide(contactId: string, onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api<{ ok: true; contactId: string }>(`/contacts/${contactId}/decision`, { body }),
    onSuccess: (_r, body) => {
      void qc.invalidateQueries();
      useUi.getState().toast(({ add: 'Kontak ditambahkan', merge: 'Digabungkan ke kontak yang sudah ada', ignore: 'Diabaikan — percakapan tersimpan, bisa dipulihkan', not_customer: 'Ditandai bukan pelanggan', approve: 'Kontak disetujui', reopen: 'Dipulihkan ke daftar keputusan' } as Record<string, string>)[String(body.action)] ?? 'Tersimpan', 'info');
      onDone?.();
    },
    onError: toastError,
  });
}

export function DecisionCard({ contact, onDone, className = '' }: { contact: DecisionContact; onDone?: () => void; className?: string }) {
  const [modal, setModal] = useState<'add' | 'merge' | null>(null);
  const review = contact.verificationStatus === 'needs_review';
  const sug = useQuery({ queryKey: ['match-suggestions', contact.id], queryFn: () => api<{ suggestions: Suggestion[] }>(`/contacts/${contact.id}/match-suggestions`), staleTime: 30_000 });
  const decide = useDecide(contact.id, onDone);
  const top = sug.data?.suggestions[0];
  const profile = contact.channelDisplayName || contact.name;
  return (
    <section className={`rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-sm ${className}`} aria-label="Keputusan kontak baru">
      <div className="flex items-start gap-2">
        <UserPlus size={18} className="mt-0.5 shrink-0 text-amber-700" />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-amber-950">{review ? 'Kontak dibuat otomatis — perlu ditinjau' : 'Kontak baru — belum ada di daftar kontak'}</div>
          <p className="mt-0.5 break-words text-xs text-amber-900/80">
            {profile ? <>Nama profil di channel: <b>{profile}</b>. </> : null}
            {contact.phone ? <>Nomor <b>+{contact.phone}</b>. </> : null}
            {review ? 'Setujui apa adanya, lengkapi, atau gabungkan ke kontak yang sudah ada.' : 'Percakapan tetap tercatat. Pilih apa yang dilakukan dengan pengirim ini.'}
          </p>
        </div>
      </div>
      {!!sug.data?.suggestions.length && (
        <div className="mt-2 rounded-lg bg-white/70 p-2 text-xs">
          <div className="mb-1 text-slate-500">Mungkin orang yang sama dengan:</div>
          <ul className="space-y-1">
            {sug.data.suggestions.slice(0, 3).map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">{displayName(s)}{s.phone ? <span className="font-normal text-slate-400"> · +{s.phone}</span> : null}</span>
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${REASON_TONE[s.reason] ?? 'tone-slate'}`}>{s.reason}</span>
                <button className="btn-outline px-2 py-1 text-[11px]" disabled={decide.isPending} onClick={() => confirm(`Gabungkan percakapan ini ke ${displayName(s)}? Bisa dibatalkan dari riwayat gabung.`) && decide.mutate({ action: 'merge', targetId: s.id })}>
                  <GitMerge size={12} /> Gabungkan
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {review && (
          <button className="btn-primary px-2.5 py-1.5 text-xs" disabled={decide.isPending} onClick={() => decide.mutate({ action: 'approve' })}>
            <Check size={14} /> Setujui
          </button>
        )}
        <button className={`${review ? 'btn-outline' : 'btn-primary'} px-2.5 py-1.5 text-xs`} disabled={decide.isPending} onClick={() => setModal('add')}>
          <UserCheck size={14} /> {review ? 'Lengkapi data' : 'Tambah sebagai kontak baru'}
        </button>
        <button className="btn-outline px-2.5 py-1.5 text-xs" disabled={decide.isPending} onClick={() => setModal('merge')}>
          <GitMerge size={14} /> {top ? 'Gabungkan ke kontak lain' : 'Gabungkan ke kontak yang ada'}
        </button>
        <button className="btn-outline px-2.5 py-1.5 text-xs" disabled={decide.isPending} onClick={() => confirm('Abaikan pengirim ini (spam)? Percakapan keluar dari antrean dan AI/otomasi berhenti. Bisa dipulihkan dari Kontak → Perlu keputusan.') && decide.mutate({ action: 'ignore' })}>
          <Ban size={14} /> Abaikan / spam
        </button>
        <button className="btn-outline px-2.5 py-1.5 text-xs" disabled={decide.isPending} onClick={() => decide.mutate({ action: 'not_customer' })}>
          <UserX size={14} /> Bukan pelanggan
        </button>
        {decide.isPending && <Loader2 size={16} className="animate-spin self-center text-slate-400" />}
      </div>
      {modal === 'add' && <AddContactModal contact={contact} onClose={() => setModal(null)} onDone={onDone} onMerge={(id) => decide.mutate({ action: 'merge', targetId: id }, { onSuccess: () => setModal(null) })} />}
      {modal === 'merge' && <MergeModal contact={contact} suggestions={sug.data?.suggestions ?? []} onClose={() => setModal(null)} onDone={onDone} />}
    </section>
  );
}

function AddContactModal({ contact, onClose, onDone, onMerge }: { contact: DecisionContact; onClose: () => void; onDone?: () => void; onMerge: (id: string) => void }) {
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/tags') });
  const [f, setF] = useState({ name: contact.name || contact.channelDisplayName || '', phone: contact.phone ?? '', email: contact.email ?? '', company: '', salutation: '' });
  const [addr, setAddr] = useState(emptyAddress);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [dupe, setDupe] = useState<{ id: string; name: string | null } | null>(null);
  const decide = useDecide(contact.id, () => (onClose(), onDone?.()));
  const submit = () => {
    setDupe(null);
    decide.mutate(
      { action: 'add', contact: { name: f.name.trim(), phone: f.phone.trim() || null, email: f.email.trim() || null, company: f.company.trim() || null, salutation: f.salutation || null, tagIds, ...(isAddressEmpty(addr) ? {} : { address: toAddressInput(addr) }) } },
      { onError: (err) => (err instanceof ApiError && err.data?.duplicateOf ? setDupe(err.data.duplicateOf as { id: string; name: string | null }) : toastError(err)) },
    );
  };
  return (
    <Modal title="Tambah sebagai kontak baru" onClose={onClose} width="max-w-lg">
      <div className="space-y-3 overflow-y-auto p-4">
        <p className="text-xs text-slate-500">Nama dari profil channel{contact.channelDisplayName ? <> (<b>{contact.channelDisplayName}</b>)</> : ''} hanya saran — nama resmi kontak ditentukan di sini dan nama profil tetap tersimpan terpisah.</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="sm:col-span-2"><label className="label">Nama kontak</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></div>
          <div><label className="label">Nomor HP</label><input className="input" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
          <div><label className="label">Email</label><input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
          <div><label className="label">Perusahaan</label><input className="input" value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} /></div>
          <div><label className="label">Sapaan</label><select className="input" value={f.salutation} onChange={(e) => setF({ ...f, salutation: e.target.value })}><option value="">—</option>{SALUTATIONS.map((s) => <option key={s}>{s}</option>)}</select></div>
        </div>
        {!!tags.data?.length && (
          <div>
            <label className="label">Tag</label>
            <div className="flex flex-wrap gap-1.5">
              {tags.data.map((t) => (
                <button key={t.id} type="button" aria-pressed={tagIds.includes(t.id)} onClick={() => setTagIds((p) => (p.includes(t.id) ? p.filter((x) => x !== t.id) : [...p, t.id]))} className={`rounded-full border px-2 py-1 text-xs ${tagIds.includes(t.id) ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-600'}`}>
                  {t.name}
                </button>
              ))}
            </div>
          </div>
        )}
        <details className="rounded-lg border border-slate-200 p-2">
          <summary className="cursor-pointer text-xs font-medium text-slate-600">Alamat (opsional)</summary>
          <div className="mt-2"><AddressFields value={addr} onChange={setAddr} /></div>
        </details>
        {dupe && (
          <div className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
            Nomor/email ini sudah dipakai kontak <b>{dupe.name ?? 'tanpa nama'}</b>.{' '}
            <button className="font-medium underline" onClick={() => onMerge(dupe.id)}>Gabungkan ke kontak itu</button>
          </div>
        )}
        <button className="btn-primary w-full" disabled={!f.name.trim() || decide.isPending} onClick={submit}>
          {decide.isPending && <Loader2 size={16} className="animate-spin" />} Simpan kontak
        </button>
      </div>
    </Modal>
  );
}

function MergeModal({ contact, suggestions, onClose, onDone }: { contact: DecisionContact; suggestions: Suggestion[]; onClose: () => void; onDone?: () => void }) {
  const [q, setQ] = useState('');
  const results = useQuery({ queryKey: ['contacts', 'merge-picker', q], queryFn: () => api<{ items: ContactRow[] }>(`/contacts?q=${encodeURIComponent(q)}`), enabled: q.trim().length >= 2 });
  const decide = useDecide(contact.id, () => (onClose(), onDone?.()));
  const list: { id: string; name: string | null; phone: string | null; email: string | null; reason?: string }[] = q.trim().length >= 2 ? (results.data?.items ?? []).filter((c) => c.id !== contact.id) : suggestions;
  return (
    <Modal title="Gabungkan ke kontak yang sudah ada" onClose={onClose}>
      <div className="space-y-2 overflow-y-auto p-4">
        <input className="input" placeholder="Cari nama, nomor, atau email…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        {!q && <div className="text-xs text-slate-500">{suggestions.length ? 'Saran kecocokan:' : 'Ketik minimal 2 huruf untuk mencari.'}</div>}
        <ul className="divide-y divide-slate-100">
          {list.map((c) => (
            <li key={c.id} className="flex items-center gap-2 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{displayName(c)}</div>
                <div className="truncate text-xs text-slate-400">{[c.phone && `+${c.phone}`, c.email].filter(Boolean).join(' · ')}</div>
              </div>
              {c.reason && <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${REASON_TONE[c.reason] ?? 'tone-slate'}`}>{c.reason}</span>}
              <button className="btn-outline px-2 py-1 text-xs" disabled={decide.isPending} onClick={() => confirm(`Gabungkan ke ${displayName(c)}? Percakapan & riwayat pindah ke kontak itu (bisa dibatalkan).`) && decide.mutate({ action: 'merge', targetId: c.id })}>Pilih</button>
            </li>
          ))}
        </ul>
        {q.trim().length >= 2 && results.data && !list.length && <div className="py-4 text-center text-xs text-slate-400">Tidak ada kontak yang cocok.</div>}
      </div>
    </Modal>
  );
}

// ── Antrean peninjauan (Kontak → Perlu keputusan) ─────────────────────────────────────────────
interface ReviewItem extends DecisionContact { createdAt: string; conversationId: string | null; channelName: string | null; lastMessagePreview: string | null; inboundCount: number }

export function ReviewQueue() {
  const [status, setStatus] = useState<'undecided' | 'ignored' | 'not_customer'>('undecided');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['contacts', 'review', status], queryFn: () => api<{ items: ReviewItem[] }>(`/contacts/review?status=${status}`) });
  const reopen = useMutation({ mutationFn: (id: string) => api(`/contacts/${id}/decision`, { body: { action: 'reopen' } }), onSuccess: () => void qc.invalidateQueries(), onError: toastError });
  return (
    <div className="flex-1 overflow-y-auto p-3 md:p-4">
      <div className="mb-3 flex flex-wrap gap-1.5" role="tablist" aria-label="Status keputusan">
        {([['undecided', 'Menunggu keputusan'], ['ignored', 'Diabaikan'], ['not_customer', 'Bukan pelanggan']] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={status === k} onClick={() => setStatus(k)} className={`rounded-full border px-3 py-1.5 text-xs ${status === k ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-600'}`}>{l}</button>
        ))}
      </div>
      {q.isLoading && <div className="py-8 text-center text-sm text-slate-400">Memuat…</div>}
      {q.data && !q.data.items.length && <div className="py-12 text-center text-sm text-slate-400">{status === 'undecided' ? 'Tidak ada kontak yang menunggu keputusan. 🎉' : 'Kosong.'}</div>}
      <div className="mx-auto grid max-w-3xl gap-3">
        {q.data?.items.map((c) => (
          <article key={c.id} className="rounded-xl border border-slate-200 bg-white p-3">
            <div className="mb-2 flex flex-wrap items-baseline gap-x-2 text-xs text-slate-500">
              <b className="text-sm text-slate-800">{displayName({ name: c.name ?? c.channelDisplayName ?? null, phone: c.phone })}</b>
              {c.channelName && <span>via {c.channelName}</span>}
              <span>· {c.inboundCount} pesan masuk</span>
              {c.conversationId && <Link className="ml-auto text-indigo-600 hover:underline" to={`/inbox/${c.conversationId}`}>Buka percakapan</Link>}
            </div>
            {c.lastMessagePreview && <p className="mb-2 truncate rounded-lg bg-slate-50 px-2 py-1 text-xs text-slate-600">“{c.lastMessagePreview}”</p>}
            {status === 'undecided' ? <DecisionCard contact={c} /> : <button className="btn-outline px-2.5 py-1.5 text-xs" onClick={() => reopen.mutate(c.id)}>Pulihkan ke daftar keputusan</button>}
          </article>
        ))}
      </div>
    </div>
  );
}
