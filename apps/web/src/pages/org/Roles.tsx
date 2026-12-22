import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Copy, Lock, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  CHANNEL_ACCESS, CHANNEL_ACCESS_LABEL, DATA_SCOPES, DATA_SCOPE_LABEL, MASKABLE_FIELDS, MASKABLE_LABEL, PERMISSION_MODULES,
  type BaseRole, type Permission, type RoleShape,
} from '@omni/shared';
import { api, can, type Channel, type Me } from '../../lib/api';
import { toastError, useUi } from '../../lib/store';

interface PendingPerm { key: string; module: string; moduleKey: string; label: string; tier: 'g' | 's' | 'a'; since: string; holders: string[]; fixable: { id: string; name: string }[]; customWithout: number }
const TIER = { g: 'semua peran sistem', s: 'Admin & Supervisor', a: 'Admin saja' } as const;

const info = (t: string) => useUi.getState().toast(t, 'info');
const MODULES = Object.entries(PERMISSION_MODULES as Record<string, { label: string; actions: Record<string, [string, string]> }>);

export interface RoleRow extends RoleShape {
  id: string; name: string; description: string | null; system: BaseRole | null; locked: boolean; customized: boolean;
  userCount: number; grantable: boolean; editable: boolean;
}
type Template = RoleShape & { key: string; name: string; description: string };

export const useRoles = () => useQuery({ queryKey: ['org-roles'], queryFn: () => api<{ roles: RoleRow[]; templates: Template[] }>('/org/roles') });

type Draft = Omit<RoleShape, never> & { id: string | null; name: string; description: string | null };
const toDraft = (r: RoleShape & { name: string; description: string | null }, id: string | null): Draft => ({
  id, name: r.name, description: r.description, baseRole: r.baseRole, level: r.level, permissions: r.permissions, dataScope: r.dataScope,
  includeUnassigned: r.includeUnassigned, channelAccess: r.channelAccess, channelIds: r.channelIds, maskedFields: r.maskedFields,
});

export function RolesTab({ me }: { me: Me }) {
  const qc = useQueryClient();
  const q = useRoles();
  const manage = can(me, 'users.roles');
  const [selected, setSelected] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const roles = q.data?.roles ?? [];
  const current = roles.find((r) => r.id === selected) ?? roles[0];
  const d = draft ?? (current ? toDraft(current, current.id) : null);
  const isNew = !!draft && draft.id === null;
  const row = isNew ? undefined : current;
  const editable = manage && (isNew || !!row?.editable);

  const refresh = async (id?: string | null) => {
    await Promise.all(['org-roles', 'org-users', 'users', 'me'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    setDraft(null);
    if (id !== undefined) setSelected(id);
  };
  const save = useMutation({
    mutationFn: async () => {
      const { id, ...body } = d!;
      if (!id) return (await api<{ id: string }>('/org/roles', { body })).id;
      await api(`/org/roles/${id}`, { method: 'PUT', body });
      return id;
    },
    onSuccess: async (id) => (await refresh(id), info('Peran disimpan; berlaku langsung')),
    onError: toastError,
  });
  const duplicate = useMutation({ mutationFn: () => api<{ id: string }>(`/org/roles/${row!.id}/duplicate`, { body: {} }), onSuccess: (r) => refresh(r.id), onError: toastError });
  const reset = useMutation({ mutationFn: () => api(`/org/roles/${row!.id}/reset`, { body: {} }), onSuccess: async () => (await refresh(row!.id), info('Dikembalikan ke bawaan')), onError: toastError });
  const del = useMutation({ mutationFn: () => api(`/org/roles/${row!.id}`, { method: 'DELETE' }), onSuccess: () => refresh(null), onError: toastError });

  const newFrom = (t?: Template) => {
    const base: Template = t ?? { key: '', name: '', description: '', baseRole: 'agent', level: 10, permissions: [], dataScope: 'own', includeUnassigned: true, channelAccess: 'assigned', channelIds: [], maskedFields: [] };
    const taken = new Set(roles.map((r) => r.name.toLowerCase()));
    setDraft(toDraft({ ...base, name: taken.has(base.name.toLowerCase()) ? `${base.name} 2` : base.name }, null));
  };

  return (
    <>
      <h1 className="text-xl font-semibold">Peran & izin</h1>
      <p className="mb-4 text-sm text-slate-500">Peran menentukan apa yang bisa dilakukan, data siapa yang terlihat, channel mana, dan bidang apa yang disamarkan. Semuanya ditegakkan di server.</p>
      {manage && <ReviewPanel onOpen={(keys) => setHighlight(keys)} onChanged={refresh} />}
      <div className="flex flex-col gap-5 lg:flex-row">
        <aside className="w-full shrink-0 space-y-1 lg:w-56">
          {roles.map((r) => (
            <button key={r.id} onClick={() => (setSelected(r.id), setDraft(null))} className={`block w-full rounded-lg px-3 py-2 text-left text-sm ring-1 ${!isNew && current?.id === r.id ? 'bg-indigo-50 ring-indigo-300' : 'ring-slate-200 hover:bg-slate-50'}`}>
              <div className="flex items-center gap-1 font-medium">{r.locked && <Lock size={12} />} {r.name}</div>
              <div className="text-xs text-slate-500">Tingkat {r.level} · {r.userCount} user{r.system ? ' · sistem' : ''}{r.customized ? ' (diubah)' : ''}</div>
            </button>
          ))}
          {manage && (
            <div className="pt-2">
              <button className="btn-outline w-full text-xs" onClick={() => newFrom()}><Plus size={13} /> Peran kosong</button>
              <div className="label mt-2">Mulai dari template</div>
              {q.data?.templates.map((t) => <button key={t.key} title={t.description} className="btn-ghost w-full justify-start px-2 py-1 text-xs" onClick={() => newFrom(t)}><Plus size={12} /> {t.name}</button>)}
            </div>
          )}
        </aside>

        {d && (
          <div className="min-w-0 flex-1 space-y-4">
            <section className="space-y-3 rounded-2xl p-4 ring-1 ring-slate-200">
              <div className="flex flex-wrap items-end gap-2">
                <label className="min-w-48 flex-1"><span className="label">Nama peran</span><input className="input disabled:bg-slate-50" maxLength={40} disabled={!editable || !!row?.system} value={d.name} onChange={(e) => setDraft({ ...d, name: e.target.value })} /></label>
                <label className="w-28"><span className="label">Tingkat (1–99)</span><input className="input disabled:bg-slate-50" type="number" min={1} max={row?.system === 'admin' ? 100 : 99} disabled={!editable || !!row?.system} value={d.level} onChange={(e) => setDraft({ ...d, level: Number(e.target.value) })} /></label>
                {row && manage && <button className="btn-outline" title="Duplikat" aria-label="Duplikat peran" onClick={() => duplicate.mutate()}><Copy size={15} /></button>}
                {row?.system && !row.locked && editable && <button className="btn-outline" title="Kembalikan ke bawaan" aria-label="Kembalikan ke bawaan" onClick={() => confirm('Kembalikan izin peran ini ke bawaan?') && reset.mutate()}><RotateCcw size={15} /></button>}
                {row && !row.system && editable && <button className="btn-danger" title="Hapus" aria-label="Hapus peran" disabled={row.userCount > 0} onClick={() => confirm(`Hapus peran ${row.name}?`) && del.mutate()}><Trash2 size={15} /></button>}
              </div>
              <input className="input disabled:bg-slate-50" placeholder="Keterangan" maxLength={200} disabled={!editable || !!row?.system} value={d.description ?? ''} onChange={(e) => setDraft({ ...d, description: e.target.value || null })} />
              {row?.locked && <p className="text-xs text-amber-700">Peran Admin selalu punya akses penuh dan tidak dapat diubah, agar workspace tidak terkunci.</p>}
              <p className="text-xs text-slate-500">Tingkat menentukan hierarki: selain Admin, seseorang hanya bisa mengelola user & memberi peran yang tingkatnya di bawah miliknya, tanpa melebihi izinnya sendiri.</p>
            </section>

            <section className="grid gap-4 rounded-2xl p-4 ring-1 ring-slate-200 md:grid-cols-2">
              <div>
                <div className="label">Cakupan data</div>
                {DATA_SCOPES.map((s) => <label key={s} className="flex items-center gap-2 py-0.5 text-sm"><input type="radio" disabled={!editable} checked={d.dataScope === s} onChange={() => setDraft({ ...d, dataScope: s })} /> {DATA_SCOPE_LABEL[s]}</label>)}
                {d.dataScope !== 'workspace' && <label className="mt-1 flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" disabled={!editable} checked={d.includeUnassigned} onChange={(e) => setDraft({ ...d, includeUnassigned: e.target.checked })} /> Termasuk data yang belum dipegang siapa pun (antrean)</label>}
              </div>
              <div>
                <div className="label">Akses channel</div>
                {CHANNEL_ACCESS.map((c) => <label key={c} className="flex items-center gap-2 py-0.5 text-sm"><input type="radio" disabled={!editable} checked={d.channelAccess === c} onChange={() => setDraft({ ...d, channelAccess: c })} /> {CHANNEL_ACCESS_LABEL[c]}</label>)}
                {d.channelAccess === 'selected' && <ChannelPicker disabled={!editable} value={d.channelIds} onChange={(channelIds) => setDraft({ ...d, channelIds })} />}
              </div>
              <div className="md:col-span-2">
                <div className="label">Samarkan bidang sensitif</div>
                <div className="flex flex-wrap gap-4">
                  {MASKABLE_FIELDS.map((m) => <label key={m} className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!editable} checked={d.maskedFields.includes(m)} onChange={(e) => setDraft({ ...d, maskedFields: e.target.checked ? [...d.maskedFields, m] : d.maskedFields.filter((x) => x !== m) })} /> {MASKABLE_LABEL[m]}</label>)}
                </div>
                <p className="mt-1 text-xs text-slate-400">Ekspor diatur lewat izin "Ekspor ke CSV" di bawah. Angka yang diketik pelanggan di dalam isi pesan tidak disamarkan.</p>
              </div>
            </section>

            <Matrix highlight={highlight} value={d.permissions} disabled={!editable} onChange={(permissions) => setDraft({ ...d, permissions })} />

            {editable && (
              <div className="sticky bottom-0 flex gap-2 bg-white py-3">
                <button className="btn-primary flex-1" disabled={save.isPending || !draft || d.name.trim().length < 2} onClick={() => save.mutate()}>{isNew ? 'Buat peran' : 'Simpan perubahan'}</button>
                {draft && <button className="btn-outline" onClick={() => setDraft(null)}>Batal</button>}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function ChannelPicker({ value, onChange, disabled }: { value: string[]; onChange: (v: string[]) => void; disabled: boolean }) {
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  return (
    <div className="ml-6 mt-1">
      {channels.data?.map((c) => <label key={c.id} className="flex items-center gap-2 text-xs"><input type="checkbox" disabled={disabled} checked={value.includes(c.id)} onChange={() => onChange(value.includes(c.id) ? value.filter((x) => x !== c.id) : [...value, c.id])} /> {c.name}</label>)}
    </div>
  );
}

/** Matriks izin per modul & aksi. */
function Matrix({ value, onChange, disabled, highlight = [] }: { value: Permission[]; onChange: (v: Permission[]) => void; disabled: boolean; highlight?: string[] }) {
  const has = new Set(value);
  const firstRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => void firstRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), [highlight]);
  const toggle = (keys: Permission[], on: boolean) => onChange(on ? [...new Set([...value, ...keys])] : value.filter((p) => !keys.includes(p)));
  return (
    <section className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
      <div className="px-4 py-2 text-xs text-slate-500">{value.length} izin aktif</div>
      {MODULES.map(([key, m]) => {
        const keys = Object.keys(m.actions).map((a) => `${key}.${a}` as Permission);
        const n = keys.filter((k) => has.has(k)).length;
        return (
          <div key={key} ref={highlight[0]?.startsWith(`${key}.`) ? (el) => void (firstRef.current = el) : undefined} className={`flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:gap-3 ${highlight.some((h) => h.startsWith(`${key}.`)) ? 'bg-amber-50' : ''}`}>
            <label className="flex w-full shrink-0 items-start gap-2 text-sm font-medium sm:w-48">
              <input type="checkbox" className="mt-1" disabled={disabled} checked={n === keys.length} ref={(el) => void (el && (el.indeterminate = n > 0 && n < keys.length))} onChange={(e) => toggle(keys, e.target.checked)} />
              {m.label}
            </label>
            <div className="grid flex-1 gap-x-4 gap-y-1 max-sm:gap-y-2.5 max-sm:pl-6 lg:grid-cols-2">
              {Object.entries(m.actions).map(([a, [label]]) => {
                const perm = `${key}.${a}` as Permission;
                return <label key={a} className={`flex items-start gap-2 text-xs ${highlight.includes(perm) ? 'rounded bg-amber-100 px-1 font-medium ring-1 ring-amber-300' : ''}`}><input type="checkbox" className="mt-0.5" disabled={disabled} checked={has.has(perm)} onChange={(e) => toggle([perm], e.target.checked)} /> {label}</label>;
              })}
            </div>
          </div>
        );
      })}
    </section>
  );
}

/** Izin baru yang belum ditinjau admin (ADR-0041). Peran kustom tidak mendapatkannya sampai admin menetapkan di matriks. */
function ReviewPanel({ onOpen, onChanged }: { onOpen: (keys: string[]) => void; onChanged: () => Promise<void> | void }) {
  const qc = useQueryClient();
  const [search, setSearch] = useSearchParams();
  const forced = search.get('review') === '1';
  const q = useQuery({ queryKey: ['perm-review'], queryFn: () => api<{ pending: PendingPerm[] }>('/org/permission-review') });
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => void (forced && q.data && ref.current?.scrollIntoView({ block: 'start' })), [forced, q.data]);
  const done = async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: ['perm-review'] }), qc.invalidateQueries({ queryKey: ['system-health'] }), qc.invalidateQueries({ queryKey: ['notifications'] })]);
    await onChanged();
  };
  const ack = useMutation({ mutationFn: (keys: string[] | 'all') => api('/org/permission-review/ack', { body: { keys } }), onSuccess: async () => (await done(), info('Ditandai sudah ditinjau')), onError: toastError });
  const apply = useMutation({
    mutationFn: (keys: string[]) => api<{ changed: unknown[] }>('/org/permission-review/apply-defaults', { body: { keys } }),
    onSuccess: async (r) => (await done(), info(r.changed.length ? `Bawaan diterapkan ke ${r.changed.length} peran sistem` : 'Tidak ada yang perlu diubah')),
    onError: toastError,
  });
  const pending = q.data?.pending ?? [];
  if (!pending.length) return forced && q.data ? <p className="mb-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-700 ring-1 ring-emerald-200" ref={ref as never}>Semua izin sudah ditinjau. <button className="underline" onClick={() => setSearch({})}>Tutup</button></p> : null;
  const fixableKeys = pending.filter((p) => p.fixable.length).map((p) => p.key);
  return (
    <section ref={ref} className="mb-5 rounded-2xl bg-amber-50 p-4 ring-1 ring-amber-300">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          <BellRing size={18} className="mt-0.5 text-amber-700" />
          <div>
            <h2 className="font-semibold text-amber-900">{pending.length} izin baru perlu ditinjau</h2>
            <p className="text-xs text-amber-800">Muncul karena ada fitur baru. Peran kustom <b>tidak</b> mendapatkannya otomatis (aman secara bawaan); Admin selalu punya. Tentukan di matriks peran di bawah.</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {fixableKeys.length > 0 && <button className="btn-outline text-xs" disabled={apply.isPending} title="Hanya peran sistem (Supervisor/Agent) yang sudah Anda ubah; peran kustom tidak disentuh" onClick={() => apply.mutate(fixableKeys)}>Terapkan bawaan ke peran sistem</button>}
          <button className="btn-primary text-xs" disabled={ack.isPending} onClick={() => ack.mutate('all')}>Tandai semua sudah ditinjau</button>
        </div>
      </div>
      <ul className="mt-3 divide-y divide-amber-200 rounded-xl bg-white ring-1 ring-amber-200">
        {pending.map((p) => (
          <li key={p.key} className="flex flex-col gap-1 px-3 py-2 text-sm sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <div className="font-medium">{p.module} <span className="font-normal text-slate-500">› {p.label}</span></div>
              <div className="text-xs text-slate-500">
                Bawaan: {TIER[p.tier]} · sudah dimiliki: {p.holders.join(', ') || 'tidak ada'}
                {p.fixable.length > 0 && <> · <span className="text-amber-700">belum di {p.fixable.map((f) => f.name).join(', ')} (diubah)</span></>}
                {p.customWithout > 0 && <> · {p.customWithout} peran lain tanpa izin ini</>}
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <button className="btn-outline text-xs" onClick={() => onOpen([p.key])}>Buka di matriks</button>
              <button className="btn-ghost text-xs" onClick={() => ack.mutate([p.key])}>Sudah ditinjau</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
