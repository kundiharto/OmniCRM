import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { formatTime, localDate } from '@omni/shared';
import { HintActions, type UiAction } from '../ActionHint';

const dayName = (date: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', ...opts }).format(new Date(`${date}T00:00:00Z`));

/** Pilih tanggal lalu jam. `slots` = waktu mulai (ISO); ditampilkan menurut zona `tz`. */
export function SlotPicker({ slots, recommended = [], tz, value, onChange, emptyActions }: { emptyActions?: UiAction[]; slots: string[]; recommended?: string[]; tz: string; value: string | null; onChange: (v: string) => void }) {
  const days = new Map<string, string[]>();
  for (const s of slots) {
    const d = localDate(Date.parse(s), tz);
    days.set(d, [...(days.get(d) ?? []), s]);
  }
  const [picked, setPicked] = useState<string | null>(null);
  const day = picked && days.has(picked) ? picked : value && days.has(localDate(Date.parse(value), tz)) ? localDate(Date.parse(value), tz) : ([...days.keys()][0] ?? null);
  const best = new Set(recommended);
  // `emptyActions` hanya diisi di layar staf — halaman booking publik tidak memuat data akun
  if (!days.size) return <div className="rounded-lg bg-slate-50 p-4 text-center text-sm text-slate-500">Tidak ada jadwal kosong pada rentang ini.{emptyActions && <HintActions actions={emptyActions} className="mt-2 justify-center" />}</div>;
  return (
    <div className="space-y-3">
      <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1" role="listbox" aria-label="Tanggal tersedia">
        {[...days.keys()].map((d) => (
          <button key={d} type="button" role="option" aria-selected={d === day} onClick={() => setPicked(d)} className={`min-w-16 shrink-0 rounded-xl border px-2 py-1.5 text-center ${d === day ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
            <span className="block text-[11px] opacity-80">{dayName(d, { weekday: 'short' })}</span>
            <span className="block text-sm font-semibold">{dayName(d, { day: 'numeric', month: 'short' })}</span>
            {days.get(d)!.some((s) => best.has(s)) && <span className="block text-[10px]">★ searea</span>}
          </button>
        ))}
      </div>
      <div className="scroll-thin grid max-h-56 grid-cols-3 gap-1.5 overflow-y-auto sm:grid-cols-4">
        {(day ? days.get(day)! : []).map((s) => (
          <button key={s} type="button" aria-pressed={s === value} onClick={() => onChange(s)} className={`flex min-h-10 items-center justify-center gap-1 rounded-lg border text-sm font-medium ${s === value ? 'border-indigo-600 bg-indigo-50 text-indigo-700 ring-2 ring-indigo-200' : best.has(s) ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
            {best.has(s) && <Sparkles size={12} className="text-amber-500" aria-label="Disarankan: searea" />}
            {formatTime(Date.parse(s), tz)}
          </button>
        ))}
      </div>
    </div>
  );
}
