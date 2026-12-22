import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Eye, EyeOff, List, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../components/ui';
import { api } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { ActionHint, useDeepLink } from '../components/ActionHint';

export interface FieldDef {
  id: string;
  key: string;
  label: string;
  type: string;
  options: string[];
  required: boolean;
  position: number;
  group: string;
  helpText: string | null;
  placeholder: string | null;
  showInList: boolean;
  showInPanel: boolean;
  preset: boolean;
}
export const FIELD_TYPE_LABEL: Record<string, string> = {
  text: 'Teks singkat', textarea: 'Teks panjang', number: 'Angka', currency: 'Nominal (Rp)', date: 'Tanggal', select: 'Pilihan tunggal', multiselect: 'Pilihan ganda',
  boolean: 'Ya / Tidak', url: 'Tautan (URL)', email: 'Email', phone: 'Nomor telepon', social: 'Akun media sosial',
};
const info = (t: string) => useUi.getState().toast(t, 'info');

/** Pengaturan → Field kontak: preset Indonesia, 12 tipe, grup, urutan, tampil di daftar/panel (ADR-0020). */
export function ContactFieldsTab() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['contact-fields'], queryFn: () => api<FieldDef[]>('/contact-fields') });
  const presets = useQuery({ queryKey: ['field-presets'], queryFn: () => api<{ groups: string[]; fields: { key: string; label: string; group: string }[] }>('/contact-fields/presets') });
  const [edit, setEdit] = useState<FieldDef | 'new' | null>(null);
  const [initial, setInitial] = useState<{ label?: string; type?: string }>();
  useDeepLink('new-field', (p) => (setInitial({ label: p.label, type: p.type && p.type in FIELD_TYPE_LABEL ? p.type : undefined }), setEdit('new')));
  const [pick, setPick] = useState<string[]>([]);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['contact-fields'] });
  const install = useMutation({ mutationFn: (groups: string[]) => api<{ installed: number }>('/contact-fields/preset', { body: { groups } }), onSuccess: (r) => (info(`${r.installed} field ditambahkan`), setPick([]), refresh()), onError: toastError });
  const patch = useMutation({ mutationFn: (p: { id: string; body: Partial<FieldDef> }) => api(`/contact-fields/${p.id}`, { method: 'PATCH', body: p.body }), onSuccess: refresh, onError: toastError });
  const reorder = useMutation({ mutationFn: (ids: string[]) => api('/contact-fields/reorder', { body: { ids } }), onSuccess: refresh, onError: toastError });
  const del = useMutation({ mutationFn: (id: string) => api(`/contact-fields/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const defs = list.data ?? [];
  const groups = [...new Set(defs.map((d) => d.group))];
  const have = new Set(defs.map((d) => d.key));
  const move = (d: FieldDef, dir: -1 | 1) => {
    const ids = defs.map((x) => x.id);
    const i = ids.indexOf(d.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    reorder.mutate(ids);
  };
  return (
    <>
      <div className="mb-4 flex items-start gap-3">
        <div className="flex-1">
          <h1 className="text-xl font-semibold">Field kontak</h1>
          <p className="text-sm text-slate-500">Data tambahan di profil kontak — berkelompok, dengan 12 tipe isian. Bisa ditampilkan sebagai kolom & filter di daftar kontak, dipetakan saat impor, dipakai sebagai variabel pesan <code>{'{{kunci}}'}</code>, dan dibaca AI sebagai konteks pelanggan.</p>
          <p className="mt-1 text-xs text-slate-400">Alamat (negara, provinsi, kota, kecamatan, kelurahan, kode pos, jalan, patokan) selalu tersedia di panel kontak lewat editor berjenjang; paket field "Alamat" hanya mengatur kolom daftar & label.</p>
        </div>
        <button className="btn-primary" onClick={() => setEdit('new')}><Plus size={16} /> Field</button>
      </div>

      {presets.data && (
        <div className="mb-6 rounded-2xl bg-indigo-50/60 p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-indigo-900"><Sparkles size={16} /> Paket field siap pakai</div>
          <div className="flex flex-wrap gap-2">
            {presets.data.groups.map((g) => {
              const fields = presets.data!.fields.filter((f) => f.group === g);
              const missing = fields.filter((f) => !have.has(f.key));
              return (
                <label key={g} className={`flex cursor-pointer items-start gap-2 rounded-xl bg-white p-2.5 text-xs ring-1 ${pick.includes(g) ? 'ring-indigo-400' : 'ring-slate-200'} ${missing.length ? '' : 'opacity-50'}`}>
                  <input type="checkbox" disabled={!missing.length} checked={pick.includes(g)} onChange={() => setPick(pick.includes(g) ? pick.filter((x) => x !== g) : [...pick, g])} />
                  <span><b>{g}</b>{!missing.length && ' ✓'}<span className="block max-w-56 text-slate-500">{fields.map((f) => f.label).join(', ')}</span></span>
                </label>
              );
            })}
          </div>
          <button className="btn-primary mt-3 text-sm" disabled={!pick.length || install.isPending} onClick={() => install.mutate(pick)}>Pasang {pick.length || ''} paket</button>
        </div>
      )}

      {list.data && !defs.length && (
        <ActionHint tone="info" className="mb-4" actions={[
          ...(presets.data ? [{ label: 'Pasang semua paket', onClick: () => install.mutate(presets.data!.groups) }] : []),
          { label: 'Tambah field sendiri', onClick: () => setEdit('new') },
        ]}>Belum ada field. Pasang paket siap pakai atau tambah sendiri.</ActionHint>
      )}
      {groups.map((g) => (
        <section key={g} className="mb-5">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">{g}</h3>
          <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
            {defs.filter((d) => d.group === g).map((d) => (
              <div key={d.id} className={`flex items-center gap-2 px-3 py-2 text-sm ${d.showInPanel ? '' : 'opacity-50'}`}>
                <div className="flex flex-col">
                  <button className="text-slate-300 hover:text-slate-700" onClick={() => move(d, -1)}><ArrowUp size={12} /></button>
                  <button className="text-slate-300 hover:text-slate-700" onClick={() => move(d, 1)}><ArrowDown size={12} /></button>
                </div>
                <div className="min-w-0 flex-1">
                  <span className="font-medium">{d.label}</span>{d.required && <span className="ml-1 text-red-500">*</span>}
                  <span className="ml-2 font-mono text-[11px] text-slate-400">{`{{${d.key}}}`}</span>
                  {d.options.length > 0 && <span className="block truncate text-xs text-slate-400">{d.options.join(' · ')}</span>}
                </div>
                <span className="rounded bg-slate-100 px-1.5 text-[11px]">{FIELD_TYPE_LABEL[d.type] ?? d.type}</span>
                <button title={d.showInList ? 'Tampil sebagai kolom di daftar kontak' : 'Tidak tampil di daftar kontak'} className={d.showInList ? 'text-indigo-600' : 'text-slate-300'} onClick={() => patch.mutate({ id: d.id, body: { showInList: !d.showInList } })}><List size={15} /></button>
                <button title={d.showInPanel ? 'Tampil di panel kontak' : 'Disembunyikan dari panel'} className={d.showInPanel ? 'text-slate-500' : 'text-slate-300'} onClick={() => patch.mutate({ id: d.id, body: { showInPanel: !d.showInPanel } })}>{d.showInPanel ? <Eye size={15} /> : <EyeOff size={15} />}</button>
                <button className="text-slate-400 hover:text-indigo-600" onClick={() => setEdit(d)}><Pencil size={14} /></button>
                <button className="text-slate-400 hover:text-red-600" onClick={() => confirm(`Hapus field "${d.label}"? Nilai yang sudah tersimpan tetap ada di data kontak.`) && del.mutate(d.id)}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        </section>
      ))}
      {edit && <FieldModal def={edit === 'new' ? null : edit} initial={initial} groups={groups} onClose={() => (setEdit(null), setInitial(undefined), refresh())} />}
    </>
  );
}

export function FieldModal({ def, groups, initial, onClose }: { def: FieldDef | null; groups: string[]; initial?: { label?: string; type?: string }; onClose: () => void }) {
  const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\w\s]/g, '').trim().replace(/\s+/g, '_').replace(/^(\d)/, 'f_$1').slice(0, 40);
  const [f, setF] = useState({
    label: def?.label ?? initial?.label ?? '',
    key: def?.key ?? slug(initial?.label ?? ''),
    type: def?.type ?? initial?.type ?? 'text',
    options: (def?.options ?? []).join('\n'),
    group: def?.group ?? groups[0] ?? 'Lainnya',
    helpText: def?.helpText ?? '',
    placeholder: def?.placeholder ?? '',
    required: def?.required ?? false,
    showInList: def?.showInList ?? false,
    showInPanel: def?.showInPanel ?? true,
  });
  const choice = f.type === 'select' || f.type === 'multiselect';
  const body = { label: f.label, type: f.type, options: choice ? f.options.split('\n').map((x) => x.trim()).filter(Boolean) : [], group: f.group || 'Lainnya', helpText: f.helpText || null, placeholder: f.placeholder || null, required: f.required, showInList: f.showInList, showInPanel: f.showInPanel };
  const save = useMutation({ mutationFn: () => (def ? api(`/contact-fields/${def.id}`, { method: 'PATCH', body }) : api('/contact-fields', { body: { ...body, key: f.key || slug(f.label) } })), onSuccess: onClose, onError: toastError });
  return (
    <Modal title={def ? `Ubah field "${def.label}"` : 'Field baru'} onClose={onClose}>
      <div className="space-y-3 text-sm">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="text-xs">Label<input className="input" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value, key: def ? f.key : slug(e.target.value) })} autoFocus /></label>
          <label className="text-xs">Kunci (variabel)<input className="input font-mono" disabled={!!def} value={f.key} onChange={(e) => setF({ ...f, key: slug(e.target.value) })} /></label>
          <label className="text-xs">Tipe<select className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{Object.entries(FIELD_TYPE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="text-xs">Grup<input className="input" list="field-groups" value={f.group} onChange={(e) => setF({ ...f, group: e.target.value })} /><datalist id="field-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist></label>
        </div>
        {choice && <label className="block text-xs">Pilihan (satu per baris)<textarea className="input" rows={5} value={f.options} onChange={(e) => setF({ ...f, options: e.target.value })} /></label>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="text-xs">Placeholder<input className="input" value={f.placeholder} onChange={(e) => setF({ ...f, placeholder: e.target.value })} /></label>
          <label className="text-xs">Keterangan<input className="input" value={f.helpText} onChange={(e) => setF({ ...f, helpText: e.target.value })} /></label>
        </div>
        <div className="flex flex-wrap gap-4">
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.required} onChange={(e) => setF({ ...f, required: e.target.checked })} /> Wajib (dihitung di kelengkapan profil)</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.showInList} onChange={(e) => setF({ ...f, showInList: e.target.checked })} /> Kolom di daftar kontak</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.showInPanel} onChange={(e) => setF({ ...f, showInPanel: e.target.checked })} /> Tampil di panel</label>
        </div>
        <button className="btn-primary w-full" disabled={!f.label.trim() || (!def && !(f.key || slug(f.label))) || (choice && !f.options.trim()) || save.isPending} onClick={() => save.mutate()}>Simpan</button>
      </div>
    </Modal>
  );
}
