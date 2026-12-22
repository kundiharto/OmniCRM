import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { FEATURES } from '@omni/shared';
import { can, type Me } from '../lib/api';

/** Izin per menu/rute, dibaca dari registry fitur (ADR-0041) — satu sumber dengan tes guard. */
const MENU_PERM = new Map(FEATURES.flatMap((f) => (f.menu ?? []).map((m) => [m.to, m.perm] as const)));

/** Pelindung rute web: tanpa izin, halaman tidak dirender (server tetap menegakkan akses). `perms` = salah satu cukup. */
export function accessibleTo(me: Me, to: string, perms?: string[]): boolean {
  const need = perms ?? (MENU_PERM.get(to) ? [MENU_PERM.get(to)!] : []);
  return need.length === 0 || need.some((p) => can(me, p as never));
}

export function Gate({ me, to, perms, children }: { me: Me; to: string; perms?: string[]; children: ReactNode }) {
  if (accessibleTo(me, to, perms)) return <>{children}</>;
  return (
    <div className="mx-auto max-w-md p-8 text-center">
      <h1 className="text-lg font-semibold">Anda tidak punya akses ke halaman ini</h1>
      <p className="mt-1 text-sm text-slate-500">Peran Anda belum memiliki izin yang dibutuhkan. Minta admin menambahkannya di Pengaturan → Peran & izin.</p>
      <Link to="/" className="btn-outline mt-4 inline-flex">Kembali</Link>
    </div>
  );
}
