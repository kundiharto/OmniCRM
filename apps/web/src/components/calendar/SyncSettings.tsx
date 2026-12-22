/** Panel sinkronisasi kalender milik staf sendiri. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Apple, Copy, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { toastError, useUi } from '../../lib/store';

interface Connection {
  id: string;
  provider: 'google' | 'microsoft' | 'caldav' | 'simulator';
  label: string;
  status: string;
  lastError: string | null;
  lastSyncedAt: string | null;
  calendars: { id: string; name: string; canWrite: boolean; checkBusy: boolean; isWriteTarget: boolean; push: boolean }[];
}
interface Data {
  providers: { google: boolean; microsoft: boolean; caldav: boolean; simulator: boolean };
  redirectUris: { google: string; microsoft: string };
  connections: Connection[];
}

export function SyncSettings() {
  const qc = useQueryClient();
  const result = useSearchParams()[0];
  const q = useQuery({ queryKey: ['calendar', 'connections'], queryFn: () => api<Data>('/calendar/connections') });
  const done = () => qc.invalidateQueries({ queryKey: ['calendar'] });
  const run = useMutation({ mutationFn: (x: { path: string; method?: string; body?: unknown }) => api(x.path, { method: x.method ?? 'POST', body: x.body ?? {} }), onSuccess: done, onError: toastError });
  const [apple, setApple] = useState(false);
  const [form, setForm] = useState({ username: '', password: '', serverUrl: '' });
  const oauth = (p: 'google' | 'microsoft') => api<{ url: string }>(`/calendar/oauth/${p}/start`).then((r) => location.assign(r.url), toastError);
  const d = q.data;
  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h2 className="font-semibold">Sinkronisasi kalender saya</h2>
        <p className="text-sm text-slate-500">Kalender yang dicentang hanya dipakai untuk menutup slot (waktu sibuk saja — judul dan isi acara tidak disimpan). Booking CRM ditulis ke satu kalender kerja pilihan Anda.</p>
      </div>
      {result.get('connected') && <p role="status" className="rounded-lg bg-emerald-50 p-2 text-sm text-emerald-700">Kalender terhubung.</p>}
      {result.get('error') && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">Gagal menghubungkan kalender. Coba lagi.</p>}
      {q.error && <p role="alert" className="text-sm text-red-600">{q.error.message}</p>}
      {d?.connections.map((c) => (
        <section key={c.id} className="rounded-xl border border-slate-200 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{c.label}</p>
              <p className={`text-xs ${c.status === 'error' ? 'text-red-600' : 'text-slate-500'}`}>{c.status === 'error' ? c.lastError : c.lastSyncedAt ? `Tersinkron ${relativeTime(c.lastSyncedAt)} · ${c.calendars.some((x) => x.push) ? 'pembaruan langsung' : 'dicek tiap 5 menit'}` : 'Belum tersinkron'}</p>
            </div>
            <button className="btn-ghost p-2" aria-label="Sinkron sekarang" disabled={run.isPending} onClick={() => run.mutate({ path: `/calendar/connections/${c.id}/sync` })}><RefreshCw size={14} /></button>
            <button className="btn-ghost p-2" aria-label="Putuskan" onClick={() => confirm('Putuskan kalender ini? Blok sibuknya dihapus.') && run.mutate({ path: `/calendar/connections/${c.id}`, method: 'DELETE' })}><Trash2 size={14} /></button>
          </div>
          <table className="mt-2 w-full text-sm">
            <thead><tr className="text-left text-xs text-slate-400"><th className="py-1 font-medium">Kalender</th><th className="w-24 font-medium">Cek bentrok</th><th className="w-24 font-medium">Kerja utama</th></tr></thead>
            <tbody>
              {c.calendars.map((x) => (
                <tr key={x.id} className="border-t border-slate-100">
                  <td className="py-1.5 pr-2">{x.name}{!x.canWrite && <span className="text-xs text-slate-400"> (hanya baca)</span>}</td>
                  <td><input type="checkbox" aria-label={`Cek bentrok ${x.name}`} checked={x.checkBusy} onChange={() => run.mutate({ path: `/calendar/external/${x.id}`, method: 'PATCH', body: { checkBusy: !x.checkBusy } })} /></td>
                  <td><input type="radio" name="write-target" aria-label={`Kalender kerja utama ${x.name}`} disabled={!x.canWrite} checked={x.isWriteTarget} onChange={() => run.mutate({ path: `/calendar/external/${x.id}`, method: 'PATCH', body: { isWriteTarget: true } })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
      {d && (
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Hubungkan akun</h3>
          <div className="flex flex-wrap gap-2">
            <button className="btn-outline" disabled={!d.providers.google} onClick={() => oauth('google')}>Google Calendar</button>
            <button className="btn-outline" disabled={!d.providers.microsoft} onClick={() => oauth('microsoft')}>Outlook / Microsoft 365</button>
            <button className="btn-outline" aria-expanded={apple} onClick={() => setApple(!apple)}><Apple size={14} /> Apple / CalDAV</button>
            {d.providers.simulator && <button className="btn-ghost" onClick={() => run.mutate({ path: '/calendar/connections/simulator' })}>+ Simulator (uji)</button>}
          </div>
          {(!d.providers.google || !d.providers.microsoft) && (
            <p className="text-xs text-slate-500">Tombol abu-abu berarti admin server belum mengisi {[!d.providers.google && 'GOOGLE_CLIENT_ID/SECRET', !d.providers.microsoft && 'MICROSOFT_CLIENT_ID/SECRET'].filter(Boolean).join(' dan ')} di .env. URI pengalihan: <code className="break-all">{d.redirectUris.google}</code> · <code className="break-all">{d.redirectUris.microsoft}</code></p>
          )}
          {apple && (
            <form className="space-y-2 rounded-xl border border-slate-200 p-3" onSubmit={(e) => (e.preventDefault(), run.mutate({ path: '/calendar/connections/caldav', body: { username: form.username, password: form.password, serverUrl: form.serverUrl || undefined } }, { onSuccess: () => (setForm({ username: '', password: '', serverUrl: '' }), setApple(false)) }))}>
              <p className="text-xs text-slate-500">iCloud: buat <b>app-specific password</b> di <a className="text-indigo-600 underline" href="https://account.apple.com" target="_blank" rel="noreferrer">account.apple.com → Sign-In and Security</a>. Jangan pakai password Apple ID.</p>
              <input className="input" required placeholder="Apple ID (email)" autoComplete="off" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
              <input className="input" required type="password" placeholder="App-specific password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
              <input className="input" placeholder="URL server CalDAV (kosongkan untuk iCloud)" value={form.serverUrl} onChange={(e) => setForm({ ...form, serverUrl: e.target.value })} />
              <button className="btn-primary" disabled={run.isPending}>Hubungkan</button>
            </form>
          )}
        </section>
      )}
      <Feed />
    </div>
  );
}

function Feed() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['calendar', 'feed'], queryFn: () => api<{ enabled: boolean; lastAccessAt?: string | null }>('/calendar/feed') });
  const [links, setLinks] = useState<{ url: string; webcal: string } | null>(null);
  const done = () => qc.invalidateQueries({ queryKey: ['calendar', 'feed'] });
  return (
    <section className="space-y-2 border-t border-slate-100 pt-4">
      <h3 className="text-sm font-semibold">Langganan ICS privat (iPhone / iPad / Mac) — satu arah</h3>
      <p className="text-xs text-slate-500">Cara tercepat menampilkan booking di kalender HP. Perubahan di HP tidak kembali ke CRM. Siapa pun yang punya tautan bisa membaca jadwal Anda.</p>
      <div className="flex flex-wrap gap-2">
        <button className="btn-outline" onClick={() => (!q.data?.enabled || confirm('Tautan lama akan berhenti berfungsi. Lanjutkan?')) && api<{ url: string; webcal: string }>('/calendar/feed', { method: 'POST', body: {} }).then((r) => (setLinks(r), done()), toastError)}>{q.data?.enabled ? 'Buat tautan baru' : 'Buat tautan'}</button>
        {q.data?.enabled && <button className="btn-danger" onClick={() => api('/calendar/feed', { method: 'DELETE' }).then(() => (setLinks(null), done()), toastError)}>Cabut</button>}
      </div>
      {links && (
        <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm">
          <p>Salin sekarang — tautan hanya ditampilkan sekali.</p>
          <code className="block break-all text-xs">{links.url}</code>
          <div className="flex flex-wrap gap-2">
            <a className="btn-primary" href={links.webcal}>Buka di Apple Calendar</a>
            <button className="btn-outline" onClick={() => navigator.clipboard.writeText(links.url).then(() => useUi.getState().toast('Tersalin', 'info'), toastError)}><Copy size={14} /> Salin</button>
          </div>
        </div>
      )}
    </section>
  );
}
