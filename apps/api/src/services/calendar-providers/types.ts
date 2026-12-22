/** Antarmuka penyedia kalender (ADR-0032), pola yang sama dengan Channel Adapter (ADR-0003). */
export interface ExternalEvent {
  id: string;
  start: number;
  end: number;
  allDay: boolean;
  /** 'free' = transparan/ditolak/ulang tahun → tidak menutup slot */
  status: 'busy' | 'free' | 'tentative' | 'oof';
  /** Hanya dipakai di memori (deteksi perjalanan) — TIDAK pernah disimpan */
  title: string | null;
}
export interface EventPayload {
  uid: string;
  summary: string;
  description: string;
  location: string | null;
  start: number;
  end: number;
  /** Minta penyedia membuat tautan rapat (Meet/Teams) */
  requestMeeting: boolean;
}
export interface RemoteCalendar {
  id: string;
  name: string;
  canWrite: boolean;
  primary: boolean;
}
export interface Written {
  id: string;
  meetingUrl?: string | null;
}
export interface Watch {
  channelId: string;
  resourceId: string | null;
  expiresAt: number;
}
export interface Provider {
  listCalendars(): Promise<RemoteCalendar[]>;
  /** Acara pada rentang, pengulangan sudah dijabarkan, yang dibatalkan tidak disertakan. */
  listEvents(calendarId: string, from: number, to: number): Promise<ExternalEvent[]>;
  /** null = sudah dihapus/dibatalkan */
  getEvent(calendarId: string, eventId: string): Promise<ExternalEvent | null>;
  createEvent(calendarId: string, event: EventPayload): Promise<Written>;
  /** null = acara tujuan sudah tidak ada */
  updateEvent(calendarId: string, eventId: string, event: EventPayload): Promise<Written | null>;
  deleteEvent(calendarId: string, eventId: string): Promise<void>;
  watch?(calendarId: string, opts: { url: string; channelId: string; secret: string }): Promise<Watch>;
  unwatch?(channelId: string, resourceId: string | null): Promise<void>;
}

export interface HttpResponse {
  status: number;
  text: string;
}
export type Http = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<HttpResponse>;

/** Kredensial ditolak/dicabut: koneksi perlu dihubungkan ulang. */
export class CalendarAuthError extends Error {}
export class CalendarError extends Error {}

export function expectOk(res: HttpResponse, what: string) {
  if (res.status === 401 || res.status === 403) throw new CalendarAuthError(`${what}: akses ditolak (${res.status}). Hubungkan ulang kalender.`);
  if (res.status < 200 || res.status >= 300) throw new CalendarError(`${what}: penyedia menjawab ${res.status}`);
  return res;
}
export const json = <T>(res: HttpResponse) => JSON.parse(res.text || '{}') as T;
