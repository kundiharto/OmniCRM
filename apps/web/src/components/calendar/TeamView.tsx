/** Jadwal seluruh anggota tim berdampingan, untuk mengatur jadwal mendadak. */
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { addDays, formatTime, localDate, weekdayOf, zonedToUtc, type WorkHours } from '@omni/shared';
import { api, can, type Me } from '../../lib/api';
import { myZone } from './types';
import { ListSkeleton } from '../ui';

interface Member {
  id: string;
  name: string;
  hours: WorkHours;
  items: { kind: 'booking' | 'task' | 'external'; id: string | null; label: string; start: string; end: string }[];
}
const TONE = { booking: 'tone-indigo', task: 'tone-amber', external: 'tone-slate' };
const START = 6;
const END = 22;

export function TeamView({ me, onOpen, onNew }: { me: Me; onOpen: (id: string) => void; onNew: () => void }) {
  const tz = myZone();
  const [date, setDate] = useState(() => localDate(Date.now(), tz));
  const dayStart = zonedToUtc(date, '00:00', tz);
  const from = new Date(dayStart).toISOString();
  const to = new Date(zonedToUtc(addDays(date, 1), '00:00', tz)).toISOString();
  const q = useQuery({ queryKey: ['calendar', 'team', from], queryFn: () => api<Member[]>(`/calendar/team?from=${from}&to=${to}`), refetchInterval: 60_000 });
  const pct = (ms: number) => Math.min(100, Math.max(0, (((ms - dayStart) / 3600_000 - START) / (END - START)) * 100));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn-outline p-2" onClick={() => setDate(addDays(date, -1))} aria-label="Hari sebelumnya"><ChevronLeft size={16} /></button>
        <input type="date" className="input w-auto" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Tanggal" />
        <button className="btn-outline p-2" onClick={() => setDate(addDays(date, 1))} aria-label="Hari berikutnya"><ChevronRight size={16} /></button>
        <span className="flex-1 text-xs text-slate-500">Biru = booking · kuning = tugas berjam · abu = kalender eksternal</span>
        {can(me, 'calendar.book') && <button className="btn-primary" onClick={onNew}><Plus size={14} /> Booking</button>}
      </div>
      {q.error && <p role="alert" className="text-sm text-red-600">{q.error.message}</p>}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <div className="min-w-[44rem]">
          <div className="flex border-b border-slate-200 text-[11px] text-slate-400">
            <div className="w-36 shrink-0" />
            <div className="relative h-6 flex-1">
              {Array.from({ length: (END - START) / 2 }, (_, i) => <span key={i} className="absolute top-1" style={{ left: `${((i * 2) / (END - START)) * 100}%` }}>{String(START + i * 2).padStart(2, '0')}.00</span>)}
            </div>
          </div>
          {q.isLoading && <ListSkeleton rows={4} />}
          {q.data?.map((m) => {
            const span = m.hours.days[String(weekdayOf(date))];
            return (
              <div key={m.id} className="flex border-b border-slate-100 last:border-0">
                <div className="w-36 shrink-0 truncate px-3 py-2 text-sm font-medium">{m.name}{!span && <span className="block text-xs font-normal text-slate-400">libur</span>}</div>
                <div className="relative min-h-11 flex-1 bg-slate-100">
                  {span && (() => {
                    const a = pct(zonedToUtc(date, span[0], m.hours.timezone));
                    const b = pct(zonedToUtc(date, span[1], m.hours.timezone));
                    return <div className="absolute inset-y-0 bg-white" style={{ left: `${a}%`, width: `${b - a}%` }} />;
                  })()}
                  {m.items.map((it, i) => {
                    const a = pct(Date.parse(it.start));
                    const w = Math.max(1.5, pct(Date.parse(it.end)) - a);
                    const text = `${formatTime(Date.parse(it.start), tz)}–${formatTime(Date.parse(it.end), tz)} ${it.label}`;
                    return (
                      <button key={i} type="button" title={text} aria-label={`${m.name}: ${text}`} disabled={!it.id} onClick={() => it.id && onOpen(it.id)} className={`absolute inset-y-1 !min-h-0 !min-w-0 overflow-hidden whitespace-nowrap rounded px-1 text-left text-[11px] ${TONE[it.kind]}`} style={{ left: `${a}%`, width: `${w}%` }}>
                        {it.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <p className="text-xs text-slate-400">Latar putih = jam kerja. Detail acara pribadi tidak pernah disimpan.</p>
    </div>
  );
}
