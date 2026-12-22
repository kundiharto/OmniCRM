import { zonedToUtc } from '@omni/shared';
import { CalendarError, expectOk, json, type EventPayload, type ExternalEvent, type Http, type Provider, type Written } from './types.ts';

const API = 'https://graph.microsoft.com/v1.0';

interface MEvent {
  id: string;
  subject?: string;
  isAllDay?: boolean;
  isCancelled?: boolean;
  showAs?: string;
  start?: { dateTime: string };
  end?: { dateTime: string };
  responseStatus?: { response?: string };
  onlineMeeting?: { joinUrl?: string } | null;
}

function toEvent(e: MEvent, tz: string): ExternalEvent | null {
  if (e.isCancelled || !e.start || !e.end) return null;
  const allDay = !!e.isAllDay;
  // Diminta dalam UTC (header Prefer); acara seharian dibaca sebagai tanggal di zona staf
  const at = (s: string) => (allDay ? zonedToUtc(s.slice(0, 10), '00:00', tz) : Date.parse(`${s.slice(0, 19)}Z`));
  const free = e.responseStatus?.response === 'declined' || e.showAs === 'free' || e.showAs === 'workingElsewhere';
  return { id: e.id, start: at(e.start.dateTime), end: at(e.end.dateTime), allDay, status: e.showAs === 'oof' ? 'oof' : free ? 'free' : e.showAs === 'tentative' ? 'tentative' : 'busy', title: e.subject ?? null };
}

export function microsoftProvider(token: () => Promise<string>, http: Http, userTz: string): Provider {
  const call = async (url: string, method = 'GET', body?: unknown) =>
    http(url, { method, body: body ? JSON.stringify(body) : undefined, headers: { authorization: `Bearer ${await token()}`, prefer: 'outlook.timezone="UTC"', ...(body ? { 'content-type': 'application/json' } : {}) } });
  const wall = (ms: number) => ({ dateTime: new Date(ms).toISOString().slice(0, 19), timeZone: 'UTC' });
  const body = (e: EventPayload) => ({
    subject: e.summary,
    body: { contentType: 'text', content: e.description },
    location: { displayName: e.location ?? '' },
    start: wall(e.start),
    end: wall(e.end),
  });
  const written = (e: MEvent): Written => ({ id: e.id, meetingUrl: e.onlineMeeting?.joinUrl ?? null });
  const event = (id: string) => `${API}/me/events/${encodeURIComponent(id)}`;

  return {
    async listCalendars() {
      const res = json<{ value?: { id: string; name?: string; canEdit?: boolean; isDefaultCalendar?: boolean }[] }>(expectOk(await call(`${API}/me/calendars?$top=100`), 'Outlook'));
      return (res.value ?? []).map((c) => ({ id: c.id, name: c.name ?? 'Kalender', canWrite: !!c.canEdit, primary: !!c.isDefaultCalendar }));
    },
    async listEvents(calendarId, from, to) {
      const out: ExternalEvent[] = [];
      let url = `${API}/me/calendars/${encodeURIComponent(calendarId)}/calendarView?startDateTime=${new Date(from).toISOString()}&endDateTime=${new Date(to).toISOString()}&$top=500`;
      while (url) {
        const res = json<{ value?: MEvent[]; '@odata.nextLink'?: string }>(expectOk(await call(url), 'Outlook'));
        for (const e of res.value ?? []) {
          const x = toEvent(e, userTz);
          if (x) out.push(x);
        }
        url = res['@odata.nextLink'] ?? '';
        if (url && !url.startsWith(`${API}/`)) throw new CalendarError('Outlook: tautan halaman tidak dikenal');
      }
      return out;
    },
    async getEvent(_calendarId, eventId) {
      const res = await call(event(eventId));
      if (res.status === 404) return null;
      return toEvent(json<MEvent>(expectOk(res, 'Outlook')), userTz);
    },
    async createEvent(calendarId, e) {
      const url = `${API}/me/calendars/${encodeURIComponent(calendarId)}/events`;
      if (e.requestMeeting) {
        const res = await call(url, 'POST', { ...body(e), isOnlineMeeting: true, onlineMeetingProvider: 'teamsForBusiness' });
        if (res.status >= 200 && res.status < 300) return written(json<MEvent>(res));
        // Akun pribadi tidak punya Teams: tulis tanpa tautan rapat
        if (res.status !== 400) expectOk(res, 'Outlook tulis');
      }
      return written(json<MEvent>(expectOk(await call(url, 'POST', body(e)), 'Outlook tulis')));
    },
    async updateEvent(_calendarId, eventId, e) {
      const res = await call(event(eventId), 'PATCH', body(e));
      if (res.status === 404) return null;
      return written(json<MEvent>(expectOk(res, 'Outlook tulis')));
    },
    async deleteEvent(_calendarId, eventId) {
      const res = await call(event(eventId), 'DELETE');
      if (res.status !== 404) expectOk(res, 'Outlook hapus');
    },
    async watch(calendarId, { url, secret }) {
      const expiresAt = Date.now() + 2.5 * 86400_000;
      const res = json<{ id: string }>(
        expectOk(await call(`${API}/subscriptions`, 'POST', { changeType: 'created,updated,deleted', notificationUrl: url, resource: `/me/calendars/${calendarId}/events`, expirationDateTime: new Date(expiresAt).toISOString(), clientState: secret }), 'Outlook push'),
      );
      return { channelId: res.id, resourceId: null, expiresAt };
    },
    async unwatch(channelId) {
      await call(`${API}/subscriptions/${encodeURIComponent(channelId)}`, 'DELETE');
    },
  };
}
