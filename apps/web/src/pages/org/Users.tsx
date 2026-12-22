import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Link2, LogOut, Plus, Search, ShieldOff } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { CHANNEL_ACCESS_LABEL, DATA_SCOPE_LABEL, MASKABLE_LABEL, type ChannelAccess, type DataScope, type MaskableField, type WorkHours } from '@omni/shared';
import { Avatar, Modal } from '../../components/ui';
import { api, can, type Channel, type Me, type TeamUser } from '../../lib/api';
import { toastError, useUi } from '../../lib/store';
import { deviceName, fmtDate } from '../Account';
import { flattenTree, useDivisions } from './Divisions';
import { useRoles } from './Roles';
import { ActionHint, MenuLink } from '../../components/ActionHint';

const info = (t: string) => useUi.getState().toast(t, 'info');
const DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

interface OrgUser {
  id: string; name: string; email: string; roleId: string | null; roleName: string; level: number; divisionId: string | null; managerId: string | null;
  jobTitle: string | null; workHours: WorkHours | null; inWorkHours: boolean; seniority: string; availability: string; maxConcurrentChats: number;
  active: boolean; online: boolean; twoFactor: boolean; mustChangePassword: boolean; invitePending: boolean; lastLoginAt: string | null;
  sessionCount: number; channelIds: string[]; teamIds: string[]; manageable: boolean;
}

const inviteUrl = (token: string) => `${location.origin}/invite#token=${token}`;

function InviteLink({ token, onClose }: { token: string; onClose: () => void }) {
  return (
    <Modal title="Tautan undangan" onClose={onClose}>
      <p className="mb-2 text-sm text-slate-500">Kirim tautan ini ke orangnya lewat jalur yang aman. Berlaku 72 jam, sekali pakai, dan hanya ditampilkan sekarang.</p>
      <input className="input font-mono text-xs" readOnly value={inviteUrl(token)} onFocus={(e) => e.target.select()} />
      <button className="btn-primary mt-3 w-full" onClick={() => void navigator.clipboard.writeText(inviteUrl(token)).then(() => info('Tautan disalin')).catch(toastError)}>Salin tautan</button>
    </Modal>
  );
}

export function UsersTab({ me }: { me: Me }) {
  if (!can(me, 'users.manage')) return <Directory me={me} />;
  return <ManageUsers me={me} />;
}

/** Tampilan baca-saja untuk yang tidak berizin mengelola. */
function Directory({ me }: { me: Me }) {
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<TeamUser[]>('/users') });
  return (
    <>
      <h1 className="mb-4 text-xl font-semibold">Rekan tim</h1>
      <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {users.data?.filter((u) => u.active).map((u) => (
          <div key={u.id} className="flex items-center gap-3 px-4 py-3 text-sm">
            <Avatar name={u.name} size={32} />
            <div className="flex-1"><b>{u.name}</b>{u.id === me.id && <span className="text-slate-400"> (saya)</span>}<div className="text-xs text-slate-500">{[u.jobTitle, u.divisionName].filter(Boolean).join(' · ') || u.email}</div></div>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs">{u.roleName ?? u.role}</span>
          </div>
        ))}
      </div>
    </>
  );
}

function ManageUsers({ me }: { me: Me }) {
  const q = useQuery({ queryKey: ['org-users'], queryFn: () => api<OrgUser[]>('/org/users') });
  const divisions = useDivisions();
  const roles = useRoles();
  const [filter, setFilter] = useState({ q: '', roleId: '', divisionId: '', status: 'active' });
  const [edit, setEdit] = useState<OrgUser | 'new' | null>(null);
  const [preview, setPreview] = useState<OrgUser | null>(null);
  const divName = (id: string | null) => divisions.data?.divisions.find((d) => d.id === id)?.name;
  const nameOf = (id: string | null) => q.data?.find((u) => u.id === id)?.name;
  const rows = (q.data ?? []).filter(
    (u) =>
      (!filter.q || `${u.name} ${u.email} ${u.jobTitle ?? ''}`.toLowerCase().includes(filter.q.toLowerCase())) &&
      (!filter.roleId || u.roleId === filter.roleId) &&
      (!filter.divisionId || (filter.divisionId === 'none' ? !u.divisionId : u.divisionId === filter.divisionId)) &&
      (filter.status === 'all' || (filter.status === 'active' ? u.active : filter.status === 'inactive' ? !u.active : u.invitePending)),
  );

  return (
    <>
      <div className="mb-4 flex items-start gap-3">
        <div className="flex-1">
          <h1 className="text-xl font-semibold">Pengguna</h1>
          <p className="text-sm text-slate-500">Akun, peran, divisi, atasan, jam kerja, dan keamanan masing-masing orang.</p>
        </div>
        <button className="btn-primary" onClick={() => setEdit('new')}><Plus size={16} /> Tambah / undang</button>
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input className="input py-1.5 pl-9" placeholder="Cari nama, email, jabatan…" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
        </div>
        <select aria-label="Filter peran" className="input w-44 py-1.5" value={filter.roleId} onChange={(e) => setFilter({ ...filter, roleId: e.target.value })}>
          <option value="">Semua peran</option>
          {roles.data?.roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <select aria-label="Filter divisi" className="input w-44 py-1.5" value={filter.divisionId} onChange={(e) => setFilter({ ...filter, divisionId: e.target.value })}>
          <option value="">Semua divisi</option>
          <option value="none">Tanpa divisi</option>
          {flattenTree(divisions.data?.divisions ?? []).map((d) => <option key={d.id} value={d.id}>{'— '.repeat(d.depth)}{d.name}</option>)}
        </select>
        <select aria-label="Filter status" className="input w-36 py-1.5" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
          <option value="active">Aktif</option>
          <option value="invited">Diundang</option>
          <option value="inactive">Nonaktif</option>
          <option value="all">Semua</option>
        </select>
      </div>
      <div className="overflow-x-auto rounded-2xl ring-1 ring-slate-200">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500">
            <tr>{['Nama', 'Peran', 'Divisi', 'Atasan', 'Keamanan', 'Terakhir masuk', ''].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((u) => (
              <tr key={u.id} className={u.active ? '' : 'opacity-50'}>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    <div className="relative">
                      <Avatar name={u.name} size={32} />
                      <span title={u.online ? 'Terhubung' : 'Tidak terhubung'} className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${u.online ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                    </div>
                    <div>
                      <div className="font-medium">{u.name}{u.id === me.id && <span className="text-slate-400"> (saya)</span>}</div>
                      <div className="text-xs text-slate-500">{u.email}{u.jobTitle ? ` · ${u.jobTitle}` : ''}</div>
                    </div>
                  </div>
                </td>
                <td className="px-3 py-2"><span className="whitespace-nowrap rounded-full bg-indigo-50 px-2 py-0.5 text-xs text-indigo-700">{u.roleName} · {u.level}</span></td>
                <td className="px-3 py-2 text-xs">{divName(u.divisionId) ?? '—'}</td>
                <td className="px-3 py-2 text-xs">{nameOf(u.managerId) ?? '—'}</td>
                <td className="px-3 py-2 text-xs">
                  {!u.active ? 'Nonaktif' : u.invitePending ? <span className="text-amber-700">Diundang</span> : <>{u.twoFactor ? '2FA aktif' : 'Tanpa 2FA'}{u.mustChangePassword && ' · wajib ganti sandi'}<div className="text-slate-400">{u.sessionCount} sesi{!u.inWorkHours && ' · di luar jam kerja'}</div></>}
                </td>
                <td className="px-3 py-2 text-xs text-slate-500">{fmtDate(u.lastLoginAt)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  <button className="btn-ghost p-1.5" title="Pratinjau akses" aria-label={`Pratinjau akses ${u.name}`} onClick={() => setPreview(u)}><Eye size={15} /></button>
                  <button className="btn-outline px-2 py-1 text-xs" disabled={!u.manageable} onClick={() => setEdit(u)}>Kelola</button>
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">{q.isLoading ? 'Memuat…' : 'Tidak ada pengguna yang cocok.'}</td></tr>}
          </tbody>
        </table>
      </div>
      {edit && <UserModal key={edit === 'new' ? 'new' : edit.id} me={me} user={edit === 'new' ? null : edit} users={q.data ?? []} onClose={() => setEdit(null)} />}
      {preview && <AccessPreview userId={preview.id} onClose={() => setPreview(null)} />}
    </>
  );
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block"><span className="label">{label}</span>{children}</label>
);

function UserModal({ me, user, users, onClose }: { me: Me; user: OrgUser | null; users: OrgUser[]; onClose: () => void }) {
  const qc = useQueryClient();
  const roles = useRoles();
  const divisions = useDivisions();
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const teams = divisions.data?.divisions.flatMap((d) => d.teams) ?? [];
  const mention = useQuery({ queryKey: ['mention-targets'], queryFn: () => api<{ teams: { id: string; name: string }[] }>('/mention-targets') });
  const [tab, setTab] = useState<'profil' | 'akses' | 'jam' | 'keamanan'>('profil');
  const [invite, setInvite] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'invite' | 'password'>('invite');
  const agentRole = roles.data?.roles.find((r) => r.system === 'agent')?.id ?? '';
  const [f, setF] = useState({
    name: user?.name ?? '', email: user?.email ?? '', roleId: user?.roleId ?? '', divisionId: user?.divisionId ?? null, managerId: user?.managerId ?? null,
    jobTitle: user?.jobTitle ?? '', seniority: user?.seniority ?? 'regular', maxConcurrentChats: user?.maxConcurrentChats ?? 20,
    channelIds: user?.channelIds ?? [], teamIds: user?.teamIds ?? [], workHours: user?.workHours ?? null,
  });
  const set = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  const roleId = f.roleId || agentRole;
  const role = roles.data?.roles.find((r) => r.id === roleId);
  const self = user?.id === me.id;
  const refresh = () => Promise.all(['org-users', 'users', 'divisions', 'org-roles', 'channels'].map((k) => qc.invalidateQueries({ queryKey: [k] })));

  const save = useMutation({
    mutationFn: async () => {
      const { email, roleId: _r, ...rest } = f;
      const body = { ...rest, jobTitle: rest.jobTitle.trim() || null };
      if (!user) return api<{ id: string; inviteToken?: string }>('/users', { body: { ...body, email, roleId, ...(mode === 'password' ? { password } : {}) } });
      // Hanya kirim yang berubah agar tidak menabrak batasan anti-eskalasi
      const before: Record<string, unknown> = { ...user, jobTitle: user.jobTitle ?? null };
      const diff = Object.fromEntries(Object.entries({ ...body, roleId }).filter(([k, v]) => JSON.stringify(before[k] ?? null) !== JSON.stringify(v ?? null)));
      if (Object.keys(diff).length) await api(`/users/${user.id}`, { method: 'PATCH', body: diff });
      return { id: user.id } as { id: string; inviteToken?: string };
    },
    onSuccess: async (r) => {
      await refresh();
      if (r.inviteToken) setInvite(r.inviteToken);
      else (info('Tersimpan'), onClose());
    },
    onError: toastError,
  });
  const act = useMutation({
    mutationFn: ({ path, body, method }: { path: string; body?: unknown; method?: string; done: string }) => api<{ inviteToken?: string }>(`/users/${user!.id}${path}`, { body: body ?? {}, method }),
    onSuccess: async (r, v) => {
      await refresh();
      await qc.invalidateQueries({ queryKey: ['user-sessions', user!.id] });
      if (r.inviteToken) setInvite(r.inviteToken);
      else info(v.done);
    },
    onError: toastError,
  });

  if (invite) return <InviteLink token={invite} onClose={onClose} />;
  const tabs = [['profil', 'Profil & organisasi'], ['akses', 'Channel & tim'], ['jam', 'Jam kerja'], ...(user ? [['keamanan', 'Keamanan']] : [])] as [typeof tab, string][];
  const toggle = (k: 'channelIds' | 'teamIds', id: string) => set({ [k]: f[k].includes(id) ? f[k].filter((x) => x !== id) : [...f[k], id] });

  return (
    <Modal title={user ? `Kelola ${user.name}` : 'Pengguna baru'} onClose={onClose} width="max-w-2xl">
      <div className="mb-3 flex gap-1 border-b border-slate-100 text-sm">
        {tabs.map(([k, v]) => <button key={k} type="button" onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-1.5 ${tab === k ? 'border-indigo-600 font-medium text-indigo-700' : 'border-transparent text-slate-500'}`}>{v}</button>)}
      </div>
      <form onSubmit={(e: FormEvent) => (e.preventDefault(), save.mutate())}>
        <div className="scroll-thin max-h-[60vh] space-y-3 overflow-y-auto pr-1">
          {tab === 'profil' && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Nama"><input className="input" required value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
                <Field label="Email"><input className="input disabled:bg-slate-50" type="email" required disabled={!!user} value={f.email} onChange={(e) => set({ email: e.target.value })} /></Field>
                <Field label="Jabatan"><input className="input" maxLength={80} value={f.jobTitle} onChange={(e) => set({ jobTitle: e.target.value })} placeholder="mis. Sales Executive" /></Field>
                <Field label="Peran">
                  <select className="input" value={roleId} disabled={self} onChange={(e) => set({ roleId: e.target.value })}>
                    {roles.data?.roles.map((r) => <option key={r.id} value={r.id} disabled={!r.grantable && r.id !== user?.roleId}>{r.name} (tingkat {r.level})</option>)}
                  </select>
                </Field>
                <Field label="Divisi">
                  <select className="input" value={f.divisionId ?? ''} onChange={(e) => set({ divisionId: e.target.value || null })}>
                    <option value="">— tanpa divisi —</option>
                    {flattenTree(divisions.data?.divisions ?? []).map((d) => <option key={d.id} value={d.id}>{'— '.repeat(d.depth)}{d.name}</option>)}
                  </select>
                </Field>
                <Field label="Atasan langsung">
                  <select className="input" value={f.managerId ?? ''} onChange={(e) => set({ managerId: e.target.value || null })}>
                    <option value="">— tidak ada —</option>
                    {users.filter((u) => u.active && u.id !== user?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                </Field>
                <Field label="Senioritas">
                  <select className="input" value={f.seniority} onChange={(e) => set({ seniority: e.target.value })}>
                    <option value="junior">Junior (balasan bisa ditahan)</option><option value="regular">Reguler</option><option value="senior">Senior</option>
                  </select>
                </Field>
                <Field label="Maks chat aktif"><input className="input" type="number" min={1} max={500} value={f.maxConcurrentChats} onChange={(e) => set({ maxConcurrentChats: Number(e.target.value) })} /></Field>
              </div>
              {role && (
                <p className="rounded-lg bg-slate-50 p-2 text-xs text-slate-600">
                  Cakupan data: <b>{DATA_SCOPE_LABEL[role.dataScope]}</b> · Channel: <b>{CHANNEL_ACCESS_LABEL[role.channelAccess]}</b>
                  {!!role.maskedFields.length && <> · Disamarkan: <b>{role.maskedFields.map((m) => MASKABLE_LABEL[m]).join(', ')}</b></>}
                </p>
              )}
              {!user && (
                <div className="space-y-2 rounded-lg p-3 ring-1 ring-slate-200">
                  <label className="flex items-center gap-2 text-sm"><input type="radio" checked={mode === 'invite'} onChange={() => setMode('invite')} /> Undang lewat tautan (orangnya membuat password sendiri)</label>
                  <label className="flex items-center gap-2 text-sm"><input type="radio" checked={mode === 'password'} onChange={() => setMode('password')} /> Tetapkan password awal (wajib diganti saat masuk pertama)</label>
                  {mode === 'password' && <input className="input" type="password" autoComplete="new-password" required minLength={me.passwordPolicy.minPasswordLength} placeholder={`Min. ${me.passwordPolicy.minPasswordLength} karakter`} value={password} onChange={(e) => setPassword(e.target.value)} />}
                </div>
              )}
            </>
          )}
          {tab === 'akses' && (
            <>
              <div>
                <div className="label">Anggota channel {role?.channelAccess !== 'assigned' && <span className="font-normal">(peran ini: {role && CHANNEL_ACCESS_LABEL[role.channelAccess]}; keanggotaan tetap dipakai untuk pembagian chat otomatis)</span>}</div>
                {channels.data?.map((c) => <label key={c.id} className="flex items-center gap-2 py-0.5 text-sm"><input type="checkbox" disabled={self && me.role !== 'admin'} checked={f.channelIds.includes(c.id)} onChange={() => toggle('channelIds', c.id)} /> {c.name}</label>)}
              </div>
              <div>
                <div className="label">Tim</div>
                {(mention.data?.teams ?? teams).map((t) => <label key={t.id} className="flex items-center gap-2 py-0.5 text-sm"><input type="checkbox" checked={f.teamIds.includes(t.id)} onChange={() => toggle('teamIds', t.id)} /> {t.name}</label>)}
                {!mention.data?.teams.length && <ActionHint tone="plain" actions={[{ label: 'Buat tim', to: '/settings/routing?do=new-team', perm: 'team.manage', primary: false }]}>Belum ada tim.</ActionHint>}
              </div>
            </>
          )}
          {tab === 'jam' && <WorkHoursEditor value={f.workHours} onChange={(workHours) => set({ workHours })} />}
          {tab === 'keamanan' && user && <SecurityPanel me={me} user={user} act={act.mutate} />}
        </div>
        {tab !== 'keamanan' && <button className="btn-primary mt-4 w-full" disabled={save.isPending || !f.name.trim() || !roleId}>{user ? 'Simpan' : mode === 'invite' ? 'Buat & tampilkan tautan undangan' : 'Buat pengguna'}</button>}
      </form>
    </Modal>
  );
}

function WorkHoursEditor({ value, onChange }: { value: WorkHours | null; onChange: (v: WorkHours | null) => void }) {
  const standard: WorkHours = { timezone: 'Asia/Jakarta', days: { '1': ['09:00', '17:00'], '2': ['09:00', '17:00'], '3': ['09:00', '17:00'], '4': ['09:00', '17:00'], '5': ['09:00', '17:00'] } };
  return (
    <div className="space-y-2 text-sm">
      <label className="flex items-center gap-2"><input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked ? standard : null)} /> Batasi pembagian chat otomatis ke jam kerja</label>
      {value && (
        <>
          <label className="flex items-center gap-2">Zona waktu
            <select className="input w-52 py-1" value={value.timezone} onChange={(e) => onChange({ ...value, timezone: e.target.value })}>
              {[...new Set([value.timezone, 'Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'Asia/Singapore', 'UTC'])].map((z) => <option key={z}>{z}</option>)}
            </select>
          </label>
          {[1, 2, 3, 4, 5, 6, 0].map((d) => {
            const span = value.days[String(d)];
            const put = (v: [string, string] | null) => onChange({ ...value, days: { ...value.days, [d]: v } });
            return (
              <div key={d} className="flex items-center gap-2">
                <label className="flex w-28 items-center gap-2"><input type="checkbox" checked={!!span} onChange={(e) => put(e.target.checked ? ['09:00', '17:00'] : null)} /> {DAYS[d]}</label>
                {span ? (<><input type="time" required aria-label={`Mulai ${DAYS[d]}`} className="input w-28 py-1" value={span[0]} onChange={(e) => put([e.target.value, span[1]])} /> – <input type="time" required aria-label={`Selesai ${DAYS[d]}`} className="input w-28 py-1" value={span[1]} onChange={(e) => put([span[0], e.target.value])} /></>) : <span className="text-slate-400">Libur</span>}
              </div>
            );
          })}
        </>
      )}
      <p className="text-xs text-slate-500">Di luar jam kerja, orang ini tidak menerima chat baru secara otomatis. Ia tetap bisa masuk dan membalas.</p>
    </div>
  );
}

function SecurityPanel({ me, user, act }: { me: Me; user: OrgUser; act: (v: { path: string; body?: unknown; method?: string; done: string }) => void }) {
  const secure = can(me, 'users.security');
  const sessions = useQuery({ queryKey: ['user-sessions', user.id], queryFn: () => api<{ id: string; ip: string | null; userAgent: string | null; lastSeenAt: string }[]>(`/users/${user.id}/sessions`), enabled: secure });
  const [password, setPassword] = useState('');
  const self = user.id === me.id;
  return (
    <div className="space-y-4 text-sm">
      {secure && !self && (
        <>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-outline text-xs" onClick={() => act({ path: '/invite', done: '' })}><Link2 size={13} /> Buat tautan atur password</button>
            <button type="button" className="btn-outline text-xs" disabled={!user.twoFactor} onClick={() => confirm('Matikan 2FA pengguna ini?') && act({ path: '/2fa/reset', done: '2FA direset' })}><ShieldOff size={13} /> Reset 2FA</button>
            <button type="button" className="btn-outline text-xs" onClick={() => act({ path: '/logout', done: 'Semua sesi dikeluarkan' })}><LogOut size={13} /> Paksa keluar semua sesi</button>
          </div>
          <div className="flex gap-2">
            <input className="input" type="password" autoComplete="new-password" placeholder="Password sementara baru" value={password} onChange={(e) => setPassword(e.target.value)} />
            <button type="button" className="btn-outline whitespace-nowrap text-xs" disabled={password.length < me.passwordPolicy.minPasswordLength} onClick={() => (act({ path: '', method: 'PATCH', body: { password }, done: 'Password diganti; wajib diubah saat masuk' }), setPassword(''))}>Reset password</button>
          </div>
        </>
      )}
      {secure && (
        <div>
          <div className="label">Sesi aktif</div>
          <div className="divide-y divide-slate-100">
            {sessions.data?.map((s) => (
              <div key={s.id} className="flex items-center gap-2 py-1.5">
                <div className="flex-1">{deviceName(s.userAgent)}<div className="text-xs text-slate-400">{s.ip} · {fmtDate(s.lastSeenAt)}</div></div>
                {!self && <button type="button" className="btn-ghost text-xs text-red-600" onClick={() => act({ path: '/logout', body: { sessionId: s.id }, done: 'Sesi dikeluarkan' })}>Keluarkan</button>}
              </div>
            ))}
            {sessions.data && !sessions.data.length && <p className="py-1 text-xs text-slate-400">Tidak ada sesi aktif.</p>}
          </div>
        </div>
      )}
      {!self && (
        <button
          type="button"
          className={user.active ? 'btn-danger' : 'btn-primary'}
          onClick={() => (!user.active || confirm(`Nonaktifkan ${user.name}? Semua sesinya dikeluarkan dan chat yang belum selesai dilepas ke antrean.`)) && act({ path: '', method: 'PATCH', body: { active: !user.active }, done: user.active ? 'Dinonaktifkan' : 'Diaktifkan kembali' })}
        >
          {user.active ? 'Nonaktifkan akun' : 'Aktifkan kembali'}
        </button>
      )}
      {self && <p className="text-xs text-slate-500">Untuk akun sendiri, atur password, 2FA, dan sesi di Profil Saya.</p>}
    </div>
  );
}

interface Preview {
  user: { name: string; roleName: string; level: number; pending: string | null };
  dataScope: DataScope; includeUnassigned: boolean; channelAccess: ChannelAccess; maskedFields: MaskableField[];
  channels: { id: string; name: string }[]; people: { id: string; name: string }[] | null;
  counts: { conversations: number; contacts: number; deals: number; tasks: number };
  modules: { key: string; label: string; allowed: string[]; denied: string[] }[];
}

export function AccessPreview({ userId, onClose }: { userId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['user-access', userId], queryFn: () => api<Preview>(`/users/${userId}/access`), staleTime: 0 });
  const p = q.data;
  return (
    <Modal title={p ? `Apa yang bisa dilihat ${p.user.name}` : 'Pratinjau akses'} onClose={onClose} width="max-w-3xl">
      {!p ? (
        <p className="text-sm text-slate-400">Menghitung…</p>
      ) : (
        <div className="scroll-thin max-h-[70vh] space-y-4 overflow-y-auto text-sm">
          <p>Peran <b>{p.user.roleName}</b> (tingkat {p.user.level}) · cakupan <b>{DATA_SCOPE_LABEL[p.dataScope]}</b>{p.dataScope !== 'workspace' && (p.includeUnassigned ? ' + data belum dipegang siapa pun' : ' (tanpa data yang belum dipegang)')}</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {([['Percakapan', p.counts.conversations], ['Kontak', p.counts.contacts], ['Deal', p.counts.deals], ['Tugas terbuka', p.counts.tasks]] as const).map(([k, v]) => (
              <div key={k} className="rounded-xl p-3 ring-1 ring-slate-200"><div className="text-xl font-semibold">{v}</div><div className="text-xs text-slate-500">{k} terlihat</div></div>
            ))}
          </div>
          <div><div className="label">Channel ({CHANNEL_ACCESS_LABEL[p.channelAccess]})</div>{p.channels.map((c) => c.name).join(', ') || <span className="text-red-600">Tidak ada channel — Inbox akan kosong. <MenuLink to="/settings/channels">Atur anggota channel</MenuLink></span>}</div>
          <div><div className="label">Data milik siapa saja</div>{p.people ? p.people.map((x) => x.name).join(', ') : 'Semua orang di workspace'}</div>
          <div><div className="label">Bidang disamarkan</div>{p.maskedFields.map((m) => MASKABLE_LABEL[m]).join(', ') || 'Tidak ada'}</div>
          <div className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
            {p.modules.map((m) => (
              <div key={m.key} className="flex gap-3 px-3 py-2">
                <div className="w-44 shrink-0 font-medium">{m.label}</div>
                <div className="flex-1 text-xs">
                  {m.allowed.length ? <span className="text-emerald-700">✓ {m.allowed.join(' · ')}</span> : <span className="text-slate-400">Tidak ada akses</span>}
                  {!!m.allowed.length && !!m.denied.length && <div className="text-slate-400">✕ {m.denied.join(' · ')}</div>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}
