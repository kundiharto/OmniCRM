/** Pengaturan → Sinkron kontak: Google Contacts, Apple iCloud (CardDAV), akun uji (ADR-0040). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Apple, CheckCircle2, Loader2, RefreshCw, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { SYNC_FIELDS, SYNC_FIELD_LABEL, type SyncField } from '@omni/shared';
import { api } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { SyncPlanView, decisionsBody, initialDecisions, type Decisions, type Plan } from './ContactSync';
import { Modal } from './ui';

interface Account { id: string; provider: 'google' | 'apple' | 'simulator'; label: string; accountEmail: string | null; status: string; lastError: string | null; mode: 'import_only' | 'export_only' | 'two_way'; scope: { remoteLabel?: string | null; crmTagId?: string | null }; fieldPolicy: Partial<Record<SyncField, 'ask' | 'crm' | 'remote'>>; lastSyncAt: string | null; linkCount: number }
interface Overview { providers: { google: boolean; apple: boolean; simulator: boolean }; redirectUris: { google: string }; accounts: Account[]; tags: { id: string; name: string }[] }
const PROVIDER = { google: 'Google Contacts', apple: 'Apple iCloud', simulator: 'Akun uji (Simulator)' } as const;
const MODE = { import_only: 'Impor saja (Google/Apple → CRM)', export_only: 'Kirim saja (CRM → Google/Apple)', two_way: 'Dua arah' } as const;

export function ContactSyncTab() {
  const qc = useQueryClient();
  const [search, setSearch] = useSearchParams();
  const o = useQuery({ queryKey: ['contact-sync'], queryFn: () => api<Overview>('/contact-sync/accounts') });
  useEffect(() => {
    if (search.get('connected')) useUi.getState().toast('Akun terhubung. Pilih label lalu buat pratinjau.', 'info');
    if (search.get('error')) useUi.getState().toast('Gagal menghubungkan akun. Coba lagi.', 'error');
    if (search.get('connected') || search.get('error')) setSearch({}, { replace: true });
  }, [search, setSearch]);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['contact-sync'] });
  const [attest, setAttest] = useState(false);
  const [apple, setApple] = useState({ username: '', password: '', serverUrl: '' });
  const google = useMutation({ mutationFn: () => api<{ url: string }>('/contact-sync/google/start', { body: { consentAttested: true } }), onSuccess: (r) => (window.location.href = r.url), onError: toastError });
  const connectApple = useMutation({ mutationFn: () => api('/contact-sync/apple', { body: { username: apple.username, password: apple.password, ...(apple.serverUrl ? { serverUrl: apple.serverUrl } : {}), consentAttested: true } }), onSuccess: () => (setApple({ username: '', password: '', serverUrl: '' }), refresh()), onError: toastError });
  const sim = useMutation({ mutationFn: () => api('/contact-sync/simulator', { body: { consentAttested: true } }), onSuccess: refresh, onError: toastError });
  const p = o.data?.providers;
  return (
    <div className="mx-auto max-w-3xl space-y-5 p-4 md:p-6">
      <header>
        <h2 className="text-lg font-semibold">Sinkron kontak</h2>
        <p className="mt-1 text-sm text-slate-500">Tarik kontak dari Google/Apple ke CRM, atau kirim kontak CRM pilihan ke sana. Selalu lewat <b>pratinjau</b>: tidak ada yang berubah sebelum Anda mengonfirmasi, dan tidak ada nilai yang ditimpa tanpa keputusan per field. Hanya label/grup dan tag yang Anda pilih yang disentuh.</p>
      </header>

      <section className="rounded-xl border border-slate-200 p-4">
        <h3 className="text-sm font-semibold">Hubungkan akun baru</h3>
        <label className="mt-2 flex items-start gap-2 rounded-lg bg-slate-50 p-2 text-xs text-slate-700">
          <input type="checkbox" className="mt-0.5" checked={attest} onChange={(e) => setAttest(e.target.checked)} />
          <span>Saya berwenang menghubungkan akun ini dan memiliki dasar hukum yang sah (UU PDP) untuk memproses kontak di dalamnya. Persetujuan promosi <b>tidak</b> ikut terisi dari sinkron.</span>
        </label>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-slate-200 p-3">
            <div className="font-medium">Google Contacts</div>
            <p className="mt-1 text-xs text-slate-500">Memakai OAuth + People API. Admin server mengisi <code>GOOGLE_CLIENT_ID</code>/<code>GOOGLE_CLIENT_SECRET</code> dan mendaftarkan URI pengalihan di Google Cloud.</p>
            {o.data && !p?.google && <p className="mt-2 flex items-start gap-1 text-xs text-amber-800"><TriangleAlert size={12} className="mt-0.5 shrink-0" /> Belum dikonfigurasi di server.{' '}<span className="break-all">URI: {o.data.redirectUris.google}</span></p>}
            <button className="btn-primary mt-3 text-xs" disabled={!attest || !p?.google || google.isPending} onClick={() => google.mutate()}>{google.isPending && <Loader2 size={14} className="animate-spin" />} Hubungkan Google</button>
          </div>
          <div className="rounded-lg border border-slate-200 p-3">
            <div className="flex items-center gap-1 font-medium"><Apple size={14} /> Apple iCloud (CardDAV)</div>
            <p className="mt-1 text-xs text-slate-500">Pakai <b>app-specific password</b> dari appleid.apple.com — bukan password Apple ID. Disimpan terenkripsi, tidak pernah ditampilkan lagi.</p>
            <div className="mt-2 space-y-1.5">
              <input className="input text-xs" placeholder="Apple ID (email)" autoComplete="off" value={apple.username} onChange={(e) => setApple({ ...apple, username: e.target.value })} />
              <input className="input text-xs" type="password" placeholder="App-specific password" autoComplete="new-password" value={apple.password} onChange={(e) => setApple({ ...apple, password: e.target.value })} />
              <input className="input text-xs" placeholder="Server CardDAV lain (opsional, https://…)" value={apple.serverUrl} onChange={(e) => setApple({ ...apple, serverUrl: e.target.value })} />
            </div>
            <button className="btn-primary mt-2 text-xs" disabled={!attest || !apple.username || !apple.password || connectApple.isPending} onClick={() => connectApple.mutate()}>{connectApple.isPending && <Loader2 size={14} className="animate-spin" />} Hubungkan Apple</button>
          </div>
        </div>
        {p?.simulator && <button className="btn-outline mt-3 text-xs" disabled={!attest || sim.isPending} onClick={() => sim.mutate()}>Tambah akun uji (Simulator, hanya pengembangan)</button>}
        <p className="mt-3 text-[11px] text-slate-400">Catatan jujur: adaptor Google dan Apple diuji dengan server tiruan; belum diuji dengan akun nyata. Coba dulu dengan satu label berisi beberapa kontak.</p>
      </section>

      {o.data?.accounts.map((a) => <AccountCard key={a.id} a={a} tags={o.data!.tags} onChanged={refresh} />)}
      {o.data && !o.data.accounts.length && <p className="py-6 text-center text-sm text-slate-400">Belum ada akun terhubung. Anda tetap bisa impor/ekspor vCard & CSV dari halaman Kontak.</p>}
    </div>
  );
}

function AccountCard({ a, tags, onChanged }: { a: Account; tags: { id: string; name: string }[]; onChanged: () => void }) {
  const [mode, setMode] = useState(a.mode);
  const [label, setLabel] = useState(a.scope.remoteLabel ?? '');
  const [tagId, setTagId] = useState(a.scope.crmTagId ?? '');
  const [policy, setPolicy] = useState(a.fieldPolicy);
  const [open, setOpen] = useState(false);
  const labels = useQuery({ queryKey: ['contact-sync', a.id, 'labels'], queryFn: () => api<{ labels: { id: string; name: string }[] }>(`/contact-sync/accounts/${a.id}/labels`), retry: false });
  const save = useMutation({ mutationFn: () => api(`/contact-sync/accounts/${a.id}`, { method: 'PATCH', body: { mode, scope: { remoteLabel: label || null, crmTagId: tagId || null }, fieldPolicy: policy } }), onSuccess: () => (useUi.getState().toast('Pengaturan tersimpan', 'info'), onChanged()), onError: toastError });
  const del = useMutation({ mutationFn: () => api(`/contact-sync/accounts/${a.id}`, { method: 'DELETE' }), onSuccess: onChanged, onError: toastError });
  const needsLabel = a.provider !== 'simulator' && !label;
  return (
    <section className="rounded-xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{a.label}</h3>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px]">{PROVIDER[a.provider]}</span>
        {a.status === 'error' ? <span className="tone-red rounded-full px-2 py-0.5 text-[11px]">Perlu hubungkan ulang</span> : <span className="tone-emerald rounded-full px-2 py-0.5 text-[11px]">Terhubung</span>}
      </div>
      {a.lastError && <p className="mt-1 text-xs text-red-700">{a.lastError}</p>}
      <p className="mt-1 text-xs text-slate-400">{a.linkCount} kontak tertaut · {a.lastSyncAt ? `sinkron terakhir ${new Date(a.lastSyncAt).toLocaleString('id-ID')}` : 'belum pernah sinkron'}</p>
      <div className="mt-3 grid gap-2 md:grid-cols-3">
        <div><label className="label">Arah</label><select className="input text-xs" value={mode} onChange={(e) => setMode(e.target.value as Account['mode'])}>{Object.entries(MODE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div>
          <label className="label">Label/grup di {a.provider === 'google' ? 'Google' : 'penyedia'} (cakupan baca)</label>
          <select className="input text-xs" value={label} onChange={(e) => setLabel(e.target.value)}>
            <option value="">{a.provider === 'simulator' ? '(semua)' : '— pilih label —'}</option>
            {labels.data?.labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
          {labels.isError && <p className="mt-1 text-[11px] text-red-600">Gagal memuat label.</p>}
        </div>
        <div><label className="label">Tag CRM yang boleh dikirim</label><select className="input text-xs" value={tagId} onChange={(e) => setTagId(e.target.value)} disabled={mode === 'import_only'}><option value="">— pilih tag —</option>{tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
      </div>
      <details className="mt-3 rounded-lg border border-slate-200 p-2">
        <summary className="cursor-pointer text-xs font-medium text-slate-600">Sumber kebenaran per field (usulan awal di pratinjau)</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {SYNC_FIELDS.map((f) => (
            <label key={f} className="flex items-center justify-between gap-2 text-xs">
              <span>{SYNC_FIELD_LABEL[f]}</span>
              <select className="input w-44 py-1 text-xs" value={policy[f] ?? 'ask'} onChange={(e) => setPolicy({ ...policy, [f]: e.target.value as 'ask' | 'crm' | 'remote' })}>
                <option value="ask">Tanya saat berbeda</option><option value="crm">CRM menang</option><option value="remote">Penyedia menang</option>
              </select>
            </label>
          ))}
        </div>
        <p className="mt-2 text-[11px] text-slate-400">Walau diatur, Anda tetap melihat dan bisa mengubah tiap keputusan di pratinjau sebelum apa pun ditulis.</p>
      </details>
      <div className="mt-3 flex flex-wrap gap-2">
        <button className="btn-outline text-xs" disabled={save.isPending} onClick={() => save.mutate()}>Simpan pengaturan</button>
        <button className="btn-primary text-xs" disabled={needsLabel || (mode !== 'import_only' && !tagId)} onClick={() => setOpen(true)} title={needsLabel ? 'Pilih dan simpan label dulu' : undefined}><RefreshCw size={14} /> Pratinjau sinkron</button>
        <button className="btn-ghost ml-auto text-xs text-red-600" onClick={() => confirm(`Putuskan "${a.label}"? Kontak yang sudah masuk ke CRM tetap ada; hanya tautan & kredensial dihapus.`) && del.mutate()}><Trash2 size={14} /> Putuskan</button>
      </div>
      {open && <PreviewModal a={a} onClose={() => (setOpen(false), onChanged())} />}
    </section>
  );
}

function PreviewModal({ a, onClose }: { a: Account; onClose: () => void }) {
  const [dec, setDec] = useState<Decisions>({});
  const [tagsFromLabels, setTagsFromLabels] = useState(false);
  const [done, setDone] = useState<null | { created: number; updated: number; linked: number; pushedCreated: number; pushedUpdated: number; skipped: number; errors: { key: string; reason: string }[] }>(null);
  const plan = useQuery({ queryKey: ['contact-sync', a.id, 'plan'], queryFn: async () => { const r = await api<{ remoteCount: number; plan: Plan }>(`/contact-sync/accounts/${a.id}/preview`, { body: {} }); setDec(initialDecisions(r.plan)); return r; }, gcTime: 0, staleTime: 0, retry: false });
  const apply = useMutation({ mutationFn: () => api<{ result: NonNullable<typeof done> }>(`/contact-sync/accounts/${a.id}/apply`, { body: { decisions: decisionsBody(dec), labelsAsTags: tagsFromLabels } }), onSuccess: (r) => setDone(r.result), onError: toastError });
  const selected = Object.values(dec).filter((v) => v.apply).length;
  return (
    <Modal title={`Pratinjau sinkron — ${a.label}`} onClose={onClose} width="max-w-3xl">
      <div className="space-y-3 overflow-y-auto p-4">
        {plan.isLoading && <div className="flex items-center gap-2 py-8 text-sm text-slate-500"><Loader2 size={16} className="animate-spin" /> Membaca kontak dari penyedia…</div>}
        {plan.isError && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{(plan.error as Error).message}</p>}
        {done ? (
          <div className="space-y-2 text-sm">
            <p className="flex items-center gap-2 font-medium text-emerald-700"><CheckCircle2 size={18} /> Sinkron selesai</p>
            <ul className="text-slate-600"><li>{done.created} dibuat di CRM · {done.linked + done.updated} diperbarui di CRM</li><li>{done.pushedCreated} dikirim baru · {done.pushedUpdated} diperbarui di penyedia · {done.skipped} dilewati</li></ul>
            {!!done.errors.length && <ul className="rounded-lg bg-red-50 p-2 text-xs text-red-800">{done.errors.map((e) => <li key={e.key}>{e.reason}</li>)}</ul>}
            <button className="btn-primary" onClick={onClose}>Tutup</button>
          </div>
        ) : plan.data ? (
          <>
            <p className="text-xs text-slate-500">{plan.data.remoteCount} kontak dibaca dari penyedia. {a.mode === 'import_only' ? 'Mode impor saja: tidak ada yang dikirim ke penyedia.' : a.mode === 'export_only' ? 'Mode kirim saja: tidak ada yang diambil dari penyedia.' : 'Mode dua arah.'}</p>
            <SyncPlanView plan={plan.data.plan} value={dec} onChange={setDec} allowLocal={a.mode !== 'import_only'} />
            <label className="flex items-start gap-2 text-xs text-slate-700"><input type="checkbox" className="mt-0.5" checked={tagsFromLabels} onChange={(e) => setTagsFromLabels(e.target.checked)} /> Jadikan label di penyedia sebagai tag di CRM</label>
            <button className="btn-primary w-full" disabled={!selected || apply.isPending} onClick={() => apply.mutate()}>{apply.isPending && <Loader2 size={16} className="animate-spin" />} Terapkan {selected} pilihan</button>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
