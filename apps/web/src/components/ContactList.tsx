/** Bagian daftar Smart Contact (ADR-0031): tab pintar, tambah cepat, kontak baru bertahap, pengaturan. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, TriangleAlert, Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import { DECISION_ROLES, SALUTATIONS, completeness, formatNpwp, formatPhone, normalizePhone, parseQuickContact, type SmartCrmSettings } from '@omni/shared';
import { api, can, type Me } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { AddressFields, emptyAddress, isAddressEmpty, toAddressInput } from './AddressFields';
import { AiButton, PasteExtractModal, useAiAllowed } from './AiAssist';
import { Modal } from './ui';

export const SMART_TABS = [
  { key: '', label: 'Semua Kontak', count: 'all' },
  { key: 'follow_up', label: 'Perlu Follow-Up', count: 'follow_up' },
  { key: 'occasion', label: 'Ultah / Anniversary (H-7)', count: 'occasion' },
  { key: 'new', label: 'Baru Masuk (24 Jam)', count: 'new' },
  { key: 'duplicate', label: 'Potensi Duplikat', count: 'duplicate' },
  { key: 'review', label: 'Perlu keputusan', count: 'review' },
] as const;

export function SmartTabs({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const counts = useQuery({ queryKey: ['contacts', 'smart-counts'], queryFn: () => api<Record<string, number>>('/contacts/smart-counts'), staleTime: 15_000 });
  return (
    <nav className="no-scrollbar flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200 px-4 md:px-6" aria-label="Tab pintar">
      {SMART_TABS.map((t) => (
        <button
          key={t.key}
          type="button"
          onClick={() => onChange(t.key)}
          aria-current={value === t.key ? 'page' : undefined}
          className={`flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-2 text-xs font-medium ${value === t.key ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
        >
          {t.label}
          {!!counts.data?.[t.count] && <span className={`rounded-full px-1.5 text-[10px] ${value === t.key ? 'bg-indigo-100' : 'bg-slate-100'}`}>{counts.data[t.count]}</span>}
        </button>
      ))}
    </nav>
  );
}

function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

interface Dupe {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  company: string | null;
}

function DuplicateList({ dupes, onOpen, action }: { dupes: Dupe[]; onOpen: (id: string) => void; action?: (d: Dupe) => React.ReactNode }) {
  return (
    <div role="alert" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
      <p className="flex items-center gap-1.5 font-semibold"><TriangleAlert size={13} /> Mungkin sudah ada</p>
      {dupes.map((d) => (
        <div key={d.id} className="mt-1 flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 truncate">{[d.name, formatPhone(d.phone), d.email, d.company].filter(Boolean).join(' · ')}</span>
          <button type="button" className="font-medium underline" onClick={() => onOpen(d.id)}>Buka</button>
          {action?.(d)}
        </div>
      ))}
    </div>
  );
}

/** "Budi Santoso - PT Maju Jaya 08123456789 #distributor" lalu Enter. */
export function QuickAddBar({ me, onOpen }: { me: Me; onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const [line, setLine] = useState('');
  const typed = useDebounced(line);
  const parsed = parseQuickContact(line);
  const ready = !!parsed.name && !!(parsed.phone || parsed.email);
  const probe = parseQuickContact(typed);
  const dupes = useQuery({
    queryKey: ['contacts', 'dupe', probe.phone, probe.email],
    queryFn: () => api<Dupe[]>(`/contacts/check-duplicate?${new URLSearchParams({ ...(probe.phone ? { phone: probe.phone } : {}), ...(probe.email ? { email: probe.email } : {}) })}`),
    enabled: !!(probe.phone || probe.email),
  });
  const found = line.trim() && (parsed.phone || parsed.email) ? (dupes.data ?? []) : [];
  const done = (id: string) => {
    setLine('');
    void qc.invalidateQueries({ queryKey: ['contacts'] });
    void qc.invalidateQueries({ queryKey: ['tags'] });
    onOpen(id);
  };
  const add = useMutation({
    mutationFn: (force: boolean) => api<{ created: boolean; contact?: { id: string }; duplicates: Dupe[] }>('/contacts/quick', { body: { line, force } }),
    onSuccess: (r) => {
      if (r.created) done(r.contact!.id);
      else void qc.invalidateQueries({ queryKey: ['contacts', 'dupe'] });
    },
    onError: toastError,
  });
  /** Gabungkan isian ke kontak lama: hanya mengisi yang kosong. */
  const fill = useMutation({
    mutationFn: async (d: Dupe) => {
      const body = { ...(!d.company && parsed.company ? { company: parsed.company } : {}), ...(!d.email && parsed.email ? { email: parsed.email } : {}), ...(!d.phone && parsed.phone ? { phone: parsed.phone } : {}) };
      if (Object.keys(body).length) await api(`/contacts/${d.id}`, { method: 'PATCH', body });
      for (const name of parsed.tags) await api(`/contacts/${d.id}/tags`, { body: { name } });
      return d.id;
    },
    onSuccess: (id) => (void qc.invalidateQueries({ queryKey: ['contact', id] }), done(id)),
    onError: toastError,
  });
  if (!can(me, 'contacts.create')) return null;
  return (
    <div className="border-b border-slate-100 px-4 py-2 md:px-6">
      <form className="relative" onSubmit={(e) => (e.preventDefault(), ready && !found.length && add.mutate(false))}>
        <Zap size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-indigo-400" />
        <input className="input pl-9" aria-label="Tambah kontak cepat" placeholder="Tambah cepat: Budi Santoso - PT Maju Jaya 08123456789 #distributor ↵" value={line} onChange={(e) => setLine(e.target.value)} />
      </form>
      {line.trim() && (
        <div className="mt-1.5 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-500">
            {parsed.name && <span className="rounded bg-slate-100 px-1.5 py-0.5">Nama: <b>{parsed.name}</b></span>}
            {parsed.company && <span className="rounded bg-slate-100 px-1.5 py-0.5">Perusahaan: {parsed.company}</span>}
            {parsed.phone && <span className="rounded bg-slate-100 px-1.5 py-0.5">{formatPhone(parsed.phone)}</span>}
            {parsed.email && <span className="rounded bg-slate-100 px-1.5 py-0.5">{parsed.email}</span>}
            {parsed.tags.map((t) => <span key={t} className="rounded bg-indigo-50 px-1.5 py-0.5 text-indigo-700">#{t}</span>)}
            {!ready && <span className="text-amber-700">Perlu nama dan nomor HP atau email</span>}
            {ready && !found.length && <span>Tekan Enter untuk menyimpan</span>}
          </div>
          {found.length > 0 && (
            <>
              <DuplicateList dupes={found} onOpen={onOpen} action={(d) => can(me, 'contacts.edit') && <button type="button" className="font-medium underline" disabled={fill.isPending} onClick={() => fill.mutate(d)}>Gabungkan isian</button>} />
              {ready && <button type="button" className="text-xs text-slate-500 underline" disabled={add.isPending} onClick={() => add.mutate(true)}>Tetap buat kontak baru</button>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

/** Tanggal lahir parsial: tahun boleh kosong. */
export function PartialDate({ value, onChange }: { value: { day: string; month: string; year: string }; onChange: (v: { day: string; month: string; year: string }) => void }) {
  return (
    <div className="grid grid-cols-[4.5rem_1fr_5rem] gap-1.5">
      <select className="input px-2" aria-label="Tanggal" value={value.day} onChange={(e) => onChange({ ...value, day: e.target.value })}>
        <option value="">Tgl</option>
        {Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
      </select>
      <select className="input px-2" aria-label="Bulan" value={value.month} onChange={(e) => onChange({ ...value, month: e.target.value })}>
        <option value="">Bulan</option>
        {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
      </select>
      <input className="input px-2" aria-label="Tahun (opsional)" placeholder="Tahun" inputMode="numeric" value={value.year} onChange={(e) => onChange({ ...value, year: e.target.value.replace(/\D/g, '').slice(0, 4) })} />
    </div>
  );
}

const STEPS = ['Utama', 'Perusahaan', 'Pribadi', 'Alamat'] as const;

/** Progressive profiling: hanya Nama + satu saluran yang wajib. */
export function NewContactModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const [step, setStep] = useState<(typeof STEPS)[number]>('Utama');
  const [f, setF] = useState({ name: '', salutation: '', phone: '', email: '', company: '', decisionRole: '', npwp: '' });
  const [dob, setDob] = useState({ day: '', month: '', year: '' });
  const [address, setAddress] = useState(emptyAddress);
  const aiAllowed = useAiAllowed();
  const [pasteOpen, setPasteOpen] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const phone = normalizePhone(f.phone);
  const key = useDebounced(`${phone ?? ''}|${f.email.includes('@') ? f.email.trim() : ''}`);
  const [dPhone, dEmail] = key.split('|') as [string, string];
  const dupes = useQuery({
    queryKey: ['contacts', 'dupe', dPhone, dEmail],
    queryFn: () => api<Dupe[]>(`/contacts/check-duplicate?${new URLSearchParams({ ...(dPhone ? { phone: dPhone } : {}), ...(dEmail ? { email: dEmail } : {}) })}`),
    enabled: !!(dPhone || dEmail),
  });
  const percent = completeness({ ...f, regionCode: address.regionCode, dobDay: Number(dob.day) || null, dobMonth: Number(dob.month) || null }).percent;
  const badPhone = !!f.phone.trim() && !phone;
  const ready = !!f.name.trim() && (!!phone || !!f.email.trim()) && !badPhone;
  const create = useMutation({
    mutationFn: async () => {
      const c = await api<{ id: string }>('/contacts', {
        body: {
          name: f.name.trim(),
          ...(f.phone.trim() ? { phone: f.phone } : {}),
          ...(f.email.trim() ? { email: f.email } : {}),
          ...(f.company.trim() ? { company: f.company } : {}),
          ...(f.salutation ? { salutation: f.salutation } : {}),
          ...(isAddressEmpty(address) ? {} : { address: toAddressInput(address) }),
        },
      });
      const extra = {
        ...(f.decisionRole ? { decisionRole: f.decisionRole } : {}),
        ...(f.npwp ? { npwp: f.npwp } : {}),
        ...(dob.day && dob.month ? { dobDay: Number(dob.day), dobMonth: Number(dob.month), dobYear: dob.year.length === 4 ? Number(dob.year) : null } : {}),
      };
      // Kontak sudah tersimpan; kegagalan detail tambahan hanya diberitahukan
      if (Object.keys(extra).length) await api(`/contacts/${c.id}`, { method: 'PATCH', body: extra }).catch((err) => toastError(err));
      return c;
    },
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: ['contacts'] });
      onCreated(c.id);
      onClose();
    },
    onError: toastError,
  });
  return (
    <Modal title="Kontak baru" onClose={onClose} width="max-w-lg">
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), ready && create.mutate())}>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-indigo-500 transition-all" style={{ width: `${percent}%` }} /></div>
          Kelengkapan {percent}%
        </div>
        <div className="flex gap-1 rounded-lg bg-slate-100 p-0.5 text-xs">
          {STEPS.map((s) => (
            <button type="button" key={s} onClick={() => setStep(s)} className={`flex-1 rounded-md px-2 py-1 max-md:min-h-9 ${step === s ? 'bg-white shadow-sm' : 'text-slate-500'}`}>{s}</button>
          ))}
        </div>
        {aiAllowed && <AiButton onClick={() => setPasteOpen(true)}>Tempel teks / alamat bebas</AiButton>}
        {pasteOpen && (
          <PasteExtractModal onClose={() => setPasteOpen(false)}
            onApply={({ fields, address: found }) => {
              // Hanya mengisi kolom form yang masih kosong; belum tersimpan sampai "Simpan"
              setF((cur) => ({ ...cur, name: cur.name || fields.name || '', salutation: cur.salutation || fields.salutation || '', phone: cur.phone || fields.phone || '', email: cur.email || fields.email || '', company: cur.company || fields.company || '' }));
              if (found && isAddressEmpty(address)) setAddress({ ...emptyAddress, street: found.street, regionCode: found.regionCode ?? '', postalCode: found.postalCode ?? '' });
            }} />
        )}
        {step === 'Utama' && (
          <>
            <div className="grid grid-cols-[6rem_1fr] gap-2">
              <div>
                <label className="label" htmlFor="nc-sapaan">Sapaan</label>
                <select id="nc-sapaan" className="input px-2" value={f.salutation} onChange={set('salutation')}>
                  <option value="">—</option>
                  {SALUTATIONS.map((s) => <option key={s}>{s}</option>)}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="nc-nama">Nama *</label>
                <input id="nc-nama" className="input" value={f.name} onChange={set('name')} autoFocus required />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="nc-hp">Nomor HP</label>
              <input id="nc-hp" className="input" type="tel" placeholder="0812…" value={f.phone} onChange={set('phone')} />
              {phone && <p className="mt-0.5 text-[11px] text-slate-500">Disimpan sebagai {formatPhone(phone)}</p>}
              {badPhone && <p className="mt-0.5 text-[11px] text-red-600">Nomor belum valid</p>}
            </div>
            <div>
              <label className="label" htmlFor="nc-email">Email</label>
              <input id="nc-email" className="input" type="email" value={f.email} onChange={set('email')} />
              <p className="mt-0.5 text-[11px] text-slate-400">Wajib salah satu: nomor HP atau email.</p>
            </div>
          </>
        )}
        {step === 'Perusahaan' && (
          <>
            <div><label className="label" htmlFor="nc-co">Perusahaan</label><input id="nc-co" className="input" value={f.company} onChange={set('company')} /></div>
            <div>
              <label className="label" htmlFor="nc-role">Peran dalam keputusan</label>
              <select id="nc-role" className="input" value={f.decisionRole} onChange={set('decisionRole')}>
                <option value="">—</option>
                {Object.entries(DECISION_ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div><label className="label" htmlFor="nc-npwp">NPWP</label><input id="nc-npwp" className="input" inputMode="numeric" value={f.npwp} onChange={(e) => setF({ ...f, npwp: formatNpwp(e.target.value) })} /></div>
          </>
        )}
        {step === 'Pribadi' && <div><span className="label">Tanggal lahir (tahun boleh kosong)</span><PartialDate value={dob} onChange={setDob} /></div>}
        {step === 'Alamat' && <AddressFields value={address} onChange={setAddress} />}
        {!!dupes.data?.length && key !== '|' && <DuplicateList dupes={dupes.data} onOpen={(id) => (onCreated(id), onClose())} />}
        <button className="btn-primary w-full" disabled={!ready || create.isPending}><Plus size={15} /> {dupes.data?.length && key !== '|' ? 'Tetap simpan' : 'Simpan'}</button>
      </form>
    </Modal>
  );
}

export function SmartSettingsModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const data = useQuery({ queryKey: ['smart-settings'], queryFn: () => api<SmartCrmSettings>('/smart-crm/settings') });
  const [form, setForm] = useState<SmartCrmSettings | null>(null);
  const v = form ?? data.data;
  const save = useMutation({
    mutationFn: () => api('/smart-crm/settings', { method: 'PUT', body: v }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['smart-settings'] });
      void qc.invalidateQueries({ queryKey: ['contacts'] });
      useUi.getState().toast('Pengaturan disimpan', 'info');
      onClose();
    },
    onError: toastError,
  });
  const num = (label: string, k: 'followUpDays' | 'loyalMinOrders' | 'quoteStaleDays') => (
    <label className="block">
      <span className="label">{label}</span>
      <input className="input" type="number" min={1} value={v![k]} onChange={(e) => setForm({ ...v!, [k]: Number(e.target.value) })} />
    </label>
  );
  return (
    <Modal title="Pengaturan Smart CRM" onClose={onClose}>
      {v && (
        <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          {num('Perlu follow-up setelah (hari tanpa interaksi)', 'followUpDays')}
          <label className="block">
            <span className="label">VIP otomatis bila total belanja minimal (Rp, kosong = hanya manual)</span>
            <input className="input" type="number" min={0} value={v.vipMinSpend ?? ''} onChange={(e) => setForm({ ...v, vipMinSpend: e.target.value === '' ? null : Number(e.target.value) })} />
          </label>
          {num('Loyal setelah (jumlah pesanan lunas)', 'loyalMinOrders')}
          {num('Penawaran dianggap diam setelah (hari)', 'quoteStaleDays')}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={v.autoTasks} onChange={(e) => setForm({ ...v, autoTasks: e.target.checked })} />
            <span>Buat tugas otomatis (apresiasi VIP H-7, tagihan lewat tempo, penawaran diam).<span className="block text-xs text-slate-500">Hanya tugas internal; tidak ada pesan ke pelanggan.</span></span>
          </label>
          <button className="btn-primary w-full" disabled={save.isPending}>Simpan</button>
        </form>
      )}
    </Modal>
  );
}
