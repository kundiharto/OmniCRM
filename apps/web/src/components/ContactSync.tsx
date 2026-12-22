/** Impor/ekspor vCard & CSV serta tampilan pratinjau sinkron (ADR-0040). */
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, Download, FileUp, Loader2, ShieldAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { SYNC_FIELD_LABEL, type SyncField } from '@omni/shared';
import { api, can, type Me, type Tag } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { Modal } from './ui';

export type Resolution = 'remote' | 'local' | 'skip';
export interface PlanChange { field: SyncField; local: string | null; remote: string | null; kind: string; default: Resolution }
export interface PlanItem {
  key: string;
  kind: string;
  matchedBy: string | null;
  local: { id: string; name: string | null; phone: string | null; email: string | null } | null;
  candidates?: { id: string; name: string | null }[];
  remote: { name: string | null; phones: string[]; emails: string[]; company: string | null; labels: string[] } | null;
  changes: PlanChange[];
  extras: string[];
  warnings: string[];
  defaultApply: boolean;
}
export interface Plan { items: PlanItem[]; summary: Record<string, number> }

const KIND: Record<string, [string, string]> = {
  create_local: ['Kontak baru', 'tone-emerald'],
  link: ['Cocok dengan kontak CRM', 'tone-sky'],
  update_local: ['Ada perubahan', 'tone-indigo'],
  push_create: ['Kirim ke penyedia', 'tone-violet'],
  ambiguous: ['Cocok ke banyak kontak', 'tone-amber'],
  out_of_scope: ['Di luar cakupan Anda', 'tone-slate'],
  blocked: ['Dilewati', 'tone-slate'],
  duplicate_in_source: ['Ganda di sumber', 'tone-slate'],
  unchanged: ['Sama', 'tone-slate'],
};
const KIND_HELP: Record<string, string> = {
  fill_local: 'kosong di CRM',
  fill_remote: 'kosong di sumber',
  remote_changed: 'berubah di sumber',
  local_changed: 'berubah di CRM',
  conflict: 'berbeda di kedua sisi',
};
const ACTIONABLE = new Set(['create_local', 'link', 'update_local', 'push_create']);

export type Decisions = Record<string, { apply: boolean; fields: Partial<Record<SyncField, Resolution>> }>;

export function initialDecisions(plan: Plan): Decisions {
  return Object.fromEntries(plan.items.map((i) => [i.key, { apply: i.defaultApply, fields: Object.fromEntries(i.changes.map((c) => [c.field, c.default])) }]));
}
export const decisionsBody = (d: Decisions) => Object.entries(d).map(([key, v]) => ({ key, apply: v.apply, fields: v.fields }));

/** Tampilan pratinjau: pilih baris yang diterapkan dan keputusan per field. Tidak ada yang tertulis sampai tombol terapkan. */
export function SyncPlanView({ plan, value, onChange, allowLocal }: { plan: Plan; value: Decisions; onChange: (d: Decisions) => void; allowLocal: boolean }) {
  const [filter, setFilter] = useState<'aksi' | 'semua'>('aksi');
  const items = plan.items.filter((i) => filter === 'semua' || ACTIONABLE.has(i.kind) || i.warnings.length);
  const selected = Object.values(value).filter((v) => v.apply).length;
  const set = (key: string, patch: Partial<Decisions[string]>) => onChange({ ...value, [key]: { ...value[key]!, ...patch } });
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        {Object.entries(plan.summary).filter(([k, n]) => k !== 'total' && n > 0).map(([k, n]) => (
          <span key={k} className={`rounded-full px-2 py-0.5 ${KIND[k]?.[1] ?? 'tone-slate'}`}>{KIND[k]?.[0] ?? k}: {n}</span>
        ))}
        <span className="ml-auto">{selected} dipilih</span>
        <button type="button" className="underline" onClick={() => setFilter(filter === 'aksi' ? 'semua' : 'aksi')}>{filter === 'aksi' ? 'Tampilkan semua baris' : 'Hanya yang butuh tindakan'}</button>
        <button type="button" className="underline" onClick={() => onChange(Object.fromEntries(Object.entries(value).map(([k, v]) => [k, { ...v, apply: false }])))}>Kosongkan pilihan</button>
      </div>
      <ul className="max-h-[50dvh] space-y-2 overflow-y-auto pr-1">
        {items.map((i) => {
          const d = value[i.key]!;
          const can_ = ACTIONABLE.has(i.kind);
          return (
            <li key={i.key} className={`rounded-lg border p-2.5 text-xs ${d.apply ? 'border-indigo-300 bg-indigo-50/40' : 'border-slate-200'}`}>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5" checked={d.apply} disabled={!can_} onChange={(e) => set(i.key, { apply: e.target.checked })} />
                <span className="min-w-0 flex-1">
                  <span className="font-medium text-slate-800">{i.remote?.name ?? i.local?.name ?? '(tanpa nama)'}</span>
                  <span className={`ml-2 rounded-full px-1.5 py-0.5 text-[10px] ${KIND[i.kind]?.[1] ?? 'tone-slate'}`}>{KIND[i.kind]?.[0] ?? i.kind}</span>
                  {i.matchedBy && <span className="ml-1 text-slate-400">cocok lewat {i.matchedBy}</span>}
                  <span className="block truncate text-slate-400">{[...(i.remote?.phones ?? []), ...(i.remote?.emails ?? [])].slice(0, 3).join(' · ')}</span>
                </span>
              </label>
              {i.warnings.map((w) => (
                <p key={w} className="mt-1 flex items-start gap-1 text-amber-800"><ShieldAlert size={12} className="mt-0.5 shrink-0" /> {w}</p>
              ))}
              {!!i.extras.length && <p className="mt-1 text-slate-400">Nomor/email tambahan tidak diimpor (CRM menyimpan satu utama): {i.extras.join(', ')}</p>}
              {can_ && i.changes.length > 0 && (
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full min-w-[26rem] text-left">
                    <thead className="text-[10px] uppercase text-slate-400"><tr><th className="pr-2 font-medium">Field</th><th className="pr-2 font-medium">CRM</th><th className="pr-2 font-medium">Sumber</th><th className="font-medium">Tindakan</th></tr></thead>
                    <tbody>
                      {i.changes.map((c) => (
                        <tr key={c.field} className="border-t border-slate-100 align-top">
                          <td className="py-1 pr-2 text-slate-600">{SYNC_FIELD_LABEL[c.field]}<div className="text-[10px] text-slate-400">{KIND_HELP[c.kind]}</div></td>
                          <td className="py-1 pr-2 break-words">{c.local ?? <span className="text-slate-300">—</span>}</td>
                          <td className="py-1 pr-2 break-words">{c.remote ?? <span className="text-slate-300">—</span>}</td>
                          <td className="py-1">
                            <select className="input py-1 text-xs" aria-label={`Tindakan ${SYNC_FIELD_LABEL[c.field]}`} value={d.fields[c.field] ?? c.default} onChange={(e) => set(i.key, { fields: { ...d.fields, [c.field]: e.target.value as Resolution } })}>
                              <option value="remote">Pakai dari sumber</option>
                              {allowLocal && <option value="local">Pakai CRM (kirim ke sumber)</option>}
                              <option value="skip">Pertahankan CRM / lewati</option>
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </li>
          );
        })}
        {!items.length && <li className="py-6 text-center text-slate-400">Tidak ada yang perlu dilakukan.</li>}
      </ul>
    </div>
  );
}

const readText = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result ?? '')); r.onerror = () => rej(r.error); r.readAsText(f); });

export function ContactSyncModal({ me, onClose }: { me: Me; onClose: () => void }) {
  const [tab, setTab] = useState<'impor' | 'ekspor' | 'akun'>(can(me, 'contacts.import') ? 'impor' : 'ekspor');
  return (
    <Modal title="vCard, Google Contacts & Apple" onClose={onClose} width="max-w-3xl">
      <div className="flex min-h-0 flex-1 flex-col">
        <div role="tablist" className="flex shrink-0 gap-1 border-b border-slate-200 px-3">
          {([['impor', 'Impor vCard / CSV', 'contacts.import'], ['ekspor', 'Ekspor terpilih', 'contacts.export'], ['akun', 'Google & Apple', 'contacts.sync']] as const).filter(([, , p]) => can(me, p)).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`min-h-10 border-b-2 px-2 text-xs font-medium ${tab === k ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500'}`}>{l}</button>
          ))}
        </div>
        <div className="overflow-y-auto p-4">
          {tab === 'impor' && <FileImport onClose={onClose} />}
          {tab === 'ekspor' && <ExportSelected />}
          {tab === 'akun' && (
            <div className="space-y-2 text-sm text-slate-600">
              <p>Hubungkan akun Google atau Apple iCloud untuk sinkron <b>dua arah</b> dengan pratinjau & konfirmasi. Hanya kontak pada label yang Anda pilih yang dibaca, dan hanya kontak ber-tag yang Anda pilih yang dikirim.</p>
              <Link className="btn-primary inline-flex text-xs" to="/settings/contact-sync" onClick={onClose}>Buka Pengaturan → Sinkron kontak</Link>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

function FileImport({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [source, setSource] = useState<'vcard' | 'csv'>('vcard');
  const [plan, setPlan] = useState<(Plan & { parsed: number; skipped: { index: number; reason: string }[]; unmapped: string[] }) | null>(null);
  const [dec, setDec] = useState<Decisions>({});
  const [attest, setAttest] = useState(false);
  const [tagsFromLabels, setTagsFromLabels] = useState(false);
  const [done, setDone] = useState<{ created: number; linked: number; updated: number; skipped: number; errors: { key: string; reason: string }[] } | null>(null);
  const preview = useMutation({
    mutationFn: () => api<{ parsed: number; skipped: { index: number; reason: string }[]; unmappedColumns: string[]; plan: Plan }>('/contacts/sync/preview', { body: { source, text } }),
    onSuccess: (r) => (setPlan({ ...r.plan, parsed: r.parsed, skipped: r.skipped, unmapped: r.unmappedColumns }), setDec(initialDecisions(r.plan))),
    onError: toastError,
  });
  const apply = useMutation({
    mutationFn: () => api<NonNullable<typeof done>>('/contacts/sync/apply', { body: { source, text, decisions: decisionsBody(dec), consentAttested: attest, labelsAsTags: tagsFromLabels } }),
    onSuccess: (r) => (setDone(r), useUi.getState().toast(`${r.created} kontak baru, ${r.linked + r.updated} diperbarui`, 'info')),
    onError: toastError,
  });
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setText(await readText(f));
    setSource(/\.csv$/i.test(f.name) ? 'csv' : 'vcard');
    setPlan(null);
    setDone(null);
  };
  const selected = useMemo(() => Object.values(dec).filter((v) => v.apply).length, [dec]);
  if (done)
    return (
      <div className="space-y-3 text-sm">
        <p className="flex items-center gap-2 font-medium text-emerald-700"><CheckCircle2 size={18} /> Selesai</p>
        <ul className="text-slate-600"><li>{done.created} kontak baru dibuat</li><li>{done.linked + done.updated} kontak diperbarui (hanya field yang Anda setujui)</li><li>{done.skipped} dilewati</li></ul>
        {!!done.errors.length && <ul className="rounded-lg bg-red-50 p-2 text-xs text-red-800">{done.errors.map((e) => <li key={e.key}>{e.reason}</li>)}</ul>}
        <button className="btn-primary" onClick={onClose}>Tutup</button>
      </div>
    );
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-500">Berkas <b>.vcf</b> (Google, Apple, Android, Outlook) atau <b>.csv</b> (ekspor Google/Outlook/Excel). Pratinjau tidak mengubah data apa pun; kontak yang sudah ada <b>tidak ditimpa</b> kecuali Anda memilihnya per field.</p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="btn-outline cursor-pointer text-xs"><FileUp size={14} /> Pilih berkas<input type="file" accept=".vcf,.vcard,.csv,text/vcard,text/csv" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} /></label>
        <select className="input w-auto text-xs" value={source} onChange={(e) => (setSource(e.target.value as 'vcard' | 'csv'), setPlan(null))} aria-label="Format"><option value="vcard">vCard (.vcf)</option><option value="csv">CSV</option></select>
        <span className="text-xs text-slate-400">{text ? `${(text.length / 1024).toFixed(0)} KB dimuat` : 'atau tempel di bawah'}</span>
      </div>
      <textarea className="input font-mono text-xs" rows={plan ? 3 : 7} value={text} onChange={(e) => (setText(e.target.value), setPlan(null))} placeholder="BEGIN:VCARD&#10;VERSION:3.0&#10;FN:Nama&#10;TEL:+62…&#10;END:VCARD" />
      {!plan && <button className="btn-primary" disabled={!text.trim() || preview.isPending} onClick={() => preview.mutate()}>{preview.isPending && <Loader2 size={16} className="animate-spin" />} Buat pratinjau</button>}
      {plan && (
        <>
          <p className="text-xs text-slate-500">{plan.parsed} kontak terbaca{plan.skipped.length ? `, ${plan.skipped.length} baris dilewati (${plan.skipped[0]!.reason})` : ''}.{plan.unmapped.length ? ` Kolom tidak dikenali (diabaikan): ${plan.unmapped.join(', ')}.` : ''}</p>
          <SyncPlanView plan={plan} value={dec} onChange={setDec} allowLocal={false} />
          <label className="flex items-start gap-2 text-xs text-slate-700"><input type="checkbox" className="mt-0.5" checked={tagsFromLabels} onChange={(e) => setTagsFromLabels(e.target.checked)} /> Jadikan label/kategori di sumber sebagai tag di CRM</label>
          <label className="flex items-start gap-2 rounded-lg bg-slate-50 p-2 text-xs text-slate-700">
            <input type="checkbox" className="mt-0.5" checked={attest} onChange={(e) => setAttest(e.target.checked)} />
            <span>Saya menyatakan memiliki dasar hukum yang sah (mis. hubungan pelanggan/persetujuan) untuk memproses data kontak ini sesuai UU PDP. Kontak yang diimpor <b>tidak otomatis disetujui menerima promosi</b>.</span>
          </label>
          <div className="flex gap-2">
            <button className="btn-primary flex-1" disabled={!attest || !selected || apply.isPending} onClick={() => apply.mutate()}>{apply.isPending && <Loader2 size={16} className="animate-spin" />} Terapkan {selected} pilihan</button>
            <button className="btn-outline" onClick={() => setPlan(null)}>Ubah berkas</button>
          </div>
        </>
      )}
    </div>
  );
}

function ExportSelected() {
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/tags') });
  const [tagId, setTagId] = useState('');
  const [format, setFormat] = useState<'vcf' | 'csv'>('vcf');
  const run = useMutation({
    mutationFn: async () => {
      const res = await fetch('/api/contacts/export-selected', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ format, tagId }) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Gagal mengekspor');
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: `kontak.${format}` });
      a.click();
      URL.revokeObjectURL(url);
      return Number(res.headers.get('x-export-count') ?? 0);
    },
    onSuccess: (n) => useUi.getState().toast(`${n} kontak diekspor`, 'info'),
    onError: toastError,
  });
  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-slate-500">Ekspor hanya kontak <b>ber-tag tertentu</b> (atau satu kontak dari panel detailnya). NIK, catatan internal, dan data transaksi tidak pernah ikut. Setiap ekspor tercatat di audit.</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <div><label className="label">Tag</label><select className="input" value={tagId} onChange={(e) => setTagId(e.target.value)}><option value="">— pilih tag —</option>{tags.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
        <div><label className="label">Format</label><select className="input" value={format} onChange={(e) => setFormat(e.target.value as 'vcf' | 'csv')}><option value="vcf">vCard (.vcf) — Apple, Google, Android</option><option value="csv">CSV — kompatibel impor Google Contacts</option></select></div>
      </div>
      <button className="btn-primary" disabled={!tagId || run.isPending} onClick={() => run.mutate()}>{run.isPending ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />} Ekspor</button>
    </div>
  );
}
