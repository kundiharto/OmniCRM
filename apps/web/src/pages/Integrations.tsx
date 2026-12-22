import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, Link2, Plus, Send, Trash2, Webhook } from 'lucide-react';
import { useState } from 'react';
import { Empty, Modal } from '../components/ui';
import { api, type Channel } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { ActionHint, useDeepLink } from '../components/ActionHint';

const info = (t: string) => useUi.getState().toast(t, 'info');
const copy = (t: string) => void navigator.clipboard.writeText(t).then(() => info('Disalin'));

const SCOPE_LABEL: Record<string, string> = {
  'messages:send': 'Kirim pesan',
  'contacts:read': 'Baca kontak',
  'contacts:write': 'Tulis kontak',
  'conversations:read': 'Baca percakapan',
  'broadcasts:write': 'Broadcast',
  'groups:read': 'Baca grup',
  'groups:write': 'Kirim ke grup',
  'numbers:check': 'Cek nomor WA',
  'otp:send': 'Kirim OTP (Cloud API)',
  'deals:read': 'Baca deal',
  'tasks:read': 'Baca tugas',
  'orders:read': 'Baca pesanan',
  'bookings:read': 'Baca booking',
  'tickets:read': 'Baca tiket',
  'webhooks:manage': 'Kelola webhook',
};

interface ApiKey { id: string; name: string; prefix: string; scopes: string[]; ipAllowlist: string[]; rateLimitPerMinute: number; expiresAt: string | null; lastUsedAt: string | null; revokedAt: string | null; createdAt: string }
interface Hook { id: string; url: string; events: string[]; active: boolean; consecutiveFailures: number; disabledReason: string | null; createdAt: string }
interface Delivery { id: string; event: string; status: string; attempts: number; responseStatus: number | null; error: string | null; createdAt: string }
interface LogRow { id: string; method: string; path: string; status: number; latencyMs: number; ip: string | null; createdAt: string; keyId: string | null }

export function IntegrationsTab() {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ['api-keys'], queryFn: () => api<{ scopes: string[]; keys: ApiKey[] }>('/api-keys') });
  const hooks = useQuery({ queryKey: ['webhooks-out'], queryFn: () => api<{ events: string[]; webhooks: Hook[] }>('/webhooks-out') });
  const logs = useQuery({ queryKey: ['api-logs'], queryFn: () => api<LogRow[]>('/api-logs'), refetchInterval: 10_000 });
  const [newKey, setNewKey] = useState(false);
  const [newHook, setNewHook] = useState(false);
  useDeepLink('new-api-key', () => setNewKey(true));
  useDeepLink('new-webhook', () => setNewHook(true));
  const [shown, setShown] = useState<{ title: string; value: string } | null>(null);
  const [deliveries, setDeliveries] = useState<Hook | null>(null);
  const revoke = useMutation({ mutationFn: (id: string) => api(`/api-keys/${id}`, { method: 'DELETE' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['api-keys'] }) });
  const hookAct = useMutation({
    mutationFn: (p: { id: string; a: 'delete' | 'toggle' | 'test'; active?: boolean }) =>
      p.a === 'delete' ? api(`/webhooks-out/${p.id}`, { method: 'DELETE' }) : p.a === 'test' ? api(`/webhooks-out/${p.id}/test`, { method: 'POST' }) : api(`/webhooks-out/${p.id}`, { method: 'PATCH', body: { active: p.active } }),
    onSuccess: (_, p) => (p.a === 'test' && info('Event uji diantrekan'), void qc.invalidateQueries({ queryKey: ['webhooks-out'] })),
    onError: toastError,
  });

  return (
    <>
      <h1 className="text-xl font-semibold">Integrasi & API</h1>
      <p className="mb-6 text-sm text-slate-500">
        Hubungkan aplikasi lain lewat API publik <code className="rounded bg-slate-100 px-1">/public/v1</code> (dokumentasi:{' '}
        <a className="text-indigo-600 underline" href="/public/v1/openapi.json" target="_blank" rel="noreferrer">openapi.json</a>). Semua pesan dari API mengikuti aturan yang sama dengan Inbox: persetujuan, STOP, batas kirim.
      </p>

      <section className="mb-8">
        <div className="mb-2 flex items-center"><h3 className="flex flex-1 items-center gap-2 font-semibold"><KeyRound size={16} /> API key</h3><button className="btn-primary px-3 py-1.5 text-xs" onClick={() => setNewKey(true)}><Plus size={14} /> Buat key</button></div>
        <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
          {keys.data?.keys.length === 0 && <ActionHint tone="plain" className="p-4" actions={[{ label: 'Buat API key', onClick: () => setNewKey(true), perm: 'developers.manage' }]}>Belum ada API key.</ActionHint>}
          {keys.data?.keys.map((k) => (
            <div key={k.id} className={`flex items-start gap-3 px-4 py-3 text-sm ${k.revokedAt ? 'opacity-50' : ''}`}>
              <div className="min-w-0 flex-1">
                <div className="font-medium">{k.name} <code className="ml-1 text-xs text-slate-400">{k.prefix}…</code></div>
                <div className="mt-1 flex flex-wrap gap-1">{k.scopes.map((s) => <span key={s} className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px]">{SCOPE_LABEL[s] ?? s}</span>)}</div>
                <div className="mt-1 text-xs text-slate-400">
                  {k.rateLimitPerMinute}/menit{k.ipAllowlist.length ? ` · IP: ${k.ipAllowlist.join(', ')}` : ''} · {k.lastUsedAt ? `terakhir dipakai ${new Date(k.lastUsedAt).toLocaleString('id-ID')}` : 'belum dipakai'}
                  {k.expiresAt && ` · berlaku s/d ${new Date(k.expiresAt).toLocaleDateString('id-ID')}`}
                  {k.revokedAt && ' · dicabut'}
                </div>
              </div>
              {!k.revokedAt && <button className="btn-ghost px-2 py-1 text-xs text-red-600" onClick={() => confirm(`Cabut key "${k.name}"? Aplikasi yang memakainya akan berhenti bekerja.`) && revoke.mutate(k.id)}>Cabut</button>}
            </div>
          ))}
        </div>
      </section>

      <section className="mb-8">
        <div className="mb-2 flex items-center"><h3 className="flex flex-1 items-center gap-2 font-semibold"><Webhook size={16} /> Webhook keluar</h3><button className="btn-primary px-3 py-1.5 text-xs" onClick={() => setNewHook(true)}><Plus size={14} /> Tambah webhook</button></div>
        <p className="mb-2 text-xs text-slate-500">Setiap event dikirim POST JSON dengan header <code>X-Omni-Signature: v1=HMAC_SHA256(secret, "timestamp.body")</code> dan <code>X-Omni-Timestamp</code>. Gagal → diulang otomatis; 20 kegagalan beruntun → dinonaktifkan.</p>
        <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
          {hooks.data?.webhooks.length === 0 && <ActionHint tone="plain" className="p-4" actions={[{ label: 'Tambah webhook', onClick: () => setNewHook(true), perm: 'developers.manage' }]}>Belum ada webhook.</ActionHint>}
          {hooks.data?.webhooks.map((h) => (
            <div key={h.id} className="flex items-start gap-3 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono text-xs">{h.url}</div>
                <div className="mt-1 text-xs text-slate-500">{h.events.join(', ')}</div>
                {h.disabledReason && <div className="text-xs text-red-600">{h.disabledReason}</div>}
              </div>
              <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={h.active} onChange={(e) => hookAct.mutate({ id: h.id, a: 'toggle', active: e.target.checked })} /> Aktif</label>
              <button className="btn-ghost px-2 py-1 text-xs" onClick={() => hookAct.mutate({ id: h.id, a: 'test' })}><Send size={12} /> Uji</button>
              <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setDeliveries(h)}>Riwayat</button>
              <button className="text-slate-400 hover:text-red-600" onClick={() => confirm('Hapus webhook?') && hookAct.mutate({ id: h.id, a: 'delete' })}><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h3 className="mb-2 font-semibold">Log request API (200 terakhir)</h3>
        <div className="max-h-72 overflow-auto rounded-2xl ring-1 ring-slate-200">
          <table className="w-full text-xs">
            <tbody>
              {logs.data?.map((l) => (
                <tr key={l.id} className="border-b border-slate-100">
                  <td className="px-3 py-1.5 text-slate-400">{new Date(l.createdAt).toLocaleString('id-ID')}</td>
                  <td className="font-mono">{l.method} {l.path}</td>
                  <td className={l.status >= 400 ? 'text-red-600' : 'text-emerald-700'}>{l.status}</td>
                  <td className="text-slate-400">{l.latencyMs} ms</td>
                  <td className="text-slate-400">{l.ip}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!logs.data?.length && <p className="p-4 text-sm text-slate-400">Belum ada request.</p>}
        </div>
      </section>

      {newKey && keys.data && <NewKeyModal scopes={keys.data.scopes} onClose={() => setNewKey(false)} onCreated={(k) => setShown({ title: 'API key baru', value: k })} />}
      {newHook && hooks.data && <NewHookModal events={hooks.data.events} onClose={() => setNewHook(false)} onCreated={(s) => setShown({ title: 'Secret webhook', value: s })} />}
      {deliveries && <DeliveriesModal hook={deliveries} onClose={() => setDeliveries(null)} />}
      {shown && (
        <Modal title={shown.title} onClose={() => setShown(null)}>
          <p className="mb-2 text-sm text-amber-800">Salin sekarang — nilai ini hanya ditampilkan sekali dan tidak dapat dilihat lagi.</p>
          <div className="flex gap-2"><code className="flex-1 break-all rounded-lg bg-slate-100 p-2 text-xs">{shown.value}</code><button className="btn-outline" onClick={() => copy(shown.value)}><Copy size={14} /></button></div>
        </Modal>
      )}
    </>
  );
}

function NewKeyModal({ scopes, onClose, onCreated }: { scopes: string[]; onClose: () => void; onCreated: (key: string) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [sel, setSel] = useState<string[]>(['messages:send', 'contacts:read', 'contacts:write']);
  const [ips, setIps] = useState('');
  const [rate, setRate] = useState(120);
  const [days, setDays] = useState('');
  const create = useMutation({
    mutationFn: () => api<{ key: string }>('/api-keys', { body: { name, scopes: sel, ipAllowlist: ips.split(/[\s,]+/).filter(Boolean), rateLimitPerMinute: rate, expiresInDays: days ? Number(days) : null } }),
    onSuccess: (r) => (void qc.invalidateQueries({ queryKey: ['api-keys'] }), onCreated(r.key), onClose()),
    onError: toastError,
  });
  return (
    <Modal title="Buat API key" onClose={onClose}>
      <div className="space-y-3">
        <div><label className="label">Nama (aplikasi pemakai)</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="mis. Toko Online" /></div>
        <div><label className="label">Izin (scope) — beri seperlunya</label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">{scopes.map((s) => <label key={s} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sel.includes(s)} onChange={() => setSel(sel.includes(s) ? sel.filter((x) => x !== s) : [...sel, s])} /> {SCOPE_LABEL[s] ?? s}</label>)}</div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="label">Batas request/menit</label><input type="number" className="input" value={rate} onChange={(e) => setRate(Number(e.target.value))} /></div>
          <div><label className="label">Berlaku (hari, kosong = selamanya)</label><input type="number" className="input" value={days} onChange={(e) => setDays(e.target.value)} /></div>
        </div>
        <div><label className="label">IP yang diizinkan (opsional, pisahkan koma; boleh CIDR)</label><input className="input" value={ips} onChange={(e) => setIps(e.target.value)} placeholder="203.0.113.10, 10.0.0.0/8" /></div>
        <button className="btn-primary w-full" disabled={!name || !sel.length || create.isPending} onClick={() => create.mutate()}>Buat</button>
      </div>
    </Modal>
  );
}

function NewHookModal({ events, onClose, onCreated }: { events: string[]; onClose: () => void; onCreated: (secret: string) => void }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState('https://');
  const [sel, setSel] = useState<string[]>(['message.received']);
  const create = useMutation({
    mutationFn: () => api<{ secret: string }>('/webhooks-out', { body: { url, events: sel } }),
    onSuccess: (r) => (void qc.invalidateQueries({ queryKey: ['webhooks-out'] }), onCreated(r.secret), onClose()),
    onError: toastError,
  });
  return (
    <Modal title="Tambah webhook" onClose={onClose}>
      <div className="space-y-3">
        <div><label className="label">URL penerima</label><input className="input font-mono text-xs" value={url} onChange={(e) => setUrl(e.target.value)} /></div>
        <div><label className="label">Event</label>
          <div className="space-y-1">{['*', ...events].map((e) => <label key={e} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sel.includes(e)} onChange={() => setSel(sel.includes(e) ? sel.filter((x) => x !== e) : [...sel, e])} /> {e === '*' ? 'Semua event' : e}</label>)}</div>
        </div>
        <button className="btn-primary w-full" disabled={!/^https?:\/\/.+/.test(url) || !sel.length || create.isPending} onClick={() => create.mutate()}>Simpan</button>
      </div>
    </Modal>
  );
}

function DeliveriesModal({ hook, onClose }: { hook: Hook; onClose: () => void }) {
  const d = useQuery({ queryKey: ['deliveries', hook.id], queryFn: () => api<Delivery[]>(`/webhooks-out/${hook.id}/deliveries`), refetchInterval: 4000 });
  return (
    <Modal title="Riwayat pengiriman webhook" onClose={onClose} width="max-w-2xl">
      <div className="max-h-96 overflow-auto">
        <table className="w-full text-xs">
          <tbody>{d.data?.map((x) => (
            <tr key={x.id} className="border-b border-slate-100">
              <td className="py-1.5 text-slate-400">{new Date(x.createdAt).toLocaleString('id-ID')}</td>
              <td>{x.event}</td>
              <td className={x.status === 'failed' ? 'text-red-600' : x.status === 'delivered' ? 'text-emerald-700' : 'text-amber-700'}>{x.status}</td>
              <td>{x.responseStatus ?? ''}</td>
              <td className="text-slate-400">{x.attempts}×</td>
              <td className="max-w-48 truncate text-red-500" title={x.error ?? ''}>{x.error}</td>
            </tr>
          ))}</tbody>
        </table>
        {!d.data?.length && <Empty icon={<Webhook size={28} />} title="Belum ada pengiriman" />}
      </div>
    </Modal>
  );
}

// ── Link & widget WhatsApp ───────────────────────────────────────────────────
interface WaLink { id: string; label: string; code: string; phone: string; text: string; url: string; leads: number; widget: { position?: string; color?: string; greeting?: string }; createdAt: string }

export function LinksTab() {
  const qc = useQueryClient();
  const links = useQuery({ queryKey: ['wa-links'], queryFn: () => api<WaLink[]>('/wa-links') });
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const wa = (channels.data ?? []).filter((c) => c.type.startsWith('wa_') && c.displayIdentifier);
  const [f, setF] = useState({ label: '', code: '', phone: '', text: 'Halo, saya mau tanya', utmSource: '', utmMedium: '', utmCampaign: '', color: '#25D366', position: 'right' as 'left' | 'right', greeting: 'Chat kami' });
  const create = useMutation({
    mutationFn: () => api('/wa-links', { body: { label: f.label, code: f.code, phone: f.phone || wa[0]?.displayIdentifier || '', text: f.text, utm: { ...(f.utmSource ? { source: f.utmSource } : {}), ...(f.utmMedium ? { medium: f.utmMedium } : {}), ...(f.utmCampaign ? { campaign: f.utmCampaign } : {}) }, widget: { color: f.color, position: f.position, greeting: f.greeting } } }),
    onSuccess: () => (setF({ ...f, label: '', code: '' }), void qc.invalidateQueries({ queryKey: ['wa-links'] })),
    onError: toastError,
  });
  const del = useMutation({ mutationFn: (id: string) => api(`/wa-links/${id}`, { method: 'DELETE' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['wa-links'] }) });
  const origin = window.location.origin;
  return (
    <>
      <h1 className="text-xl font-semibold">Link & Widget WhatsApp</h1>
      <p className="mb-6 text-sm text-slate-500">Buat link wa.me dan tombol chat untuk website/toko online. Setiap link punya <b>kode sumber</b> (mis. <code>#ref:promo-desember</code>) yang otomatis tercatat sebagai sumber prospek saat pelanggan mengirim pesan pertama. Widget tidak memakai cookie pelacak.</p>
      <div className="mb-6 grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-2xl bg-slate-50 p-4">
        <div><label className="label">Nama</label><input className="input" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="Iklan Instagram Desember" /></div>
        <div><label className="label">Kode sumber</label><input className="input font-mono" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') })} placeholder="ig-desember" /></div>
        <div><label className="label">Nomor WhatsApp</label>
          <input className="input" list="wa-numbers" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder={wa[0]?.displayIdentifier ?? '62812…'} />
          <datalist id="wa-numbers">{wa.map((c) => <option key={c.id} value={c.displayIdentifier!}>{c.name}</option>)}</datalist>
        </div>
        <div><label className="label">Teks awal pesan</label><input className="input" value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} /></div>
        <div><label className="label">UTM source <span className="font-normal text-slate-400">(opsional)</span></label><input className="input" value={f.utmSource} onChange={(e) => setF({ ...f, utmSource: e.target.value })} placeholder="instagram" /></div>
        <div><label className="label">UTM medium</label><input className="input" value={f.utmMedium} onChange={(e) => setF({ ...f, utmMedium: e.target.value })} placeholder="bio" /></div>
        <div><label className="label">UTM campaign</label><input className="input" value={f.utmCampaign} onChange={(e) => setF({ ...f, utmCampaign: e.target.value })} placeholder="promo-desember" /></div>
        <div><label className="label">Teks tombol widget</label><input className="input" value={f.greeting} onChange={(e) => setF({ ...f, greeting: e.target.value })} /></div>
        <div className="flex items-end gap-3">
          <label className="text-xs">Warna <input type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} /></label>
          <select className="input w-32" value={f.position} onChange={(e) => setF({ ...f, position: e.target.value as 'left' | 'right' })}><option value="right">Kanan</option><option value="left">Kiri</option></select>
          <button className="btn-primary flex-1" disabled={!f.label || f.code.length < 2 || create.isPending} onClick={() => create.mutate()}><Link2 size={14} /> Buat</button>
        </div>
      </div>
      <UtmBuilder />
      <div className="space-y-3">
        {links.data?.length === 0 && <Empty icon={<Link2 size={32} />} title="Belum ada link" />}
        {links.data?.map((l) => {
          const snippet = `<script src="${origin}/widget/${l.id}.js" async></script>`;
          return (
            <div key={l.id} className="rounded-2xl p-4 ring-1 ring-slate-200">
              <div className="flex items-center gap-2">
                <b>{l.label}</b><code className="text-xs text-slate-400">#ref:{l.code}</code>
                <span className="ml-auto rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">{l.leads} prospek</span>
                <button className="text-slate-400 hover:text-red-600" onClick={() => confirm('Hapus link?') && del.mutate(l.id)}><Trash2 size={14} /></button>
              </div>
              <div className="mt-2 flex gap-2"><code className="flex-1 truncate rounded bg-slate-100 px-2 py-1 text-xs">{l.url}</code><button className="btn-outline px-2 py-1 text-xs" onClick={() => copy(l.url)}><Copy size={12} /> Link</button></div>
              <div className="mt-1 flex gap-2"><code className="flex-1 truncate rounded bg-slate-100 px-2 py-1 text-xs">{snippet}</code><button className="btn-outline px-2 py-1 text-xs" onClick={() => copy(snippet)}><Copy size={12} /> Widget</button></div>
            </div>
          );
        })}
      </div>
    </>
  );
}

/** Pembuat URL UTM untuk halaman website/iklan (murni di browser, tanpa menyimpan apa pun). */
function UtmBuilder() {
  const [u, setU] = useState({ url: '', source: '', medium: '', campaign: '', content: '', term: '' });
  let out = '';
  try {
    if (u.url.trim()) {
      const x = new URL(/^https?:\/\//i.test(u.url.trim()) ? u.url.trim() : `https://${u.url.trim()}`);
      for (const k of ['source', 'medium', 'campaign', 'content', 'term'] as const) if (u[k].trim()) x.searchParams.set(`utm_${k}`, u[k].trim().toLowerCase().replace(/\s+/g, '-'));
      out = x.toString();
    }
  } catch { out = ''; }
  return (
    <div className="mb-6 rounded-2xl p-4 ring-1 ring-slate-200">
      <h3 className="mb-1 text-sm font-semibold">Pembuat URL UTM</h3>
      <p className="mb-3 text-xs text-slate-500">Untuk tautan ke website/landing page. Huruf otomatis kecil dan spasi menjadi “-” agar laporan tidak pecah karena beda ejaan.</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <input className="input sm:col-span-3" placeholder="URL tujuan, mis. tokokamu.com/promo" value={u.url} onChange={(e) => setU({ ...u, url: e.target.value })} />
        {(['source', 'medium', 'campaign', 'content', 'term'] as const).map((k) => <input key={k} className="input" placeholder={`utm_${k}`} value={u[k]} onChange={(e) => setU({ ...u, [k]: e.target.value })} />)}
      </div>
      {out && <div className="mt-3 flex gap-2"><code className="flex-1 truncate rounded bg-slate-100 px-2 py-1 text-xs">{out}</code><button className="btn-outline px-2 py-1 text-xs" onClick={() => copy(out)}><Copy size={12} /> Salin</button></div>}
    </div>
  );
}
