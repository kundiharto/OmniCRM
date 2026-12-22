import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ImagePlus, Package, Plus, Search, ShoppingBag, Trash2, X } from 'lucide-react';
import { NEXT_STATUS, ORDER_STATUS } from '../components/ContactExtras';
import { useState } from 'react';
import { Empty, ListSkeleton, Modal, PageSkeleton } from '../components/ui';
import { addressLines } from '../components/AddressFields';
import { api, fileUrl, rupiah, uploadFile, type Me, type Product, can } from '../lib/api';
import { toastError } from '../lib/store';
import { WaCatalogButton } from '../components/WaCatalogImport';
import { useDeepLink } from '../components/ActionHint';

const TYPE_LABEL = { physical: 'Fisik', digital: 'Digital', service: 'Layanan' } as const;

export function CatalogPage({ me }: { me: Me }) {
  const [tab, setTab] = useState<'products' | 'orders'>('products');
  if (tab === 'orders') return <OrdersList onBack={() => setTab('products')} />;
  return <ProductsList me={me} onOrders={() => setTab('orders')} />;
}

function ProductsList({ me, onOrders }: { me: Me; onOrders: () => void }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const list = useQuery({ queryKey: ['products', q, cat], queryFn: () => api<Product[]>(`/products?q=${encodeURIComponent(q)}${cat ? `&category=${encodeURIComponent(cat)}` : ''}`) });
  const cats = useQuery({ queryKey: ['product-categories'], queryFn: () => api<{ name: string; n: number }[]>('/products/categories') });
  const canEdit = can(me, 'catalog.manage');
  useDeepLink('new-product', () => canEdit && setEditing('new'));
  return (
    <div className="scroll-thin h-full overflow-y-auto bg-slate-50">
      <div className="page mx-auto max-w-6xl">
        <div className="mb-6 flex flex-wrap items-center gap-2 md:gap-3">
          <div className="max-sm:w-full">
            <h1 className="text-xl font-semibold">Katalog produk</h1>
            <p className="text-sm text-slate-500">Sumber harga & info produk untuk tim dan AI.</p>
          </div>
          <div className="relative min-w-40 flex-1 sm:ml-auto sm:w-64 sm:flex-none">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="input py-1.5 pl-9" placeholder="Cari nama, SKU, kategori, merek…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {!!cats.data?.length && (
            <select className="input w-auto py-1.5" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Filter kategori">
              <option value="">Semua kategori</option>
              {cats.data.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.n})</option>)}
              <option value="__none">Tanpa kategori</option>
            </select>
          )}
          <button className="btn-outline" onClick={onOrders}><ShoppingBag size={16} /> Pesanan</button>
          {canEdit && <WaCatalogButton />}
          {canEdit && <button className="btn-primary" onClick={() => setEditing('new')}><Plus size={16} /> Produk</button>}
        </div>
        {list.isLoading && <PageSkeleton cards={4} />}
        {list.data?.length === 0 && (q || cat
          ? <Empty icon={<Package size={40} />} title="Tidak ada produk yang cocok" actions={[{ label: 'Hapus pencarian', onClick: () => (setQ(''), setCat('')) }]} />
          : <Empty icon={<Package size={40} />} title="Belum ada produk" actions={[{ label: 'Tambah produk', onClick: () => setEditing('new'), perm: 'catalog.manage' }]} />)}
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
          {list.data?.map((p) => (
            <button key={p.id} onClick={() => canEdit && setEditing(p)} className={`overflow-hidden rounded-2xl text-left ring-1 ring-slate-200 hover:ring-indigo-300 ${p.active ? '' : 'opacity-50'}`}>
              <div className="flex aspect-square items-center justify-center bg-slate-50">
                {p.images[0] ? <img src={fileUrl(p.images[0].key)} alt="" className="h-full w-full object-cover" /> : <Package size={36} className="text-slate-300" />}
              </div>
              <div className="p-3">
                <div className="truncate text-sm font-medium text-slate-900">{p.name}</div>
                <div className="text-xs text-slate-500">{[p.category, p.sku, TYPE_LABEL[p.type], p.stock != null ? `stok ${p.stock}` : null].filter(Boolean).join(' · ')}</div>
                <div className="mt-1 font-semibold text-indigo-700">{rupiah(p.price, p.currency)}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
      {editing && <ProductModal product={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ProductModal({ product, onClose }: { product: Product | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: product?.name ?? '',
    sku: product?.sku ?? '',
    type: product?.type ?? 'physical',
    price: product?.price ?? 0,
    stock: product?.stock ?? null,
    weightGrams: product?.weightGrams ?? null,
    category: product?.category ?? '',
    brand: product?.brand ?? '',
    unit: product?.unit ?? '',
    keywords: product?.keywords ?? '',
    description: product?.description ?? '',
    images: product?.images ?? [],
    attributes: Object.entries(product?.attributes ?? {}),
    active: product?.active ?? true,
  });
  const [uploading, setUploading] = useState(false);
  const cats = useQuery({ queryKey: ['product-categories'], queryFn: () => api<{ name: string; n: number }[]>('/products/categories') });
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, attributes: Object.fromEntries(f.attributes.filter(([k]) => k.trim())), sku: f.sku || null, description: f.description || null, category: f.category.trim() || null, brand: f.brand.trim() || null, unit: f.unit.trim() || null, keywords: f.keywords.trim() || null };
      return product ? api(`/products/${product.id}`, { method: 'PATCH', body }) : api('/products', { body });
    },
    onSuccess: () => (void qc.invalidateQueries({ queryKey: ['products'] }), void qc.invalidateQueries({ queryKey: ['product-categories'] }), onClose()),
    onError: toastError,
  });
  const remove = useMutation({
    mutationFn: () => api(`/products/${product!.id}`, { method: 'DELETE' }),
    onSuccess: () => (void qc.invalidateQueries({ queryKey: ['products'] }), onClose()),
    onError: toastError,
  });
  return (
    <Modal title={product ? 'Ubah produk' : 'Produk baru'} onClose={onClose} width="max-w-2xl">
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="flex flex-wrap gap-2">
          {f.images.map((img) => (
            <div key={img.key} className="relative h-20 w-20 overflow-hidden rounded-lg ring-1 ring-slate-200">
              <img src={fileUrl(img.key)} className="h-full w-full object-cover" alt="" />
              <button type="button" className="absolute right-0.5 top-0.5 rounded-full bg-white/90 p-0.5" onClick={() => setF({ ...f, images: f.images.filter((x) => x.key !== img.key) })}><X size={12} /></button>
            </div>
          ))}
          <label className="flex h-20 w-20 cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-200 text-xs text-slate-400 hover:border-indigo-300">
            <ImagePlus size={18} /> {uploading ? '…' : 'Foto'}
            <input type="file" accept="image/*" hidden onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setUploading(true);
              try {
                const a = await uploadFile(file);
                setF((x) => ({ ...x, images: [...x.images, a] }));
              } catch (err) { toastError(err); } finally { setUploading(false); }
            }} />
          </label>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="col-span-2"><label className="label">Nama produk</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></div>
          <div><label className="label">SKU</label><input className="input" value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} /></div>
          <div><label className="label">Jenis</label>
            <select className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as Product['type'] })}>
              {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></div>
          <div><label className="label">Harga (Rp)</label><input type="number" min={0} className="input" value={f.price} onChange={(e) => setF({ ...f, price: Number(e.target.value) })} required /></div>
          <div><label className="label">Stok (kosong = tidak dilacak)</label><input type="number" min={0} className="input" value={f.stock ?? ''} onChange={(e) => setF({ ...f, stock: e.target.value === '' ? null : Number(e.target.value) })} /></div>
          <div><label className="label">Berat kirim (gram, untuk ongkir)</label><input type="number" min={1} className="input" value={f.weightGrams ?? ''} placeholder="bawaan dari pengaturan ongkir" onChange={(e) => setF({ ...f, weightGrams: e.target.value === '' ? null : Number(e.target.value) })} /></div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div><label className="label">Kategori</label><input className="input" list="kategori-produk" value={f.category} placeholder="mis. Alat ukur" onChange={(e) => setF({ ...f, category: e.target.value })} />
            <datalist id="kategori-produk">{cats.data?.map((c) => <option key={c.name} value={c.name} />)}</datalist></div>
          <div><label className="label">Merek</label><input className="input" value={f.brand} onChange={(e) => setF({ ...f, brand: e.target.value })} /></div>
          <div><label className="label">Satuan</label><input className="input" value={f.unit} placeholder="pcs, kg, paket…" onChange={(e) => setF({ ...f, unit: e.target.value })} /></div>
        </div>
        <div><label className="label">Kata kunci & istilah awam (dipisah koma)</label><input className="input" value={f.keywords} placeholder="mis. moisture meter, pengukur kadar air, tester gabah" onChange={(e) => setF({ ...f, keywords: e.target.value })} />
          <p className="mt-1 text-xs text-slate-500">Tulis kata yang biasa diucapkan pelanggan. Dipakai pencarian produk & AI agar produk ini ketemu walau istilahnya berbeda dari nama resmi.</p></div>
        <div><label className="label">Deskripsi</label><textarea className="input" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
        <div>
          <label className="label">Informasi pendukung (mis. ukuran, warna, garansi)</label>
          {f.attributes.map(([k, v], i) => (
            <div key={i} className="mb-1.5 flex gap-2">
              <input className="input w-40" placeholder="Nama" value={k} onChange={(e) => setF({ ...f, attributes: f.attributes.map((a, j) => (j === i ? [e.target.value, a[1]] : a)) })} />
              <input className="input flex-1" placeholder="Nilai" value={v} onChange={(e) => setF({ ...f, attributes: f.attributes.map((a, j) => (j === i ? [a[0], e.target.value] : a)) })} />
              <button type="button" className="btn-ghost px-2" onClick={() => setF({ ...f, attributes: f.attributes.filter((_, j) => j !== i) })}><X size={14} /></button>
            </div>
          ))}
          <button type="button" className="btn-ghost text-xs" onClick={() => setF({ ...f, attributes: [...f.attributes, ['', '']] })}><Plus size={12} /> Tambah info</button>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Aktif (tampil untuk tim & AI)</label>
        {product && <VariantsEditor productId={product.id} basePrice={product.price} />}
        <div className="flex gap-2">
          {product && <button type="button" className="btn-danger" onClick={() => confirm('Hapus produk ini?') && remove.mutate()}><Trash2 size={14} /></button>}
          <button className="btn-primary flex-1" disabled={save.isPending}>Simpan</button>
        </div>
      </form>
    </Modal>
  );
}

interface Variant { id: string; name: string; sku: string | null; price: number | null; stock: number | null; active: boolean }
function VariantsEditor({ productId, basePrice }: { productId: string; basePrice: number }) {
  const qc = useQueryClient();
  const key = ['variants', productId];
  const list = useQuery({ queryKey: key, queryFn: () => api<Variant[]>(`/products/${productId}/variants`) });
  const [n, setN] = useState({ name: '', sku: '', price: '', stock: '' });
  const refresh = () => void qc.invalidateQueries({ queryKey: key });
  const add = useMutation({ mutationFn: () => api(`/products/${productId}/variants`, { body: { name: n.name, sku: n.sku || null, price: n.price ? Number(n.price) : null, stock: n.stock === '' ? null : Number(n.stock) } }), onSuccess: () => (setN({ name: '', sku: '', price: '', stock: '' }), refresh()), onError: toastError });
  const upd = useMutation({ mutationFn: (p: { id: string; body: Partial<Variant> }) => api(`/variants/${p.id}`, { method: 'PATCH', body: p.body }), onSuccess: refresh, onError: toastError });
  const del = useMutation({ mutationFn: (id: string) => api(`/variants/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  return (
    <div className="rounded-xl bg-slate-50 p-3">
      <div className="label">Varian (ukuran, warna, paket…) — harga kosong = ikut harga produk {rupiah(basePrice)}</div>
      {list.data?.map((v) => (
        <div key={v.id} className="mb-1 flex items-center gap-1 text-xs max-sm:mb-3 max-sm:flex-wrap">
          <input className="input flex-1 py-0.5 max-sm:basis-full" defaultValue={v.name} onBlur={(e) => e.target.value !== v.name && upd.mutate({ id: v.id, body: { name: e.target.value } })} />
          <input className="input w-24 py-0.5" placeholder="SKU" defaultValue={v.sku ?? ''} onBlur={(e) => upd.mutate({ id: v.id, body: { sku: e.target.value || null } })} />
          <input className="input w-24 py-0.5" type="number" placeholder="Harga" defaultValue={v.price ?? ''} onBlur={(e) => upd.mutate({ id: v.id, body: { price: e.target.value ? Number(e.target.value) : null } })} />
          <input className="input w-20 py-0.5" type="number" placeholder="Stok" defaultValue={v.stock ?? ''} onBlur={(e) => upd.mutate({ id: v.id, body: { stock: e.target.value === '' ? null : Number(e.target.value) } })} />
          <input type="checkbox" title="Aktif" checked={v.active} onChange={(e) => upd.mutate({ id: v.id, body: { active: e.target.checked } })} />
          <button type="button" className="text-slate-400 hover:text-red-600" onClick={() => del.mutate(v.id)}><Trash2 size={12} /></button>
        </div>
      ))}
      <div className="mt-1 flex gap-1 text-xs max-sm:flex-wrap">
        <input className="input flex-1 py-0.5 max-sm:basis-full" placeholder="Varian baru, mis. XL / Merah" value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} />
        <input className="input w-24 py-0.5" placeholder="SKU" value={n.sku} onChange={(e) => setN({ ...n, sku: e.target.value })} />
        <input className="input w-24 py-0.5" type="number" placeholder="Harga" value={n.price} onChange={(e) => setN({ ...n, price: e.target.value })} />
        <input className="input w-20 py-0.5" type="number" placeholder="Stok" value={n.stock} onChange={(e) => setN({ ...n, stock: e.target.value })} />
        <button type="button" className="btn-outline px-2 py-0.5" disabled={!n.name.trim() || add.isPending} onClick={() => add.mutate()}><Plus size={12} /></button>
      </div>
    </div>
  );
}

interface OrderRow { id: string; number: string; status: string; total: number; createdAt: string; source: string; attribution: { type: string } | null; shippingAddress: Record<string, string> | null; contact: { id: string; name: string | null; phone: string | null }; items: { name: string; qty: number }[] }
function OrdersList({ onBack }: { onBack: () => void }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const list = useQuery({ queryKey: ['orders-all', status], queryFn: () => api<OrderRow[]>(`/orders?limit=200${status ? `&status=${status}` : ''}`) });
  const set = useMutation({ mutationFn: (p: { id: string; status: string }) => api(`/orders/${p.id}`, { method: 'PATCH', body: { status: p.status } }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['orders-all'] }), onError: toastError });
  return (
    <div className="scroll-thin h-full overflow-y-auto bg-slate-50">
      <div className="page mx-auto max-w-6xl">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <button className="btn-ghost" aria-label="Kembali" onClick={onBack}><ArrowLeft size={16} /></button>
          <h1 className="text-xl font-semibold">Pesanan</h1>
          <div className="no-scrollbar ml-auto flex max-w-full gap-1 overflow-x-auto">{['', ...Object.keys(ORDER_STATUS)].map((s) => <button key={s} onClick={() => setStatus(s)} className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs max-md:min-h-10 ${status === s ? 'chip-on' : 'chip-off'}`}>{s ? ORDER_STATUS[s]![0] : 'Semua'}</button>)}</div>
        </div>
        {list.isLoading && <ListSkeleton rows={5} />}
        {list.data?.length === 0 && (status
          ? <Empty icon={<ShoppingBag size={36} />} title="Tidak ada pesanan berstatus ini" actions={[{ label: 'Tampilkan semua', onClick: () => setStatus('') }]} />
          : <Empty icon={<ShoppingBag size={36} />} title="Belum ada pesanan" hint="Pesanan dibuat dari panel kontak." actions={[{ label: 'Pilih kontak', to: '/contacts', perm: 'contacts.view' }]} />)}
        <div className={`overflow-x-auto rounded-xl border border-slate-200 [&_td]:px-3 ${list.data?.length === 0 ? 'hidden' : ''}`}>
        <table className="w-full min-w-[40rem] text-sm">
          <tbody>
            {list.data?.map((o) => (
              <tr key={o.id} className="border-b border-slate-100 align-top">
                <td className="py-2 font-mono text-xs text-slate-500">{o.number}</td>
                <td className="py-2">{o.contact.name ?? o.contact.phone}<div className="text-xs text-slate-400">{o.items.map((i) => `${i.qty}× ${i.name}`).join(', ')}</div>{o.shippingAddress && <div className="text-xs text-slate-400">📍 {addressLines(o.shippingAddress).join(' · ')}</div>}</td>
                <td className="py-2 text-xs text-slate-400">{new Date(o.createdAt).toLocaleString('id-ID')}<div>{o.source}{o.attribution ? ' · 📣 kampanye' : ''}</div></td>
                <td className="py-2"><span className={`rounded px-1.5 py-0.5 text-xs ${ORDER_STATUS[o.status]?.[1]}`}>{ORDER_STATUS[o.status]?.[0]}</span></td>
                <td className="py-2 text-right font-semibold">{rupiah(o.total)}</td>
                <td className="py-2 pl-3 text-right">{NEXT_STATUS[o.status]!.map((n) => <button key={n} className="ml-1 rounded bg-slate-100 px-1.5 text-[11px] hover:bg-indigo-100" onClick={() => (n !== 'cancelled' || confirm('Batalkan?')) && set.mutate({ id: o.id, status: n })}>{ORDER_STATUS[n]![0]}</button>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>
    </div>
  );
}
