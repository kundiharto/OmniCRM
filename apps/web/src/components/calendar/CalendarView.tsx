/** Unified Command Calendar: harian, mingguan, bulanan, dengan sakelar lapisan. */
import { useQuery } from '@tanstack/react-query';
import { Cake, ChevronLeft, ChevronRight, ListTodo, PlaneTakeoff, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { addDays, formatTime, localDate, weekdayOf, zonedToUtc } from '@omni/shared';
import { api, can, type Me } from '../../lib/api';
import { toastError } from '../../lib/store';
import { useIsPhone } from '../layout';
import { useCalendarRefresh } from './BookingModals';
import { myZone, type BookingRow } from './types';

type Mode = 'day' | 'week' | 'month';
interface Events {
  bookings: BookingRow[];
  tasks: { id: string; title: string; dueAt: string | null; scheduledStart: string | null; scheduledEnd: string | null; status: string; assigneeName: string | null }[];
  occasions: { contactId: string; name: string | null; date: string; kind: 'birthday' | 'anniversary' }[];
}
interface Item {
  key: string;
  start: number;
  end: number;
  label: string;
  tone: string;
  open?: () => void;
  to?: string;
}

const LAYERS = [
  { key: 'bookings', label: 'Jadwal booking', dot: 'bg-indigo-500' },
  { key: 'tasks', label: 'Tenggat Smart Task', dot: 'bg-amber-500' },
  { key: 'occasions', label: 'Ulang tahun / anniversary VIP', dot: 'bg-pink-500' },
] as const;
const TONE: Record<BookingRow['status'], string> = {
  confirmed: 'tone-indigo',
  completed: 'tone-emerald',
  no_show: 'tone-red',
  cancelled: 'tone-slate line-through',
};
const HOUR_PX = 44;
const label = (date: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', ...opts }).format(new Date(`${date}T00:00:00Z`));
const monday = (date: string) => addDays(date, -((weekdayOf(date) + 6) % 7));

function TravelSuggestions() {
  const tz = myZone();
  const q = useQuery({ queryKey: ['calendar', 'travel'], queryFn: () => api<{ id: string; start: string; end: string }[]>('/calendar/travel-suggestions') });
  const refresh = useCalendarRefresh();
  const act = (id: string, action: 'add' | 'dismiss') => api(`/calendar/travel-suggestions/${id}`, { body: { action, bufferMin: 120 } }).then(refresh, toastError);
  return (
    <>
      {q.data?.map((s) => (
        <div key={s.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm">
          <PlaneTakeoff size={16} className="text-sky-600" />
          <span className="min-w-0 flex-1">Ada perjalanan {label(localDate(Date.parse(s.start), tz), { day: 'numeric', month: 'short' })} {formatTime(Date.parse(s.start), tz)}–{formatTime(Date.parse(s.end), tz)}. Tambah jeda 2 jam sebelum & sesudah untuk acara tatap muka?</span>
          <button className="btn-primary" onClick={() => act(s.id, 'add')}>Tambah jeda</button>
          <button className="btn-ghost" onClick={() => act(s.id, 'dismiss')}>Abaikan</button>
        </div>
      ))}
    </>
  );
}

export function CalendarView({ me, users, onOpen, onNew }: { me: Me; users: { id: string; name: string }[]; onOpen: (id: string) => void; onNew: () => void }) {
  const tz = myZone();
  const phone = useIsPhone();
  const [mode, setMode] = useState<Mode>(phone ? 'day' : 'week');
  const [date, setDate] = useState(() => localDate(Date.now(), tz));
  const [userId, setUserId] = useState('');
  const [layers, setLayers] = useState<string[]>(() => JSON.parse(localStorage.getItem('omni.calendar.layers') ?? '["bookings","tasks","occasions"]') as string[]);
  const toggle = (k: string) => {
    const next = layers.includes(k) ? layers.filter((x) => x !== k) : [...layers, k];
    localStorage.setItem('omni.calendar.layers', JSON.stringify(next));
    setLayers(next);
  };

  const first = mode === 'day' ? date : mode === 'week' ? monday(date) : monday(`${date.slice(0, 7)}-01`);
  const count = mode === 'day' ? 1 : mode === 'week' ? 7 : 42;
  const days = Array.from({ length: count }, (_, i) => addDays(first, i));
  const from = new Date(zonedToUtc(first, '00:00', tz)).toISOString();
  const to = new Date(zonedToUtc(addDays(first, count), '00:00', tz)).toISOString();
  const q = useQuery({
    queryKey: ['calendar', 'events', from, to, layers.join(), userId],
    queryFn: () => api<Events>(`/calendar/events?from=${from}&to=${to}&layers=${layers.join(',') || 'none'}${userId ? `&userId=${userId}` : ''}`),
    refetchInterval: 60_000,
  });

  const step = (dir: 1 | -1) => {
    if (mode !== 'month') return setDate(addDays(date, dir * (mode === 'week' ? 7 : 1)));
    const [y, m] = date.split('-').map(Number) as [number, number];
    setDate(new Date(Date.UTC(y, m - 1 + dir, 1)).toISOString().slice(0, 10));
  };

  const timed = new Map<string, Item[]>();
  const allDay = new Map<string, Item[]>();
  const put = (map: Map<string, Item[]>, d: string, item: Item) => map.set(d, [...(map.get(d) ?? []), item]);
  for (const b of q.data?.bookings ?? []) {
    const start = Date.parse(b.startsAt);
    put(timed, localDate(start, tz), { key: b.id, start, end: Date.parse(b.endsAt), label: `${b.pendingChange ? '⚠ ' : ''}${b.title} · ${b.contactName ?? ''}`, tone: TONE[b.status], open: () => onOpen(b.id) });
  }
  for (const t of q.data?.tasks ?? []) {
    const tone = `border-amber-300 bg-amber-50 text-amber-900 ${t.status === 'done' ? 'line-through opacity-60' : ''}`;
    if (t.scheduledStart) put(timed, localDate(Date.parse(t.scheduledStart), tz), { key: t.id, start: Date.parse(t.scheduledStart), end: Date.parse(t.scheduledEnd!), label: t.title, tone, to: `/tasks?id=${t.id}` });
    else if (t.dueAt) put(allDay, localDate(Date.parse(t.dueAt), tz), { key: t.id, start: Date.parse(t.dueAt), end: Date.parse(t.dueAt), label: `${formatTime(Date.parse(t.dueAt), tz)} ${t.title}`, tone, to: `/tasks?id=${t.id}` });
  }
  for (const o of q.data?.occasions ?? []) {
    put(allDay, o.date, { key: `${o.contactId}${o.kind}${o.date}`, start: 0, end: 0, label: `${o.kind === 'birthday' ? '🎂' : '🎉'} ${o.name ?? 'Kontak'}`, tone: 'border-pink-300 bg-pink-50 text-pink-900', to: `/contacts?id=${o.contactId}` });
  }

  const chip = (it: Item, className = '', style?: React.CSSProperties, text = it.label) =>
    it.to ? (
      <Link key={it.key} to={it.to} title={it.label} style={style} className={`block overflow-hidden rounded border px-1 text-left text-xs ${it.tone} ${className}`}>{text}</Link>
    ) : (
      <button key={it.key} type="button" onClick={it.open} title={it.label} style={style} className={`block overflow-hidden rounded border px-1 text-left text-xs ${it.tone} ${className}`}>{text}</button>
    );

  const title = mode === 'day' ? label(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : mode === 'week' ? `${label(first, { day: 'numeric', month: 'short' })} – ${label(addDays(first, 6), { day: 'numeric', month: 'short', year: 'numeric' })}` : label(date, { month: 'long', year: 'numeric' });
  const today = localDate(Date.now(), tz);

  const minutes = (ms: number, day: string) => (ms - zonedToUtc(day, '00:00', tz)) / 60_000;
  const shown = days.flatMap((d) => (timed.get(d) ?? []).map((i) => ({ i, d })));
  const startHour = Math.max(0, Math.min(8, ...shown.map(({ i, d }) => Math.floor(minutes(i.start, d) / 60))));
  const endHour = Math.min(24, Math.max(18, ...shown.map(({ i, d }) => Math.ceil(minutes(i.end, d) / 60))));

  /** Acara yang bertumpuk dibagi ke lajur berdampingan. */
  const lanes = (items: Item[]) => {
    const ends: number[] = [];
    const placed = [...items].sort((a, b) => a.start - b.start).map((i) => {
      let lane = ends.findIndex((e) => e <= i.start);
      if (lane < 0) lane = ends.length;
      ends[lane] = i.end;
      return { i, lane };
    });
    return { placed, total: Math.max(1, ends.length) };
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn-outline p-2" onClick={() => step(-1)} aria-label="Sebelumnya"><ChevronLeft size={16} /></button>
        <button className="btn-outline" onClick={() => setDate(today)}>Hari ini</button>
        <button className="btn-outline p-2" onClick={() => step(1)} aria-label="Berikutnya"><ChevronRight size={16} /></button>
        <h2 className="min-w-48 flex-1 font-semibold">{title}</h2>
        <div className="flex rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="Tampilan">
          {([['day', 'Hari'], ['week', 'Minggu'], ['month', 'Bulan']] as const).map(([k, l]) => (
            <button key={k} aria-pressed={mode === k} onClick={() => setMode(k)} className={`rounded-md px-2.5 py-1 text-sm ${mode === k ? 'chip-on' : 'text-slate-600 hover:bg-slate-50'}`}>{l}</button>
          ))}
        </div>
        <select className="input w-auto" aria-label="Anggota tim" value={userId} onChange={(e) => setUserId(e.target.value)}>
          <option value="">Semua yang boleh dilihat</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.id === me.id ? `${u.name} (saya)` : u.name}</option>)}
        </select>
        {can(me, 'calendar.book') && <button className="btn-primary" onClick={onNew}><Plus size={14} /> Booking</button>}
      </div>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <legend className="sr-only">Lapisan</legend>
        {LAYERS.map((l) => (
          <label key={l.key} className="flex items-center gap-1.5">
            <input type="checkbox" checked={layers.includes(l.key)} onChange={() => toggle(l.key)} />
            <span className={`h-2 w-2 rounded-full ${l.dot}`} /> {l.label}
          </label>
        ))}
      </fieldset>
      <TravelSuggestions />
      {q.error && <p role="alert" className="text-sm text-red-600">{q.error.message}</p>}
      {q.isLoading && <div role="status" aria-label="Memuat" className="skeleton h-1.5 w-full" />}

      {mode === 'month' ? (
        <div className="overflow-x-auto">
          <div className="grid min-w-[40rem] grid-cols-7 overflow-hidden rounded-xl border border-slate-200 bg-slate-200 gap-px">
            {days.slice(0, 7).map((d) => <div key={d} className="bg-slate-50 px-2 py-1 text-xs font-medium text-slate-500">{label(d, { weekday: 'short' })}</div>)}
            {days.map((d) => {
              const items = [...(allDay.get(d) ?? []), ...(timed.get(d) ?? []).sort((a, b) => a.start - b.start)];
              return (
                <div key={d} className={`min-h-24 space-y-0.5 p-1 ${d.slice(0, 7) === date.slice(0, 7) ? 'bg-white' : 'bg-slate-50'}`}>
                  <button className={`flex h-6 w-6 items-center justify-center rounded-full text-xs ${d === today ? 'bg-indigo-600 text-white' : 'text-slate-500 hover:bg-slate-100'}`} onClick={() => (setDate(d), setMode('day'))} aria-label={`Buka ${label(d, { day: 'numeric', month: 'long' })}`}>{Number(d.slice(8))}</button>
                  {items.slice(0, 3).map((i) => chip(i, 'w-full truncate', undefined, i.start && timed.get(d)?.includes(i) ? `${formatTime(i.start, tz)} ${i.label}` : i.label))}
                  {items.length > 3 && <button className="text-xs text-indigo-600" onClick={() => (setDate(d), setMode('day'))}>+{items.length - 3} lagi</button>}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <div className={mode === 'week' ? 'min-w-[48rem]' : ''}>
            <div className="grid border-b border-slate-200" style={{ gridTemplateColumns: `3rem repeat(${count}, minmax(0, 1fr))` }}>
              <div />
              {days.map((d) => (
                <div key={d} className="min-w-0 space-y-0.5 border-l border-slate-100 p-1">
                  <p className={`text-xs font-medium ${d === today ? 'text-indigo-600' : 'text-slate-500'}`}>{label(d, { weekday: 'short', day: 'numeric' })}</p>
                  {(allDay.get(d) ?? []).map((i) => chip(i, 'w-full truncate'))}
                </div>
              ))}
            </div>
            <div className="grid" style={{ gridTemplateColumns: `3rem repeat(${count}, minmax(0, 1fr))` }}>
              <div>
                {Array.from({ length: endHour - startHour }, (_, h) => <div key={h} style={{ height: HOUR_PX }} className="pr-1 text-right text-[11px] text-slate-400">{String(startHour + h).padStart(2, '0')}.00</div>)}
              </div>
              {days.map((d) => {
                const { placed, total } = lanes(timed.get(d) ?? []);
                return (
                  <div key={d} className="relative border-l border-slate-100" style={{ height: (endHour - startHour) * HOUR_PX, backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR_PX - 1}px, #f1f5f9 ${HOUR_PX - 1}px, #f1f5f9 ${HOUR_PX}px)` }}>
                    {placed.map(({ i, lane }) =>
                      chip(i, '!absolute leading-tight', { top: ((minutes(i.start, d) - startHour * 60) / 60) * HOUR_PX, height: Math.max(20, ((i.end - i.start) / 3600_000) * HOUR_PX - 2), left: `${(lane / total) * 100}%`, width: `calc(${100 / total}% - 2px)` }, `${formatTime(i.start, tz)} ${i.label}`),
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      <p className="flex flex-wrap gap-3 text-xs text-slate-400"><span>Zona: {tz}</span><span className="flex items-center gap-1"><ListTodo size={12} /> tenggat di baris atas</span><span className="flex items-center gap-1"><Cake size={12} /> hanya kontak VIP</span></p>
    </div>
  );
}
