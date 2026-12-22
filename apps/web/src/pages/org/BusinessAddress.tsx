/** Pengaturan → Alamat usaha (ADR-0029). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { AddressFields, addressForm, addressLines, toAddressInput, type AddressForm, type StoredAddress } from '../../components/AddressFields';
import { api, can, type Me } from '../../lib/api';
import { toastError, useUi } from '../../lib/store';

type Saved = (StoredAddress & { text: Record<string, string> }) | null;

export function BusinessAddressTab({ me }: { me: Me }) {
  const data = useQuery({ queryKey: ['business-address'], queryFn: () => api<Saved>('/org/address') });
  const source = useQuery({ queryKey: ['region-meta'], queryFn: () => api<{ decree: string; version: string; importedAt: string; counts: Record<string, number> } | null>('/regions/meta'), staleTime: 60 * 60_000 });
  return (
    <div className="max-w-2xl">
      <h1 className="text-xl font-semibold">Alamat usaha</h1>
      <p className="mb-4 text-sm text-slate-500">Alamat resmi workspace Anda. Wilayah dipilih dari data administratif yang sama dengan alamat pelanggan.</p>
      {data.isSuccess && (can(me, 'users.policy') ? <Editor saved={data.data} /> : <div className="text-sm">{addressLines(data.data?.text).map((l) => <p key={l}>{l}</p>) }{!data.data && <p className="text-slate-400">Belum diisi.</p>}</div>)}
      {source.data && (
        <p className="mt-6 text-xs text-slate-400">
          Data wilayah: {source.data.counts.provinsi} provinsi · {source.data.counts.kabupatenKota} kab/kota · {source.data.counts.kecamatan?.toLocaleString('id-ID')} kecamatan · {source.data.counts.kelurahanDesa?.toLocaleString('id-ID')} kelurahan/desa. {source.data.decree}. Versi {source.data.version}.
        </p>
      )}
    </div>
  );
}

function Editor({ saved }: { saved: Saved }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<AddressForm>(() => addressForm(saved?.text, saved ?? {}));
  const save = useMutation({
    mutationFn: () => api('/org/address', { method: 'PUT', body: toAddressInput(form) }),
    onSuccess: () => (useUi.getState().toast('Alamat usaha disimpan', 'info'), void qc.invalidateQueries({ queryKey: ['business-address'] })),
    onError: toastError,
  });
  return (
    <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
      <AddressFields value={form} onChange={setForm} />
      <button className="btn-primary" disabled={save.isPending}>Simpan</button>
    </form>
  );
}
