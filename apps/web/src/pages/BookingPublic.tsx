/** Halaman booking publik (ADR-0032): /book/t/:token (zero-form), /book/e/:id (umum), /book/m/:token (kelola). */
import { useMutation, useQuery } from '@tanstack/react-query';
import { CalendarCheck, CalendarX, ChevronLeft, ChevronRight, Clock, MapPin, Video } from 'lucide-react';
import { useState } from 'react';
import { BOOKING_ZONES, formatWhen, zoneLabel } from '@omni/shared';
import { SlotPicker } from '../components/calendar/SlotPicker';
import { ApiError, api } from '../lib/api';
import { toastError } from '../lib/store';
import { ListSkeleton, PageSkeleton } from '../components/ui';

interface PublicType {
  business: string;
  name: string;
  description: string | null;
  kind: 'online' | 'onsite' | 'demo';
  durationMin: number;
  locationText: string | null;
  horizonDays: number;
}
interface PublicBooking {
  business: string;
  title: string;
  kind: string;
  status: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  hostName: string | null;
  meetingUrl: string | null;
  locationText: string | null;
  maps: { google: string; apple: string } | null;
  canChange: boolean;
  manageToken: string;
}
interface PageInfo {
  type: PublicType;
  greeting: string | null;
  needsAddress: boolean;
  booking: PublicBooking | null;
}

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Jakarta';
const WINDOW = 28 * 86400_000;

function ZoneSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const zones = BOOKING_ZONES.some((z) => z.iana === value) ? BOOKING_ZONES : [...BOOKING_ZONES, { iana: value, label: zoneLabel(value) }];
  return (
    <label className="flex items-center gap-2 text-sm text-slate-500">
      <Clock size={14} /> Zona waktu
      <select className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm" value={value} onChange={(e) => onChange(e.target.value)}>
        {zones.map((z) => (
          <option key={z.iana} value={z.iana}>{z.label} — {z.iana.split('/').pop()!.replace(/_/g, ' ')}</option>
        ))}
      </select>
    </label>
  );
}

function Slots({ path, tz, horizonDays, value, onChange }: { path: string; tz: string; horizonDays: number; value: string | null; onChange: (v: string | null) => void }) {
  const [page, setPage] = useState(0);
  // Dibulatkan per menit agar kunci kueri stabil
  const [base] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  const from = new Date(base + page * WINDOW).toISOString();
  const to = new Date(base + (page + 1) * WINDOW).toISOString();
  const q = useQuery({ queryKey: ['book-slots', path, from], queryFn: () => api<{ slots: string[]; recommended: string[] }>(`${path}/slots?from=${from}&to=${to}`), retry: false });
  const last = (page + 1) * 28 >= horizonDays;
  return (
    <div className="space-y-2">
      {q.isLoading ? <ListSkeleton rows={4} /> : q.error ? <p role="alert" className="text-sm text-red-600">{q.error.message}</p> : <SlotPicker slots={q.data!.slots} recommended={q.data!.recommended} tz={tz} value={value} onChange={onChange} />}
      {(page > 0 || !last) && (
        <div className="flex justify-between">
          <button className="btn-ghost" disabled={page === 0} onClick={() => (setPage(page - 1), onChange(null))}><ChevronLeft size={14} /> Sebelumnya</button>
          <button className="btn-ghost" disabled={last} onClick={() => (setPage(page + 1), onChange(null))}>Berikutnya <ChevronRight size={14} /></button>
        </div>
      )}
    </div>
  );
}

function Shell({ business, children }: { business?: string; children: React.ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-lg p-3 sm:py-8">
        {business && <p className="mb-2 text-center text-sm font-medium text-slate-500">{business}</p>}
        <div className="card space-y-4 rounded-2xl p-4 sm:p-6">{children}</div>
      </div>
    </div>
  );
}

function Summary({ booking, tz }: { booking: PublicBooking; tz: string }) {
  return (
    <div className="space-y-1.5 rounded-xl border border-slate-200 p-3 text-sm">
      <p className="font-semibold">{booking.title}</p>
      <p>{formatWhen(Date.parse(booking.startsAt), tz)}</p>
      {booking.hostName && <p className="text-slate-500">Bersama {booking.hostName}</p>}
      {booking.meetingUrl && <p className="flex items-start gap-1.5"><Video size={14} className="mt-0.5 shrink-0" /><a className="break-all text-indigo-600 underline" href={booking.meetingUrl} target="_blank" rel="noreferrer">{booking.meetingUrl}</a></p>}
      {booking.locationText && <p className="flex items-start gap-1.5"><MapPin size={14} className="mt-0.5 shrink-0" />{booking.locationText}</p>}
      {booking.maps && <p className="flex gap-3 text-indigo-600"><a className="underline" href={booking.maps.google} target="_blank" rel="noreferrer">Google Maps</a><a className="underline" href={booking.maps.apple} target="_blank" rel="noreferrer">Apple Maps</a></p>}
    </div>
  );
}

function Manage({ token, initial }: { token: string; initial?: PublicBooking }) {
  const q = useQuery({ queryKey: ['book-manage', token], queryFn: () => api<PublicBooking>(`/book/manage/${token}`), initialData: initial, retry: false });
  const [mode, setMode] = useState<'view' | 'move' | 'cancel'>('view');
  const [slot, setSlot] = useState<string | null>(null);
  const [tz, setTz] = useState(browserZone);
  const act = useMutation({
    mutationFn: (what: 'reschedule' | 'cancel') => api<PublicBooking>(`/book/manage/${token}/${what}`, { method: 'POST', body: what === 'reschedule' ? { start: slot, timezone: tz } : {} }),
    onSuccess: () => (setMode('view'), setSlot(null), void q.refetch()),
    onError: (e) => (toastError(e), setSlot(null)),
  });
  if (q.error) return <Shell><p role="alert" className="text-center text-slate-600">{q.error.message}</p></Shell>;
  const b = q.data;
  if (!b) return <Shell><PageSkeleton cards={0} /></Shell>;
  const cancelled = b.status === 'cancelled';
  return (
    <Shell business={b.business}>
      <div className="text-center">
        {cancelled ? <CalendarX className="mx-auto text-slate-400" size={36} /> : <CalendarCheck className="mx-auto text-emerald-500" size={36} />}
        <h1 className="mt-1 text-lg font-semibold">{cancelled ? 'Jadwal dibatalkan' : b.canChange ? 'Jadwal Anda terkonfirmasi' : 'Jadwal sudah lewat'}</h1>
      </div>
      <Summary booking={b} tz={tz} />
      <ZoneSelect value={tz} onChange={setTz} />
      {b.canChange && mode === 'view' && (
        <div className="flex flex-wrap gap-2">
          <a className="btn-outline flex-1" href={`/api/book/manage/${token}/event.ics`}>Tambah ke kalender</a>
          <button className="btn-outline flex-1" onClick={() => setMode('move')}>Ubah jadwal</button>
          <button className="btn-danger flex-1" onClick={() => setMode('cancel')}>Batalkan</button>
        </div>
      )}
      {mode === 'move' && (
        <>
          <Slots path={`/book/manage/${token}`} tz={tz} horizonDays={90} value={slot} onChange={setSlot} />
          <div className="flex gap-2">
            <button className="btn-ghost flex-1" onClick={() => setMode('view')}>Kembali</button>
            <button className="btn-primary flex-1" disabled={!slot || act.isPending} onClick={() => act.mutate('reschedule')}>Pindahkan</button>
          </div>
        </>
      )}
      {mode === 'cancel' && (
        <div className="space-y-2 rounded-xl bg-red-50 p-3 text-sm">
          <p>Batalkan jadwal ini?</p>
          <div className="flex gap-2">
            <button className="btn-ghost flex-1" onClick={() => setMode('view')}>Tidak</button>
            <button className="btn-danger flex-1" disabled={act.isPending} onClick={() => act.mutate('cancel')}>Ya, batalkan</button>
          </div>
        </div>
      )}
    </Shell>
  );
}

function Book({ path }: { path: string }) {
  const q = useQuery({ queryKey: ['book-page', path], queryFn: () => api<PageInfo>(path), retry: false });
  const [tz, setTz] = useState(browserZone);
  const [slot, setSlot] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', phone: '', email: '', address: '', notes: '', website: '' });
  const [done, setDone] = useState<PublicBooking | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const generic = path.startsWith('/book/event/');
  const submit = useMutation({
    mutationFn: () => api<PublicBooking>(path, { method: 'POST', body: { start: slot, timezone: tz, notes: form.notes || undefined, address: form.address || undefined, ...(generic ? { name: form.name, phone: form.phone || undefined, email: form.email, website: form.website } : {}) } }),
    onSuccess: setDone,
    onError: (e) => {
      toastError(e);
      if (e instanceof ApiError && e.status === 409) setSlot(null);
    },
  });
  if (q.error) return <Shell><p role="alert" className="text-center text-slate-600">{q.error.message}</p></Shell>;
  if (!q.data) return <Shell><PageSkeleton cards={0} /></Shell>;
  const { type, greeting, needsAddress, booking } = q.data;
  if (done || booking) return <Manage token={(done ?? booking)!.manageToken} initial={done ?? booking!} />;
  const ready = !!slot && (!generic || (form.name.trim().length > 1 && (form.phone.trim() || form.email.trim()) && (type.kind === 'online' || form.address.trim())));
  return (
    <Shell business={type.business}>
      <div>
        {greeting && <p className="text-sm text-slate-500">Halo {greeting} 👋</p>}
        <h1 className="text-xl font-semibold">{type.name}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-3 text-sm text-slate-500">
          <span className="flex items-center gap-1"><Clock size={14} /> {type.durationMin} menit</span>
          <span className="flex items-center gap-1">{type.kind === 'online' ? <><Video size={14} /> Online</> : <><MapPin size={14} /> Di lokasi Anda</>}</span>
        </p>
        {type.description && <p className="mt-2 whitespace-pre-wrap text-sm">{type.description}</p>}
      </div>
      <ZoneSelect value={tz} onChange={setTz} />
      <Slots path={path} tz={tz} horizonDays={type.horizonDays} value={slot} onChange={setSlot} />
      {slot && (
        <form className="space-y-3 border-t border-slate-100 pt-3" onSubmit={(e) => (e.preventDefault(), ready && submit.mutate())}>
          <p className="text-sm font-medium">{formatWhen(Date.parse(slot), tz)}</p>
          {generic && (
            <>
              <div><label className="label" htmlFor="b-name">Nama</label><input id="b-name" className="input" autoComplete="name" required value={form.name} onChange={set('name')} /></div>
              <div><label className="label" htmlFor="b-phone">Nomor WhatsApp</label><input id="b-phone" className="input" inputMode="tel" autoComplete="tel" value={form.phone} onChange={set('phone')} /></div>
              <div><label className="label" htmlFor="b-email">Email (opsional bila nomor diisi)</label><input id="b-email" className="input" type="email" autoComplete="email" value={form.email} onChange={set('email')} /></div>
              {/* Jebakan bot: disembunyikan dari manusia & pembaca layar */}
              <input aria-hidden="true" tabIndex={-1} autoComplete="off" className="absolute -left-[9999px] h-0 w-0" value={form.website} onChange={set('website')} />
            </>
          )}
          {needsAddress && <div><label className="label" htmlFor="b-address">Alamat kunjungan</label><textarea id="b-address" className="input" rows={2} value={form.address} onChange={set('address')} /></div>}
          <div><label className="label" htmlFor="b-notes">Ada yang perlu kami siapkan? (opsional)</label><textarea id="b-notes" className="input" rows={2} maxLength={1000} value={form.notes} onChange={set('notes')} /></div>
          <button className="btn-primary w-full" disabled={!ready || submit.isPending}>{submit.isPending ? 'Memproses…' : 'Konfirmasi jadwal'}</button>
        </form>
      )}
    </Shell>
  );
}

export function BookingPublicPage() {
  const [, , kind, token] = location.pathname.split('/');
  if (!token) return <Shell><p className="text-center text-slate-500">Tautan tidak lengkap.</p></Shell>;
  const t = encodeURIComponent(token);
  if (kind === 'm') return <Manage token={t} />;
  if (kind === 't') return <Book path={`/book/link/${t}`} />;
  if (kind === 'e') return <Book path={`/book/event/${t}`} />;
  return <Shell><p className="text-center text-slate-500">Halaman tidak ditemukan.</p></Shell>;
}
