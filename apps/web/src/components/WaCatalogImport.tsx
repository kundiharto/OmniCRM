import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { api, rupiah, type Channel } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { ActionHint } from './ActionHint';
import { ListSkeleton, Modal } from './ui';

interface Item { id: string; name: string; rawPrice: number; currency: string; retailerId: string | null; hidden: boolean; hasImage: boolean; product: { id: string; name: string; price: number; wa: string | null } | null }
interface ImportResult { created: number; updated: number; linked: number; failed: string[] }
const BATCH = 10;

/** Katalog → impor dari WhatsApp Business (ADR-0048). Tombol hanya tampil bila ada nomor WhatsApp (QR). */
export function WaCatalogButton() {
  const [open, setOpen] = useState(false);
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const list = (channels.data ?? []).filter((c) => c.type === 'wa_baileys');
  if (!list.length) return null;
  return (
    <>
      <button className="btn-outline" onClick={() => setOpen(true)}><Download size={16} /> Impor dari WhatsApp</button>
      {open && <ImportModal channels={list} onClose={() => setOpen(false)} />}
    </>
  );
}

function ImportModal({ channels, onClose }: { channels: Channel[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [channelId, setChannelId] = useState((channels.find((c) => c.connStatus === 'connected') ?? channels[0]!).id);
  const ch = channels.find((c) => c.id === channelId)!;
  const connected = ch.connStatus === 'connected';
  const cat = useQuery({ queryKey: ['wa-catalog', channelId], queryFn: () => api<{ items: Item[]; truncated: boolean }>(`/channels/${channelId}/catalog`), enabled: connected, retry: false, staleTime: 60_000 });
  const [divisor, setDivisor] = useState<1 | 1000>(1000);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [update, setUpdate] = useState(false);
  const [done, setDone] = useState(0);
  const items = cat.data?.items ?? [];
  // Bawaan: hanya produk yang belum ada di CRM
  const sel = picked ?? new Set(items.filter((i) => !i.product).map((i) => i.id));
  const sample = items.find((i) => i.rawPrice > 0);
  const refresh = useMutation({ mutationFn: () => api<{ items: Item[]; truncated: boolean }>(`/channels/${channelId}/catalog?refresh=1`), onSuccess: (d) => (qc.setQueryData(['wa-catalog', channelId], d), setPicked(null)), onError: toastError });
  const run = useMutation({
    mutationFn: async () => {
      const ids = [...sel];
      const sum: ImportResult = { created: 0, updated: 0, linked: 0, failed: [] };
      setDone(0);
      for (let i = 0; i < ids.length; i += BATCH) {
        const r = await api<ImportResult>(`/channels/${channelId}/catalog/import`, { body: { ids: ids.slice(i, i + BATCH), divisor, updateExisting: update } });
        sum.created += r.created; sum.updated += r.updated; sum.linked += r.linked; sum.failed.push(...r.failed);
        setDone(Math.min(ids.length, i + BATCH));
      }
      return sum;
    },
    onSuccess: (r) => {
      useUi.getState().toast([`${r.created} produk baru`, r.updated && `${r.updated} diperbarui`, r.linked && `${r.linked} dihubungkan`, r.failed.length && `${r.failed.length} gagal: ${r.failed.slice(0, 3).join(', ')}`].filter(Boolean).join(', '), r.failed.length ? 'error' : 'info');
      if (!r.failed.length) onClose();
    },
    onError: toastError,
    onSettled: () => { for (const k of ['products', 'product-categories', 'wa-catalog']) void qc.invalidateQueries({ queryKey: [k] }); },
  });
  const toggle = (id: string) => { const n = new Set(sel); if (!n.delete(id)) n.add(id); setPicked(n); };

  return (
    <Modal title="Impor produk dari WhatsApp" onClose={onClose} width="max-w-2xl">
      <div className="space-y-4 text-sm">
        {channels.length > 1 && <select className="input" aria-label="Nomor WhatsApp" value={channelId} onChange={(e) => (setChannelId(e.target.value), setPicked(null))}>{channels.map((c) => <option key={c.id} value={c.id}>{c.name} {c.displayIdentifier ?? ''}</option>)}</select>}
        {!connected ? <ActionHint code="channel.wa_disconnected" params={{ id: ch.id, name: ch.name }} />
          : cat.isLoading ? <ListSkeleton />
          : cat.isError ? <p className="text-red-600">Katalog tidak bisa dibaca. Pastikan nomor ini memakai WhatsApp Business dan punya katalog. <button className="underline" onClick={() => void cat.refetch()}>Coba lagi</button></p>
          : items.length === 0 ? <p className="text-slate-500">Katalog WhatsApp nomor ini masih kosong.</p>
          : (
            <>
              {sample && (
                <fieldset className="rounded-xl bg-slate-50 p-3">
                  <legend className="sr-only">Harga yang benar</legend>
                  <p className="text-slate-900">Berapa harga {sample.name} yang benar?</p>
                  <div className="mt-2 flex flex-wrap gap-4">
                    {([1000, 1] as const).map((d) => <label key={d} className="flex items-center gap-2"><input type="radio" name="divisor" checked={divisor === d} onChange={() => setDivisor(d)} /> {rupiah(Math.round(sample.rawPrice / d), sample.currency || 'IDR')}</label>)}
                  </div>
                </fieldset>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2"><input type="checkbox" checked={sel.size === items.length} onChange={(e) => setPicked(new Set(e.target.checked ? items.map((i) => i.id) : []))} /> Pilih semua ({items.length})</label>
                <button className="btn-ghost ml-auto text-xs" disabled={refresh.isPending} onClick={() => refresh.mutate()}><RefreshCw size={14} className={refresh.isPending ? 'animate-spin' : ''} /> Muat ulang</button>
              </div>
              <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-xl ring-1 ring-slate-200">
                {items.map((i) => (
                  <li key={i.id}>
                    <label className="flex items-center gap-3 px-3 py-2">
                      <input type="checkbox" checked={sel.has(i.id)} onChange={() => toggle(i.id)} />
                      <span className="min-w-0 flex-1"><span className="block truncate text-slate-900">{i.name}</span><span className="text-xs text-slate-500">{i.product ? `Sudah ada: ${i.product.name} (${rupiah(i.product.price)})` : 'Produk baru'}{i.hidden ? ' · disembunyikan di WhatsApp' : ''}</span></span>
                      <span className="shrink-0 font-medium text-slate-900">{rupiah(Math.round(i.rawPrice / divisor), i.currency || 'IDR')}</span>
                    </label>
                  </li>
                ))}
              </ul>
              {cat.data?.truncated && <p className="text-xs text-amber-700">Hanya 500 produk pertama yang ditampilkan.</p>}
              {items.some((i) => i.product && sel.has(i.id)) && <label className="flex items-center gap-2"><input type="checkbox" checked={update} onChange={(e) => setUpdate(e.target.checked)} /> Timpa nama, harga, dan deskripsi produk yang sudah ada</label>}
              <button className="btn-primary w-full" disabled={!sel.size || run.isPending} onClick={() => run.mutate()}>{run.isPending ? `Mengimpor ${done} dari ${sel.size}…` : `Impor ${sel.size} produk`}</button>
            </>
          )}
      </div>
    </Modal>
  );
}
