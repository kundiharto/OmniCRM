/** Bagian "Alamat" pada panel kontak & dialog alamat pengiriman (ADR-0029). */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Pencil, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { api, can, type Me } from '../lib/api';
import { toastError } from '../lib/store';
import { AddressFields, addressForm, addressLines, toAddressInput, type AddressForm, type StoredAddress } from './AddressFields';
import { Modal } from './ui';

export interface AddressedContact extends StoredAddress {
  id: string;
  customAttrs?: Record<string, unknown>;
  addressLegacy?: { values: Record<string, string>; unmatched: string[] } | null;
}

export function AddressModal({ title, initial, onSave, onClose, saving, note }: { title: string; initial: AddressForm; onSave: (v: AddressForm) => void; onClose: () => void; saving: boolean; note?: React.ReactNode }) {
  const [form, setForm] = useState(initial);
  return (
    <Modal title={title} onClose={onClose} width="max-w-xl">
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), onSave(form))}>
        {note}
        <AddressFields value={form} onChange={setForm} />
        <button className="btn-primary w-full" disabled={saving}>Simpan alamat</button>
      </form>
    </Modal>
  );
}

export function ContactAddressSection({ contact, me }: { contact: AddressedContact; me?: Me }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const save = useMutation({
    mutationFn: (f: AddressForm) => api(`/contacts/${contact.id}/address`, { method: 'PUT', body: toAddressInput(f) }),
    onSuccess: () => {
      setEditing(false);
      void qc.invalidateQueries({ queryKey: ['contact', contact.id] });
      void qc.invalidateQueries({ queryKey: ['contacts'] });
    },
    onError: toastError,
  });
  const attrs = contact.customAttrs ?? {};
  const lines = addressLines(attrs);
  const domestic = (contact.countryCode ?? 'ID') === 'ID';
  const textual = ['provinsi', 'kota', 'kecamatan', 'kelurahan', 'kode_pos'].some((k) => attrs[k]);
  const needsCheck = domestic && (!!contact.addressLegacy?.unmatched?.length || (!contact.regionCode && textual));
  const original = (contact.addressLegacy?.unmatched?.length ? Object.values(contact.addressLegacy.values) : ['kelurahan', 'kecamatan', 'kota', 'provinsi', 'kode_pos'].map((k) => attrs[k]).filter(Boolean)).join(', ');
  const editable = can(me, 'contacts.edit');
  const warning = needsCheck ? (
    <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
      <TriangleAlert size={13} className="mt-0.5 shrink-0" />
      <span>Wilayah belum cocok dengan data resmi — pilih ulang agar ikut tersaring di segmen & kampanye.{original && <span className="mt-0.5 block text-amber-700">Teks asli: {original}</span>}
        {editable && !editing && <button type="button" className="mt-1 block min-h-8 font-semibold underline" onClick={() => setEditing(true)}>Pilih ulang wilayah</button>}
      </span>
    </p>
  ) : null;
  return (
    <div className="border-b border-slate-100 px-5 py-4">
      <div className="mb-2 flex items-center gap-2">
        <h4 className="flex-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Alamat</h4>
        {lines.length > 0 && (
          <a href={`https://maps.google.com/?q=${encodeURIComponent(lines.slice(0, 2).join(', '))}`} target="_blank" rel="noreferrer" className="text-slate-300 hover:text-indigo-600" title="Buka di peta"><ExternalLink size={13} /></a>
        )}
        {editable && (
          <button className="text-slate-400 hover:text-indigo-600" title="Ubah alamat" aria-label="Ubah alamat" onClick={() => setEditing(true)}><Pencil size={13} /></button>
        )}
      </div>
      {lines.length ? (
        <div className="space-y-0.5 text-xs text-slate-700">{lines.map((l, i) => <p key={i} className="[overflow-wrap:anywhere]">{l}</p>)}</div>
      ) : editable ? (
        <button className="text-xs text-indigo-600 hover:underline" onClick={() => setEditing(true)}>+ Isi alamat</button>
      ) : (
        <p className="text-xs text-slate-400">Belum diisi.</p>
      )}
      {warning && <div className="mt-2">{warning}</div>}
      {editing && <AddressModal title="Alamat kontak" initial={addressForm(attrs, contact)} saving={save.isPending} onSave={(f) => save.mutate(f)} onClose={() => setEditing(false)} note={warning} />}
    </div>
  );
}
