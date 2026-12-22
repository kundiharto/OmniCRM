import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Eye, Loader2, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Empty, Modal } from '../components/ui';
import { RegionPicker } from '../components/AddressFields';
import { api, type Channel, type LeadStatus, type Tag } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { ActionHint, useDeepLink } from '../components/ActionHint';
import { FieldModal } from './ContactFields';

const info = (t: string) => useUi.getState().toast(t, 'info');
const REL: Record<string, string> = { pasangan: 'Pasangan', anak: 'Anak', orang_tua: 'Orang tua', saudara: 'Saudara', lainnya: 'Lainnya' };
const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

// ── Segmen ───────────────────────────────────────────────────────────────────
export interface Filters {
  tagIds?: string[];
  leadStatusIds?: string[];
  birthdayMonth?: { fieldKey: string; month: number } | null;
  hasRelation?: string[];
  relationBirthdayMonth?: number | null;
  recencyDaysMin?: number | null;
  recencyDaysMax?: number | null;
  frequencyMin?: number | null;
  monetaryMin?: number | null;
  inactiveDaysMin?: number | null;
  consent?: 'opted_in' | 'not_opted_out' | null;
  bookedWithinDays?: number | null;
  neverBooked?: boolean | null;
  regionCodes?: string[];
}
interface Segment { id: string; name: string; filters: Filters; count: number }

export function SegmentsTab() {
  const list = useQuery({ queryKey: ['segments'], queryFn: () => api<Segment[]>('/segments') });
  const [edit, setEdit] = useState<Segment | 'new' | null>(null);
  useDeepLink('new-segment', () => setEdit('new'));
  return (
    <>
      <div className="mb-6 flex items-start gap-3">
        <div className="flex-1"><h1 className="text-xl font-semibold">Segmen dinamis</h1><p className="text-sm text-slate-500">Kelompok pelanggan berdasarkan filter yang selalu diperbarui — dipakai untuk blast dan otomasi siklus hidup.</p></div>
        <button className="btn-primary" onClick={() => setEdit('new')}><Plus size={16} /> Segmen</button>
      </div>
      {list.data?.length === 0 && <Empty icon={<Sparkles size={36} />} title="Belum ada segmen" actions={[{ label: 'Buat segmen', onClick: () => setEdit('new'), perm: 'lifecycle.manage' }]} />}
      <div className="grid gap-3 md:grid-cols-2">
        {list.data?.map((s) => (
          <button key={s.id} onClick={() => setEdit(s)} className="rounded-2xl p-4 text-left ring-1 ring-slate-200 hover:ring-indigo-300">
            <div className="flex items-center"><b className="flex-1">{s.name}</b><span className="rounded-full bg-indigo-50 px-2 text-sm text-indigo-700">{s.count.toLocaleString('id-ID')} kontak</span></div>
            <p className="mt-1 text-xs text-slate-500">{describe(s.filters)}</p>
          </button>
        ))}
      </div>
      {edit && <SegmentModal seg={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function describe(f: Filters) {
  const p: string[] = [];
  if (f.tagIds?.length) p.push(`${f.tagIds.length} tag`);
  if (f.leadStatusIds?.length) p.push(`${f.leadStatusIds.length} status prospek`);
  if (f.birthdayMonth) p.push(`ulang tahun ${MONTHS[f.birthdayMonth.month - 1]}`);
  if (f.hasRelation?.length) p.push(`punya ${f.hasRelation.map((r) => REL[r]?.toLowerCase()).join('/')}`);
  if (f.relationBirthdayMonth) p.push(`ultah keluarga ${MONTHS[f.relationBirthdayMonth - 1]}`);
  if (f.recencyDaysMax != null) p.push(`beli ≤ ${f.recencyDaysMax} hari`);
  if (f.recencyDaysMin != null) p.push(`terakhir beli ≥ ${f.recencyDaysMin} hari`);
  if (f.frequencyMin != null) p.push(`≥ ${f.frequencyMin}× beli`);
  if (f.monetaryMin != null) p.push(`belanja ≥ Rp${f.monetaryMin.toLocaleString('id-ID')}`);
  if (f.inactiveDaysMin != null) p.push(`pasif ≥ ${f.inactiveDaysMin} hari`);
  if (f.bookedWithinDays != null) p.push(`booking ≤ ${f.bookedWithinDays} hari lalu`);
  if (f.neverBooked) p.push('belum pernah booking');
  if (f.consent === 'opted_in') p.push('setuju promosi');
  if (f.regionCodes?.length) p.push(`di ${f.regionCodes.length} wilayah`);
  return p.join(' · ') || 'Semua kontak';
}

export function SegmentModal({ seg, onClose }: { seg: Segment | null; onClose: () => void }) {
  const qc = useQueryClient();
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/tags') });
  const statuses = useQuery({ queryKey: ['lead-statuses'], queryFn: () => api<LeadStatus[]>('/lead-statuses') });
  const fields = useQuery({ queryKey: ['contact-fields'], queryFn: () => api<{ key: string; label: string; type: string }[]>('/contact-fields') });
  const [name, setName] = useState(seg?.name ?? '');
  const [f, setF] = useState<Filters>(seg?.filters ?? {});
  const [addingField, setAddingField] = useState(false);
  const [preview, setPreview] = useState<{ count: number; sample: { name: string | null; phone: string | null }[] } | null>(null);
  useEffect(() => {
    const t = setTimeout(() => void api<typeof preview>('/segments/preview', { body: f }).then(setPreview).catch(() => undefined), 400);
    return () => clearTimeout(t);
  }, [f]);
  const done = () => (void qc.invalidateQueries({ queryKey: ['segments'] }), onClose());
  const save = useMutation({ mutationFn: () => (seg ? api(`/segments/${seg.id}`, { method: 'PUT', body: { name, filters: f } }) : api('/segments', { body: { name, filters: f } })), onSuccess: done, onError: toastError });
  const del = useMutation({ mutationFn: () => api(`/segments/${seg!.id}`, { method: 'DELETE' }), onSuccess: done });
  const num = (v: string) => (v === '' ? null : Number(v));
  const toggle = (k: 'tagIds' | 'leadStatusIds' | 'hasRelation', v: string) => setF({ ...f, [k]: (f[k] ?? []).includes(v) ? f[k]!.filter((x) => x !== v) : [...(f[k] ?? []), v] });
  const dateFields = fields.data?.filter((x) => x.type === 'date') ?? [];
  return (
    <Modal title={seg ? 'Ubah segmen' : 'Segmen baru'} onClose={onClose} width="max-w-2xl">
      <div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1 text-sm">
        <input className="input" placeholder="Nama segmen, mis. Pelanggan loyal punya anak" value={name} onChange={(e) => setName(e.target.value)} />
        <div><div className="label">Tag</div><div className="flex flex-wrap gap-1">{tags.data?.map((t) => <button key={t.id} onClick={() => toggle('tagIds', t.id)} className={`rounded-full px-2 py-0.5 text-xs ${f.tagIds?.includes(t.id) ? 'chip-on' : 'chip-off'}`}>{t.name}</button>)}</div></div>
        <div><div className="label">Status prospek</div><div className="flex flex-wrap gap-1">{statuses.data?.map((s) => <button key={s.id} onClick={() => toggle('leadStatusIds', s.id)} className="rounded-full px-2 py-0.5 text-xs" style={f.leadStatusIds?.includes(s.id) ? { background: s.color, color: '#fff' } : { color: s.color, boxShadow: `inset 0 0 0 1px ${s.color}` }}>{s.name}</button>)}</div></div>
        <div><div className="label">Domisili (provinsi, kota, kecamatan, atau kelurahan — salah satu)</div><RegionPicker value={f.regionCodes ?? []} onChange={(v) => setF({ ...f, regionCodes: v.length ? v : undefined })} /></div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><div className="label">Ulang tahun pelanggan di bulan</div>
            <div className="flex gap-1">
              <select className="input" value={f.birthdayMonth?.fieldKey ?? ''} onChange={(e) => setF({ ...f, birthdayMonth: e.target.value ? { fieldKey: e.target.value, month: f.birthdayMonth?.month ?? new Date().getMonth() + 1 } : null })}><option value="">— field tanggal —</option>{dateFields.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}</select>
              {f.birthdayMonth && <select className="input" value={f.birthdayMonth.month} onChange={(e) => setF({ ...f, birthdayMonth: { ...f.birthdayMonth!, month: Number(e.target.value) } })}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select>}
            </div>
            {fields.data && !dateFields.length && <ActionHint tone="plain" className="mt-1" actions={[{ label: 'Tambah field "Tanggal lahir"', onClick: () => setAddingField(true), perm: 'contacts.fields', primary: false }]}>Belum ada field bertipe tanggal.</ActionHint>}
            {addingField && <FieldModal def={null} groups={['Identitas']} initial={{ label: 'Tanggal lahir', type: 'date' }} onClose={() => (setAddingField(false), void qc.invalidateQueries({ queryKey: ['contact-fields'] }))} />}
          </div>
          <div><div className="label">Ulang tahun keluarga di bulan</div><select className="input" value={f.relationBirthdayMonth ?? ''} onChange={(e) => setF({ ...f, relationBirthdayMonth: num(e.target.value) })}><option value="">—</option>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></div>
        </div>
        <div><div className="label">Punya relasi</div><div className="flex flex-wrap gap-1">{Object.entries(REL).map(([k, l]) => <button key={k} onClick={() => toggle('hasRelation', k)} className={`rounded-full px-2 py-0.5 text-xs ${f.hasRelation?.includes(k) ? 'chip-on' : 'chip-off'}`}>{l}</button>)}</div></div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <label className="text-xs">Beli terakhir ≤ (hari)<input className="input" type="number" min={0} value={f.recencyDaysMax ?? ''} onChange={(e) => setF({ ...f, recencyDaysMax: num(e.target.value) })} /></label>
          <label className="text-xs">Beli terakhir ≥ (hari)<input className="input" type="number" min={0} value={f.recencyDaysMin ?? ''} onChange={(e) => setF({ ...f, recencyDaysMin: num(e.target.value) })} /></label>
          <label className="text-xs">Pasif chat ≥ (hari)<input className="input" type="number" min={1} value={f.inactiveDaysMin ?? ''} onChange={(e) => setF({ ...f, inactiveDaysMin: num(e.target.value) })} /></label>
          <label className="text-xs">Jumlah beli ≥<input className="input" type="number" min={0} value={f.frequencyMin ?? ''} onChange={(e) => setF({ ...f, frequencyMin: num(e.target.value) })} /></label>
          <label className="text-xs">Total belanja ≥ (Rp)<input className="input" type="number" min={0} value={f.monetaryMin ?? ''} onChange={(e) => setF({ ...f, monetaryMin: num(e.target.value) })} /></label>
          <label className="text-xs">Booking dalam (hari terakhir)<input className="input" type="number" min={1} value={f.bookedWithinDays ?? ''} onChange={(e) => setF({ ...f, bookedWithinDays: num(e.target.value), neverBooked: null })} /></label>
          <label className="flex items-end gap-2 pb-2 text-xs"><input type="checkbox" checked={!!f.neverBooked} onChange={(e) => setF({ ...f, neverBooked: e.target.checked || null, bookedWithinDays: e.target.checked ? null : f.bookedWithinDays })} /> Belum pernah booking</label>
          <label className="text-xs">Persetujuan<select className="input" value={f.consent ?? ''} onChange={(e) => setF({ ...f, consent: (e.target.value || null) as Filters['consent'] })}><option value="">Semua</option><option value="opted_in">Setuju promosi</option><option value="not_opted_out">Belum STOP</option></select></label>
        </div>
        <div className="rounded-xl bg-indigo-50 p-3 text-xs text-indigo-900">
          <b>{preview ? `${preview.count.toLocaleString('id-ID')} kontak` : <Loader2 size={12} className="inline animate-spin" />}</b> cocok saat ini{preview?.sample.length ? `: ${preview.sample.map((s) => s.name ?? s.phone).join(', ')}${preview.count > preview.sample.length ? ', …' : ''}` : ''}
        </div>
        <div className="flex gap-2">
          {seg && <button className="btn-danger" onClick={() => confirm('Hapus segmen?') && del.mutate()}><Trash2 size={14} /></button>}
          <button className="btn-primary flex-1" disabled={!name.trim() || save.isPending} onClick={() => save.mutate()}>Simpan</button>
        </div>
      </div>
    </Modal>
  );
}

// ── Aturan siklus hidup ──────────────────────────────────────────────────────
interface Trigger { type: string; daysBefore?: number; days?: number; fieldKey?: string; relations?: string[] }
interface Rule { id: string; name: string; trigger: Trigger; segmentId: string | null; channelId: string; category: string; mode: string; useAi: boolean; guidance: string | null; template: string; minDelaySec: number; maxDelaySec: number; dailyCap: number; active: boolean; stats: Record<string, number> }
const TRIGGERS: Record<string, { label: string; hint: string; vars: string; template: string }> = {
  birthday_contact: { label: 'Ulang tahun pelanggan', hint: 'Dari field tanggal lahir kontak', vars: '{{nama}}', template: 'Selamat ulang tahun, {{nama}}! 🎉 Semoga sehat & bahagia selalu.' },
  birthday_relation: { label: 'Ulang tahun keluarga pelanggan', hint: 'Anak, pasangan, orang tua (dari Keluarga & momen)', vars: '{{nama}} {{relasi_nama}} {{relasi}} {{umur}}', template: 'Halo {{nama}}, selamat ulang tahun untuk {{relasi_nama}} ya! 🎂' },
  moment_relation: { label: 'Momen penting keluarga', hint: 'Anniversary, wisuda, dll.', vars: '{{nama}} {{relasi_nama}} {{acara}}', template: 'Halo {{nama}}, selamat untuk {{acara}} {{relasi_nama}}! ✨' },
  customer_anniversary: { label: 'Anniversary pelanggan', hint: 'Setahun sejak pembelian pertama', vars: '{{nama}} {{tahun}}', template: 'Halo {{nama}}, sudah {{tahun}} tahun bersama kami. Terima kasih! 🙏' },
  post_purchase: { label: 'Setelah pesanan selesai', hint: 'Tanya kepuasan H+N', vars: '{{nama}} {{produk_terakhir}} {{nomor_pesanan}}', template: 'Halo {{nama}}, bagaimana {{produk_terakhir}}-nya? Semoga cocok ya 😊' },
  repeat_order: { label: 'Pengingat order ulang', hint: 'H+N sejak pembelian terakhir', vars: '{{nama}} {{produk_terakhir}} {{total_terakhir}}', template: 'Halo {{nama}}, stok {{produk_terakhir}} mungkin mulai habis. Mau kami siapkan lagi?' },
  winback: { label: 'Sapa pelanggan pasif', hint: 'Tidak ada chat N hari', vars: '{{nama}} {{hari_pasif}}', template: 'Halo {{nama}}, lama tidak berjumpa! Ada yang bisa kami bantu? 🙏' },
};

export function LifecycleTab() {
  const list = useQuery({ queryKey: ['lifecycle-rules'], queryFn: () => api<{ rules: Rule[]; deliveryHours: { start: number; end: number } }>('/lifecycle/rules') });
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const [edit, setEdit] = useState<Rule | 'new' | null>(null);
  const [preview, setPreview] = useState<{ rule: Rule; data: { date: string; candidates: number; preview: { name: string | null; label: string }[] } } | null>(null);
  const qc = useQueryClient();
  const hours = list.data?.deliveryHours;
  const setHours = useMutation({ mutationFn: (b: { start: number; end: number }) => api('/lifecycle/delivery-hours', { method: 'PUT', body: b }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['lifecycle-rules'] }), onError: toastError });
  const evaluate = useMutation({
    mutationFn: (p: { rule: Rule; dryRun: boolean }) => api<{ date: string; candidates: number; created: number; preview: { name: string | null; label: string }[] }>(`/lifecycle/rules/${p.rule.id}/evaluate`, { body: { dryRun: p.dryRun } }),
    onSuccess: (d, p) => (p.dryRun ? setPreview({ rule: p.rule, data: d }) : info(`${d.created} draf dibuat`), void qc.invalidateQueries({ queryKey: ['lifecycle-rules'] })),
    onError: toastError,
  });
  return (
    <>
      <div className="mb-4 flex items-start gap-3">
        <div className="flex-1"><h1 className="text-xl font-semibold">Otomasi siklus hidup</h1><p className="text-sm text-slate-500">Sapaan proaktif berbasis peristiwa — ulang tahun pelanggan & keluarganya, anniversary, setelah pembelian, order ulang, pelanggan pasif. Dicek setiap hari; AI menulis pesan personal dari profil & riwayat chat.</p></div>
        <button className="btn-primary" onClick={() => setEdit('new')}><Plus size={16} /> Aturan</button>
      </div>
      {hours && (
        <div className="mb-4 flex items-center gap-2 rounded-xl bg-slate-50 p-3 text-sm">
          Jam kirim aman: <select className="input w-20 py-1" value={hours.start} onChange={(e) => setHours.mutate({ ...hours, start: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, i) => <option key={i} value={i}>{String(i).padStart(2, '0')}.00</option>)}</select> –
          <select className="input w-20 py-1" value={hours.end} onChange={(e) => setHours.mutate({ ...hours, end: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, i) => <option key={i + 1} value={i + 1}>{String(i + 1).padStart(2, '0')}.00</option>)}</select>
          <span className="text-xs text-slate-500">Di luar jam ini pesan ditahan. Jeda acak antar pesan & kuota harian per aturan.</span>
        </div>
      )}
      {list.data?.rules.length === 0 && <Empty icon={<Sparkles size={36} />} title="Belum ada aturan" actions={[{ label: 'Buat aturan', onClick: () => setEdit('new'), perm: 'lifecycle.manage' }]} />}
      <div className="space-y-3">
        {list.data?.rules.map((r) => (
          <div key={r.id} className={`rounded-2xl p-4 ring-1 ring-slate-200 ${r.active ? '' : 'opacity-50'}`}>
            <div className="flex items-center gap-2">
              <button className="flex-1 text-left font-semibold hover:text-indigo-700" onClick={() => setEdit(r)}>{r.name}</button>
              <span className="text-xs text-slate-500">{TRIGGERS[r.trigger.type]?.label}{r.trigger.daysBefore ? ` · H-${r.trigger.daysBefore}` : ''}{r.trigger.days ? ` · ${r.trigger.days} hari` : ''}</span>
              <span className={`rounded-full px-2 text-xs ${r.mode === 'auto' ? 'tone-emerald' : 'tone-amber'}`}>{r.mode === 'auto' ? 'Kirim otomatis' : 'Perlu persetujuan'}</span>
              <button className="btn-ghost px-2 py-1 text-xs" onClick={() => evaluate.mutate({ rule: r, dryRun: true })}><Eye size={12} /> Siapa hari ini?</button>
            </div>
            <div className="mt-1 text-xs text-slate-500">{channels.data?.find((c) => c.id === r.channelId)?.name} · {r.useAi ? 'AI menulis' : 'Template'} · {Object.entries(r.stats).map(([k, v]) => `${k.replace('pending_approval', 'menunggu')}: ${v}`).join(' · ') || 'belum ada kiriman'}</div>
          </div>
        ))}
      </div>
      {edit && <RuleModal rule={edit === 'new' ? null : edit} onClose={() => (setEdit(null), void qc.invalidateQueries({ queryKey: ['lifecycle-rules'] }))} />}
      {preview && (
        <Modal title={`Terpicu hari ini (${preview.data.date})`} onClose={() => setPreview(null)}>
          {!preview.data.preview.length ? <p className="text-sm text-slate-500">Tidak ada kontak yang terpicu hari ini.</p> : <ul className="mb-3 space-y-1 text-sm">{preview.data.preview.map((p, i) => <li key={i}><b>{p.name ?? '—'}</b> · <span className="text-slate-500">{p.label}</span></li>)}</ul>}
          <p className="mb-3 text-xs text-slate-500">Draf dibuat otomatis tiap pagi (≥ 07.00). Buat sekarang bila tidak ingin menunggu — tidak akan terkirim ganda.</p>
          <button className="btn-primary w-full" disabled={!preview.data.preview.length || evaluate.isPending} onClick={() => (evaluate.mutate({ rule: preview.rule, dryRun: false }), setPreview(null))}>Buat draf sekarang</button>
        </Modal>
      )}
    </>
  );
}

function RuleModal({ rule, onClose }: { rule: Rule | null; onClose: () => void }) {
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const segs = useQuery({ queryKey: ['segments'], queryFn: () => api<Segment[]>('/segments') });
  const fields = useQuery({ queryKey: ['contact-fields'], queryFn: () => api<{ key: string; label: string; type: string }[]>('/contact-fields') });
  const usable = (channels.data ?? []).filter((c) => !['telegram', 'messenger', 'instagram'].includes(c.type));
  const [f, setF] = useState({
    name: rule?.name ?? '',
    trigger: rule?.trigger ?? { type: 'birthday_relation', daysBefore: 0, relations: ['anak'] },
    segmentId: rule?.segmentId ?? null,
    channelId: rule?.channelId ?? '',
    category: rule?.category ?? 'relationship',
    mode: rule?.mode ?? 'approval',
    useAi: rule?.useAi ?? true,
    guidance: rule?.guidance ?? '',
    template: rule?.template ?? TRIGGERS.birthday_relation!.template,
    minDelaySec: rule?.minDelaySec ?? 20,
    maxDelaySec: rule?.maxDelaySec ?? 60,
    dailyCap: rule?.dailyCap ?? 100,
    active: rule?.active ?? true,
  });
  const chId = f.channelId || usable[0]?.id || '';
  const t = f.trigger;
  const meta = TRIGGERS[t.type]!;
  const dated = ['birthday_contact', 'birthday_relation', 'moment_relation', 'customer_anniversary'].includes(t.type);
  const save = useMutation({ mutationFn: () => (rule ? api(`/lifecycle/rules/${rule.id}`, { method: 'PUT', body: { ...f, channelId: chId, guidance: f.guidance || null } }) : api('/lifecycle/rules', { body: { ...f, channelId: chId, guidance: f.guidance || null } })), onSuccess: onClose, onError: toastError });
  const del = useMutation({ mutationFn: () => api(`/lifecycle/rules/${rule!.id}`, { method: 'DELETE' }), onSuccess: onClose });
  return (
    <Modal title={rule ? 'Ubah aturan' : 'Aturan siklus hidup baru'} onClose={onClose} width="max-w-2xl">
      <div className="max-h-[72vh] space-y-3 overflow-y-auto pr-1 text-sm">
        <input className="input" placeholder="Nama aturan" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {Object.entries(TRIGGERS).map(([k, v]) => (
            <button key={k} onClick={() => setF({ ...f, trigger: { type: k, ...(k === 'birthday_relation' ? { relations: ['anak'] } : {}), ...(['post_purchase', 'repeat_order', 'winback'].includes(k) ? { days: k === 'post_purchase' ? 3 : k === 'repeat_order' ? 30 : 60 } : { daysBefore: 0 }) }, template: rule ? f.template : v.template })} className={`rounded-xl p-2 text-left ring-1 ${t.type === k ? 'bg-indigo-50 ring-indigo-400' : 'ring-slate-200'}`}>
              <b className="text-xs">{v.label}</b><div className="text-[11px] text-slate-500">{v.hint}</div>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {dated && <label className="flex items-center gap-1 text-xs">Kirim <input type="number" min={0} max={30} className="input w-16 py-1" value={t.daysBefore ?? 0} onChange={(e) => setF({ ...f, trigger: { ...t, daysBefore: Number(e.target.value) } })} /> hari sebelumnya (0 = hari H)</label>}
          {!dated && <label className="flex items-center gap-1 text-xs">Setelah <input type="number" min={1} max={365} className="input w-20 py-1" value={t.days ?? 30} onChange={(e) => setF({ ...f, trigger: { ...t, days: Number(e.target.value) } })} /> hari</label>}
          {t.type === 'birthday_contact' && <select className="input w-48 py-1 text-xs" value={t.fieldKey ?? ''} onChange={(e) => setF({ ...f, trigger: { ...t, fieldKey: e.target.value } })}><option value="">Field tanggal lahir…</option>{fields.data?.filter((x) => x.type === 'date').map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>}
          {(t.type === 'birthday_relation' || t.type === 'moment_relation') && Object.entries(REL).map(([k, l]) => <label key={k} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={t.relations?.includes(k) ?? false} onChange={() => setF({ ...f, trigger: { ...t, relations: t.relations?.includes(k) ? t.relations.filter((x) => x !== k) : [...(t.relations ?? []), k] } })} />{l}</label>)}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="text-xs">Channel<select className="input" value={chId} onChange={(e) => setF({ ...f, channelId: e.target.value })}>{usable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label className="text-xs">Hanya segmen (opsional)<select className="input" value={f.segmentId ?? ''} onChange={(e) => setF({ ...f, segmentId: e.target.value || null })}><option value="">Semua kontak</option>{segs.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        </div>
        <div><label className="label">Template dasar · variabel {meta.vars}</label><textarea className="input" rows={3} value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })} /></div>
        <label className="flex items-center gap-2"><input type="checkbox" checked={f.useAi} onChange={(e) => setF({ ...f, useAi: e.target.checked })} /> AI menulis ulang secara personal (template dipakai bila AI tidak tersedia)</label>
        {f.useAi && <textarea className="input" rows={2} placeholder="Panduan untuk AI, mis. sebut produk favoritnya, jangan tawarkan diskon" value={f.guidance} onChange={(e) => setF({ ...f, guidance: e.target.value })} />}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button onClick={() => setF({ ...f, mode: 'approval' })} className={`rounded-xl p-2 text-left ring-1 ${f.mode === 'approval' ? 'bg-amber-50 ring-amber-400' : 'ring-slate-200'}`}><b className="text-xs">Antrean persetujuan</b><div className="text-[11px] text-slate-500">Staf meninjau/mengedit sebelum terkirim (disarankan)</div></button>
          <button onClick={() => setF({ ...f, mode: 'auto' })} className={`rounded-xl p-2 text-left ring-1 ${f.mode === 'auto' ? 'bg-emerald-50 ring-emerald-400' : 'ring-slate-200'}`}><b className="text-xs">Kirim otomatis</b><div className="text-[11px] text-slate-500">Langsung masuk antrean kirim aman</div></button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <label className="text-xs">Kategori<select className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="relationship">Ucapan/layanan</option><option value="marketing">Promosi (opt-in)</option></select></label>
          <label className="text-xs">Jeda min (dtk)<input className="input" type="number" min={10} value={f.minDelaySec} onChange={(e) => setF({ ...f, minDelaySec: Number(e.target.value) })} /></label>
          <label className="text-xs">Jeda maks (dtk)<input className="input" type="number" min={10} value={f.maxDelaySec} onChange={(e) => setF({ ...f, maxDelaySec: Number(e.target.value) })} /></label>
          <label className="text-xs">Kuota/hari<input className="input" type="number" min={1} value={f.dailyCap} onChange={(e) => setF({ ...f, dailyCap: Number(e.target.value) })} /></label>
        </div>
        <label className="flex items-center gap-2"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Aktif</label>
        <div className="flex gap-2">
          {rule && <button className="btn-danger" onClick={() => confirm('Hapus aturan?') && del.mutate()}><Trash2 size={14} /></button>}
          <button className="btn-primary flex-1" disabled={!f.name.trim() || !chId || f.template.length < 5 || save.isPending} onClick={() => save.mutate()}>Simpan</button>
        </div>
      </div>
    </Modal>
  );
}

// ── Antrean persetujuan ──────────────────────────────────────────────────────
interface RunRow { id: string; ruleName: string; contactName: string | null; contactPhone: string | null; occasionLabel: string | null; status: string; draft: string; composedBy: string; reason: string | null; createdAt: string; sentAt: string | null }
export function ApprovalTab() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('pending_approval');
  const list = useQuery({ queryKey: ['lifecycle-runs', status], queryFn: () => api<RunRow[]>(`/lifecycle/runs?status=${status}`), refetchInterval: 15_000 });
  const [sel, setSel] = useState<string[]>([]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const decide = useMutation({
    mutationFn: (b: { ids: string[]; action: 'approve' | 'reject'; draft?: string }) => api<{ updated: number }>('/lifecycle/runs/decide', { body: b }),
    onSuccess: (r, b) => (info(`${r.updated} ${b.action === 'approve' ? 'disetujui — masuk antrean kirim' : 'ditolak'}`), setSel([]), void qc.invalidateQueries({ queryKey: ['lifecycle-runs'] })),
    onError: toastError,
  });
  const LABEL: Record<string, string> = { pending_approval: 'Menunggu', queued: 'Antre kirim', sent: 'Terkirim', skipped: 'Dilewati', rejected: 'Ditolak', failed: 'Gagal' };
  return (
    <>
      <h1 className="text-xl font-semibold">Antrean persetujuan</h1>
      <p className="mb-4 text-sm text-slate-500">Draf dari otomasi siklus hidup. Edit bila perlu, lalu setujui — pesan dikirim bertahap di jam kirim aman.</p>
      <div className="mb-4 flex flex-wrap items-center gap-1">
        {Object.entries(LABEL).map(([k, l]) => <button key={k} onClick={() => (setStatus(k), setSel([]))} className={`rounded-full px-3 py-1 text-xs ${status === k ? 'chip-on' : 'chip-off'}`}>{l}</button>)}
        {status === 'pending_approval' && sel.length > 0 && (
          <span className="ml-auto flex gap-1">
            <button className="btn-primary py-1 text-xs" onClick={() => decide.mutate({ ids: sel, action: 'approve' })}><Check size={12} /> Setujui {sel.length}</button>
            <button className="btn-ghost py-1 text-xs" onClick={() => decide.mutate({ ids: sel, action: 'reject' })}><X size={12} /> Tolak</button>
          </span>
        )}
      </div>
      {list.data?.length === 0 && <Empty icon={<Check size={36} />} title="Kosong" />}
      <div className="space-y-2">
        {list.data?.map((r) => (
          <div key={r.id} className="rounded-xl p-3 text-sm ring-1 ring-slate-200">
            <div className="flex items-center gap-2">
              {status === 'pending_approval' && <input type="checkbox" checked={sel.includes(r.id)} onChange={() => setSel(sel.includes(r.id) ? sel.filter((x) => x !== r.id) : [...sel, r.id])} />}
              <b>{r.contactName ?? r.contactPhone}</b>
              <span className="text-xs text-slate-500">{r.occasionLabel} · {r.ruleName}</span>
              <span className={`ml-auto rounded px-1.5 text-[10px] ${r.composedBy === 'ai' ? 'bg-violet-50 text-violet-700' : 'bg-slate-100'}`}>{r.composedBy === 'ai' ? 'AI' : 'Template'}</span>
            </div>
            {status === 'pending_approval' ? (
              <>
                <textarea className="input mt-2 text-sm" rows={2} value={edits[r.id] ?? r.draft} onChange={(e) => setEdits({ ...edits, [r.id]: e.target.value })} />
                <div className="mt-1 flex justify-end gap-1">
                  <button className="btn-ghost py-1 text-xs" onClick={() => decide.mutate({ ids: [r.id], action: 'reject' })}>Tolak</button>
                  <button className="btn-primary py-1 text-xs" onClick={() => decide.mutate({ ids: [r.id], action: 'approve', ...(edits[r.id] && edits[r.id] !== r.draft ? { draft: edits[r.id] } : {}) })}>Setujui & kirim</button>
                </div>
              </>
            ) : (
              <p className="mt-1 whitespace-pre-wrap text-slate-600">{r.draft}{r.reason && <span className="block text-xs text-amber-700">{r.reason}</span>}</p>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
