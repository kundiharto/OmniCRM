import { zonedToUtc } from '@omni/shared';
import { expectOk, json, type EventPayload, type ExternalEvent, type Http, type Provider, type Written } from './types.ts';

const API = 'https://www.googleapis.com/calendar/v3';

interface GEvent {
  id: string;
  status?: string;
  summary?: string;
  transparency?: string;
  eventType?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  attendees?: { self?: boolean; responseStatus?: string }[];
  hangoutLink?: string;
}

function toEvent(e: GEvent, tz: string): ExternalEvent | null {
  if (e.status === 'cancelled' || !e.start || !e.end) return null;
  const allDay = !!e.start.date;
  const start = allDay ? zonedToUtc(e.start.date!, '00:00', tz) : Date.parse(e.start.dateTime!);
  const end = allDay ? zonedToUtc(e.end.date!, '00:00', tz) : Date.parse(e.end.dateTime!);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const declined = e.attendees?.some((a) => a.self && a.responseStatus === 'declined');
  const free = declined || e.transparency === 'transparent' || e.eventType === 'birthday' || e.eventType === 'workingLocation';
  return { id: e.id, start, end, allDay, status: e.eventType === 'outOfOffice' ? 'oof' : free ? 'free' : e.status === 'tentative' ? 'tentative' : 'busy', title: e.summary ?? null };
}

export function googleProvider(token: () => Promise<string>, http: Http, userTz: string): Provider {
  const call = async (url: string, method = 'GET', body?: unknown) =>
    http(url, { method, body: body ? JSON.stringify(body) : undefined, headers: { authorization: `Bearer ${await token()}`, ...(body ? { 'content-type': 'application/json' } : {}) } });
  const events = (cal: string) => `${API}/calendars/${encodeURIComponent(cal)}/events`;
  const gone = (status: number) => status === 404 || status === 410;
  const body = (e: EventPayload) => ({
    summary: e.summary,
    description: e.description,
    location: e.location ?? undefined,
    start: { dateTime: new Date(e.start).toISOString() },
    end: { dateTime: new Date(e.end).toISOString() },
    ...(e.requestMeeting ? { conferenceData: { createRequest: { requestId: e.uid.slice(0, 60), conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
  });
  const written = (e: GEvent): Written => ({ id: e.id, meetingUrl: e.hangoutLink ?? null });

  return {
    async listCalendars() {
      const res = json<{ items?: { id: string; summary?: string; summaryOverride?: string; accessRole?: string; primary?: boolean }[] }>(expectOk(await call(`${API}/users/me/calendarList?maxResults=250`), 'Google Calendar'));
      return (res.items ?? []).map((c) => ({ id: c.id, name: c.summaryOverride || c.summary || c.id, canWrite: c.accessRole === 'owner' || c.accessRole === 'writer', primary: !!c.primary }));
    },
    async listEvents(calendarId, from, to) {
      const out: ExternalEvent[] = [];
      let page = '';
      do {
        const q = new URLSearchParams({ singleEvents: 'true', timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), maxResults: '2500', ...(page ? { pageToken: page } : {}) });
        const res = json<{ items?: GEvent[]; nextPageToken?: string }>(expectOk(await call(`${events(calendarId)}?${q}`), 'Google Calendar'));
        for (const e of res.items ?? []) {
          const x = toEvent(e, userTz);
          if (x) out.push(x);
        }
        page = res.nextPageToken ?? '';
      } while (page);
      return out;
    },
    async getEvent(calendarId, eventId) {
      const res = await call(`${events(calendarId)}/${encodeURIComponent(eventId)}`);
      if (gone(res.status)) return null;
      return toEvent(json<GEvent>(expectOk(res, 'Google Calendar')), userTz);
    },
    async createEvent(calendarId, event) {
      return written(json<GEvent>(expectOk(await call(`${events(calendarId)}?conferenceDataVersion=1`, 'POST', body(event)), 'Google Calendar tulis')));
    },
    async updateEvent(calendarId, eventId, event) {
      const patch = body({ ...event, requestMeeting: false });
      const res = await call(`${events(calendarId)}/${encodeURIComponent(eventId)}?conferenceDataVersion=1`, 'PATCH', patch);
      if (gone(res.status)) return null;
      const e = json<GEvent>(expectOk(res, 'Google Calendar tulis'));
      return e.status === 'cancelled' ? null : written(e);
    },
    async deleteEvent(calendarId, eventId) {
      const res = await call(`${events(calendarId)}/${encodeURIComponent(eventId)}`, 'DELETE');
      if (!gone(res.status)) expectOk(res, 'Google Calendar hapus');
    },
    async watch(calendarId, { url, channelId, secret }) {
      const res = json<{ resourceId: string; expiration?: string }>(expectOk(await call(`${events(calendarId)}/watch`, 'POST', { id: channelId, type: 'web_hook', address: url, token: secret }), 'Google push'));
      return { channelId, resourceId: res.resourceId, expiresAt: Number(res.expiration ?? Date.now() + 6 * 86400_000) };
    },
    async unwatch(channelId, resourceId) {
      await call(`${API}/channels/stop`, 'POST', { id: channelId, resourceId });
    },
  };
}
