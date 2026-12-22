import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QrCode, RefreshCw, Truck } from 'lucide-react';
import { useState } from 'react';
import { api, rupiah } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { Modal } from './ui';

interface Caps { shipping: boolean; qris: boolean }
interface Dest { id: number; label: string }
interface Opt { courier: string; courierName: string; service: string; description: string; cost: number; etd: string }
interface Pay { id: string; status: 'unpaid' | 'paid' | 'expired' | 'cancelled'; amount: number; originalAmount: number; expiresAt: string | null; paidAt: string | null; sentAt: string | null }
const info = (t: string) => useUi.getState().toast(t, 'info');

/** Tombol Ongkir & QRIS di tiap pesanan (hanya muncul bila integrasinya siap). */
export function OrderCommerceButtons({ order, canSendChat, onChanged }: { order: { id: string; number: string; status: string; total: number; shippingInfo?: { courier: string; service: string; cost: number } | null }; canSendChat: boolean; onChanged: () => void }) {
  const caps = useQuery({ queryKey: ['commerce-caps'], queryFn: () => api<Caps>('/commerce/capabilities'), staleTime: 60_000 });
  const [shipOpen, setShipOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const editable = ['draft', 'confirmed'].includes(order.status);
  if (!caps.data || (!caps.data.shipping && !caps.data.qris)) return null;
  return (
    <>
      {order.shippingInfo && <span className="rounded bg-sky-50 px-1 text-[10px] text-sky-700" title="Kurir terpilih">🚚 {order.shippingInfo.courier.toUpperCase()} {order.shippingInfo.service} · {rupiah(order.shippingInfo.cost)}</span>}
      {caps.data.shipping && editable && <button className="inline-flex items-center gap-0.5 text-indigo-600 hover:underline" onClick={() => setShipOpen(true)}><Truck size={11} /> Ongkir</button>}
      {caps.data.qris && (editable || order.status === 'paid') && <button className="inline-flex items-center gap-0.5 text-indigo-600 hover:underline" onClick={() => setQrOpen(true)}><QrCode size={11} /> QRIS</button>}
      {shipOpen && <ShippingModal order={order} onClose={() => setShipOpen(false)} onDone={() => { setShipOpen(false); onChanged(); }} />}
      {qrOpen && <QrisModal order={order} canSendChat={canSendChat} onClose={() => setQrOpen(false)} onChanged={onChanged} />}
    </>
  );
}

function ShippingModal({ order, onClose, onDone }: { order: { id: string; number: string }; onClose: () => void; onDone: () => void }) {
  const [term, setTerm] = useState('');
  const [dest, setDest] = useState<Dest | null>(null);
  const [hits, setHits] = useState<Dest[]>([]);
  const search = useMutation({ mutationFn: () => api<Dest[]>(`/shipping/destinations?q=${encodeURIComponent(term)}`), onSuccess: setHits, onError: toastError });
  const opts = useQuery({ queryKey: ['ship-opts', order.id, dest?.id], queryFn: () => api<{ weightGram: number; options: Opt[] }>(`/orders/${order.id}/shipping-options?destinationId=${dest!.id}`), enabled: !!dest, retry: false });
  const pick = useMutation({ mutationFn: (o: Opt) => api(`/orders/${order.id}/shipping`, { body: { destinationId: dest!.id, destinationLabel: dest!.label, courier: o.courier, service: o.service } }), onSuccess: () => { info('Ongkir diterapkan'); onDone(); }, onError: toastError });
  return (
    <Modal title={`Ongkir ${order.number}`} onClose={onClose} width="max-w-lg">
      <div className="space-y-3 text-sm">
        <div className="flex gap-2"><input className="input" autoFocus placeholder="Kecamatan / kota / kode pos tujuan" value={term} onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && term.trim().length >= 3 && search.mutate()} /><button className="btn-outline shrink-0" disabled={term.trim().length < 3 || search.isPending} onClick={() => search.mutate()}>Cari</button></div>
        {!dest && hits.length > 0 && <div className="max-h-44 overflow-y-auto rounded-md border border-slate-200">{hits.map((h) => <button key={h.id} className="block w-full px-2 py-1.5 text-left text-xs hover:bg-indigo-50" onClick={() => setDest(h)}>{h.label}</button>)}</div>}
        {!dest && !search.isPending && search.isSuccess && hits.length === 0 && <p className="text-xs text-slate-500">Lokasi tidak ditemukan. Coba nama kecamatan atau kode pos.</p>}
        {dest && <div className="flex items-center gap-2 rounded-md bg-slate-50 p-2 text-xs"><span className="flex-1">📍 {dest.label}</span><button className="text-indigo-600" onClick={() => setDest(null)}>Ganti</button></div>}
        {dest && opts.isLoading && <p className="text-xs text-slate-500">Menghitung ongkir…</p>}
        {opts.error && <p className="text-xs text-red-600">{(opts.error as Error).message}</p>}
        {opts.data && (
          <div>
            <div className="mb-1 text-xs text-slate-500">Berat {opts.data.weightGram.toLocaleString('id-ID')} g · termurah di atas</div>
            <div className="divide-y divide-slate-100 rounded-md border border-slate-200">
              {opts.data.options.map((o) => <button key={o.courier + o.service} disabled={pick.isPending} onClick={() => pick.mutate(o)} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-indigo-50"><span className="flex-1"><b>{o.courierName} {o.service}</b><span className="block text-xs text-slate-500">{o.description}{o.etd ? ` · estimasi ${o.etd}` : ''}</span></span><b className="tabular-nums">{rupiah(o.cost)}</b></button>)}
              {opts.data.options.length === 0 && <p className="p-3 text-xs text-slate-500">Tidak ada layanan untuk tujuan ini.</p>}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

function QrisModal({ order, canSendChat, onClose, onChanged }: { order: { id: string; number: string; total: number }; canSendChat: boolean; onClose: () => void; onChanged: () => void }) {
  const qc = useQueryClient();
  const pays = useQuery({ queryKey: ['order-pay', order.id], queryFn: () => api<Pay[]>(`/orders/${order.id}/payments`), refetchInterval: 10_000 });
  const active = pays.data?.find((p) => p.status === 'unpaid') ?? pays.data?.[0];
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['order-pay', order.id] }); onChanged(); };
  const create = useMutation({ mutationFn: () => api<Pay>(`/orders/${order.id}/payment`, { body: {} }), onSuccess: refresh, onError: toastError });
  const send = useMutation({ mutationFn: (id: string) => api(`/payments/${id}/send`, { body: {} }), onSuccess: () => { info('QRIS dikirim ke pelanggan'); refresh(); }, onError: toastError });
  const check = useMutation({ mutationFn: (id: string) => api<{ status: string }>(`/payments/${id}/refresh`, { body: {} }), onSuccess: (r) => { info(r.status === 'paid' ? 'Pembayaran diterima ✅' : `Status: ${r.status}`); refresh(); }, onError: toastError });
  const STATUS: Record<string, [string, string]> = { unpaid: ['Menunggu pembayaran', 'tone-amber'], paid: ['Lunas', 'tone-emerald'], expired: ['Kedaluwarsa', 'tone-slate'], cancelled: ['Dibatalkan', 'tone-slate'] };
  return (
    <Modal title={`QRIS ${order.number}`} onClose={onClose} width="max-w-sm">
      <div className="space-y-3 text-center text-sm">
        {!active || active.status === 'expired' || active.status === 'cancelled' ? (
          <>
            <p className="text-slate-500">Total {rupiah(order.total)}. Buat QRIS dinamis untuk pesanan ini (biaya Qrisly Rp100 per QR).</p>
            <button className="btn-primary" disabled={create.isPending} onClick={() => create.mutate()}>{create.isPending ? 'Membuat…' : 'Buat QRIS'}</button>
          </>
        ) : (
          <>
            <span className={`badge ${STATUS[active.status]![1]}`}>{STATUS[active.status]![0]}</span>
            {active.status === 'unpaid' && <img src={`/api/payments/${active.id}/qr.png`} alt="QRIS" className="mx-auto h-56 w-56 rounded-lg border border-slate-200 bg-white p-1" />}
            <div className="text-lg font-semibold tabular-nums">{rupiah(active.amount)}</div>
            {active.amount !== active.originalAmount && <div className="text-xs text-slate-500">termasuk kode unik {rupiah(active.amount - active.originalAmount)}</div>}
            {active.expiresAt && active.status === 'unpaid' && <div className="text-xs text-slate-500">Berlaku sampai {new Date(active.expiresAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</div>}
            {active.status === 'unpaid' && (
              <div className="flex flex-wrap justify-center gap-2">
                {canSendChat && <button className="btn-primary" disabled={send.isPending} onClick={() => send.mutate(active.id)}>{active.sentAt ? 'Kirim ulang ke chat' : 'Kirim ke chat'}</button>}
                <button className="btn-outline" disabled={check.isPending} onClick={() => check.mutate(active.id)}><RefreshCw size={14} /> Cek status</button>
              </div>
            )}
            {active.status === 'unpaid' && <p className="text-xs text-slate-400">Pesanan otomatis menjadi “Dibayar” setelah pembayaran terdeteksi (dicek tiap menit & lewat webhook).</p>}
          </>
        )}
      </div>
    </Modal>
  );
}
