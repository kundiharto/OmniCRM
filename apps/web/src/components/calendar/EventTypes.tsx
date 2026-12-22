/** Pengaturan jenis acara & unit demo. */
import { useMutation, useQuery } from '@tanstack/react-query';
import { Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { EVENT_KINDS, type EventKind } from '@omni/shared';
import { api, can, type Me } from '../../lib/api';
import { toastError, useUi } from '../../lib/store';
import { ListSkeleton, Modal } from '../ui';
import { ActionHint, HintActions, useDeepLink } from '../ActionHint';
import { useCalendarRefresh } from './BookingModals';
import type { CalendarOptions, EventTypeRow } from './types';

const KIND_DEFAULTS: Record<EventKind, Partial<EventTypeRow>> = {
  online: { durationMin: 30, bufferBeforeMin: 0, bufferAfterMin: 15, minNoticeMin: 120, slotStepMin: 30 },
  onsite: { durationMin: 60, bufferBeforeMin: 60, bufferAfterMin: 60, minNoticeMin: 1440, slotStepMin: 60 },
  demo: { durationMin: 90, bufferBeforeMin: 60, bufferAfterMin: 60, minNoticeMin: 1440, slotStepMin: 60 },
};
const BLANK: Partial<EventTypeRow> = { name: '', kind: 'online', horizonDays: 30, meetingProvider: 'auto', meetingUrl: '', prepTaskEnabled: true, prepTaskDaysBefore: 1, messagesEnabled: true, publicEnabled: false, active: true, hostIds: [], resourceIds: [], contactStatusId: null, reminderTemplateId: null, ...KIND_DEFAULTS.online };
const NUMBERS: [keyof EventTypeRow, string][] = [['durationMin', 'Durasi (menit)'], ['slotStepMin', 'Jarak antar slot (menit)'], ['bufferBeforeMin', 'Jeda sebelum (menit)'], ['bufferAfterMin', 'Jeda sesudah (menit)'], ['minNoticeMin', 'Pesan minimal sebelumnya (menit)'], ['horizonDays', 'Bisa dipesan sampai (hari)']];

/** Nilai awal form jenis acara baru (dipakai juga oleh deep link & petunjuk). */
export const newTypeInitial = (name = '', hostIds: string[] = []): Partial<EventTypeRow> => ({ ...BLANK, name, hostIds });

export function TypeForm({ initial, options, onClose }: { initial: Partial<EventTypeRow>; options: CalendarOptions; onClose: () => void }) {
  const [f, setF] = useState<Partial<EventTypeRow>>(initial);
  const set = (patch: Partial<EventTypeRow>) => setF((x) => ({ ...x, ...patch }));
  const refresh = useCalendarRefresh();
  const toggle = (key: 'hostIds' | 'resourceIds', id: string) => set({ [key]: f[key]!.includes(id) ? f[key]!.filter((x) => x !== id) : [...f[key]!, id] });
  const save = useMutation({
    mutationFn: () => {
      const { id, hosts: _h, publicUrl: _p, ...rest } = f as EventTypeRow;
      const body = Object.fromEntries(Object.entries(rest).filter(([k]) => !['workspaceId', 'createdAt', 'updatedAt', 'hours', 'locationText'].includes(k)));
      return api(id ? `/calendar/event-types/${id}` : '/calendar/event-types', { method: id ? 'PATCH' : 'POST', body: { ...body, meetingUrl: f.meetingUrl || null } });
    },
    onSuccess: () => (void refresh(), onClose()),
    onError: toastError,
  });
  const check = (label: string, checked: boolean, onChange: () => void) => (
    <label key={label} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={checked} onChange={onChange} /> {label}</label>
  );
  return (
    <Modal title={f.id ? 'Ubah jenis acara' : 'Jenis acara baru'} onClose={onClose} width="max-w-2xl">
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label" htmlFor="et-name">Nama</label><input id="et-name" className="input" required value={f.name} onChange={(e) => set({ name: e.target.value })} /></div>
          <div>
            <label className="label" htmlFor="et-kind">Jenis</label>
            <select id="et-kind" className="input" value={f.kind} onChange={(e) => set({ kind: e.target.value as EventKind, ...(f.id ? {} : KIND_DEFAULTS[e.target.value as EventKind]) })}>
              {Object.entries(EVENT_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
        </div>
        <div><label className="label" htmlFor="et-desc">Deskripsi untuk pelanggan</label><textarea id="et-desc" className="input" rows={2} value={f.description ?? ''} onChange={(e) => set({ description: e.target.value || null })} /></div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {NUMBERS.map(([k, label]) => (
            <div key={k}><label className="label" htmlFor={`et-${k}`}>{label}</label><input id={`et-${k}`} type="number" min={0} className="input" value={f[k] as number} onChange={(e) => set({ [k]: Number(e.target.value) })} /></div>
          ))}
        </div>
        <fieldset>
          <legend className="label">Anggota yang melayani (kosong = tidak bisa dibooking)</legend>
          <div className="grid max-h-32 gap-1 overflow-y-auto sm:grid-cols-2">{options.users.map((u) => check(u.name, f.hostIds!.includes(u.id), () => toggle('hostIds', u.id)))}</div>
          <p className="mt-1 text-xs text-slate-400">Jam kerja mengikuti profil pengguna; bila kosong: Senin–Jumat 09.00–17.00.</p>
        </fieldset>
        {options.resources.length > 0 && (
          <fieldset>
            <legend className="label">Unit demo yang diperlukan (slot terbuka bila staf DAN salah satu unit bebas)</legend>
            <div className="grid gap-1 sm:grid-cols-2">{options.resources.map((r) => check(r.name, f.resourceIds!.includes(r.id), () => toggle('resourceIds', r.id)))}</div>
          </fieldset>
        )}
        {f.kind === 'online' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="et-meet">Tautan rapat</label>
              <select id="et-meet" className="input" value={f.meetingProvider} onChange={(e) => set({ meetingProvider: e.target.value as EventTypeRow['meetingProvider'] })}>
                <option value="auto">Otomatis (Meet/Teams dari kalender kerja)</option>
                <option value="custom">Tautan tetap (Zoom, dll.)</option>
                <option value="none">Tanpa tautan</option>
              </select>
            </div>
            {f.meetingProvider !== 'none' && <div><label className="label" htmlFor="et-url">{f.meetingProvider === 'auto' ? 'Tautan cadangan (opsional)' : 'Tautan'}</label><input id="et-url" className="input" placeholder="https://…" required={f.meetingProvider === 'custom'} value={f.meetingUrl ?? ''} onChange={(e) => set({ meetingUrl: e.target.value })} /></div>}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="et-status">Status prospek setelah konfirmasi</label>
            <select id="et-status" className="input" value={f.contactStatusId ?? ''} onChange={(e) => set({ contactStatusId: e.target.value || null })}>
              <option value="">Tidak diubah</option>
              {options.leadStatuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="et-tpl">Template WhatsApp resmi (di luar jendela 24 jam)</label>
            <select id="et-tpl" className="input" value={f.reminderTemplateId ?? ''} onChange={(e) => set({ reminderTemplateId: e.target.value || null })}>
              <option value="">Tidak ada</option>
              {options.templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}
            </select>
            <p className="mt-1 text-xs text-slate-400">Variabel: 1 nama, 2 acara, 3 waktu.</p>
          </div>
        </div>
        <div className="space-y-2">
          {check('Buat tugas persiapan di Smart Task', !!f.prepTaskEnabled, () => set({ prepTaskEnabled: !f.prepTaskEnabled }))}
          {f.prepTaskEnabled && (
            <div className="grid gap-3 sm:grid-cols-3">
              <input className="input sm:col-span-2" aria-label="Judul tugas persiapan" placeholder="Siapkan materi/penawaran untuk {{nama}}" value={f.prepTaskTitle ?? ''} onChange={(e) => set({ prepTaskTitle: e.target.value || null })} />
              <label className="flex items-center gap-2 text-sm">H- <input type="number" min={0} max={14} className="input w-20" value={f.prepTaskDaysBefore} onChange={(e) => set({ prepTaskDaysBefore: Number(e.target.value) })} /></label>
            </div>
          )}
          {check('Kirim konfirmasi, perubahan, dan pengingat H-24 & H-1 ke pelanggan', !!f.messagesEnabled, () => set({ messagesEnabled: !f.messagesEnabled }))}
          {check('Aktifkan halaman booking umum (siapa pun yang punya tautan bisa memesan)', !!f.publicEnabled, () => set({ publicEnabled: !f.publicEnabled }))}
          {check('Aktif', !!f.active, () => set({ active: !f.active }))}
        </div>
        <button className="btn-primary w-full" disabled={save.isPending}>Simpan</button>
      </form>
    </Modal>
  );
}

function Resources({ options }: { options: CalendarOptions }) {
  const [name, setName] = useState('');
  const [productId, setProductId] = useState('');
  const refresh = useCalendarRefresh();
  const add = () => api('/calendar/resources', { body: { name, productId: productId || null } }).then(() => (setName(''), setProductId(''), refresh()), toastError);
  return (
    <section className="space-y-2 border-t border-slate-100 pt-4">
      <h3 className="font-semibold">Unit demo / alat</h3>
      <ul className="space-y-1 text-sm">
        {options.resources.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-1.5">
            <span className={r.active ? '' : 'text-slate-400 line-through'}>{r.name}{r.productId ? ` · ${options.products.find((p) => p.id === r.productId)?.name ?? 'produk'}` : ''}</span>
            <button className="text-indigo-600" onClick={() => api(`/calendar/resources/${r.id}`, { method: 'PATCH', body: { active: !r.active } }).then(refresh, toastError)}>{r.active ? 'Nonaktifkan' : 'Aktifkan'}</button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <input className="input flex-1" placeholder="Nama unit (mis. Mesin demo #1)" value={name} onChange={(e) => setName(e.target.value)} />
        <select className="input w-auto" aria-label="Produk katalog terkait" value={productId} onChange={(e) => setProductId(e.target.value)}>
          <option value="">Tanpa produk katalog</option>
          {options.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button className="btn-outline" disabled={!name.trim()} onClick={add}><Plus size={14} /> Tambah unit</button>
      </div>
    </section>
  );
}

export function EventTypes({ me, options }: { me: Me; options?: CalendarOptions }) {
  const manage = can(me, 'calendar.manage');
  const q = useQuery({ queryKey: ['calendar', 'types'], queryFn: () => api<EventTypeRow[]>('/calendar/event-types') });
  const [editing, setEditing] = useState<Partial<EventTypeRow> | null>(null);
  const refresh = useCalendarRefresh();
  const ready = !!options && !!q.data;
  useDeepLink('new-type', (p) => manage && setEditing(newTypeInitial(p.name ?? '', [me.id])), ready);
  useDeepLink('edit-type', (p) => manage && setEditing(q.data!.find((t) => t.id === p.id) ?? null), ready);
  const preset = (label: string, kind: EventKind) => ({ label, perm: 'calendar.manage' as const, onClick: () => setEditing({ ...newTypeInitial(label, [me.id]), kind, ...KIND_DEFAULTS[kind] })});
  const copy = (url: string) => navigator.clipboard.writeText(url).then(() => useUi.getState().toast('Tautan tersalin', 'info'), toastError);
  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Jenis acara</h2>
        {manage && <button className="btn-primary" disabled={!options} onClick={() => setEditing(BLANK)}><Plus size={14} /> Jenis acara</button>}
      </div>
      {q.isLoading && <div className="card"><ListSkeleton rows={2} /></div>}
      {q.data?.length === 0 && <ActionHint tone="info" actions={options ? [preset('Demo online 30 menit', 'online'), preset('Kunjungan onsite', 'onsite')] : []}>Belum ada jenis acara. Mulai dari contoh ini, atau buat sendiri.</ActionHint>}
      <ul className="space-y-2">
        {q.data?.map((t) => (
          <li key={t.id} className={`flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 p-3 ${t.active ? '' : 'opacity-60'}`}>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{t.name}{!t.active && ' (nonaktif)'}</p>
              <p className="text-xs text-slate-500">{EVENT_KINDS[t.kind]} · {t.durationMin} mnt · jeda {t.bufferBeforeMin}/{t.bufferAfterMin} mnt · {t.hosts.map((h) => h.name).join(', ') || 'belum ada anggota'}</p>
            </div>
            {t.active && !t.hosts.length && <HintActions actions={[{ label: 'Tambahkan saya', run: 'calendar.join_type', params: { typeId: t.id }, perm: 'calendar.manage' }]} />}
            {t.publicUrl && <button className="btn-ghost" onClick={() => copy(t.publicUrl!)}><Copy size={14} /> Tautan umum</button>}
            {manage && (
              <>
                <button className="btn-ghost p-2" aria-label={`Ubah ${t.name}`} onClick={() => setEditing(t)}><Pencil size={14} /></button>
                <button className="btn-ghost p-2" aria-label={`Hapus ${t.name}`} onClick={() => confirm(`Hapus "${t.name}"? Bila sudah punya booking, hanya dinonaktifkan.`) && api(`/calendar/event-types/${t.id}`, { method: 'DELETE' }).then(refresh, toastError)}><Trash2 size={14} /></button>
              </>
            )}
          </li>
        ))}
      </ul>
      {manage && options && <Resources options={options} />}
      {editing && options && <TypeForm initial={editing} options={options} onClose={() => setEditing(null)} />}
    </div>
  );
}
