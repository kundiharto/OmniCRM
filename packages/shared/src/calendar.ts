/**
 * Smart Calendar & Booking (ADR-0032) — aturan murni, dipakai identik oleh API dan web.
 * Semua waktu berupa epoch milidetik UTC; zona hanya dipakai untuk jam kerja & tampilan.
 */
import type { WorkHours } from './permissions.ts';
import { utcOffsetOf } from './smart.ts';

export const EVENT_KINDS = { online: 'Online meeting / demo', onsite: 'Kunjungan onsite', demo: 'Demo unit / instalasi' } as const;
export type EventKind = keyof typeof EVENT_KINDS;
export const BOOKING_STATUS = { confirmed: 'Terkonfirmasi', completed: 'Hadir / selesai', no_show: 'Tidak hadir', cancelled: 'Dibatalkan' } as const;
export type BookingStatus = keyof typeof BOOKING_STATUS;
export const NO_SHOW_AFTER_MIN = 30;
/** Tugas dengan tag ini hanya menutup slot tatap muka (waktu tempuh), bukan rapat online. */
export const TRAVEL_TAG = 'perjalanan';
export const DEFAULT_BOOKING_HOURS: WorkHours = {
  timezone: 'Asia/Jakarta',
  days: { '1': ['09:00', '17:00'], '2': ['09:00', '17:00'], '3': ['09:00', '17:00'], '4': ['09:00', '17:00'], '5': ['09:00', '17:00'] },
};
export const BOOKING_ZONES = [
  { iana: 'Asia/Jakarta', label: 'WIB' },
  { iana: 'Asia/Makassar', label: 'WITA' },
  { iana: 'Asia/Jayapura', label: 'WIT' },
] as const;

const MIN = 60_000;
const DAY = 86400_000;

export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function zoneLabel(tz: string, at: number = Date.now()) {
  const offset = utcOffsetOf(tz, new Date(at));
  const id = { 420: 'WIB', 480: 'WITA', 540: 'WIT' }[offset];
  if (id && tz.startsWith('Asia/')) return id;
  const h = Math.floor(Math.abs(offset) / 60);
  const m = Math.abs(offset) % 60;
  return `GMT${offset < 0 ? '-' : '+'}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/** "YYYY-MM-DD" menurut zona `tz`. */
export function localDate(at: number, tz: string) {
  return new Date(at + utcOffsetOf(tz, new Date(at)) * MIN).toISOString().slice(0, 10);
}
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** Jam dinding di zona `tz` → epoch UTC. */
export function zonedToUtc(date: string, time: string, tz: string) {
  const guess = Date.parse(`${date}T${time === '24:00' ? '00:00' : time}:00Z`) + (time === '24:00' ? DAY : 0);
  const first = guess - utcOffsetOf(tz, new Date(guess)) * MIN;
  return guess - utcOffsetOf(tz, new Date(first)) * MIN;
}

export function formatWhen(at: number, tz: string) {
  const d = new Date(at);
  const date = new Intl.DateTimeFormat('id-ID', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
  return `${date} pukul ${formatTime(at, tz)} ${zoneLabel(tz, at)}`;
}
export function formatTime(at: number, tz: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at)).replace(':', '.');
}

export function effectiveHours(user: WorkHours | null | undefined, type: WorkHours | null | undefined): WorkHours {
  const filled = (h: WorkHours | null | undefined) => !!h && Object.values(h.days ?? {}).some(Boolean) && isTimeZone(h.timezone);
  return filled(user) ? user! : filled(type) ? type! : DEFAULT_BOOKING_HOURS;
}

// ── Mesin ketersediaan ──────────────────────────────────────────────────────

export interface Busy {
  start: number;
  end: number;
  /** Rentang termasuk jeda milik acara itu sendiri; bawaan = start/end */
  blockStart?: number;
  blockEnd?: number;
}
export interface Visit {
  start: number;
  end: number;
  regionCode: string | null;
}
export interface HostInput {
  userId: string;
  hours: WorkHours;
  busy: Busy[];
  /** Kunjungan onsite yang sudah ada, untuk pengelompokan area */
  visits?: Visit[];
}
export interface SlotRules {
  durationMin: number;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  slotStepMin: number;
  minNoticeMin: number;
  horizonDays: number;
}
export interface SlotHost {
  userId: string;
  areaScore: number;
  proximityMin: number | null;
}
export interface Slot {
  start: number;
  end: number;
  hosts: SlotHost[];
  resourceIds: string[];
  areaScore: number;
  proximityMin: number | null;
}

const overlaps = (aStart: number, aEnd: number, bStart: number, bEnd: number) => aStart < bEnd && bStart < aEnd;

/**
 * Bebas bila acara baru beserta jedanya tidak menyentuh acara lama, dan acara baru tidak masuk jeda acara lama.
 * Jeda dua acara berurutan karena itu tidak dijumlahkan: yang terbesar yang berlaku.
 */
export function isFree(start: number, end: number, rules: Pick<SlotRules, 'bufferBeforeMin' | 'bufferAfterMin'>, busy: Busy[]) {
  const from = start - rules.bufferBeforeMin * MIN;
  const to = end + rules.bufferAfterMin * MIN;
  return !busy.some((b) => overlaps(from, to, b.start, b.end) || overlaps(start, end, b.blockStart ?? b.start, b.blockEnd ?? b.end));
}

/** 2 = kecamatan sama, 1 = kota/kabupaten sama, 0 = tidak diketahui, -1 = area lain. Kode: "32.73.02.1001". */
export function areaScore(target: string | null | undefined, other: string | null | undefined) {
  if (!target || !other) return 0;
  const a = target.split('.');
  const b = other.split('.');
  if (a.length < 2 || b.length < 2) return 0;
  if (a[0] !== b[0] || a[1] !== b[1]) return -1;
  return a[2] && a[2] === b[2] ? 2 : 1;
}

export function computeSlots(input: {
  rules: SlotRules;
  now: number;
  /** Rentang yang diminta [from, to) */
  from: number;
  to: number;
  hosts: HostInput[];
  /** null = jenis acara tidak butuh unit; array = minimal satu harus bebas */
  resources?: { id: string; busy: Busy[] }[] | null;
  regionCode?: string | null;
}): Slot[] {
  const { rules, now, resources = null, regionCode } = input;
  const from = Math.max(input.from, now + rules.minNoticeMin * MIN);
  const to = Math.min(input.to, now + rules.horizonDays * DAY);
  if (to <= from) return [];
  const duration = rules.durationMin * MIN;
  const step = Math.max(5, rules.slotStepMin) * MIN;
  const slots = new Map<number, Slot>();

  for (const host of input.hosts) {
    const tz = host.hours.timezone;
    const visits = (host.visits ?? []).map((v) => ({ ...v, date: localDate(v.start, tz) }));
    for (let date = localDate(from, tz); date <= localDate(to, tz); date = addDays(date, 1)) {
      const span = host.hours.days[String(weekdayOf(date))];
      if (!span) continue;
      const open = zonedToUtc(date, span[0], tz);
      const close = zonedToUtc(date, span[1], tz);
      const sameDay = visits.filter((v) => v.date === date);
      for (let start = open; start + duration <= close; start += step) {
        const end = start + duration;
        if (start < from || start >= to || !isFree(start, end, rules, host.busy)) continue;
        let score = 0;
        let proximity: number | null = null;
        if (regionCode && sameDay.length) {
          score = Math.max(...sameDay.map((v) => areaScore(regionCode, v.regionCode)));
          if (score > 0) {
            proximity = Math.round(Math.min(...sameDay.filter((v) => areaScore(regionCode, v.regionCode) === score).map((v) => Math.max(v.start - end, start - v.end, 0))) / MIN);
          }
        }
        const free = resources ? resources.filter((r) => isFree(start, end, rules, r.busy)).map((r) => r.id) : [];
        if (resources && !free.length) continue;
        const slot = slots.get(start) ?? { start, end, hosts: [], resourceIds: free, areaScore: -1, proximityMin: null };
        slot.hosts.push({ userId: host.userId, areaScore: score, proximityMin: proximity });
        slots.set(start, slot);
      }
    }
  }
  for (const s of slots.values()) {
    s.hosts.sort((a, b) => b.areaScore - a.areaScore || (a.proximityMin ?? 1e9) - (b.proximityMin ?? 1e9) || a.userId.localeCompare(b.userId));
    s.areaScore = s.hosts[0]!.areaScore;
    s.proximityMin = s.hosts[0]!.proximityMin;
  }
  return [...slots.values()].sort((a, b) => a.start - b.start);
}

/** Slot yang disarankan karena berdekatan dengan kunjungan lain di area yang sama. */
export function recommendSlots(slots: Slot[], limit = 6) {
  return slots
    .filter((s) => s.areaScore > 0)
    .sort((a, b) => b.areaScore - a.areaScore || (a.proximityMin ?? 1e9) - (b.proximityMin ?? 1e9) || a.start - b.start)
    .slice(0, limit);
}

/** Sticky PIC: bila pemilik kontak melayani jenis acara ini, hanya jadwalnya yang ditawarkan. */
export function routeHosts(hostIds: string[], ownerUserId: string | null | undefined) {
  return ownerUserId && hostIds.includes(ownerUserId) ? { hostIds: [ownerUserId], sticky: true } : { hostIds, sticky: false };
}

/** Round-robin: utamakan area terdekat, lalu yang paling lama belum kebagian. */
export function pickHost(hosts: SlotHost[], lastAssigned: Record<string, number | null | undefined>) {
  const best = Math.max(...hosts.map((h) => h.areaScore));
  return [...hosts.filter((h) => h.areaScore === best)].sort((a, b) => (lastAssigned[a.userId] ?? 0) - (lastAssigned[b.userId] ?? 0) || a.userId.localeCompare(b.userId))[0]?.userId ?? null;
}

// ── Lokasi ──────────────────────────────────────────────────────────────────

const validPoint = (latitude: number, longitude: number) =>
  Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : null;

/** Ambil titik dari "lat, lng" atau tautan Google/Apple Maps. Tautan pendek (maps.app.goo.gl) tidak memuat titik. */
export function parseMapsPoint(text: string) {
  const s = decodeURIComponent(String(text ?? '').trim().replace(/%(?![0-9a-f]{2})/gi, '%25'));
  const n = '(-?\\d{1,3}(?:\\.\\d+)?)';
  const m =
    new RegExp(`!3d${n}!4d${n}`).exec(s) ??
    new RegExp(`[?&](?:q|query|ll|destination|daddr|center|coordinate)=(?:loc:)?${n},\\s*${n}`).exec(s) ??
    new RegExp(`@${n},${n}`).exec(s) ??
    new RegExp(`^${n}\\s*,\\s*${n}$`).exec(s);
  return m ? validPoint(Number(m[1]), Number(m[2])) : null;
}

export function mapsLinks(p: { latitude?: number | null; longitude?: number | null; address?: string | null }) {
  const q = p.latitude != null && p.longitude != null ? `${p.latitude},${p.longitude}` : p.address?.trim();
  if (!q) return null;
  const e = encodeURIComponent(q);
  return { google: `https://www.google.com/maps/search/?api=1&query=${e}`, apple: `https://maps.apple.com/?q=${e}` };
}

// ── Perjalanan ──────────────────────────────────────────────────────────────

/** Deteksi acara perjalanan. Judul hanya diperiksa di memori saat sinkronisasi; yang disimpan hanya penandanya. */
export function isTravelTitle(title: string | null | undefined) {
  if (!title) return false;
  return /\b(flight|penerbangan|pesawat|boarding|bandara|airport|kereta api|whoosh|perjalanan|dinas luar|keberangkatan)\b/i.test(title) || /\b(GA|JT|QG|QZ|IU|IW)[ -]?\d{2,4}\b/.test(title) || title.includes('✈');
}

// ── ICS (RFC 5545) ──────────────────────────────────────────────────────────

export interface IcsEvent {
  uid: string;
  start: number;
  end: number;
  summary: string;
  description?: string | null;
  location?: string | null;
  url?: string | null;
  status?: 'CONFIRMED' | 'CANCELLED';
  updatedAt?: number;
}

export const icsStamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([;,])/g, '\\$1');
/** Baris maksimal 75 oktet, lanjutan diawali spasi. */
function fold(line: string) {
  const enc = new TextEncoder();
  let out = '';
  let size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > 74) {
      out += '\r\n ';
      size = 1;
    }
    out += ch;
    size += n;
  }
  return out;
}

export function buildIcs(events: IcsEvent[], opts: { name?: string; method?: 'PUBLISH' } = {}) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Omni CRM//Smart Calendar//ID', 'CALSCALE:GREGORIAN'];
  if (opts.method) lines.push(`METHOD:${opts.method}`);
  if (opts.name) lines.push(`X-WR-CALNAME:${icsText(opts.name)}`);
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${icsStamp(e.updatedAt ?? Date.now())}`, `DTSTART:${icsStamp(e.start)}`, `DTEND:${icsStamp(e.end)}`, `SUMMARY:${icsText(e.summary)}`);
    if (e.description) lines.push(`DESCRIPTION:${icsText(e.description)}`);
    if (e.location) lines.push(`LOCATION:${icsText(e.location)}`);
    if (e.url) lines.push(`URL:${e.url.replace(/[\r\n]/g, '')}`);
    if (e.status) lines.push(`STATUS:${e.status}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
