import { OrderCommerceButtons } from './OrderCommerce';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cake, Link2, Loader2, Plus, ShoppingBag, Trash2, UserPlus } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { RELATION_LABEL, RELATION_TYPES, inverseRelation, normalizePhone } from '@omni/shared';
import { useState, type ReactNode } from 'react';
import { ApiError, api, rupiah, type Product, type ContactDetail, type Tag } from '../lib/api';
import { displayName } from '../lib/format';
import { toastError, useUi } from '../lib/store';
import { Modal } from './ui';
import { AddressFields, addressForm, addressLines, emptyAddress, isAddressEmpty, toAddressInput, useRegionLabels, type AddressForm } from './AddressFields';
import { AddressModal, type AddressedContact } from './ContactAddress';
import { TaskModal } from './TaskModals';
import { ActionHint } from './ActionHint';

const info = (t: string) => useUi.getState().toast(t, 'info');

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="border-b border-slate-100 px-5 py-4">
      <div className="mb-2 flex items-center">
        <h4 className="flex-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{title}</h4>
        {action}
      </div>
      {children}
    </div>
  );
}

// ── Keluarga, relasi & momen penting (ADR-0040): relasi orang = kontak sungguhan, dua arah ──────────
export interface Relationship {
  id: string;
  name: string;
  relation: string;
  birthDay: number | null;
  birthMonth: number | null;
  birthYear: number | null;
  momentLabel: string | null;
  momentDay: number | null;
  momentMonth: number | null;
  momentYear: number | null;
  notes: string | null;
  source: string;
  relatedContactId?: string | null;
  related?: { id: string; accessible: boolean; verificationStatus: string; phone: string | null; email: string | null; hasChannel: boolean } | null;
}
const RELATION: Record<string, string> = RELATION_LABEL;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
export const fmtDate = (d: number | null, m: number | null, y: number | null) => (d && m ? `${d} ${MONTHS[m - 1]}${y ? ` ${y}` : ''}` : null);
function daysUntil(d: number | null, m: number | null) {
  if (!d || !m) return null;
  const now = new Date();
  const t = new Date(now.getFullYear(), m - 1, d);
  if (t < new Date(now.getFullYear(), now.getMonth(), now.getDate())) t.setFullYear(t.getFullYear() + 1);
  return Math.round((t.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86400_000);
}

export function RelationshipsSection({ contactId }: { contactId: string }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const list = useQuery({ queryKey: ['relationships', contactId], queryFn: () => api<Relationship[]>(`/contacts/${contactId}/relationships`) });
  const [edit, setEdit] = useState<Relationship | 'new' | null>(null);
  const [promote, setPromote] = useState<Relationship | null>(null);
  const del = useMutation({ mutationFn: (id: string) => api(`/relationships/${id}`, { method: 'DELETE' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['relationships'] }) });
  return (
    <Section title="Keluarga & relasi" action={<button className="text-slate-400 hover:text-indigo-600 max-md:p-2" title="Tambah" aria-label="Tambah relasi" onClick={() => setEdit('new')}><Plus size={14} /></button>}>
      {!list.data?.length && <ActionHint tone="plain" actions={[{ label: 'Tambah relasi', onClick: () => setEdit('new'), perm: 'contacts.edit', primary: false }]}>Belum ada. Hubungkan pasangan, anak, orang tua, atau rekan kerja — mereka tercatat sebagai kontak dan relasinya terlihat dari kedua sisi.</ActionHint>}
      <div className="space-y-1.5">
        {list.data?.map((r) => {
          const bd = fmtDate(r.birthDay, r.birthMonth, r.birthYear);
          const md = fmtDate(r.momentDay, r.momentMonth, r.momentYear);
          const soon = Math.min(daysUntil(r.birthDay, r.birthMonth) ?? 999, daysUntil(r.momentDay, r.momentMonth) ?? 999);
          const linked = !!r.related;
          return (
            <div key={r.id} className="group flex items-start gap-2 rounded-lg px-1 py-1 text-xs hover:bg-slate-50">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-1">
                  {r.related?.accessible ? (
                    <button type="button" className="font-semibold text-indigo-700 hover:underline" onClick={() => nav(`/contacts?id=${r.related!.id}`)} title="Buka kontak">{r.name}</button>
                  ) : (
                    <b>{r.name}</b>
                  )}
                  <span className="text-slate-400">· {RELATION[r.relation] ?? r.relation}</span>
                  {linked ? <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1 text-[10px] text-emerald-700"><Link2 size={9} /> kontak</span> : <span className="rounded bg-slate-100 px-1 text-[10px] text-slate-500">hanya nama</span>}
                  {r.related && r.related.verificationStatus !== 'verified' && <span className="rounded bg-amber-50 px-1 text-[10px] text-amber-700">belum diverifikasi</span>}
                  {r.source === 'ai' && <span className="rounded bg-violet-50 px-1 text-[10px] text-violet-700">AI</span>}
                </div>
                <button type="button" className="block w-full min-w-0 text-left" onClick={() => setEdit(r)}>
                  {r.related?.accessible && (r.related.phone || r.related.email) && <div className="truncate text-slate-400">{[r.related.phone && `+${r.related.phone}`, r.related.email].filter(Boolean).join(' · ')}</div>}
                  {bd && <div className="text-slate-500"><Cake size={10} className="inline" /> {bd}</div>}
                  {md && <div className="text-slate-500">★ {r.momentLabel ?? 'Momen'}: {md}</div>}
                  {r.notes && <div className="truncate text-slate-400">{r.notes}</div>}
                </button>
                {!linked && <button type="button" className="mt-0.5 inline-flex items-center gap-1 rounded border border-indigo-200 px-1.5 py-0.5 text-[11px] text-indigo-700 hover:bg-indigo-50 max-md:min-h-9" onClick={() => setPromote(r)}><UserPlus size={11} /> Jadikan kontak</button>}
              </div>
              {soon <= 14 && <span className="shrink-0 rounded-full tone-amber px-1.5 text-[10px]">{soon === 0 ? 'hari ini' : `${soon} hari lagi`}</span>}
              <button className="shrink-0 text-slate-300 opacity-0 hover:text-red-600 group-hover:opacity-100 [@media(hover:none)]:p-2 [@media(hover:none)]:opacity-100" aria-label={`Hapus relasi ${r.name}`} onClick={() => confirm(`Hapus relasi dengan ${r.name}?${linked ? ' Relasi balik di kontak itu ikut terhapus; kontaknya tetap ada.' : ''}`) && del.mutate(r.id)}><Trash2 size={12} /></button>
            </div>
          );
        })}
      </div>
      {edit && <RelationshipModal contactId={contactId} rel={edit === 'new' ? null : edit} existingIds={(list.data ?? []).map((r) => r.relatedContactId).filter((x): x is string => !!x)} onClose={() => setEdit(null)} />}
      {promote && <RelationshipModal contactId={contactId} rel={promote} startPromote existingIds={[]} onClose={() => setPromote(null)} />}
    </Section>
  );
}

function DateParts({ label, d, m, y, onChange }: { label: string; d: number | null; m: number | null; y: number | null; onChange: (v: { d: number | null; m: number | null; y: number | null }) => void }) {
  return (
    <div>
      <label className="label">{label}</label>
      <div className="flex gap-1">
        <input type="number" min={1} max={31} placeholder="Tgl" className="input w-16" value={d ?? ''} onChange={(e) => onChange({ d: e.target.value ? Number(e.target.value) : null, m, y })} />
        <select className="input" value={m ?? ''} onChange={(e) => onChange({ d, m: e.target.value ? Number(e.target.value) : null, y })}>
          <option value="">Bulan</option>
          {MONTHS.map((x, i) => <option key={x} value={i + 1}>{x}</option>)}
        </select>
        <input type="number" min={1900} max={2100} placeholder="Tahun (ops.)" className="input w-28" value={y ?? ''} onChange={(e) => onChange({ d, m, y: e.target.value ? Number(e.target.value) : null })} />
      </div>
    </div>
  );
}

type PersonMode = 'existing' | 'new' | 'name';
interface PickedContact { id: string; name: string | null; phone: string | null; email: string | null }

export function RelationshipModal({ contactId, rel, initial, existingIds = [], startPromote, onClose, onSaved }: { contactId: string; rel: Relationship | null; initial?: Partial<Relationship>; existingIds?: string[]; startPromote?: boolean; onClose: () => void; onSaved?: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const linked = !!rel?.related;
  const nameOnly = !!rel && !linked;
  const [mode, setMode] = useState<PersonMode>(rel ? (startPromote ? 'new' : 'name') : initial?.name ? 'name' : 'existing');
  const [f, setF] = useState({
    name: rel?.name ?? initial?.name ?? '',
    relation: rel?.relation ?? initial?.relation ?? 'anak',
    birthDay: rel?.birthDay ?? initial?.birthDay ?? null,
    birthMonth: rel?.birthMonth ?? initial?.birthMonth ?? null,
    birthYear: rel?.birthYear ?? initial?.birthYear ?? null,
    momentLabel: rel?.momentLabel ?? initial?.momentLabel ?? '',
    momentDay: rel?.momentDay ?? initial?.momentDay ?? null,
    momentMonth: rel?.momentMonth ?? initial?.momentMonth ?? null,
    momentYear: rel?.momentYear ?? initial?.momentYear ?? null,
    notes: rel?.notes ?? initial?.notes ?? '',
  });
  // pilih kontak yang sudah ada
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<PickedContact | null>(null);
  const results = useQuery({ queryKey: ['contacts', 'relation-picker', q], queryFn: () => api<{ items: PickedContact[] }>(`/contacts?q=${encodeURIComponent(q)}`), enabled: mode === 'existing' || (nameOnly && mode === 'name' && q.trim().length >= 2) ? q.trim().length >= 2 : false });
  // kontak baru
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/tags'), enabled: mode === 'new' });
  const [nc, setNc] = useState({ name: rel?.name ?? initial?.name ?? '', phone: '', email: '', company: '' });
  const [addr, setAddr] = useState(emptyAddress);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [dupe, setDupe] = useState<{ id: string; name: string | null } | null>(null);
  const newContactBody = () => ({ name: nc.name.trim(), phone: nc.phone.trim() || null, email: nc.email.trim() || null, company: nc.company.trim() || null, tagIds, ...(isAddressEmpty(addr) ? {} : { address: toAddressInput(addr) }) });
  const done = () => (void qc.invalidateQueries({ queryKey: ['relationships'] }), void qc.invalidateQueries({ queryKey: ['contacts'] }), onSaved?.(), onClose());
  const fail = (err: unknown) => (err instanceof ApiError && err.data?.duplicateOf ? setDupe(err.data.duplicateOf as { id: string; name: string | null }) : toastError(err));

  const save = useMutation({
    mutationFn: async () => {
      const common = { relation: f.relation, birthDay: f.birthDay, birthMonth: f.birthMonth, birthYear: f.birthYear, momentLabel: f.momentLabel || null, momentDay: f.momentDay, momentMonth: f.momentMonth, momentYear: f.momentYear, notes: f.notes || null };
      if (rel) {
        await api(`/relationships/${rel.id}`, { method: 'PATCH', body: { ...common, ...(nameOnly ? { name: f.name } : {}) } });
        if (nameOnly && mode === 'new') await api(`/relationships/${rel.id}/promote`, { body: newContactBody() });
        else if (nameOnly && mode === 'existing' && picked) await api(`/relationships/${rel.id}/link`, { body: { relatedContactId: picked.id } });
        return;
      }
      if (mode === 'existing') return api(`/contacts/${contactId}/relationships`, { body: { ...common, relatedContactId: picked!.id } });
      if (mode === 'new') return api(`/contacts/${contactId}/relationships`, { body: { ...common, newContact: newContactBody() } });
      return api(`/contacts/${contactId}/relationships`, { body: { ...common, name: f.name.trim() } });
    },
    onSuccess: done,
    onError: fail,
  });
  const linkExisting = useMutation({ mutationFn: (id: string) => api(`/contacts/${contactId}/relationships`, { body: { relation: f.relation, relatedContactId: id } }), onSuccess: done, onError: toastError });

  const modes: [PersonMode, string][] = rel ? (nameOnly ? [['name', 'Hanya nama'], ['new', 'Jadikan kontak baru'], ['existing', 'Tautkan ke kontak ada']] : []) : [['existing', 'Pilih kontak yang ada'], ['new', 'Buat kontak baru'], ['name', 'Hanya nama']];
  const ready = mode === 'existing' ? (rel && !nameOnly ? true : !!picked) : !!(mode === 'new' ? nc.name.trim() && !(nc.phone.trim() && !normalizePhone(nc.phone)) : f.name.trim());
  const shown = (results.data?.items ?? []).filter((c) => c.id !== contactId && !existingIds.includes(c.id));
  return (
    <Modal title={rel ? (linked ? 'Ubah relasi' : startPromote ? 'Jadikan kontak' : 'Ubah relasi') : 'Tambah keluarga / relasi'} onClose={onClose} width="max-w-lg">
      <div className="space-y-3 overflow-y-auto p-4">
        {modes.length > 0 && (
          <div role="tablist" aria-label="Cara menambahkan orang" className="flex flex-wrap gap-1.5">
            {modes.map(([k, l]) => (
              <button key={k} role="tab" aria-selected={mode === k} type="button" onClick={() => (setMode(k), setDupe(null))} className={`rounded-full border px-3 py-1.5 text-xs ${mode === k ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-600'}`}>{l}</button>
            ))}
          </div>
        )}
        {linked && (
          <div className="flex items-center gap-2 rounded-lg bg-slate-50 p-2 text-xs">
            <Link2 size={14} className="text-emerald-600" />
            <span className="min-w-0 flex-1 truncate">Kontak: <b>{rel!.name}</b></span>
            {rel!.related?.accessible && <button className="text-indigo-600 underline" onClick={() => (onClose(), nav(`/contacts?id=${rel!.related!.id}`))}>Buka</button>}
          </div>
        )}
        <div>
          <label className="label">Hubungan</label>
          <select className="input" value={f.relation} onChange={(e) => setF({ ...f, relation: e.target.value })}>{RELATION_TYPES.map((k) => <option key={k} value={k}>{RELATION[k]}</option>)}</select>
          {mode !== 'name' || linked ? <p className="mt-1 text-[11px] text-slate-400">Relasi tersimpan dua arah: di kontak tujuan tampil sebagai “{RELATION[inverseRelation(f.relation)]}”.</p> : null}
        </div>

        {mode === 'existing' && !(rel && !nameOnly) && (
          <div>
            <label className="label">Cari kontak</label>
            {picked ? (
              <div className="flex items-center gap-2 rounded-lg border border-indigo-300 bg-indigo-50 p-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium">{displayName(picked)}<span className="font-normal text-slate-500"> {picked.phone ? `· +${picked.phone}` : ''}</span></span>
                <button className="text-xs text-indigo-700 underline" onClick={() => setPicked(null)}>Ganti</button>
              </div>
            ) : (
              <>
                <input className="input" placeholder="Nama, nomor, atau email (min. 2 huruf)…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
                <ul className="mt-1 max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-100">
                  {shown.map((c) => (
                    <li key={c.id}>
                      <button type="button" className="flex w-full items-center gap-2 px-2 py-2 text-left text-sm hover:bg-slate-50" onClick={() => setPicked(c)}>
                        <span className="min-w-0 flex-1 truncate font-medium">{displayName(c)}</span>
                        <span className="truncate text-xs text-slate-400">{c.phone ? `+${c.phone}` : c.email}</span>
                      </button>
                    </li>
                  ))}
                  {q.trim().length >= 2 && results.data && !shown.length && <li className="px-2 py-3 text-center text-xs text-slate-400">Tidak ketemu. <button className="text-indigo-600 underline" onClick={() => (setNc((p) => ({ ...p, name: p.name || q })), setMode('new'))}>Buat kontak baru “{q}”</button></li>}
                </ul>
              </>
            )}
          </div>
        )}

        {mode === 'new' && (
          <div className="space-y-2 rounded-lg border border-slate-200 p-3">
            <div className="text-xs font-medium text-slate-600">Data kontak baru</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="sm:col-span-2"><label className="label">Nama</label><input className="input" value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} autoFocus /></div>
              <div><label className="label">Nomor HP</label><input className="input" inputMode="tel" value={nc.phone} onChange={(e) => setNc({ ...nc, phone: e.target.value })} /></div>
              <div><label className="label">Email</label><input className="input" type="email" value={nc.email} onChange={(e) => setNc({ ...nc, email: e.target.value })} /></div>
              <div className="sm:col-span-2"><label className="label">Perusahaan</label><input className="input" value={nc.company} onChange={(e) => setNc({ ...nc, company: e.target.value })} /></div>
            </div>
            {!nc.phone.trim() && !nc.email.trim() && <p className="text-[11px] text-slate-400">Tanpa nomor/email kontak tetap dibuat (mis. anak kecil), tetapi tidak bisa dihubungi sampai dilengkapi.</p>}
            {!!tags.data?.length && (
              <div className="flex flex-wrap gap-1.5">
                {tags.data.map((t) => (
                  <button key={t.id} type="button" aria-pressed={tagIds.includes(t.id)} onClick={() => setTagIds((p) => (p.includes(t.id) ? p.filter((x) => x !== t.id) : [...p, t.id]))} className={`rounded-full border px-2 py-1 text-xs ${tagIds.includes(t.id) ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-slate-200 text-slate-600'}`}>{t.name}</button>
                ))}
              </div>
            )}
            <details><summary className="cursor-pointer text-xs font-medium text-slate-600">Alamat (opsional)</summary><div className="mt-2"><AddressFields value={addr} onChange={setAddr} /></div></details>
            {dupe && (
              <div className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
                Nomor/email ini sudah dipakai kontak <b>{dupe.name ?? 'tanpa nama'}</b>.{' '}
                <button className="font-medium underline" onClick={() => (rel ? (setPicked({ id: dupe.id, name: dupe.name, phone: null, email: null }), setMode('existing')) : linkExisting.mutate(dupe.id))}>{rel ? 'Pilih kontak itu' : 'Hubungkan ke kontak itu'}</button>
              </div>
            )}
          </div>
        )}

        {mode === 'name' && (
          <div>
            <label className="label">Nama</label>
            <input className="input" value={f.name} disabled={linked} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
            {!rel && <p className="mt-1 text-[11px] text-amber-700">Hanya nama: orang ini tidak punya data kontak (tidak bisa dihubungi/dicari). Anda bisa “Jadikan kontak” kapan saja.</p>}
          </div>
        )}

        <DateParts label="Tanggal lahir" d={f.birthDay} m={f.birthMonth} y={f.birthYear} onChange={(v) => setF({ ...f, birthDay: v.d, birthMonth: v.m, birthYear: v.y })} />
        <div><label className="label">Momen penting lain (opsional)</label><input className="input mb-1" placeholder="mis. Anniversary pernikahan, Wisuda" value={f.momentLabel} onChange={(e) => setF({ ...f, momentLabel: e.target.value })} /></div>
        {f.momentLabel && <DateParts label="Tanggal momen" d={f.momentDay} m={f.momentMonth} y={f.momentYear} onChange={(v) => setF({ ...f, momentDay: v.d, momentMonth: v.m, momentYear: v.y })} />}
        <div><label className="label">Catatan khusus</label><textarea className="input" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="mis. suka warna biru, alergi kacang" /></div>
        <button className="btn-primary w-full" disabled={!ready || ((f.birthDay == null) !== (f.birthMonth == null)) || save.isPending} onClick={() => save.mutate()}>
          {save.isPending && <Loader2 size={16} className="animate-spin" />} {mode === 'new' ? (nameOnly ? 'Jadikan kontak & simpan' : 'Buat kontak & simpan relasi') : 'Simpan'}
        </button>
      </div>
    </Modal>
  );
}

// ── Pesanan & LTV ────────────────────────────────────────────────────────────
interface OrderItem { id: string; name: string; qty: number; price: number; total: number }
interface Order { shippingInfo?: { courier: string; service: string; cost: number } | null; dueDate: string | null; id: string; number: string; status: string; total: number; createdAt: string; items: OrderItem[]; attribution: { type: string } | null; source: string; shippingAddress: Record<string, string> | null; shippingCountryCode: string | null; shippingRegionCode: string | null; shippingPostalCode: string | null }
interface Summary { ltv: number; paidOrders: number; openOrders: number; avgOrder: number; lastOrderAt: string | null }
export const ORDER_STATUS: Record<string, [string, string]> = {
  draft: ['Draft', 'tone-slate'],
  confirmed: ['Dikonfirmasi', 'tone-sky'],
  paid: ['Dibayar', 'tone-emerald'],
  shipped: ['Dikirim', 'tone-indigo'],
  completed: ['Selesai', 'tone-teal'],
  cancelled: ['Dibatalkan', 'tone-red'],
};
export const NEXT_STATUS: Record<string, string[]> = { draft: ['confirmed', 'cancelled'], confirmed: ['paid', 'cancelled'], paid: ['shipped', 'completed', 'cancelled'], shipped: ['completed', 'cancelled'], completed: [], cancelled: [] };

export function OrdersSection({ contactId, conversationId }: { contactId: string; conversationId?: string }) {
  const qc = useQueryClient();
  const summary = useQuery({ queryKey: ['contact-summary', contactId], queryFn: () => api<Summary>(`/contacts/${contactId}/summary`) });
  const list = useQuery({ queryKey: ['orders', contactId], queryFn: () => api<Order[]>(`/orders?contactId=${contactId}&limit=10`) });
  const [creating, setCreating] = useState(false);
  const [taskFor, setTaskFor] = useState<Order | null>(null);
  const setDue = useMutation({ mutationFn: (p: { id: string; dueDate: string | null }) => api(`/orders/${p.id}`, { method: 'PATCH', body: { dueDate: p.dueDate } }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['orders', contactId] }), onError: toastError });
  const [editingAddress, setEditingAddress] = useState<Order | null>(null);
  const refresh = () => (void qc.invalidateQueries({ queryKey: ['orders', contactId] }), void qc.invalidateQueries({ queryKey: ['contact-summary', contactId] }));
  const setStatus = useMutation({ mutationFn: (p: { id: string; status: string }) => api(`/orders/${p.id}`, { method: 'PATCH', body: { status: p.status } }), onSuccess: refresh, onError: toastError });
  const setAddress = useMutation({ mutationFn: (p: { id: string; address: AddressForm }) => api(`/orders/${p.id}`, { method: 'PATCH', body: { shippingAddress: isAddressEmpty(p.address) ? null : toAddressInput(p.address) } }), onSuccess: () => (setEditingAddress(null), refresh()), onError: toastError });
  const s = summary.data;
  return (
    <Section title="Pesanan" action={<button className="text-slate-400 hover:text-indigo-600" title="Buat pesanan" onClick={() => setCreating(true)}><Plus size={14} /></button>}>
      {s && (
        <div className="mb-2 grid grid-cols-3 gap-1 text-center">
          <div className="rounded-lg bg-emerald-50 p-1.5"><div className="text-xs font-semibold text-emerald-800">{rupiah(s.ltv)}</div><div className="text-[10px] text-emerald-700">LTV</div></div>
          <div className="rounded-lg bg-slate-50 p-1.5"><div className="text-xs font-semibold">{s.paidOrders}</div><div className="text-[10px] text-slate-500">transaksi</div></div>
          <div className="rounded-lg bg-slate-50 p-1.5"><div className="text-xs font-semibold">{rupiah(s.avgOrder)}</div><div className="text-[10px] text-slate-500">rata-rata</div></div>
        </div>
      )}
      <div className="space-y-1">
        {list.data?.map((o) => (
          <div key={o.id} className="rounded-lg px-1 py-1 text-xs hover:bg-slate-50">
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-[10px] text-slate-400">{o.number}</span>
              <span className={`rounded px-1 text-[10px] ${ORDER_STATUS[o.status]?.[1]}`}>{ORDER_STATUS[o.status]?.[0]}</span>
              {o.attribution && <span className="rounded bg-violet-50 px-1 text-[10px] text-violet-700" title="Diatribusikan ke kampanye">📣</span>}
              <span className="ml-auto font-semibold">{rupiah(o.total)}</span>
            </div>
            <div className="truncate text-slate-500">{o.items.map((i) => `${i.qty}× ${i.name}`).join(', ')}</div>
            <div className="flex gap-1 text-slate-400">
              <span className="min-w-0 flex-1 truncate" title={addressLines(o.shippingAddress).join('\n')}>📍 {addressLines(o.shippingAddress).join(' · ') || 'Alamat kirim belum diisi'}</span>
              {['draft', 'confirmed', 'paid'].includes(o.status) && <button className="shrink-0 text-indigo-600 hover:underline" onClick={() => setEditingAddress(o)}>{addressLines(o.shippingAddress).length ? 'Ubah' : 'Isi alamat'}</button>}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-slate-400">
              {['draft', 'confirmed'].includes(o.status) && (
                <label className="flex items-center gap-1">
                  Jatuh tempo
                  <input key={o.dueDate ?? ''} type="date" className="rounded border border-slate-200 bg-white px-1 text-[11px] text-slate-600" defaultValue={o.dueDate ?? ''} onBlur={(e) => e.target.value !== (o.dueDate ?? '') && setDue.mutate({ id: o.id, dueDate: e.target.value || null })} />
                </label>
              )}
              <OrderCommerceButtons order={o} canSendChat={!!conversationId} onChanged={refresh} />
              <button className="ml-auto text-indigo-600 hover:underline" onClick={() => setTaskFor(o)}>+ Tugas</button>
            </div>
            {NEXT_STATUS[o.status]!.length > 0 && (
              <div className="mt-0.5 flex gap-1">
                {NEXT_STATUS[o.status]!.map((n) => <button key={n} className={`rounded px-1.5 text-[10px] ${n === 'cancelled' ? 'text-red-600 hover:bg-red-50' : 'bg-slate-100 hover:bg-indigo-100'}`} onClick={() => (n !== 'cancelled' || confirm('Batalkan pesanan?')) && setStatus.mutate({ id: o.id, status: n })}>→ {ORDER_STATUS[n]![0]}</button>)}
              </div>
            )}
          </div>
        ))}
        {list.data?.length === 0 && <ActionHint tone="plain" actions={[{ label: 'Buat pesanan', onClick: () => setCreating(true), perm: 'orders.create', primary: false }]}>Belum ada pesanan.</ActionHint>}
      </div>
      {editingAddress && <AddressModal title={`Alamat kirim ${editingAddress.number}`} initial={addressForm(editingAddress.shippingAddress, { countryCode: editingAddress.shippingCountryCode, regionCode: editingAddress.shippingRegionCode, postalCode: editingAddress.shippingPostalCode })} saving={setAddress.isPending} onSave={(address) => setAddress.mutate({ id: editingAddress.id, address })} onClose={() => setEditingAddress(null)} />}
      {creating && <OrderModal contactId={contactId} conversationId={conversationId} onClose={() => (setCreating(false), refresh())} />}
      {taskFor && <TaskModal defaults={{ title: `Tindak lanjut pesanan ${taskFor.number}`, contactId, conversationId, sourceKind: 'order', sourceId: taskFor.id, type: 'followup' }} onClose={() => setTaskFor(null)} />}
    </Section>
  );
}

interface Variant { id: string; name: string; price: number | null; stock: number | null; active: boolean }
/** Peringatan halus (tidak memblokir) untuk kontak bisnis tanpa NPWP (ADR-0031). */
function NpwpNotice({ contactId, onLeave }: { contactId: string; onLeave: () => void }) {
  const c = useQuery({ queryKey: ['contact', contactId], queryFn: () => api<ContactDetail>(`/contacts/${contactId}`) });
  if (!c.data?.smart?.npwpWarning) return null;
  return <ActionHint className="mb-3" onDone={onLeave} actions={[{ label: 'Lengkapi profil kontak', to: `/contacts?id=${contactId}`, perm: 'contacts.edit', primary: false }]}>Kontak bisnis ini belum punya NPWP. Pesanan tetap bisa dibuat.</ActionHint>;
}

export function OrderModal({ contactId, conversationId, onClose }: { contactId: string; conversationId?: string; onClose: () => void }) {
  const [q, setQ] = useState('');
  const products = useQuery({ queryKey: ['products-pick', q], queryFn: () => api<Product[]>(`/products?q=${encodeURIComponent(q)}`) });
  const [items, setItems] = useState<{ key: string; productId?: string; variantId?: string; name: string; price: number; qty: number }[]>([]);
  const [discount, setDiscount] = useState(0);
  const [shipping, setShipping] = useState(0);
  const [notes, setNotes] = useState('');
  const [pickVariants, setPickVariants] = useState<Product | null>(null);
  // Alamat kirim: bawaan = salinan alamat kontak (dilakukan server); diisi di sini hanya bila diubah
  const contact = useQuery({ queryKey: ['contact', contactId], queryFn: () => api<AddressedContact>(`/contacts/${contactId}`) });
  const [shipTo, setShipTo] = useState<AddressForm | null>(null);
  const [editShipTo, setEditShipTo] = useState(false);
  const [dueDate, setDueDate] = useState('');
  const defaultShipTo = addressForm(contact.data?.customAttrs, contact.data ?? {});
  const regionName = useRegionLabels(shipTo?.regionCode ? [shipTo.regionCode] : []);
  const shipLines = shipTo
    ? [shipTo.street, [regionName(shipTo.regionCode)?.label, shipTo.postalCode].filter(Boolean).join(' '), shipTo.landmark].filter(Boolean)
    : addressLines(contact.data?.customAttrs);
  const variants = useQuery({ queryKey: ['variants', pickVariants?.id], queryFn: () => api<Variant[]>(`/products/${pickVariants!.id}/variants`), enabled: !!pickVariants });
  const add = (it: { productId: string; variantId?: string; name: string; price: number }) => {
    const key = it.variantId ?? it.productId;
    setItems((prev) => (prev.some((x) => x.key === key) ? prev.map((x) => (x.key === key ? { ...x, qty: x.qty + 1 } : x)) : [...prev, { ...it, key, qty: 1 }]));
  };
  const subtotal = items.reduce((a, i) => a + i.price * i.qty, 0);
  const create = useMutation({
    mutationFn: (status: 'draft' | 'confirmed') => api<{ number: string }>('/orders', { body: { ...(dueDate ? { dueDate } : {}), contactId, conversationId, items: items.map((i) => ({ productId: i.productId, variantId: i.variantId, qty: i.qty, price: i.price })), discount, shipping, notes: notes || null, status, ...(shipTo ? { shippingAddress: isAddressEmpty(shipTo) ? null : toAddressInput(shipTo) } : {}) } }),
    onSuccess: (o) => (info(`Pesanan ${o.number} dibuat`), onClose()),
    onError: toastError,
  });
  return (
    <Modal title="Buat pesanan" onClose={onClose} width="max-w-2xl">
      <NpwpNotice contactId={contactId} onLeave={onClose} />
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <input className="input mb-2" placeholder="Cari produk…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <div className="max-h-72 space-y-1 overflow-y-auto">
            {products.data?.filter((p) => p.active).map((p) => (
              <button key={p.id} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-slate-50" onClick={() => setPickVariants(p)}>
                <span className="flex-1 truncate">{p.name}</span><span className="text-xs text-slate-500">{rupiah(p.price)}</span>
              </button>
            ))}
          </div>
          {pickVariants && (
            <div className="mt-2 rounded-lg bg-slate-50 p-2 text-sm">
              <div className="mb-1 text-xs font-semibold">{pickVariants.name}</div>
              <button className="mr-1 mb-1 rounded bg-white px-2 py-0.5 text-xs ring-1 ring-slate-200" onClick={() => add({ productId: pickVariants.id, name: pickVariants.name, price: pickVariants.price })}>Tanpa varian · {rupiah(pickVariants.price)}</button>
              {variants.data?.filter((v) => v.active).map((v) => (
                <button key={v.id} disabled={v.stock === 0} className="mr-1 mb-1 rounded bg-white px-2 py-0.5 text-xs ring-1 ring-slate-200 disabled:opacity-40" onClick={() => add({ productId: pickVariants.id, variantId: v.id, name: `${pickVariants.name} — ${v.name}`, price: v.price ?? pickVariants.price })}>
                  {v.name} · {rupiah(v.price ?? pickVariants.price)}{v.stock != null ? ` · stok ${v.stock}` : ''}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="space-y-2 text-sm">
          {!items.length && <p className="text-xs text-slate-400">Pilih produk di kiri.</p>}
          {items.map((i) => (
            <div key={i.key} className="flex items-center gap-2">
              <span className="flex-1 truncate text-xs">{i.name}</span>
              <input type="number" min={1} className="input w-14 py-0.5 text-xs" value={i.qty} onChange={(e) => setItems(items.map((x) => (x.key === i.key ? { ...x, qty: Math.max(1, Number(e.target.value)) } : x)))} />
              <input type="number" min={0} className="input w-24 py-0.5 text-xs" value={i.price} onChange={(e) => setItems(items.map((x) => (x.key === i.key ? { ...x, price: Number(e.target.value) } : x)))} title="Harga satuan" />
              <button className="text-slate-400 hover:text-red-600" onClick={() => setItems(items.filter((x) => x.key !== i.key))}><Trash2 size={12} /></button>
            </div>
          ))}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border-t border-slate-100 pt-2">
            <label className="text-xs">Diskon<input type="number" min={0} className="input py-1" value={discount} onChange={(e) => setDiscount(Number(e.target.value))} /></label>
            <label className="text-xs">Ongkir<input type="number" min={0} className="input py-1" value={shipping} onChange={(e) => setShipping(Number(e.target.value))} /></label>
          </div>
          <div className="rounded-lg bg-slate-50 p-2 text-xs">
            <div className="flex items-center gap-2"><span className="flex-1 font-medium">Alamat kirim</span><button type="button" className="text-indigo-600 hover:underline" onClick={() => setEditShipTo(true)}>{shipLines.length ? 'Ubah' : 'Isi'}</button></div>
            <p className="text-slate-500">{shipLines.join(' · ') || 'Belum diisi'}</p>
          </div>
          <textarea className="input text-xs" rows={2} placeholder="Catatan (permintaan khusus)" value={notes} onChange={(e) => setNotes(e.target.value)} />
          {editShipTo && <AddressModal title="Alamat kirim" initial={shipTo ?? defaultShipTo} saving={false} onSave={(v) => (setShipTo(v), setEditShipTo(false))} onClose={() => setEditShipTo(false)} />}
          <div className="flex justify-between font-semibold"><span>Total</span><span>{rupiah(Math.max(0, subtotal - discount + shipping))}</span></div>
          <label className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            Jatuh tempo pembayaran
            <input type="date" className="input w-40 py-1 text-xs" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </label>
          <div className="flex gap-2">
            <button className="btn-outline flex-1" disabled={!items.length || create.isPending} onClick={() => create.mutate('draft')}>Simpan draft</button>
            <button className="btn-primary flex-1" disabled={!items.length || create.isPending} onClick={() => create.mutate('confirmed')}><ShoppingBag size={14} /> Konfirmasi</button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ── Deal di semua pipeline ───────────────────────────────────────────────────
interface Deal { id: string; pipelineId: string; pipelineName: string; stageId: string; stageName: string; stageColor: string; title: string | null; value: number | null; status: string }
interface Pipeline { id: string; name: string; isDefault: boolean; stages: { id: string; name: string; color: string; kind: string }[] }
export function DealsSection({ contactId }: { contactId: string }) {
  const qc = useQueryClient();
  const deals = useQuery({ queryKey: ['contact-deals', contactId], queryFn: () => api<Deal[]>(`/contacts/${contactId}/deals`) });
  const pipelines = useQuery({ queryKey: ['pipelines'], queryFn: () => api<Pipeline[]>('/pipelines'), staleTime: 60_000 });
  const [adding, setAdding] = useState(false);
  const [taskFor, setTaskFor] = useState<Deal | null>(null);
  const [f, setF] = useState({ pipelineId: '', stageId: '', title: '', value: '' });
  const refresh = () => (void qc.invalidateQueries({ queryKey: ['contact-deals', contactId] }), void qc.invalidateQueries({ queryKey: ['contact', contactId] }), void qc.invalidateQueries({ queryKey: ['pipeline-board'] }));
  const move = useMutation({ mutationFn: (p: { id: string; stageId: string }) => api(`/deals/${p.id}`, { method: 'PATCH', body: { stageId: p.stageId } }), onSuccess: refresh, onError: toastError });
  const add = useMutation({
    mutationFn: () => api('/deals', { body: { contactId, stageId: f.stageId, title: f.title || null, value: f.value ? Number(f.value) : null } }),
    onSuccess: () => (setAdding(false), setF({ pipelineId: '', stageId: '', title: '', value: '' }), refresh()),
    onError: toastError,
  });
  const pl = pipelines.data?.find((p) => p.id === (f.pipelineId || pipelines.data?.find((x) => !x.isDefault)?.id || pipelines.data?.[0]?.id));
  return (
    <Section title="Deal (semua pipeline)" action={<button className="text-slate-400 hover:text-indigo-600" title="Tambah deal" onClick={() => setAdding((v) => !v)}><Plus size={14} /></button>}>
      <div className="space-y-1.5">
        {deals.data?.map((d) => {
          const stages = pipelines.data?.find((p) => p.id === d.pipelineId)?.stages ?? [];
          return (
            <div key={d.id} className="text-xs">
              <div className="flex items-center gap-1"><span className="text-slate-400">{d.pipelineName}</span>{d.title && <span>· {d.title}</span>}{d.value != null && <span className="ml-auto font-semibold">{rupiah(d.value)}</span>}</div>
              <select className="input mt-0.5 py-0.5 text-xs" style={{ color: d.stageColor }} value={d.stageId} onChange={(e) => move.mutate({ id: d.id, stageId: e.target.value })}>
                {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <button className="text-indigo-600 hover:underline" onClick={() => setTaskFor(d)}>+ Tugas</button>
            </div>
          );
        })}
        {deals.data?.length === 0 && !adding && <ActionHint tone="plain" actions={[{ label: 'Tambah deal', onClick: () => setAdding(true), perm: 'pipeline.create', primary: false }]}>Belum ada deal.</ActionHint>}
      </div>
      {taskFor && <TaskModal defaults={{ title: `Follow-up deal ${taskFor.title ?? taskFor.pipelineName}`, contactId, sourceKind: 'deal', sourceId: taskFor.id, type: 'followup' }} onClose={() => setTaskFor(null)} />}
      {adding && pl && (
        <div className="mt-2 space-y-1 rounded-lg bg-slate-50 p-2">
          <select className="input py-1 text-xs" value={pl.id} onChange={(e) => setF({ ...f, pipelineId: e.target.value, stageId: '' })}>{pipelines.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <select className="input py-1 text-xs" value={f.stageId} onChange={(e) => setF({ ...f, stageId: e.target.value })}><option value="">Tahap…</option>{pl.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
          <input className="input py-1 text-xs" placeholder="Judul (mis. Repeat order Januari)" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
          <input className="input py-1 text-xs" type="number" placeholder="Nilai (Rp)" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} />
          <button className="btn-primary w-full py-1 text-xs" disabled={!f.stageId || add.isPending} onClick={() => add.mutate()}>Tambah deal</button>
        </div>
      )}
    </Section>
  );
}
