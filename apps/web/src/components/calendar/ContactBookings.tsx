/** Jadwal & titik lokasi di profil Smart Contact. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, MapPin } from 'lucide-react';
import { useState } from 'react';
import { BOOKING_STATUS, formatWhen } from '@omni/shared';
import { api, can, type Me } from '../../lib/api';
import { toastError, useUi } from '../../lib/store';
import { BookingDetailModal, NewBookingModal } from './BookingModals';
import { myZone, type BookingRow } from './types';

export function ContactBookings({ contactId, contactName, conversationId }: { contactId: string; contactName: string; conversationId?: string }) {
  const me = useQueryClient().getQueryData<Me>(['me']);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useQuery({ queryKey: ['calendar', 'contact', contactId], queryFn: () => api<BookingRow[]>(`/calendar/contacts/${contactId}/bookings`), enabled: can(me, 'calendar.view') });
  if (!me || !can(me, 'calendar.view')) return null;
  return (
    <section className="border-b border-slate-100 px-5 py-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Jadwal</h4>
        {can(me, 'calendar.book') && <button className="flex min-h-8 items-center gap-1 text-xs font-medium text-indigo-600" onClick={() => setCreating(true)}><CalendarPlus size={13} /> Buat booking</button>}
      </div>
      <ul className="space-y-1">
        {list.data?.slice(0, 5).map((b) => (
          <li key={b.id}>
            <button className={`w-full rounded-lg bg-slate-50 px-2.5 py-1.5 text-left text-xs hover:bg-slate-100 ${b.status === 'cancelled' ? 'text-slate-400 line-through' : ''}`} onClick={() => setOpen(b.id)}>
              <span className="block font-medium">{b.title}</span>
              <span className="text-slate-500">{formatWhen(Date.parse(b.startsAt), myZone())} · {BOOKING_STATUS[b.status]}</span>
            </button>
          </li>
        ))}
        {list.data?.length === 0 && <li className="text-xs text-slate-400">Belum ada jadwal</li>}
      </ul>
      {can(me, 'contacts.edit') && <LocationPoint contactId={contactId} />}
      {open && <BookingDetailModal id={open} me={me} onClose={() => setOpen(null)} />}
      {creating && <NewBookingModal contact={{ id: contactId, name: contactName }} conversationId={conversationId} onClose={() => setCreating(false)} />}
    </section>
  );
}

/** Titik koordinat untuk tautan navigasi — ditempel dari Google/Apple Maps. */
function LocationPoint({ contactId }: { contactId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['contact', contactId, 'location'], queryFn: () => api<{ latitude: number | null; longitude: number | null; maps: { google: string; apple: string } | null }>(`/calendar/contacts/${contactId}/location`), retry: false });
  const [point, setPoint] = useState<string | null>(null);
  const save = () =>
    api(`/calendar/contacts/${contactId}/location`, { method: 'PUT', body: { point: point ?? '' } }).then(() => {
      setPoint(null);
      useUi.getState().toast('Titik lokasi disimpan', 'info');
      void qc.invalidateQueries({ queryKey: ['contact', contactId, 'location'] });
    }, toastError);
  const has = q.data?.latitude != null;
  return (
    <div className="mt-2 text-xs">
      {point === null ? (
        <p className="flex flex-wrap items-center gap-2 text-slate-500">
          <MapPin size={12} />
          {has ? `${q.data!.latitude}, ${q.data!.longitude}` : 'Titik lokasi belum diisi'}
          {q.data?.maps && <a className="text-indigo-600 underline" href={q.data.maps.google} target="_blank" rel="noreferrer">Maps</a>}
          <button className="text-indigo-600" onClick={() => setPoint(has ? `${q.data!.latitude}, ${q.data!.longitude}` : '')}>{has ? 'Ubah' : 'Isi'}</button>
        </p>
      ) : (
        <div className="flex gap-1.5">
          <input className="input" autoFocus aria-label="Titik lokasi" placeholder="Tempel tautan Maps atau -6.9, 107.6" value={point} onChange={(e) => setPoint(e.target.value)} />
          <button className="btn-outline shrink-0" onClick={save}>Simpan</button>
          <button className="btn-ghost shrink-0" onClick={() => setPoint(null)}>Batal</button>
        </div>
      )}
    </div>
  );
}
