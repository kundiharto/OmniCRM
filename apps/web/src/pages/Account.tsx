import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, MonitorSmartphone, ShieldCheck } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { passwordProblems, type SecurityPolicy } from '@omni/shared';
import { api, type Me } from '../lib/api';
import { toastError, useUi } from '../lib/store';

const info = (t: string) => useUi.getState().toast(t, 'info');
export const fmtDate = (v: string | null | undefined) => (v ? new Date(v).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const deviceName = (ua: string | null) => {
  if (!ua) return 'Perangkat tidak dikenal';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ua.split(' ')[0]!.slice(0, 40);
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} · ${os}` : browser;
};

function Card({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-6 space-y-3 rounded-2xl p-5 ring-1 ring-slate-200">
      <h2 className="flex items-center gap-2 font-semibold">{icon} {title}</h2>
      {children}
    </section>
  );
}

function TwoFactor({ me }: { me: Me }) {
  const qc = useQueryClient();
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  useEffect(() => {
    if (setup) QRCode.toDataURL(setup.uri, { width: 200, margin: 1 }).then(setQr).catch(() => setQr(''));
  }, [setup]);
  const start = useMutation({ mutationFn: () => api<{ secret: string; uri: string }>('/me/2fa/setup', { body: {} }), onSuccess: setSetup, onError: toastError });
  const enable = useMutation({ mutationFn: () => api<{ recoveryCodes: string[] }>('/me/2fa/enable', { body: { code } }), onSuccess: (r) => (setRecovery(r.recoveryCodes), setSetup(null), setCode('')), onError: toastError });
  const disable = useMutation({ mutationFn: () => api('/me/2fa/disable', { body: { password } }), onSuccess: () => (setPassword(''), info('2FA dimatikan'), void qc.invalidateQueries({ queryKey: ['me'] })), onError: toastError });

  if (recovery) {
    return (
      <div className="space-y-2 text-sm">
        <p className="font-medium text-emerald-700">2FA aktif. Simpan kode pemulihan ini sekarang — hanya ditampilkan sekali, tiap kode sekali pakai.</p>
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-50 p-3 font-mono text-xs">{recovery.map((c) => <span key={c}>{c}</span>)}</div>
        <button className="btn-primary" onClick={() => (setRecovery(null), void qc.invalidateQueries({ queryKey: ['me'] }))}>Sudah saya simpan</button>
      </div>
    );
  }
  if (me.twoFactor) {
    return (
      <form className="flex items-end gap-2" onSubmit={(e) => (e.preventDefault(), disable.mutate())}>
        <p className="flex-1 text-sm text-emerald-700">Verifikasi 2 langkah aktif.</p>
        <input className="input w-48" type="password" autoComplete="current-password" placeholder="Password untuk mematikan" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <button className="btn-danger" disabled={disable.isPending}>Matikan</button>
      </form>
    );
  }
  if (!setup) {
    return (
      <div className="flex items-center gap-3">
        <p className="flex-1 text-sm text-slate-500">Minta kode dari aplikasi autentikator (Google Authenticator, 1Password, dll.) setiap kali masuk.</p>
        <button className="btn-outline" disabled={start.isPending} onClick={() => start.mutate()}>Aktifkan 2FA</button>
      </div>
    );
  }
  return (
    <form className="flex gap-4" onSubmit={(e) => (e.preventDefault(), enable.mutate())}>
      {qr && <img src={qr} alt="QR 2FA" className="h-40 w-40" />}
      <div className="flex-1 space-y-2 text-sm">
        <p>Pindai QR dengan aplikasi autentikator, atau masukkan kunci: <code className="break-all rounded bg-slate-100 px-1 text-xs">{setup.secret}</code></p>
        <input className="input w-48 tracking-widest" inputMode="numeric" autoComplete="one-time-code" placeholder="6 digit" value={code} onChange={(e) => setCode(e.target.value)} required maxLength={6} />
        <div><button className="btn-primary" disabled={enable.isPending}>Verifikasi & aktifkan</button></div>
      </div>
    </form>
  );
}

interface Session { id: string; ip: string | null; userAgent: string | null; lastSeenAt: string; createdAt: string; current: boolean }

function MySessions() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['my-sessions'], queryFn: () => api<Session[]>('/me/sessions') });
  const revoke = useMutation({ mutationFn: (sessionId?: string) => api('/me/sessions/revoke', { body: { sessionId } }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['my-sessions'] }), onError: toastError });
  return (
    <>
      <div className="divide-y divide-slate-100 text-sm">
        {q.data?.map((s) => (
          <div key={s.id} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <div>{deviceName(s.userAgent)} {s.current && <span className="rounded bg-emerald-50 px-1 text-xs text-emerald-700">sesi ini</span>}</div>
              <div className="text-xs text-slate-400">{s.ip} · terakhir aktif {fmtDate(s.lastSeenAt)}</div>
            </div>
            {!s.current && <button className="btn-ghost text-xs text-red-600" onClick={() => revoke.mutate(s.id)}>Keluarkan</button>}
          </div>
        ))}
      </div>
      {(q.data?.length ?? 0) > 1 && <button className="btn-outline text-xs" onClick={() => revoke.mutate(undefined)}>Keluarkan semua sesi lain</button>}
    </>
  );
}

/** Bagian Profil Saya: info akses, 2FA, sesi aktif. */
export function AccountSecurity({ me }: { me: Me }) {
  return (
    <>
      <p className="mt-3 text-xs text-slate-500">
        Peran <b>{me.roleName}</b> (tingkat {me.level}){me.divisionName ? <> · Divisi <b>{me.divisionName}</b></> : null}{me.jobTitle ? ` · ${me.jobTitle}` : ''}
      </p>
      <Card title="Verifikasi 2 langkah" icon={<ShieldCheck size={16} />}><TwoFactor me={me} /></Card>
      <Card title="Sesi aktif" icon={<MonitorSmartphone size={16} />}><MySessions /></Card>
    </>
  );
}

function PasswordFields({ policy, onSubmit, busy, withCurrent }: { policy: SecurityPolicy; busy: boolean; withCurrent?: boolean; onSubmit: (v: { current: string; password: string }) => void }) {
  const [f, setF] = useState({ current: '', password: '', confirm: '' });
  const problems = f.password ? passwordProblems(f.password, policy) : [];
  const mismatch = !!f.confirm && f.confirm !== f.password;
  return (
    <form className="space-y-3" onSubmit={(e: FormEvent) => (e.preventDefault(), !problems.length && !mismatch && onSubmit(f))}>
      {withCurrent && <div><label className="label">Password saat ini</label><input className="input" type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required /></div>}
      <div>
        <label className="label">Password baru (min. {policy.minPasswordLength} karakter)</label>
        <input className="input" type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required />
        {!!problems.length && <p className="mt-1 text-xs text-red-600">Password {problems.join(', ')}</p>}
      </div>
      <div>
        <label className="label">Ulangi password baru</label>
        <input className="input" type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} required />
        {mismatch && <p className="mt-1 text-xs text-red-600">Tidak sama</p>}
      </div>
      <button className="btn-primary w-full" disabled={busy || !!problems.length || mismatch}>Simpan password</button>
    </form>
  );
}

const Screen = ({ title, hint, children }: { title: string; hint: string; children: ReactNode }) => (
  <div className="flex h-full overflow-y-auto bg-slate-50 p-4">
    <div className="m-auto w-full max-w-md space-y-4 rounded-2xl bg-white p-6 ring-1 ring-slate-200 sm:p-8">
      <h1 className="flex items-center gap-2 text-lg font-semibold"><KeyRound size={18} className="text-indigo-500" /> {title}</h1>
      <p className="text-sm text-slate-500">{hint}</p>
      {children}
    </div>
  </div>
);

/** Layar wajib: ganti password / aktifkan 2FA sebelum memakai aplikasi. */
export function PendingGate({ me }: { me: Me }) {
  const qc = useQueryClient();
  const change = useMutation({
    mutationFn: (v: { current: string; password: string }) => api('/me/password', { body: { currentPassword: v.current, newPassword: v.password } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
    onError: toastError,
  });
  const logout = async () => {
    await api('/auth/logout', { method: 'POST' });
    location.href = '/';
  };
  return (
    <Screen
      title={me.pending === 'password' ? 'Ganti password dulu' : 'Aktifkan verifikasi 2 langkah'}
      hint={me.pending === 'password' ? 'Password Anda sementara atau sudah kedaluwarsa menurut kebijakan workspace.' : 'Kebijakan workspace mewajibkan 2FA untuk akun Anda.'}
    >
      {me.pending === 'password' ? <PasswordFields policy={me.passwordPolicy} withCurrent busy={change.isPending} onSubmit={(v) => change.mutate(v)} /> : <TwoFactor me={me} />}
      <button className="btn-ghost w-full text-xs" onClick={logout}>Keluar</button>
    </Screen>
  );
}

/** /invite#token=… — token ada di fragmen URL sehingga tidak tercatat di log server. */
export function InvitePage() {
  const [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get('token') ?? '');
  const [done, setDone] = useState(false);
  const q = useQuery({ queryKey: ['invite', token], queryFn: () => api<{ name: string; email: string; policy: SecurityPolicy }>('/auth/invite/info', { body: { token } }), enabled: !!token, retry: false });
  const accept = useMutation({ mutationFn: (v: { password: string }) => api('/auth/invite/accept', { body: { token, password: v.password } }), onSuccess: () => setDone(true), onError: toastError });
  if (done) return <Screen title="Password tersimpan" hint="Silakan masuk dengan email dan password baru Anda."><a className="btn-primary w-full" href="/">Ke halaman masuk</a></Screen>;
  if (!token || q.isError) return <Screen title="Tautan tidak berlaku" hint="Tautan sudah dipakai atau kedaluwarsa. Minta admin membuat tautan baru."><a className="btn-outline w-full" href="/">Ke halaman masuk</a></Screen>;
  if (!q.data) return <Screen title="Memuat…" hint=""><span /></Screen>;
  return (
    <Screen title={`Halo, ${q.data.name}`} hint={`Atur password untuk akun ${q.data.email}.`}>
      <PasswordFields policy={q.data.policy} busy={accept.isPending} onSubmit={(v) => accept.mutate(v)} />
    </Screen>
  );
}
