/**
 * Kalender tiruan untuk pengembangan & tes: tersimpan di Redis, tidak menyentuh layanan luar.
 * Menggeser/menghapus acara di Redis meniru staf mengubah jadwal dari aplikasi kalender di HP.
 */
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { ExternalEvent, Provider, RemoteCalendar } from './types.ts';

export interface SimulatorCredentials {
  calendars: RemoteCalendar[];
}
export const simulatorKey = (connectionId: string) => `calsim:${connectionId}`;

export function simulatorProvider(connectionId: string, creds: SimulatorCredentials, redis: Redis): Provider {
  const key = simulatorKey(connectionId);
  const field = (cal: string, id: string) => `${cal}|${id}`;
  const read = async (cal: string, id: string) => {
    const raw = await redis.hget(key, field(cal, id));
    return raw ? (JSON.parse(raw) as ExternalEvent) : null;
  };
  const write = async (cal: string, e: ExternalEvent) => {
    await redis.hset(key, field(cal, e.id), JSON.stringify(e));
    await redis.expire(key, 30 * 86400);
  };
  return {
    async listCalendars() {
      return creds.calendars;
    },
    async listEvents(calendarId, from, to) {
      const all = await redis.hgetall(key);
      return Object.entries(all)
        .filter(([k]) => k.startsWith(`${calendarId}|`))
        .map(([, v]) => JSON.parse(v) as ExternalEvent)
        .filter((e) => e.end > from && e.start < to);
    },
    getEvent: read,
    async createEvent(calendarId, p) {
      const id = `sim-${randomUUID()}`;
      const meetingUrl = p.requestMeeting ? `https://meet.example.test/${id.slice(4, 12)}` : null;
      await write(calendarId, { id, start: p.start, end: p.end, allDay: false, status: 'busy', title: p.summary, ...({ description: p.description, location: p.location, meetingUrl } as object) });
      return { id, meetingUrl };
    },
    async updateEvent(calendarId, eventId, p) {
      const current = await read(calendarId, eventId);
      if (!current) return null;
      await write(calendarId, { ...current, start: p.start, end: p.end, title: p.summary, ...({ description: p.description, location: p.location } as object) });
      return { id: eventId };
    },
    async deleteEvent(calendarId, eventId) {
      await redis.hdel(key, field(calendarId, eventId));
    },
  };
}
