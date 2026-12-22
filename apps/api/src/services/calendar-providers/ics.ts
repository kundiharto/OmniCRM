/** Pembaca VEVENT secukupnya untuk menentukan waktu sibuk (CalDAV). */
import { addDays, icsStamp, isTimeZone, weekdayOf, zonedToUtc } from '@omni/shared';
import type { ExternalEvent } from './types.ts';

interface Prop {
  params: Record<string, string>;
  value: string;
}
type Component = Record<string, Prop[]>;

export function parseVevents(text: string): Component[] {
  const lines = text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const out: Component[] = [];
  let current: Component | null = null;
  let nested = 0;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') current = {};
    else if (line === 'END:VEVENT') {
      if (current) out.push(current);
      current = null;
    } else if (current && line.startsWith('BEGIN:')) nested++;
    else if (current && line.startsWith('END:')) nested--;
    else if (current && !nested) {
      const m = /^([A-Za-z0-9-]+)((?:;[^;:=]+=(?:"[^"]*"|[^;:]*))*):(.*)$/.exec(line);
      if (!m) continue;
      const params = Object.fromEntries([...m[2]!.matchAll(/;([^;:=]+)=("[^"]*"|[^;:]*)/g)].map((p) => [p[1]!.toUpperCase(), p[2]!.replace(/^"|"$/g, '')]));
      (current[m[1]!.toUpperCase()] ??= []).push({ params, value: m[3]! });
    }
  }
  return out;
}

interface Moment {
  date: string;
  time: string;
  tz: string;
  allDay: boolean;
}
function moment(value: string, params: Record<string, string>, userTz: string): Moment | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(value.trim());
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (!m[4]) return { date, time: '00:00', tz: userTz, allDay: true };
  const tz = m[7] ? 'UTC' : isTimeZone(params.TZID) ? params.TZID! : userTz;
  return { date, time: `${m[4]}:${m[5]}`, tz, allDay: false };
}
const utc = (m: Moment, date = m.date) => zonedToUtc(date, m.time, m.tz);

function durationMs(v: string) {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  return m ? (((Number(m[1] ?? 0) * 7 + Number(m[2] ?? 0)) * 24 + Number(m[3] ?? 0)) * 60 + Number(m[4] ?? 0)) * 60_000 + Number(m[5] ?? 0) * 1000 : 0;
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const pad = (n: number) => String(n).padStart(2, '0');
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function monthDays(y: number, m: number, byDay: string[], byMonthDay: number[], fallback: number) {
  const total = daysInMonth(y, m);
  const all = Array.from({ length: total }, (_, i) => `${y}-${pad(m)}-${pad(i + 1)}`);
  if (byDay.length) {
    return byDay.flatMap((spec) => {
      const x = /^([+-]?\d+)?([A-Z]{2})$/.exec(spec);
      if (!x) return [];
      const matches = all.filter((d) => WEEKDAYS[weekdayOf(d)] === x[2]);
      if (!x[1]) return matches;
      const n = Number(x[1]);
      const hit = matches[n > 0 ? n - 1 : matches.length + n];
      return hit ? [hit] : [];
    });
  }
  return (byMonthDay.length ? byMonthDay : [fallback]).flatMap((n) => {
    const day = n > 0 ? n : total + 1 + n;
    return day >= 1 && day <= total ? [all[day - 1]!] : [];
  });
}

/** Waktu mulai tiap kejadian RRULE sampai `to` (DAILY/WEEKLY/MONTHLY/YEARLY). */
export function expandRule(rule: string, first: { date: string; time: string; tz: string; allDay: boolean }, to: number) {
  const r = Object.fromEntries(rule.split(';').map((p) => p.split('=') as [string, string]));
  const interval = Math.max(1, Number(r.INTERVAL ?? 1));
  const count = r.COUNT ? Number(r.COUNT) : Infinity;
  const until = r.UNTIL ? moment(r.UNTIL, {}, first.tz) : null;
  const untilMs = until ? utc(until) + (until.allDay ? 86400_000 - 1 : 0) : Infinity;
  const byDay = r.BYDAY?.split(',') ?? [];
  const byMonthDay = r.BYMONTHDAY?.split(',').map(Number) ?? [];
  const byMonth = r.BYMONTH?.split(',').map(Number) ?? [];
  const [y0, m0, d0] = first.date.split('-').map(Number) as [number, number, number];
  const weekStart = addDays(first.date, -((weekdayOf(first.date) + 6) % 7));
  const out: number[] = [];
  let seen = 0;
  for (let k = 0; k < 20_000 && seen < count; k++) {
    let dates: string[];
    let periodStart: string;
    if (r.FREQ === 'DAILY') {
      periodStart = addDays(first.date, k * interval);
      dates = !byDay.length || byDay.includes(WEEKDAYS[weekdayOf(periodStart)]!) ? [periodStart] : [];
    } else if (r.FREQ === 'WEEKLY') {
      periodStart = addDays(weekStart, k * interval * 7);
      const wanted = byDay.length ? byDay : [WEEKDAYS[weekdayOf(first.date)]!];
      dates = Array.from({ length: 7 }, (_, i) => addDays(periodStart, i)).filter((d) => wanted.includes(WEEKDAYS[weekdayOf(d)]!));
    } else if (r.FREQ === 'MONTHLY') {
      const total = m0 - 1 + k * interval;
      const y = y0 + Math.floor(total / 12);
      const m = (total % 12) + 1;
      periodStart = `${y}-${pad(m)}-01`;
      dates = monthDays(y, m, byDay, byMonthDay, d0);
    } else if (r.FREQ === 'YEARLY') {
      const y = y0 + k * interval;
      periodStart = `${y}-01-01`;
      dates = (byMonth.length ? byMonth : [m0]).flatMap((m) => monthDays(y, m, byDay, byMonthDay, d0));
    } else return [utc(first)];
    if (zonedToUtc(periodStart, '00:00', first.tz) > to) break;
    for (const date of [...new Set(dates)].sort()) {
      if (date < first.date) continue;
      const at = utc(first, date);
      if (at > untilMs || seen >= count) return out;
      seen++;
      if (at <= to) out.push(at);
    }
  }
  return out;
}

function statusOf(c: Component): ExternalEvent['status'] {
  const ms = c['X-MICROSOFT-CDO-BUSYSTATUS']?.[0]?.value.toUpperCase();
  if (ms === 'OOF') return 'oof';
  if (ms === 'FREE' || ms === 'WORKINGELSEWHERE') return 'free';
  if (c.TRANSP?.[0]?.value.toUpperCase() === 'TRANSPARENT') return 'free';
  return c.STATUS?.[0]?.value.toUpperCase() === 'TENTATIVE' ? 'tentative' : 'busy';
}

const text = (v: string | undefined) => v?.replace(/\\n/gi, '\n').replace(/\\([;,\\])/g, '$1') ?? null;

/** Kejadian dalam rentang dari satu berkas .ics (satu UID, beserta pengecualiannya). */
export function eventsFromIcs(ics: string, resourceId: string, from: number, to: number, userTz: string): ExternalEvent[] {
  const parts = parseVevents(ics);
  const overridden = new Set<number>();
  for (const c of parts) {
    const rid = c['RECURRENCE-ID']?.[0];
    const m = rid && moment(rid.value, rid.params, userTz);
    if (m) overridden.add(utc(m));
  }
  const out: ExternalEvent[] = [];
  for (const c of parts) {
    const s = c.DTSTART?.[0];
    const start = s && moment(s.value, s.params, userTz);
    if (!start || c.STATUS?.[0]?.value.toUpperCase() === 'CANCELLED') continue;
    const e = c.DTEND?.[0];
    const end = e && moment(e.value, e.params, userTz);
    const length = end ? utc(end) - utc(start) : c.DURATION?.[0] ? durationMs(c.DURATION[0].value) : start.allDay ? 86400_000 : 0;
    if (length <= 0) continue;
    const base = { allDay: start.allDay, status: statusOf(c), title: text(c.SUMMARY?.[0]?.value) };
    const rule = c.RRULE?.[0]?.value;
    const rid = c['RECURRENCE-ID']?.[0];
    if (rule && !rid) {
      const excluded = new Set((c.EXDATE ?? []).flatMap((x) => x.value.split(',').map((v) => moment(v, x.params, userTz))).filter(Boolean).map((m) => utc(m!)));
      for (const at of expandRule(rule, start, to)) {
        if (excluded.has(at) || overridden.has(at) || at + length <= from || at >= to) continue;
        out.push({ ...base, id: `${resourceId}#${icsStamp(at)}`, start: at, end: at + length });
      }
    } else {
      const at = utc(start);
      if (at + length <= from || at >= to) continue;
      const original = rid && moment(rid.value, rid.params, userTz);
      out.push({ ...base, id: original ? `${resourceId}#${icsStamp(utc(original))}` : resourceId, start: at, end: at + length });
    }
  }
  return out;
}
