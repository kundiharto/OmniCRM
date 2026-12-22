import { useQuery } from '@tanstack/react-query';
import { CalendarDays, RefreshCw, Settings2, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { NavLink, Route, Routes, useSearchParams } from 'react-router-dom';
import { BookingDetailModal, NewBookingModal } from '../components/calendar/BookingModals';
import { CalendarView } from '../components/calendar/CalendarView';
import { EventTypes } from '../components/calendar/EventTypes';
import { SyncSettings } from '../components/calendar/SyncSettings';
import { TeamView } from '../components/calendar/TeamView';
import type { CalendarOptions } from '../components/calendar/types';
import { api, can, type Me } from '../lib/api';

export function CalendarPage({ me }: { me: Me }) {
  const [search, setSearch] = useSearchParams();
  const linked = search.get('booking');
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (!linked) return;
    setOpen(linked);
    setSearch((p) => (p.delete('booking'), p), { replace: true });
  }, [linked, setSearch]);
  const options = useQuery({ queryKey: ['calendar', 'options'], queryFn: () => api<CalendarOptions>('/calendar/options'), enabled: can(me, 'calendar.view') });
  if (!can(me, 'calendar.view')) return <p className="p-6 text-sm text-slate-500">Anda tidak punya akses ke Kalender.</p>;
  const tab = ({ isActive }: { isActive: boolean }) => `nav-item ${isActive ? 'nav-item-on' : 'nav-item-off'}`;
  return (
    <div className="module">
      <aside className="subnav">
        <h2 className="mb-2 px-2 text-sm font-semibold text-slate-500">Kalender</h2>
        <NavLink end to="/calendar" className={tab}><CalendarDays size={16} /> Jadwal</NavLink>
        {can(me, 'calendar.team') && <NavLink to="/calendar/team" className={tab}><Users size={16} /> Tim</NavLink>}
        <NavLink to="/calendar/types" className={tab}><Settings2 size={16} /> Jenis acara</NavLink>
        {can(me, 'calendar.sync') && <NavLink to="/calendar/sync" className={tab}><RefreshCw size={16} /> Sinkronisasi</NavLink>}
      </aside>
      <div className="module-body">
        <div className="page">
          <Routes>
            <Route index element={<CalendarView me={me} users={options.data?.users ?? []} onOpen={setOpen} onNew={() => setCreating(true)} />} />
            <Route path="team" element={<TeamView me={me} onOpen={setOpen} onNew={() => setCreating(true)} />} />
            <Route path="types" element={<EventTypes me={me} options={options.data} />} />
            <Route path="sync" element={<SyncSettings />} />
          </Routes>
        </div>
      </div>
      {open && <BookingDetailModal key={open} id={open} me={me} onClose={() => setOpen(null)} />}
      {creating && <NewBookingModal onClose={() => setCreating(false)} onCreated={setOpen} />}
    </div>
  );
}
