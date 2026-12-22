/**
 * Logika deterministik Smart Contact & Smart Task (ADR-0031).
 * Murni (tanpa I/O) agar dipakai sama persis oleh API, worker, dan web.
 */

// ── Telepon ──────────────────────────────────────────────────────────────────
/** Disimpan sebagai angka saja berawalan kode negara (ADR-0006), mis. 6281234567890. */
export function normalizePhone(raw: unknown, countryCode = '62'): string | null {
  if (raw == null) return null;
  let d = String(raw).replace(/[^\d+]/g, '');
  if (!d) return null;
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = countryCode + d.slice(1);
  // Nomor seluler Indonesia tanpa 0/62: 812…
  else if (countryCode === '62' && /^8\d{7,11}$/.test(d)) d = countryCode + d;
  d = d.replace(/\D/g, '');
  return d.length >= 8 && d.length <= 15 ? d : null;
}
export const formatPhone = (p: string | null | undefined) => (p ? (/^\d+$/.test(p) ? `+${p}` : p) : '');

// ── Legal ────────────────────────────────────────────────────────────────────
export const formatNik = (raw: string) => raw.replace(/\D/g, '').slice(0, 16);
/** 15 digit = format lama bertanda baca; 16 digit (berbasis NIK) ditulis polos. */
export function formatNpwp(raw: string) {
  const d = raw.replace(/\D/g, '').slice(0, 16);
  if (d.length === 16) return d;
  const cuts: [number, string][] = [[2, '.'], [5, '.'], [8, '.'], [9, '-'], [12, '.']];
  let out = '';
  let from = 0;
  let sep = '';
  for (const [at, next] of cuts) {
    if (d.length <= from) break;
    out += sep + d.slice(from, at);
    from = at;
    sep = next;
  }
  return d.length > from ? out + sep + d.slice(from) : out;
}

// ── Media sosial ─────────────────────────────────────────────────────────────
const PLATFORMS: [string, RegExp][] = [
  ['instagram', /(^|\.)instagram\.com$/],
  ['tiktok', /(^|\.)tiktok\.com$/],
  ['linkedin', /(^|\.)linkedin\.com$/],
  ['facebook', /(^|\.)(facebook\.com|fb\.com)$/],
  ['x', /(^|\.)(twitter\.com|x\.com)$/],
  ['youtube', /(^|\.)(youtube\.com|youtu\.be)$/],
  ['telegram', /(^|\.)t\.me$/],
];
const TRACKING = /^(utm_|igsh|igshid|fbclid|gclid|_t$|_r$|trk|si$|ref$|ref_src$|mibextid|sfnsn|share_|is_from_webapp|sender_device)/i;

export function cleanSocialLink(raw: string): { platform: string; url: string; handle: string | null } | null {
  const s = raw.trim();
  if (!s || /\s/.test(s)) return null;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  if (!u.hostname.includes('.')) return null;
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  u.hash = '';
  const platform = PLATFORMS.find(([, re]) => re.test(u.hostname))?.[0] ?? 'website';
  const parts = u.pathname.split('/').filter(Boolean);
  const handle = platform === 'website' ? null : ((platform === 'linkedin' ? parts[1] : parts[0])?.replace(/^@/, '') ?? null);
  return { platform, url: u.toString(), handle };
}

// ── Tanggal tahunan ──────────────────────────────────────────────────────────
const utc = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** Hari menuju peringatan berikutnya (0 = hari ini). `today` = YYYY-MM-DD lokal. */
export function daysUntilAnnual(day: number, month: number, today: string): number {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const now = utc(y, m, d);
  const at = (year: number) => utc(year, month, Math.min(day, daysIn(year, month)));
  const next = at(y) >= now ? at(y) : at(y + 1);
  return Math.round((next - now) / 86400_000);
}
export function ageOn(dob: { day: number | null; month: number | null; year: number | null }, today: string): number | null {
  if (!dob.year || !dob.month || !dob.day) return null;
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const had = m > dob.month || (m === dob.month && d >= dob.day);
  return y - dob.year - (had ? 0 : 1);
}

// ── Zona waktu Indonesia (dari kode provinsi, ADR-0029) ──────────────────────
export function timezoneOfRegion(code: string | null | undefined): { label: 'WIB' | 'WITA' | 'WIT'; iana: string; utcOffsetMinutes: number } | null {
  const p = Number(code?.slice(0, 2));
  if (!p) return null;
  if ((p >= 81 && p <= 82) || (p >= 91 && p <= 97)) return { label: 'WIT', iana: 'Asia/Jayapura', utcOffsetMinutes: 540 };
  if ((p >= 51 && p <= 53) || (p >= 63 && p <= 65) || (p >= 71 && p <= 76)) return { label: 'WITA', iana: 'Asia/Makassar', utcOffsetMinutes: 480 };
  return { label: 'WIB', iana: 'Asia/Jakarta', utcOffsetMinutes: 420 };
}

// ── Perusahaan ───────────────────────────────────────────────────────────────
const PUBLIC_DOMAINS = /^(gmail|googlemail|yahoo|ymail|rocketmail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|zoho|mail|gmx|yandex)\.(com|co\.id|id|net|me|co\.uk)$|^(pm\.me|qq\.com|163\.com)$/;
export function companyDomain(email: string | null | undefined): string | null {
  const d = email?.split('@')[1]?.trim().toLowerCase();
  return d && d.includes('.') && !PUBLIC_DOMAINS.test(d) ? d : null;
}
export const companyNameKey = (name: string | null | undefined) =>
  (name ?? '').toLowerCase().replace(/\b(pt|cv|ud|tbk|persero|perseroda|pd|fa|toko|yayasan|koperasi)\b/g, ' ').replace(/[^a-z0-9]+/g, '');

export const DECISION_ROLES = { decision_maker: 'Pengambil Keputusan', technical: 'User Teknis', finance: 'Finance/Purchasing', admin: 'Admin' } as const;
export type DecisionRole = keyof typeof DECISION_ROLES;
export const SALUTATIONS = ['Pak', 'Bu', 'Mas', 'Mbak', 'Kak', 'Bapak', 'Ibu', 'Koh', 'Ci', 'Bang'] as const;
export const salutationOf = (c: { salutation?: string | null; customAttrs?: Record<string, unknown> | null }) =>
  c.salutation || (c.customAttrs?.jenis_kelamin === 'Laki-laki' ? 'Pak' : c.customAttrs?.jenis_kelamin === 'Perempuan' ? 'Bu' : 'Kak');
export const ADDRESS_LABELS = ['Kantor Pusat', 'Gudang', 'Rumah', 'Penagihan', 'Pengiriman'] as const;

// ── Kelengkapan data ─────────────────────────────────────────────────────────
export interface CompletenessInput {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  company?: string | null;
  salutation?: string | null;
  regionCode?: string | null;
  dobDay?: number | null;
  dobMonth?: number | null;
}
const CHECKS: [string, (c: CompletenessInput) => unknown][] = [
  ['Nama', (c) => c.name],
  ['Nomor HP', (c) => c.phone],
  ['Email', (c) => c.email],
  ['Sapaan', (c) => c.salutation],
  ['Perusahaan', (c) => c.company],
  ['Alamat', (c) => c.regionCode],
  ['Tanggal lahir', (c) => c.dobDay && c.dobMonth],
];
export function completeness(c: CompletenessInput) {
  const missing = CHECKS.filter(([, has]) => !has(c)).map(([label]) => label);
  return { percent: Math.round(((CHECKS.length - missing.length) / CHECKS.length) * 100), missing };
}

// ── Kesehatan relasi & lencana ───────────────────────────────────────────────
export interface SmartCrmSettings {
  followUpDays: number;
  /** null = VIP hanya lewat penanda manual */
  vipMinSpend: number | null;
  loyalMinOrders: number;
  /** null = semua status prospek kecuali "Cold" */
  activeLeadStatusIds: string[] | null;
  /** Buat tugas otomatis (apresiasi VIP, jatuh tempo, penawaran diam) */
  autoTasks: boolean;
  quoteStaleDays: number;
}
export const SMART_CRM_DEFAULTS: SmartCrmSettings = { followUpDays: 14, vipMinSpend: null, loyalMinOrders: 3, activeLeadStatusIds: null, autoTasks: true, quoteStaleDays: 3 };

export function needsFollowUp(x: { active: boolean; lastInteractionAt: Date | null; createdAt: Date; now: Date; days: number }) {
  return x.active && x.now.getTime() - (x.lastInteractionAt ?? x.createdAt).getTime() > x.days * 86400_000;
}
export function contactBadges(x: { isVip: boolean; paidOrders: number; totalSpent: number }, s: Pick<SmartCrmSettings, 'vipMinSpend' | 'loyalMinOrders'>) {
  const out: ('vip' | 'loyal')[] = [];
  if (x.isVip || (s.vipMinSpend != null && x.totalSpent >= s.vipMinSpend)) out.push('vip');
  if (x.paidOrders >= s.loyalMinOrders) out.push('loyal');
  return out;
}

// ── Input cepat kontak ───────────────────────────────────────────────────────
export function parseQuickContact(line: string) {
  let rest = ` ${line} `;
  const tags: string[] = [];
  rest = rest.replace(/(?<=\s)#([\p{L}\d_-]{1,40})/gu, (_, t: string) => (tags.push(t), ''));
  let email: string | null = null;
  rest = rest.replace(/[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+/, (m) => ((email = m.toLowerCase()), ''));
  let phone: string | null = null;
  rest = rest.replace(/(?<![\p{L}\d])\+?\d[\d ()-]{6,}\d/u, (m) => {
    phone = normalizePhone(m);
    return phone ? '' : m;
  });
  const [name, ...company] = rest.split(/\s+[-–—|]\s+|\s*,\s*/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return { name: name ?? '', company: company.join(', ') || null, phone: phone as string | null, email: email as string | null, tags };
}

// ── Tugas ────────────────────────────────────────────────────────────────────
export const TASK_TYPES = { call: 'Telepon', chat: 'Chat', meeting: 'Meeting', followup: 'Follow-up', visit: 'Kunjungan', admin: 'Admin' } as const;
export type TaskType = keyof typeof TASK_TYPES;
/** Menyelesaikan tugas jenis ini dihitung sebagai interaksi dengan kontak. */
export const COMMUNICATION_TASK_TYPES: TaskType[] = ['call', 'chat', 'meeting', 'followup', 'visit'];
export const TASK_PRIORITIES = { low: 'Rendah', normal: 'Normal', high: 'Tinggi', urgent: 'Mendesak' } as const;
export type TaskPriority = keyof typeof TASK_PRIORITIES;
export interface Recurrence {
  mode: 'after_completion' | 'schedule';
  every: number;
  unit: 'day' | 'week' | 'month';
}

const TYPE_WORDS: [TaskType, RegExp][] = [
  ['followup', /\bfollow[- ]?up\b|\btindak lanjut/i],
  ['call', /\b(telepon|telpon|telp|call)\b/i],
  ['meeting', /\b(meeting|rapat|temui|presentasi)\b/i],
  ['visit', /\b(kunjungi|kunjungan|survei)\b/i],
  ['chat', /\b(chat|wa|whatsapp|balas|kabari|email)\b/i],
];
const PRIORITY_WORDS: Record<string, TaskPriority> = { rendah: 'low', low: 'low', normal: 'normal', tinggi: 'high', high: 'high', penting: 'high', mendesak: 'urgent', urgent: 'urgent' };
const WEEKDAYS = ['minggu', 'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu'];
const DEFAULT_HOUR = 9;

/**
 * "Kirim revisi @Andi #sales !tinggi besok 10:00".
 * Jam hanya dikenali sebagai HH:MM, atau HH.MM bila diawali "jam/pukul" atau kata hari.
 */
export function parseQuickTask(line: string, opts: { now: Date; utcOffsetMinutes: number }) {
  let rest = ` ${line} `;
  const tags: string[] = [];
  let mention: string | null = null;
  let priority: TaskPriority = 'normal';
  rest = rest.replace(/(?<=\s)#([\p{L}\d_-]{1,40})/gu, (_, t: string) => (tags.push(t), ''));
  rest = rest.replace(/(?<=\s)!(\p{L}+)/gu, (m, w: string) => {
    const p = PRIORITY_WORDS[w.toLowerCase()];
    if (!p) return m;
    priority = p;
    return '';
  });
  // @Nama atau @"Nama Lengkap"
  rest = rest.replace(/(?<=\s)@(?:"([^"]{1,80})"|([\p{L}\d_.-]{1,60}))/u, (_, q?: string, w?: string) => ((mention = q ?? w ?? null), ''));

  // Waktu dihitung pada jam dinding lokal, lalu dikembalikan ke UTC
  const local = new Date(opts.now.getTime() + opts.utcOffsetMinutes * 60_000);
  const today = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  let date: number | null = null;
  const take = (re: RegExp, fn: (m: string[]) => number | null) => {
    if (date != null) return;
    rest = rest.replace(re, (...a: unknown[]) => {
      const v = fn(a as string[]);
      if (v == null) return a[0] as string;
      date = v;
      return ' ';
    });
  };
  take(/(?<=\s)hari ini(?=\s)/i, () => today);
  take(/(?<=\s)besok(?=\s)/i, () => today + 86400_000);
  take(/(?<=\s)lusa(?=\s)/i, () => today + 2 * 86400_000);
  take(new RegExp(`(?<=\\s)(?:hari )?(${WEEKDAYS.join('|')})(?: depan)?(?=\\s)`, 'i'), (m) => {
    // "minggu" tanpa "hari" bisa berarti pekan → hanya dipakai bila ditulis "hari minggu"
    if (m[1]!.toLowerCase() === 'minggu' && !/^hari/i.test(m[0]!)) return null;
    const diff = (WEEKDAYS.indexOf(m[1]!.toLowerCase()) - new Date(today).getUTCDay() + 7) % 7 || 7;
    return today + diff * 86400_000;
  });
  take(/(?<=\s)(?:tgl |tanggal )?(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?=\s)/i, (m) => {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12 || d < 1 || d > daysIn(2024, mo)) return null;
    let y = m[3] ? Number(m[3]) : local.getUTCFullYear();
    if (!m[3] && Date.UTC(y, mo - 1, d) < today) y += 1;
    return Date.UTC(y, mo - 1, d);
  });

  let minutes: number | null = null;
  const clock = (h: string, m: string | undefined) => {
    const hh = Number(h);
    const mm = Number(m ?? 0);
    return hh < 24 && mm < 60 ? hh * 60 + mm : null;
  };
  rest = rest.replace(/(?<=\s)(?:jam|pukul)\s+(\d{1,2})(?:[:.](\d{2}))?(?=\s)/i, (a, h: string, m?: string) => ((minutes = clock(h, m)) == null ? a : ' '));
  if (minutes == null) rest = rest.replace(/(?<=\s)(\d{1,2}):(\d{2})(?=\s)/, (a, h: string, m: string) => ((minutes = clock(h, m)) == null ? a : ' '));
  if (minutes == null && date != null) rest = rest.replace(/(?<=\s)(\d{1,2})\.(\d{2})(?=\s*$)/, (a, h: string, m: string) => ((minutes = clock(h, m)) == null ? a : ' '));

  let dueAt: string | null = null;
  if (date != null || minutes != null) {
    const wall = (date ?? today) + (minutes ?? DEFAULT_HOUR * 60) * 60_000;
    let at = wall - opts.utcOffsetMinutes * 60_000;
    if (date == null && at <= opts.now.getTime()) at += 86400_000;
    dueAt = new Date(at).toISOString();
  }
  const title = rest.replace(/\s+/g, ' ').trim();
  const type = TYPE_WORDS.find(([, re]) => re.test(title))?.[0] ?? null;
  return { title, mention: mention as string | null, tags, priority: priority as TaskPriority, dueAt, type };
}

/** Skor urutan kerja: tenggat + prioritas + bobot kontak. Makin besar makin dulu. */
export function priorityScore(x: { priority: TaskPriority | string; dueAt: Date | null; now: Date; vip?: boolean; decisionMaker?: boolean }) {
  let s = { low: 0, normal: 20, high: 45, urgent: 70 }[x.priority as TaskPriority] ?? 20;
  if (x.dueAt) {
    const hours = (x.dueAt.getTime() - x.now.getTime()) / 3600_000;
    if (hours < 0) s += 50 + Math.min(Math.floor(-hours / 24), 14);
    else if (hours <= 24) s += 40;
    else if (hours <= 72) s += 20;
    else if (hours <= 168) s += 10;
  }
  if (x.vip) s += 25;
  if (x.decisionMaker) s += 15;
  return s;
}

export type TaskTab = 'focus' | 'waiting' | 'attention' | 'backlog';
export const SNOOZE_ALERT = 3;
/** Tab pintar. Rollover = tugas lewat tenggat tetap muncul di Fokus; due_at tidak diubah. */
export function taskTabs(
  t: { status: string; dueAt: Date | null; waiting: boolean; waitingUntil: Date | null; blocked: boolean; snoozeCount: number; priority: string },
  opts: { now: Date; utcOffsetMinutes: number },
): TaskTab[] {
  if (t.status !== 'open' || t.blocked) return [];
  const now = opts.now.getTime();
  if (t.waiting) {
    const expired = !!t.waitingUntil && t.waitingUntil.getTime() <= now;
    return expired ? ['focus', 'waiting', 'attention'] : ['waiting'];
  }
  const local = new Date(now + opts.utcOffsetMinutes * 60_000);
  const endOfDay = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1) - opts.utcOffsetMinutes * 60_000;
  const due = t.dueAt?.getTime() ?? null;
  const overdue = due != null && due < now;
  const out: TaskTab[] = [];
  if ((due != null && due < endOfDay) || (due == null && t.priority === 'urgent')) out.push('focus');
  if (overdue && now - due! > 86400_000) out.push('attention');
  else if (t.snoozeCount > SNOOZE_ALERT) out.push('attention');
  if (due == null && !out.length) out.push('backlog');
  return out;
}

function addInterval(d: Date, every: number, unit: Recurrence['unit']) {
  if (unit !== 'month') return new Date(d.getTime() + every * (unit === 'week' ? 7 : 1) * 86400_000);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + every;
  const out = new Date(d);
  out.setUTCFullYear(y, m, Math.min(d.getUTCDate(), daysIn(y + Math.floor(m / 12), (((m % 12) + 12) % 12) + 1)));
  return out;
}
/** after_completion: dihitung dari waktu selesai. schedule: dari tenggat lama, melompati yang sudah lewat. */
export function nextOccurrence(r: Recurrence, dueAt: Date | null, doneAt: Date) {
  if (r.mode === 'after_completion' || !dueAt) return addInterval(doneAt, r.every, r.unit);
  let i = 1;
  let next = addInterval(dueAt, r.every, r.unit);
  while (next <= doneAt && i < 1000) next = addInterval(dueAt, r.every * ++i, r.unit);
  return next;
}

/** Selisih jam dinding zona `tz` terhadap UTC, dalam menit. */
export function utcOffsetOf(tz: string, at: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
  // Bandingkan menit dengan menit: format di atas membuang detik
  return Math.round((Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute)) - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}
/** Saat berikutnya jam `hour`:00 terjadi di zona kontak. */
export function nextAtHour(hour: number, tz: string, now: Date) {
  const offset = utcOffsetOf(tz, now) * 60_000;
  const wall = new Date(now.getTime() + offset);
  let at = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(), hour) - offset;
  if (at <= now.getTime()) at += 86400_000;
  return new Date(at);
}
