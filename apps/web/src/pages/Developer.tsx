/** Pengaturan → Developer (ADR-0049): API key, webhook v1, riwayat pengiriman, dan tautan dokumentasi. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Copy, Download, KeyRound, Plus, RefreshCw, RotateCcw, Send, Trash2, Webhook } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { API_V1_SCOPES, type ApiV1Scope } from '@omni/shared';
import { ActionHint, useDeepLink } from '../components/ActionHint';
import { Modal } from '../components/ui';
import { api } from '../lib/api';
import { toastError, useUi } from '../lib/store';

const info = (t: string) => useUi.getState().toast(t, 'info');
const copy = (t: string) => void navigator.clipboard.writeText(t).then(() => info('Disalin'));
const when = (s: string) => new Date(s).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
const small = 'min-h-8 px-2.5 py-1 text-xs max-md:min-h-10';

const LEGACY_SCOPES: Record<string, string> = { 'groups:read': 'Baca grup', 'groups:write': 'Kirim ke grup', 'numbers:check': 'Cek nomor WhatsApp', 'tasks:read': 'Baca tugas', 'bookings:read': 'Baca booking' };
const scopeLabel = (s: string) => API_V1_SCOPES[s as ApiV1Scope] ?? LEGACY_SCOPES[s] ?? s;
/** Titik awal agar tidak perlu mencentang satu per satu */
export const KEY_PRESETS: { label: string; scopes: ApiV1Scope[] }[] = [
  { label: 'ERP & pesanan', scopes: ['contacts:read', 'contacts:write', 'orders:read', 'orders:write', 'deals:read', 'webhooks:manage'] },
  { label: 'Form situs', scopes: ['contacts:write', 'events:write', 'messages:send'] },
  { label: 'Channel sendiri', scopes: ['channels:read', 'channels:manage', 'messages:read', 'messages:send', 'webhooks:manage'] },
  { label: 'Laporan (baca saja)', scopes: ['contacts:read', 'conversations:read', 'deals:read', 'orders:read', 'tickets:read', 'broadcasts:read', 'analytics:read'] },
];
/** Kunci integrasi (ADR-0050): cukup untuk memetakan user, mengirim, dan mencocokkan status */
const INTEGRATION_SCOPES: ApiV1Scope[] = ['directory:read', 'messages:send', 'messages:read', 'conversations:read', 'contacts:read', 'contacts:write'];
const secretExtra = (r: { clientId?: string | null; assertionSecret?: string }) => (r.assertionSecret ? [{ label: 'Client ID (iss)', value: r.clientId ?? '' }, { label: 'Rahasia tanda tangan', value: r.assertionSecret }] : undefined);

interface ApiKey { id: string; name: string; prefix: string; scopes: string[]; ipAllowlist: string[]; rateLimitPerMinute: number; expiresAt: string | null; lastUsedAt: string | null; revokedAt: string | null; actorMode: 'creator' | 'assertion'; clientId: string | null }
interface Hook { id: string; url: string; description: string | null; events: string[]; active: boolean; disabled_reason: string | null }
interface LegacyHook { id: string; url: string; events: string[]; active: boolean; disabledReason: string | null }
interface Delivery { id: string; url: string; event: string; status: 'pending' | 'delivered' | 'failed'; attempts: number; response_status: number | null; latency_ms: number | null; response_body: string | null; error: string | null; payload: unknown; replay_of: string | null; created_at: string }
type Shown = { title: string; value: string; hint: string; extra?: { label: string; value: string }[] };

const TABS = [['keys', 'API key'], ['webhooks', 'Webhook'], ['deliveries', 'Riwayat pengiriman'], ['requests', 'Log permintaan']] as const;
type Tab = (typeof TABS)[number][0];

export function DeveloperTab() {
  const [params] = useSearchParams();
  const [tab, go] = useState<Tab>(TABS.find(([k]) => k === params.get('tab'))?.[0] ?? 'keys');
  const [modal, setModal] = useState<'key' | 'hook' | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  useDeepLink('new-api-key', () => setModal('key'));
  useDeepLink('new-webhook', () => (go('webhooks'), setModal('hook')));
  return (
    <>
      <h1 className="text-xl font-semibold">Developer</h1>
      <p className="text-sm text-slate-600">Hubungkan ERP, situs, atau aplikasi Anda dengan Omni CRM.</p>
      <div className="my-4 rounded-xl border border-indigo-200 bg-indigo-50 p-4 text-sm text-slate-700">
        <ol className="list-decimal space-y-0.5 pl-5">
          <li>Buat API key dan beri izin seperlunya.</li>
          <li>Buka dokumentasi, tempel kunci, lalu coba <code>GET /me</code>.</li>
          <li>Pasang webhook bila aplikasi Anda perlu tahu saat ada pesan atau pesanan baru.</li>
        </ol>
        <div className="mt-3 flex flex-wrap gap-2">
          <a className={`btn-primary ${small}`} href="/docs/api" target="_blank" rel="noreferrer"><BookOpen size={14} /> Buka dokumentasi</a>
          <a className={`btn-outline ${small}`} href="/api/v1/openapi.json" download="omni-openapi.json"><Download size={14} /> OpenAPI</a>
          <a className={`btn-outline ${small}`} href="/docs/api/postman.json" download="omni-postman.json"><Download size={14} /> Postman</a>
        </div>
      </div>
      <div role="tablist" aria-label="Developer" className="scroll-thin mb-4 flex gap-1 overflow-x-auto border-b border-slate-200">
        {TABS.map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => go(k)} className={`shrink-0 border-b-2 px-3 py-2 text-sm font-medium ${tab === k ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>{label}</button>)}
      </div>
      {tab === 'keys' && <Keys onNew={() => setModal('key')} onShow={setShown} />}
      {tab === 'webhooks' && <Hooks onNew={() => setModal('hook')} onShow={setShown} onLogs={() => go('deliveries')} />}
      {tab === 'deliveries' && <Deliveries />}
      {tab === 'requests' && <Requests />}
      {modal === 'key' && <NewKey onClose={() => setModal(null)} onShow={setShown} />}
      {modal === 'hook' && <HookForm onClose={() => setModal(null)} onShow={setShown} />}
      {shown && (
        <Modal title={shown.title} onClose={() => setShown(null)}>
          <p className="mb-2 text-sm text-slate-700">{shown.hint}</p>
          <code className="block break-all rounded-lg bg-slate-100 p-3 text-xs">{shown.value}</code>
          <button className="btn-primary mt-3 w-full" onClick={() => copy(shown.value)}><Copy size={14} /> Salin</button>
          {shown.extra?.map((x) => (
            <div key={x.label} className="mt-4">
              <p className="label">{x.label}</p>
              <code className="block break-all rounded-lg bg-slate-100 p-3 text-xs">{x.value}</code>
              <button className={`btn-outline mt-2 ${small}`} onClick={() => copy(x.value)}><Copy size={13} /> Salin</button>
            </div>
          ))}
        </Modal>
      )}
    </>
  );
}

const List = ({ children }: { children: ReactNode }) => <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">{children}</div>;
const Bar = ({ text, label, onNew }: { text: string; label: string; onNew: () => void }) => <div className="mb-3 flex items-center gap-3"><p className="flex-1 text-sm text-slate-600">{text}</p><button className={`btn-primary shrink-0 ${small}`} onClick={onNew}><Plus size={14} /> {label}</button></div>;

function keyState(k: ApiKey): [string, string] {
  if (k.revokedAt) return ['Dicabut', 'tone-slate'];
  if (k.expiresAt && new Date(k.expiresAt) < new Date()) return ['Kedaluwarsa', 'tone-amber'];
  return ['Aktif', 'tone-emerald'];
}

function Keys({ onNew, onShow }: { onNew: () => void; onShow: (s: Shown) => void }) {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ['api-keys'], queryFn: () => api<{ keys: ApiKey[] }>('/api-keys') });
  const act = useMutation({
    mutationFn: (p: { id: string; a: 'revoke' | 'rotate' }) => api<{ key?: string; clientId?: string | null; assertionSecret?: string }>(p.a === 'revoke' ? `/api-keys/${p.id}` : `/api-keys/${p.id}/rotate`, { method: p.a === 'revoke' ? 'DELETE' : 'POST' }),
    onSuccess: (r) => (r.key && onShow({ title: 'API key pengganti', value: r.key, hint: 'Salin sekarang. Kunci ini hanya ditampilkan sekali, dan kunci lama sudah tidak berlaku.', extra: secretExtra(r) }), void qc.invalidateQueries({ queryKey: ['api-keys'] })),
    onError: toastError,
  });
  return (
    <>
      <Bar text="Izin kunci tidak pernah melebihi izin pembuatnya." label="Buat API key" onNew={onNew} />
      <List>
        {keys.data?.keys.length === 0 && <ActionHint tone="plain" className="p-4" actions={[{ label: 'Buat API key', onClick: onNew, perm: 'developers.manage' }]}>Belum ada API key.</ActionHint>}
        {keys.data?.keys.map((k) => {
          const [label, tone] = keyState(k);
          return (
            <div key={k.id} className="flex flex-wrap items-start gap-3 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1 basis-64">
                <div className="flex flex-wrap items-center gap-2"><b className="font-medium">{k.name}</b><span className={`badge ${tone}`}>{label}</span>{k.actorMode === 'assertion' && <span className="badge tone-sky" title={`Client ID: ${k.clientId}`}>Integrasi: atas nama user</span>}<code className="text-xs text-slate-500">{k.prefix}…</code></div>
                <div className="mt-1 text-xs text-slate-600" title={k.scopes.map(scopeLabel).join('\n')}>{k.scopes.join(', ')}</div>
                <div className="mt-1 text-xs text-slate-500">{k.rateLimitPerMinute}/menit · {k.lastUsedAt ? `terakhir dipakai ${when(k.lastUsedAt)}` : 'belum dipakai'}{k.expiresAt ? ` · berlaku sampai ${new Date(k.expiresAt).toLocaleDateString('id-ID')}` : ''}{k.ipAllowlist.length ? ` · IP: ${k.ipAllowlist.join(', ')}` : ''}</div>
              </div>
              {!k.revokedAt && (
                <div className="flex gap-1">
                  <button className={`btn-ghost ${small}`} disabled={act.isPending} onClick={() => confirm(`Ganti kunci "${k.name}"? Kunci lama${k.actorMode === 'assertion' ? ' dan rahasia tanda tangannya' : ''} langsung berhenti berlaku.`) && act.mutate({ id: k.id, a: 'rotate' })}><RefreshCw size={13} /> Ganti</button>
                  <button className={`btn-ghost text-red-600 ${small}`} disabled={act.isPending} onClick={() => confirm(`Cabut kunci "${k.name}"? Aplikasi yang memakainya akan berhenti terhubung.`) && act.mutate({ id: k.id, a: 'revoke' })}>Cabut</button>
                </div>
              )}
            </div>
          );
        })}
      </List>
    </>
  );
}

function NewKey({ onClose, onShow }: { onClose: () => void; onShow: (s: Shown) => void }) {
  const qc = useQueryClient();
  const meta = useQuery({ queryKey: ['api-keys'], queryFn: () => api<{ scopes: string[]; defaultRateLimit: number; keys: ApiKey[] }>('/api-keys') });
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'creator' | 'assertion'>('creator');
  const [sel, setSel] = useState<string[]>(KEY_PRESETS[0]!.scopes);
  const [days, setDays] = useState('90');
  const [rate, setRate] = useState('');
  const [ips, setIps] = useState('');
  const create = useMutation({
    mutationFn: () => api<{ key: string; clientId?: string | null; assertionSecret?: string }>('/api-keys', { body: { name: name.trim(), actorMode: mode, scopes: sel, ipAllowlist: ips.split(/[\s,]+/).filter(Boolean), ...(rate ? { rateLimitPerMinute: Number(rate) } : {}), expiresInDays: days ? Number(days) : null } }),
    onSuccess: (r) => (void qc.invalidateQueries({ queryKey: ['api-keys'] }), onClose(), onShow({ title: 'API key baru', value: r.key, hint: 'Salin dan simpan sekarang. Kunci ini hanya ditampilkan sekali.', extra: secretExtra(r) })),
    onError: toastError,
  });
  return (
    <Modal title="Buat API key" onClose={onClose} width="max-w-xl">
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), create.mutate())}>
        <div><label className="label" htmlFor="k-name">Nama aplikasi</label><input id="k-name" className="input" autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="mis. Toko online" /></div>
        <fieldset>
          <legend className="label">Bertindak sebagai</legend>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" aria-pressed={mode === 'creator'} className={`${mode === 'creator' ? 'btn-primary' : 'btn-outline'} ${small}`} onClick={() => (setMode('creator'), setSel(KEY_PRESETS[0]!.scopes))}>Saya sendiri</button>
            <button type="button" aria-pressed={mode === 'assertion'} className={`${mode === 'assertion' ? 'btn-primary' : 'btn-outline'} ${small}`} onClick={() => (setMode('assertion'), setSel(INTEGRATION_SCOPES))}>User yang sedang bekerja (ClickERP)</button>
          </div>
          <p className="mt-1.5 text-xs text-slate-600">{mode === 'creator' ? 'Aplikasi memakai hak akses Anda di semua permintaan.' : 'Untuk ERP yang dipakai banyak staf. Tiap permintaan membawa bukti bertanda tangan, sehingga staf hanya bisa memakai inbox miliknya. Hanya admin penuh yang bisa membuatnya; simpan rahasianya di server ERP dan isi IP yang diizinkan.'}</p>
        </fieldset>
        <fieldset>
          <legend className="label">Izin</legend>
          <div className="mb-2 flex flex-wrap gap-1.5">{KEY_PRESETS.map((p) => { const on = p.scopes.length === sel.length && p.scopes.every((s) => sel.includes(s)); return <button key={p.label} type="button" aria-pressed={on} className={`${on ? 'btn-primary' : 'btn-outline'} ${small}`} onClick={() => setSel(p.scopes)}>{p.label}</button>; })}</div>
          <details className="rounded-lg border border-slate-200 p-3"><summary className="cursor-pointer text-sm">{sel.length} izin dipilih. Atur satu per satu</summary>
            <div className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">{(meta.data?.scopes ?? []).map((s) => <label key={s} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={sel.includes(s)} onChange={() => setSel(sel.includes(s) ? sel.filter((x) => x !== s) : [...sel, s])} /><span>{scopeLabel(s)}<br /><code className="text-[11px] text-slate-500">{s}{s in LEGACY_SCOPES ? ' (API lama)' : ''}</code></span></label>)}</div>
          </details>
        </fieldset>
        <div><label className="label" htmlFor="k-days">Masa berlaku</label><select id="k-days" className="input" value={days} onChange={(e) => setDays(e.target.value)}><option value="30">30 hari</option><option value="90">90 hari</option><option value="365">1 tahun</option><option value="">Tanpa batas</option></select></div>
        <details className="rounded-lg border border-slate-200 p-3"><summary className="cursor-pointer text-sm">Pembatasan tambahan</summary>
          <div className="mt-2 space-y-3">
            <div><label className="label" htmlFor="k-rate">Batas permintaan per menit</label><input id="k-rate" type="number" min={10} max={1200} className="input" value={rate} placeholder={String(meta.data?.defaultRateLimit ?? 120)} onChange={(e) => setRate(e.target.value)} /></div>
            <div><label className="label" htmlFor="k-ip">IP yang diizinkan (kosong = semua)</label><input id="k-ip" className="input" value={ips} onChange={(e) => setIps(e.target.value)} placeholder="203.0.113.10, 198.51.100.0/24" /></div>
          </div>
        </details>
        <button className="btn-primary w-full" disabled={!name.trim() || !sel.length || create.isPending}><KeyRound size={14} /> Buat API key</button>
      </form>
    </Modal>
  );
}

function Hooks({ onNew, onShow, onLogs }: { onNew: () => void; onShow: (s: Shown) => void; onLogs: () => void }) {
  const qc = useQueryClient();
  const hooks = useQuery({ queryKey: ['webhooks-v1'], queryFn: () => api<{ webhooks: Hook[] }>('/webhooks-v1') });
  const legacy = useQuery({ queryKey: ['webhooks-out'], queryFn: () => api<{ webhooks: LegacyHook[] }>('/webhooks-out') });
  const [edit, setEdit] = useState<Hook | null>(null);
  const refresh = () => (void qc.invalidateQueries({ queryKey: ['webhooks-v1'] }), void qc.invalidateQueries({ queryKey: ['webhooks-out'] }), void qc.invalidateQueries({ queryKey: ['webhook-deliveries'] }));
  const act = useMutation({ mutationFn: (p: { path: string; method: string; body?: unknown; done?: string }) => api<{ secret?: string }>(p.path, { method: p.method, body: p.body }), onSuccess: (_, p) => (p.done && info(p.done), refresh()), onError: toastError });
  const secret = useMutation({ mutationFn: (p: { id: string; rotate?: boolean }) => (p.rotate ? api<{ secret: string }>(`/webhooks-v1/${p.id}/rotate-secret`, { method: 'POST' }) : api<{ secret: string }>(`/webhooks-v1/${p.id}/secret`)), onSuccess: (r, p) => onShow({ title: 'Rahasia webhook', value: r.secret, hint: p.rotate ? 'Rahasia lama sudah tidak berlaku. Pasang yang baru di aplikasi Anda.' : 'Dipakai untuk memeriksa tanda tangan X-OmniCRM-Signature. Jangan dibagikan.' }), onError: toastError });
  return (
    <>
      <Bar text="Omni CRM mengirim data ke URL Anda saat sesuatu terjadi. Gagal kirim dicoba ulang otomatis." label="Tambah webhook" onNew={onNew} />
      <List>
        {hooks.data?.webhooks.length === 0 && <ActionHint tone="plain" className="p-4" actions={[{ label: 'Tambah webhook', onClick: onNew, perm: 'developers.manage' }]}>Belum ada webhook.</ActionHint>}
        {hooks.data?.webhooks.map((h) => (
          <div key={h.id} className="px-4 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-2"><span className={`badge ${h.active ? 'tone-emerald' : 'tone-slate'}`}>{h.active ? 'Aktif' : 'Nonaktif'}</span>{h.description && <b className="font-medium">{h.description}</b>}<code className="min-w-0 break-all text-xs">{h.url}</code></div>
            <p className="mt-1 text-xs text-slate-600">{h.events.includes('*') ? 'Semua event' : h.events.join(', ')}</p>
            {h.disabled_reason && <p className="mt-1 text-xs text-red-600">{h.disabled_reason}. Perbaiki penerimanya, lalu aktifkan lagi.</p>}
            <div className="mt-2 flex flex-wrap gap-1">
              <button className={`btn-outline ${small}`} disabled={!h.active || act.isPending} onClick={() => act.mutate({ path: `/webhooks-v1/${h.id}/test`, method: 'POST' }, { onSuccess: () => (info('Ping dikirim. Lihat hasilnya di sini.'), onLogs()) })}><Send size={13} /> Kirim ping</button>
              <button className={`btn-ghost ${small}`} onClick={() => setEdit(h)}>Ubah</button>
              <button className={`btn-ghost ${small}`} onClick={() => act.mutate({ path: `/webhooks-v1/${h.id}`, method: 'PATCH', body: { active: !h.active }, done: h.active ? 'Webhook dimatikan' : 'Webhook aktif' })}>{h.active ? 'Matikan' : 'Aktifkan'}</button>
              <button className={`btn-ghost ${small}`} onClick={() => secret.mutate({ id: h.id })}>Lihat rahasia</button>
              <button className={`btn-ghost ${small}`} onClick={() => confirm('Ganti rahasia? Tanda tangan dengan rahasia lama langsung tidak berlaku.') && secret.mutate({ id: h.id, rotate: true })}>Ganti rahasia</button>
              <button className={`btn-ghost text-red-600 ${small}`} onClick={() => confirm('Hapus webhook beserta riwayat pengirimannya?') && act.mutate({ path: `/webhooks-v1/${h.id}`, method: 'DELETE', done: 'Webhook dihapus' })}><Trash2 size={13} /> Hapus</button>
            </div>
          </div>
        ))}
      </List>
      {!!legacy.data?.webhooks.length && (
        <section className="mt-6">
          <h2 className="font-semibold">Webhook format lama</h2>
          <p className="mb-2 text-sm text-slate-600">Tetap berjalan dengan format lama (/public/v1). Untuk event baru, buat webhook baru di atas.</p>
          <List>{legacy.data.webhooks.map((h) => (
            <div key={h.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1"><code className="break-all text-xs">{h.url}</code><p className="text-xs text-slate-600">{h.events.join(', ')}</p>{h.disabledReason && <p className="text-xs text-red-600">{h.disabledReason}</p>}</div>
              <button className={`btn-ghost ${small}`} onClick={() => act.mutate({ path: `/webhooks-out/${h.id}/test`, method: 'POST', done: 'Event uji dikirim' })}>Uji</button>
              <button className={`btn-ghost ${small}`} onClick={() => act.mutate({ path: `/webhooks-out/${h.id}`, method: 'PATCH', body: { active: !h.active } })}>{h.active ? 'Matikan' : 'Aktifkan'}</button>
              <button className={`btn-ghost text-red-600 ${small}`} onClick={() => confirm('Hapus webhook format lama ini?') && act.mutate({ path: `/webhooks-out/${h.id}`, method: 'DELETE' })}>Hapus</button>
            </div>
          ))}</List>
        </section>
      )}
      {edit && <HookForm hook={edit} onClose={() => setEdit(null)} onShow={onShow} />}
    </>
  );
}

function HookForm({ hook, onClose, onShow }: { hook?: Hook; onClose: () => void; onShow: (s: Shown) => void }) {
  const qc = useQueryClient();
  const meta = useQuery({ queryKey: ['webhooks-v1'], queryFn: () => api<{ events: Record<string, string>; webhooks: Hook[] }>('/webhooks-v1') });
  const [url, setUrl] = useState(hook?.url ?? '');
  const [note, setNote] = useState(hook?.description ?? '');
  const [sel, setSel] = useState<string[]>(hook?.events ?? ['message.received']);
  const all = sel.includes('*');
  const save = useMutation({
    mutationFn: () => api<{ secret?: string }>(hook ? `/webhooks-v1/${hook.id}` : '/webhooks-v1', { method: hook ? 'PATCH' : 'POST', body: { url: url.trim(), events: all ? ['*'] : sel, description: note.trim() || null } }),
    onSuccess: (r) => (void qc.invalidateQueries({ queryKey: ['webhooks-v1'] }), onClose(), r.secret ? onShow({ title: 'Webhook dibuat', value: r.secret, hint: 'Simpan rahasia ini di aplikasi Anda untuk memeriksa tanda tangan X-OmniCRM-Signature.' }) : info('Tersimpan')),
    onError: toastError,
  });
  return (
    <Modal title={hook ? 'Ubah webhook' : 'Tambah webhook'} onClose={onClose} width="max-w-xl">
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div><label className="label" htmlFor="h-url">URL penerima</label><input id="h-url" className="input" autoFocus type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://erp.contoh.co.id/webhook/omni" /><p className="mt-1 text-xs text-slate-500">Harus HTTPS dan bisa diakses dari internet.</p></div>
        <fieldset>
          <legend className="label">Kirim saat</legend>
          <label className="mb-2 flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={all} onChange={() => setSel(all ? ['message.received'] : ['*'])} /> Semua event</label>
          {!all && <div className="scroll-thin grid max-h-72 gap-x-4 gap-y-1 overflow-y-auto rounded-lg border border-slate-200 p-3 sm:grid-cols-2">{Object.entries(meta.data?.events ?? {}).map(([e, label]) => <label key={e} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={sel.includes(e)} onChange={() => setSel(sel.includes(e) ? sel.filter((x) => x !== e) : [...sel, e])} /><span>{label}<br /><code className="text-[11px] text-slate-500">{e}</code></span></label>)}</div>}
        </fieldset>
        <div><label className="label" htmlFor="h-note">Keterangan (opsional)</label><input id="h-note" className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="mis. Sinkron pesanan ke ERP" /></div>
        <button className="btn-primary w-full" disabled={!/^https?:\/\/.+\..+|^http:\/\/(localhost|127)/.test(url.trim()) || !sel.length || save.isPending}>{hook ? 'Simpan perubahan' : 'Tambah webhook'}</button>
      </form>
    </Modal>
  );
}

const STATUS: Record<Delivery['status'], [string, string]> = { pending: ['Menunggu', 'tone-amber'], delivered: ['Terkirim', 'tone-emerald'], failed: ['Gagal', 'tone-red'] };

function Deliveries() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const [event, setEvent] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Delivery | null>(null);
  const meta = useQuery({ queryKey: ['webhooks-v1'], queryFn: () => api<{ events: Record<string, string> }>('/webhooks-v1') });
  const list = useQuery({ queryKey: ['webhook-deliveries', status, event, page], queryFn: () => api<{ rows: Delivery[]; hasMore: boolean }>(`/webhook-deliveries?${new URLSearchParams({ page: String(page), ...(status ? { status } : {}), ...(event ? { event } : {}) })}`), refetchInterval: 5000 });
  const replay = useMutation({ mutationFn: (id: string) => api(`/webhook-deliveries/${id}/replay`, { method: 'POST' }), onSuccess: () => (info('Dikirim ulang'), setOpen(null), void qc.invalidateQueries({ queryKey: ['webhook-deliveries'] })), onError: toastError });
  const Badge = ({ d }: { d: Delivery }) => <span className={`badge ${STATUS[d.status][1]}`}>{STATUS[d.status][0]}</span>;
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <select aria-label="Saring status" className="input w-auto" value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))}><option value="">Semua status</option>{Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
        <select aria-label="Saring event" className="input w-auto" value={event} onChange={(e) => (setEvent(e.target.value), setPage(1))}><option value="">Semua event</option>{['ping', ...Object.keys(meta.data?.events ?? {})].map((e) => <option key={e}>{e}</option>)}</select>
        <p className="self-center text-sm text-slate-600">Klik nama event untuk melihat isi dan mengirim ulang.</p>
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full min-w-[560px] text-left text-sm">
          <thead className="border-b border-slate-200 text-xs text-slate-500"><tr>{['Event', 'Hasil', 'Waktu'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">{list.data?.rows.map((d) => (
            <tr key={d.id}>
              <td className="px-3 py-2"><button className="text-left text-indigo-700 underline-offset-2 hover:underline max-md:min-h-10" title="Lihat detail" onClick={() => setOpen(d)}><code className="text-xs">{d.event}</code></button>{d.replay_of && <span className="ml-1 text-xs text-slate-500">(ulang)</span>}</td>
              <td className="whitespace-nowrap px-3 py-2"><Badge d={d} /> <span className="text-xs text-slate-600">{d.response_status ?? 'tanpa respons'}{d.latency_ms == null ? '' : ` · ${d.latency_ms} ms`}{d.attempts > 1 ? ` · ${d.attempts}× dicoba` : ''}</span></td>
              <td className="whitespace-nowrap px-3 py-2 text-slate-600">{when(d.created_at)}</td>
            </tr>
          ))}</tbody>
        </table>
        {list.data?.rows.length === 0 && <p className="p-4 text-sm text-slate-600">{status || event ? 'Tidak ada pengiriman yang cocok dengan saringan ini.' : 'Belum ada pengiriman. Buka tab Webhook lalu pilih "Kirim ping" untuk mencoba.'}</p>}
      </div>
      {(page > 1 || list.data?.hasMore) && <div className="mt-3 flex items-center justify-end gap-2 text-sm"><button className={`btn-outline ${small}`} disabled={page === 1} onClick={() => setPage(page - 1)}>Sebelumnya</button>Halaman {page}<button className={`btn-outline ${small}`} disabled={!list.data?.hasMore} onClick={() => setPage(page + 1)}>Berikutnya</button></div>}
      {open && (
        <Modal title={`Pengiriman ${open.event}`} onClose={() => setOpen(null)} width="max-w-2xl">
          <div className="space-y-3 text-sm">
            <p className="flex flex-wrap items-center gap-2"><Badge d={open} /> HTTP {open.response_status ?? '–'} · {open.latency_ms ?? '–'} ms · {open.attempts} percobaan</p>
            <code className="block break-all text-xs text-slate-600">{open.url}</code>
            {open.error && <p className="text-red-600">{open.error}</p>}
            <div><p className="label">Isi yang dikirim</p><pre className="scroll-thin max-h-72 overflow-auto rounded-lg bg-slate-100 p-3 text-xs">{JSON.stringify(open.payload, null, 2)}</pre></div>
            <div><p className="label">Respons penerima</p><pre className="scroll-thin max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-100 p-3 text-xs">{open.response_body || '(kosong)'}</pre></div>
            <button className="btn-primary w-full" disabled={replay.isPending} onClick={() => replay.mutate(open.id)}><RotateCcw size={14} /> Kirim ulang</button>
          </div>
        </Modal>
      )}
    </>
  );
}

interface LogRow { id: string; method: string; path: string; status: number; latencyMs: number; ip: string | null; createdAt: string }
function Requests() {
  const logs = useQuery({ queryKey: ['api-logs'], queryFn: () => api<LogRow[]>('/api-logs'), refetchInterval: 10_000 });
  return (
    <>
      <p className="mb-3 text-sm text-slate-600">200 permintaan API terakhir. Isi permintaan dan kunci tidak dicatat.</p>
      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full min-w-[560px] text-left text-sm"><tbody className="divide-y divide-slate-100">{logs.data?.map((l) => (
          <tr key={l.id}><td className="whitespace-nowrap px-3 py-2 text-slate-600">{when(l.createdAt)}</td><td className="px-3 py-2"><code className="text-xs">{l.method} {l.path}</code></td><td className="px-3 py-2"><span className={`badge ${l.status >= 400 ? 'tone-red' : 'tone-emerald'}`}>{l.status}</span></td><td className="px-3 py-2 text-slate-600">{l.latencyMs} ms</td><td className="px-3 py-2 text-slate-600">{l.ip}</td></tr>
        ))}</tbody></table>
        {!logs.data?.length && <p className="flex items-center gap-2 p-4 text-sm text-slate-600"><Webhook size={14} /> Belum ada permintaan.</p>}
      </div>
    </>
  );
}
