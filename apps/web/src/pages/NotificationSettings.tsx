import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOff, BellRing, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  NOTIFICATION_CHANNEL_LABEL,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_GROUPS,
  PRIORITY_LABEL,
  type NotificationChannel,
  type NotificationGroup,
  type NotificationMatrix,
  type NotificationPrefs,
  type NotificationPriority,
  type NotificationType,
  type NotificationWorkspaceSettings,
  type QuietHours,
} from '@omni/shared';
import { api, can, type Me } from '../lib/api';
import { currentSubscription, disablePush, enablePush, pushSupported } from '../lib/notifications';
import { toastError, useUi } from '../lib/store';
import { PageSkeleton } from '../components/ui';
import { hint } from '@omni/shared';
import { ActionHint, useMe } from '../components/ActionHint';

interface TypeRow {
  key: NotificationType;
  label: string;
  group: NotificationGroup;
  priority: NotificationPriority;
  effective: Record<NotificationChannel, boolean>;
}
interface PrefsResponse {
  prefs: NotificationPrefs;
  emailAvailable: boolean;
  types: TypeRow[];
}

const card = 'mb-6 rounded-2xl p-4 ring-1 ring-slate-200 sm:p-5';
const check = 'flex min-h-9 items-center gap-2 text-sm';
const saved = () => useUi.getState().toast('Pengaturan notifikasi disimpan', 'info');

export function NotificationSettingsTab({ me }: { me: Me }) {
  return (
    <>
      <h1 className="mb-6 text-xl font-semibold">Notifikasi</h1>
      <PushCard userId={me.id} />
      <MyPrefs />
      <Mutes />
      {can(me, 'notifications.manage') && <WorkspaceDefaults />}
    </>
  );
}

function PushCard({ userId }: { userId: string }) {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    void currentSubscription().then((s) => setOn(!!s && Notification.permission === 'granted'));
  }, []);
  const toggle = useMutation({
    mutationFn: async () => (on ? disablePush() : enablePush(userId)),
    onSuccess: () => setOn(!on),
    onError: toastError,
  });
  const test = useMutation({
    mutationFn: () => api<{ sent: number }>('/notifications/push/test', { body: {} }),
    onSuccess: (r) => (r.sent ? useUi.getState().toast(`Notifikasi uji dikirim ke ${r.sent} perangkat`, 'info') : useUi.getState().toast(hint('push.disabled').message, 'info', undefined, hint('push.disabled').actions)),
    onError: toastError,
  });
  return (
    <section className={card}>
      <h2 className="mb-1 flex items-center gap-2 font-semibold"><BellRing size={16} /> Push di perangkat ini</h2>
      <p className="mb-3 text-xs text-slate-500">
        Notifikasi muncul walau aplikasi tertutup. Di iPhone/iPad, buka menu Bagikan lalu “Tambahkan ke Layar Utama” terlebih dulu. Butuh HTTPS (atau localhost).
      </p>
      {!pushSupported() ? (
        <p className="text-sm text-amber-700">Browser ini belum mendukung Web Push.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button className={on ? 'btn-outline' : 'btn-primary'} disabled={on === null || toggle.isPending} onClick={() => toggle.mutate()}>
            {on ? 'Matikan push' : 'Aktifkan push'}
          </button>
          {on && <button className="btn-ghost" onClick={() => test.mutate()}>Kirim uji</button>}
        </div>
      )}
    </section>
  );
}

/** Matriks jenis × kanal. Di ponsel setiap jenis menjadi satu baris dengan tiga sakelar berlabel. */
function Matrix({ types, value, onChange, emailAvailable }: { types: TypeRow[]; value: NotificationMatrix; onChange: (m: NotificationMatrix) => void; emailAvailable: boolean }) {
  const isOn = (t: TypeRow, c: NotificationChannel) => value[t.key]?.[c] ?? t.effective[c];
  return (
    <div>
      {(Object.keys(NOTIFICATION_GROUPS) as NotificationGroup[]).map((g) => {
        const rows = types.filter((t) => t.group === g);
        if (!rows.length) return null;
        return (
          <fieldset key={g} className="mb-4 min-w-0">
            <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">{NOTIFICATION_GROUPS[g]}</legend>
            <div className="divide-y divide-slate-100">
              {rows.map((t) => (
                <div key={t.key} className="py-2 sm:flex sm:items-center sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm">{t.label}</div>
                    <div className="text-[11px] text-slate-400">Prioritas {PRIORITY_LABEL[t.priority].toLowerCase()}</div>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-4 sm:mt-0 sm:flex-nowrap sm:gap-x-2">
                    {NOTIFICATION_CHANNELS.map((c) => (
                      <label key={c} className={`${check} text-xs sm:w-[4.75rem] ${c === 'email' && !emailAvailable ? 'opacity-40' : ''}`}>
                        <input type="checkbox" aria-label={`${t.label}: ${NOTIFICATION_CHANNEL_LABEL[c]}`} checked={isOn(t, c)} disabled={c === 'email' && !emailAvailable} onChange={(e) => onChange({ ...value, [t.key]: { ...value[t.key], [c]: e.target.checked } })} />
                        {c === 'inapp' ? 'Aplikasi' : c === 'push' ? 'Push' : 'Email'}
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}

function QuietFields({ value, onChange }: { value: QuietHours; onChange: (q: QuietHours) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className={check}>
        <input type="checkbox" checked={value.enabled} onChange={(e) => onChange({ ...value, enabled: e.target.checked })} /> Jam tenang
      </label>
      <input type="time" className="input w-32" aria-label="Jam tenang mulai" value={value.from} disabled={!value.enabled} onChange={(e) => onChange({ ...value, from: e.target.value })} />
      <span className="text-sm text-slate-400">s.d.</span>
      <input type="time" className="input w-32" aria-label="Jam tenang selesai" value={value.to} disabled={!value.enabled} onChange={(e) => onChange({ ...value, to: e.target.value })} />
    </div>
  );
}

const ZONES = ['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'Asia/Singapore', 'Asia/Kuala_Lumpur', 'UTC'];

function MyPrefs() {
  const me = useMe();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['notification-prefs'], queryFn: () => api<PrefsResponse>('/notifications/preferences'), staleTime: 0 });
  const [draft, setDraft] = useState<NotificationPrefs | null>(null);
  useEffect(() => {
    if (q.data) setDraft(q.data.prefs);
  }, [q.data]);
  const save = useMutation({
    mutationFn: (body: Partial<NotificationPrefs>) => api<PrefsResponse>('/notifications/preferences', { method: 'PUT', body }),
    onSuccess: (data) => (qc.setQueryData(['notification-prefs'], data), saved()),
    onError: toastError,
  });
  if (!draft || !q.data) return <div className="mb-6"><PageSkeleton cards={0} /></div>;
  const set = (p: Partial<NotificationPrefs>) => setDraft({ ...draft, ...p });
  const paused = q.data.prefs.pausedUntil && new Date(q.data.prefs.pausedUntil) > new Date() ? q.data.prefs.pausedUntil : null;
  const pause = (minutes: number | null) => save.mutate({ pausedUntil: minutes ? new Date(Date.now() + minutes * 60_000).toISOString() : null });

  return (
    <>
      <section className={card}>
        <h2 className="mb-2 font-semibold">Jeda sementara</h2>
        {paused ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>Dijeda sampai {new Date(paused).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}.</span>
            <button className="btn-outline text-xs" onClick={() => pause(null)}>Lanjutkan sekarang</button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {([[30, '30 menit'], [60, '1 jam'], [480, '8 jam'], [1440, '1 hari']] as const).map(([m, l]) => (
              <button key={m} className="btn-outline text-xs" onClick={() => pause(m)}>Jeda {l}</button>
            ))}
          </div>
        )}
      </section>

      <form className={card} onSubmit={(e) => (e.preventDefault(), save.mutate({ ...draft, pausedUntil: q.data.prefs.pausedUntil }))}>
        <h2 className="mb-1 font-semibold">Preferensi saya</h2>
        <p className="mb-3 text-xs text-slate-500">
          Anda hanya menerima notifikasi atas data yang boleh Anda lihat.
          {!q.data.emailAvailable && <> Email belum diaktifkan admin workspace.{me?.permissions.includes('notifications.manage') && <> <a href="#email-staf" className="font-medium text-indigo-600 underline">Aktifkan email ke staf</a></>}</>}
        </p>
        <Matrix types={q.data.types} value={draft.matrix} emailAvailable={q.data.emailAvailable} onChange={(matrix) => set({ matrix })} />

        <h3 className="mb-1 mt-5 text-sm font-semibold">Jadwal</h3>
        <QuietFields value={draft.quiet} onChange={(quiet) => set({ quiet })} />
        <label className={check}>
          <input type="checkbox" checked={draft.workHoursOnly} onChange={(e) => set({ workHoursOnly: e.target.checked })} /> Push & email hanya di jam kerja saya
        </label>
        <label className={check}>
          <input type="checkbox" checked={draft.urgentBypass} onChange={(e) => set({ urgentBypass: e.target.checked })} /> Yang mendesak tetap berbunyi saat jam tenang/jeda
        </label>
        <div className="mt-2 max-w-xs">
          <label className="label" htmlFor="notif-tz">Zona waktu</label>
          <select id="notif-tz" className="input" value={draft.timezone ?? ''} onChange={(e) => set({ timezone: e.target.value || null })}>
            <option value="">Ikuti jadwal kerja / Asia/Jakarta</option>
            {[...new Set([...ZONES, ...(draft.timezone ? [draft.timezone] : [])])].map((z) => <option key={z}>{z}</option>)}
          </select>
        </div>

        <h3 className="mb-1 mt-5 text-sm font-semibold">Suara & privasi</h3>
        <label className={check}>
          <input type="checkbox" checked={draft.sound} onChange={(e) => set({ sound: e.target.checked })} /> Bunyikan suara
        </label>
        <label className={check}>
          <input type="checkbox" checked={draft.hidePreview} onChange={(e) => set({ hidePreview: e.target.checked })} /> Sembunyikan isi pesan pada push (layar kunci)
        </label>

        <h3 className="mb-1 mt-5 text-sm font-semibold">Ringkasan berkala</h3>
        <div className="flex flex-wrap items-center gap-2">
          <select className="input w-40" aria-label="Frekuensi ringkasan" value={draft.digest} onChange={(e) => set({ digest: e.target.value as NotificationPrefs['digest'] })}>
            <option value="off">Tidak ada</option>
            <option value="daily">Harian</option>
            <option value="weekly">Mingguan (Senin)</option>
          </select>
          {draft.digest !== 'off' && (
            <select className="input w-32" aria-label="Jam ringkasan" value={draft.digestHour} onChange={(e) => set({ digestHour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>pukul {String(h).padStart(2, '0')}.00</option>)}
            </select>
          )}
        </div>
        <button className="btn-primary mt-5" disabled={save.isPending}>Simpan preferensi</button>
      </form>
    </>
  );
}

interface Mute { kind: 'conversation' | 'contact' | 'channel'; targetId: string; until: string | null; name: string | null }
const MUTE_LABEL = { conversation: 'Percakapan', contact: 'Kontak', channel: 'Channel' };

function Mutes() {
  const q = useQuery({ queryKey: ['notification-mutes'], queryFn: () => api<Mute[]>('/notifications/mutes'), staleTime: 0 });
  const remove = useMutation({
    mutationFn: (m: Mute) => api(`/notifications/mutes?kind=${m.kind}&targetId=${m.targetId}`, { method: 'DELETE' }),
    onSuccess: () => void q.refetch(),
    onError: toastError,
  });
  return (
    <section className={card}>
      <h2 className="mb-2 flex items-center gap-2 font-semibold"><BellOff size={16} /> Dibisukan</h2>
      {!q.data?.length && <ActionHint tone="plain" actions={[{ label: 'Buka Inbox', to: '/inbox', perm: 'inbox.view', primary: false }, { label: 'Buka notifikasi', to: '/notifications', primary: false }]}>Tidak ada. Bisukan lewat menu “⋯” pada percakapan atau notifikasi.</ActionHint>}
      <ul className="divide-y divide-slate-100">
        {q.data?.map((m) => (
          <li key={m.kind + m.targetId} className="flex items-center gap-2 py-1 text-sm">
            <span className="min-w-0 flex-1 truncate">
              <span className="text-slate-400">{MUTE_LABEL[m.kind]}:</span> {m.name ?? 'Tanpa nama'}
              {m.until && <span className="text-xs text-slate-400"> · s.d. {new Date(m.until).toLocaleDateString('id-ID')}</span>}
            </span>
            <button className="btn-ghost p-2" aria-label={`Buka bisuan ${m.name ?? ''}`} title="Buka bisuan" onClick={() => remove.mutate(m)}><X size={14} /></button>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface WorkspaceResponse { settings: NotificationWorkspaceSettings; emailChannels: { id: string; name: string }[]; types: TypeRow[] }

function Num({ label, value, onChange, step, min = 0 }: { label: string; value: number; onChange: (n: number) => void; step?: number; min?: number }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <input type="number" className="input" min={min} step={step ?? 1} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function WorkspaceDefaults() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['notification-workspace'], queryFn: () => api<WorkspaceResponse>('/notifications/workspace'), staleTime: 0 });
  const [draft, setDraft] = useState<NotificationWorkspaceSettings | null>(null);
  useEffect(() => {
    if (q.data) setDraft(q.data.settings);
  }, [q.data]);
  const save = useMutation({
    mutationFn: (body: NotificationWorkspaceSettings) => api('/notifications/workspace', { method: 'PUT', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['notification-workspace'] });
      void qc.invalidateQueries({ queryKey: ['notification-prefs'] });
      saved();
    },
    onError: toastError,
  });
  if (!draft || !q.data) return null;
  const set = (p: Partial<NotificationWorkspaceSettings>) => setDraft({ ...draft, ...p });
  const esc = draft.escalation;
  return (
    <form className={card} onSubmit={(e) => (e.preventDefault(), save.mutate(draft))}>
      <h2 className="mb-1 font-semibold">Bawaan workspace (admin)</h2>
      <p className="mb-3 text-xs text-slate-500">Berlaku untuk semua pengguna yang belum mengubah pilihannya sendiri.</p>
      <details className="mb-4">
        <summary className="cursor-pointer py-1 text-sm font-medium text-indigo-700">Matriks bawaan jenis × kanal</summary>
        <div className="mt-2">
          <Matrix types={q.data.types} value={draft.defaults} emailAvailable onChange={(defaults) => set({ defaults })} />
        </div>
      </details>
      <QuietFields value={draft.quiet} onChange={(quiet) => set({ quiet })} />

      <h3 className="mb-1 mt-5 text-sm font-semibold">Eskalasi</h3>
      <label className={check}>
        <input type="checkbox" checked={esc.enabled} onChange={(e) => set({ escalation: { ...esc, enabled: e.target.checked } })} /> Teruskan ke atasan bila tidak ditindaklanjuti
      </label>
      {esc.enabled && (
        <>
          <div className="max-w-40">
            <Num label="Setelah (menit)" min={1} value={esc.afterMinutes} onChange={(afterMinutes) => set({ escalation: { ...esc, afterMinutes } })} />
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4">
            {q.data.types.filter((t) => t.priority === 'urgent' && t.key !== 'escalation').map((t) => (
              <label key={t.key} className={`${check} text-xs`}>
                <input type="checkbox" checked={esc.types.includes(t.key)} onChange={(e) => set({ escalation: { ...esc, types: e.target.checked ? [...esc.types, t.key] : esc.types.filter((x) => x !== t.key) } })} /> {t.label}
              </label>
            ))}
          </div>
        </>
      )}

      <h3 className="mb-1 mt-5 text-sm font-semibold">Ambang peristiwa</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Num label="Peringatan SLA sebelum tenggat (menit)" min={1} value={draft.slaWarnMinutes} onChange={(slaWarnMinutes) => set({ slaWarnMinutes })} />
        <Num label="Tugas dianggap terlambat setelah (menit)" min={1} value={draft.taskOverdueMinutes} onChange={(taskOverdueMinutes) => set({ taskOverdueMinutes })} />
        <Num label="Channel terputus lebih dari (menit)" value={draft.channelDownMinutes} onChange={(channelDownMinutes) => set({ channelDownMinutes })} />
        <Num label="Retensi notifikasi (hari)" min={7} value={draft.retentionDays} onChange={(retentionDays) => set({ retentionDays })} />
        <Num label="Lonjakan biaya AI: kelipatan rata-rata" min={1.1} step={0.1} value={draft.aiSpike.factor} onChange={(factor) => set({ aiSpike: { ...draft.aiSpike, factor } })} />
        <Num label="Lonjakan biaya AI: minimal US$ per hari" step={0.5} value={draft.aiSpike.minUsd} onChange={(minUsd) => set({ aiSpike: { ...draft.aiSpike, minUsd } })} />
      </div>

      <h3 id="email-staf" className="mb-1 mt-5 scroll-mt-4 text-sm font-semibold">Email ke staf</h3>
      <select className="input max-w-sm" aria-label="Channel email pengirim" value={draft.emailChannelId ?? ''} onChange={(e) => set({ emailChannelId: e.target.value || null })}>
        <option value="">Mati — jangan kirim email</option>
        {q.data.emailChannels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <p className="mt-1 text-xs text-slate-500">Memakai SMTP channel Email yang dipilih; hanya dikirim ke alamat pengguna aplikasi, tidak ke pelanggan.</p>
      <button className="btn-primary mt-5" disabled={save.isPending}>Simpan bawaan workspace</button>
    </form>
  );
}
