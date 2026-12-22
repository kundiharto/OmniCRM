import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { toastError } from '../lib/store';

export function LoginPage() {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [needCode, setNeedCode] = useState(false);
  const [code, setCode] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api<{ ok: boolean; totpRequired?: boolean }>('/auth/login', { body: { email, password, ...(needCode ? { code } : {}) } });
      if (r.totpRequired) return setNeedCode(true);
      await qc.invalidateQueries({ queryKey: ['me'] });
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full overflow-y-auto bg-slate-50 p-4">
      <form onSubmit={submit} className="m-auto w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 ring-1 ring-slate-200 sm:p-8">
        <div className="mb-2 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 font-bold text-white">
            O
          </div>
          <div>
            <h1 className="text-lg font-semibold">Omni CRM</h1>
            <p className="text-sm text-slate-500">Masuk ke inbox tim Anda</p>
          </div>
        </div>
        <div>
          <label className="label">Email</label>
          <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </div>
        <div>
          <label className="label">Password</label>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>
        {needCode && (
          <div>
            <label className="label">Kode verifikasi 2 langkah (atau kode pemulihan)</label>
            <input className="input tracking-widest" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value)} required maxLength={20} />
          </div>
        )}
        <button className="btn-primary w-full" disabled={busy}>
          {busy ? 'Memproses…' : 'Masuk'}
        </button>
      </form>
    </div>
  );
}
