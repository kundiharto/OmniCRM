import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { SecurityPolicy } from '@omni/shared';
import { api } from '../../lib/api';
import { toastError, useUi } from '../../lib/store';

export function SecurityPolicyTab() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security-policy'], queryFn: () => api<SecurityPolicy>('/org/security-policy') });
  const [p, setP] = useState<SecurityPolicy | null>(null);
  useEffect(() => void (q.data && setP(q.data)), [q.data]);
  const save = useMutation({
    mutationFn: () => api('/org/security-policy', { method: 'PUT', body: p }),
    onSuccess: () => (useUi.getState().toast('Kebijakan keamanan disimpan', 'info'), void qc.invalidateQueries({ queryKey: ['security-policy'] }), void qc.invalidateQueries({ queryKey: ['me'] })),
    onError: toastError,
  });
  if (!p) return null;
  const num = (k: 'minPasswordLength' | 'passwordExpiryDays' | 'sessionDays' | 'idleTimeoutMinutes' | 'maxSessionsPerUser', label: string, min: number, max: number, unit: string) => (
    <label className="flex flex-wrap items-center gap-2 text-sm">
      <span className="w-full sm:w-64">{label}</span>
      <input type="number" min={min} max={max} className="input w-24 py-1" value={p[k]} onChange={(e) => setP({ ...p, [k]: Number(e.target.value) })} /> {unit}
    </label>
  );
  const bool = (k: 'requireUppercase' | 'requireNumber' | 'requireSymbol', label: string) => (
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.checked })} /> {label}</label>
  );
  return (
    <form onSubmit={(e) => (e.preventDefault(), save.mutate())}>
      <h1 className="text-xl font-semibold">Keamanan akun</h1>
      <p className="mb-6 text-sm text-slate-500">Berlaku untuk semua pengguna workspace. Aturan password diterapkan saat password dibuat atau diganti.</p>
      <section className="mb-4 space-y-2 rounded-2xl p-4 ring-1 ring-slate-200">
        <h3 className="font-semibold">Password</h3>
        {num('minPasswordLength', 'Panjang minimal', 8, 64, 'karakter')}
        {bool('requireUppercase', 'Wajib ada huruf besar')}
        {bool('requireNumber', 'Wajib ada angka')}
        {bool('requireSymbol', 'Wajib ada simbol')}
        {num('passwordExpiryDays', 'Wajib ganti setiap', 0, 730, 'hari (0 = tidak pernah)')}
      </section>
      <section className="mb-4 space-y-2 rounded-2xl p-4 ring-1 ring-slate-200">
        <h3 className="font-semibold">Verifikasi 2 langkah</h3>
        <select aria-label="Kewajiban 2FA" className="input w-72" value={p.require2fa} onChange={(e) => setP({ ...p, require2fa: e.target.value as SecurityPolicy['require2fa'] })}>
          <option value="none">Opsional</option>
          <option value="admins">Wajib untuk Admin</option>
          <option value="all">Wajib untuk semua pengguna</option>
        </select>
        <p className="text-xs text-slate-500">Yang belum memasang akan diminta memasangnya sebelum bisa memakai aplikasi — termasuk Anda.</p>
      </section>
      <section className="mb-4 space-y-2 rounded-2xl p-4 ring-1 ring-slate-200">
        <h3 className="font-semibold">Sesi</h3>
        {num('sessionDays', 'Sesi berlaku', 1, 90, 'hari sejak masuk')}
        {num('idleTimeoutMinutes', 'Keluar otomatis bila diam', 0, 10080, 'menit (0 = tidak)')}
        {num('maxSessionsPerUser', 'Maksimal perangkat bersamaan', 0, 50, '(0 = tanpa batas)')}
      </section>
      <button className="btn-primary" disabled={save.isPending}>Simpan kebijakan</button>
    </form>
  );
}
