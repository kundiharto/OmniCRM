/** CalDAV (Apple iCloud dengan app-specific password, atau server CalDAV lain). Tanpa push: dipindai berkala. */
import { buildIcs, icsStamp } from '@omni/shared';
import { eventsFromIcs } from './ics.ts';
import { CalendarError, expectOk, type EventPayload, type ExternalEvent, type Http, type Provider, type RemoteCalendar } from './types.ts';

export interface CaldavCredentials {
  serverUrl: string;
  username: string;
  password: string;
}

export const ICLOUD_CALDAV = 'https://caldav.icloud.com/';

export const decode = (s: string) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|&(lt|gt|quot|apos|amp|#x?[0-9a-f]+);/gi, (_, cdata: string | undefined, e: string) => {
    if (cdata !== undefined) return cdata;
    const named: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
    if (named[e]) return named[e]!;
    return String.fromCodePoint(parseInt(e.replace(/^#x?/i, ''), /^#x/i.test(e) ? 16 : 10));
  });
export const inner = (xml: string, tag: string) => new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*?(?<!/)>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, 'i').exec(xml)?.[1];
export const responses = (xml: string) => [...xml.matchAll(/<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi)].map((m) => m[1]!);
export const hrefOf = (xml: string | undefined) => (xml ? decode(inner(xml, 'href')?.trim() ?? '') : '');
export const siteOf = (host: string) => host.split('.').slice(-2).join('.');

const NS = 'xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"';

export function caldavProvider(creds: CaldavCredentials, http: Http, userTz: string): Provider {
  const server = new URL(creds.serverUrl);
  const auth = `Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString('base64')}`;

  /** Kredensial hanya dikirim ke situs yang sama dengan server yang diisi pengguna. */
  function resolve(href: string, base: URL | string = server) {
    const u = new URL(href, base);
    if (u.protocol !== server.protocol || (u.host !== server.host && siteOf(u.hostname) !== siteOf(server.hostname))) {
      throw new CalendarError('Server CalDAV mengarahkan ke situs lain — ditolak');
    }
    return u.toString();
  }
  const request = (url: string, method: string, body?: string, headers: Record<string, string> = {}) =>
    http(url, { method, body, headers: { authorization: auth, ...(body ? { 'content-type': 'application/xml; charset=utf-8' } : {}), ...headers } });
  async function propfind(url: string, props: string, depth: '0' | '1') {
    const res = await request(url, 'PROPFIND', `<?xml version="1.0"?><D:propfind ${NS}><D:prop>${props}</D:prop></D:propfind>`, { depth });
    return expectOk(res, 'CalDAV').text;
  }

  async function listCalendars(): Promise<RemoteCalendar[]> {
    const principal = hrefOf(inner(await propfind(server.toString(), '<D:current-user-principal/>', '0'), 'current-user-principal'));
    if (!principal) throw new CalendarError('Server tidak memberi principal CalDAV. Periksa URL server.');
    const principalUrl = resolve(principal);
    const home = hrefOf(inner(await propfind(principalUrl, '<C:calendar-home-set/>', '0'), 'calendar-home-set'));
    if (!home) throw new CalendarError('Server tidak memberi lokasi kalender');
    const homeUrl = resolve(home, principalUrl);
    const xml = await propfind(homeUrl, '<D:displayname/><D:resourcetype/><C:supported-calendar-component-set/><D:current-user-privilege-set/>', '1');
    const out: RemoteCalendar[] = [];
    for (const r of responses(xml)) {
      const type = inner(r, 'resourcetype') ?? '';
      if (!/<(?:[\w-]+:)?calendar\b/i.test(type)) continue;
      const components = inner(r, 'supported-calendar-component-set');
      if (components && !/name=["']VEVENT["']/i.test(components)) continue;
      const privileges = inner(r, 'current-user-privilege-set');
      const id = resolve(hrefOf(r), homeUrl);
      out.push({
        id,
        name: decode(inner(r, 'displayname')?.trim() ?? '') || 'Kalender',
        canWrite: !privileges || /<(?:[\w-]+:)?(write|all|bind|write-content)\b/i.test(privileges),
        primary: out.length === 0,
      });
    }
    return out;
  }

  async function report(calendarUrl: string, from: number, to: number, expand: boolean) {
    const range = `start="${icsStamp(from)}" end="${icsStamp(to)}"`;
    const body = `<?xml version="1.0"?><C:calendar-query ${NS}><D:prop><D:getetag/><C:calendar-data>${expand ? `<C:expand ${range}/>` : ''}</C:calendar-data></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"><C:time-range ${range}/></C:comp-filter></C:comp-filter></C:filter></C:calendar-query>`;
    return request(calendarUrl, 'REPORT', body, { depth: '1' });
  }

  const ics = (e: EventPayload) => buildIcs([{ uid: e.uid, start: e.start, end: e.end, summary: e.summary, description: e.description, location: e.location }]);
  const put = (url: string, e: EventPayload, headers: Record<string, string> = {}) => request(url, 'PUT', ics(e), { 'content-type': 'text/calendar; charset=utf-8', ...headers });
  const resourceUrl = (eventId: string) => resolve(eventId.split('#')[0]!);

  return {
    listCalendars,
    async listEvents(calendarId, from, to) {
      const url = resolve(calendarId);
      let res = await report(url, from, to, true);
      // Tidak semua server mendukung expand → minta mentah, jabarkan sendiri
      if (res.status >= 400 && res.status !== 401 && res.status !== 403) res = await report(url, from, to, false);
      const out: ExternalEvent[] = [];
      for (const r of responses(expectOk(res, 'CalDAV').text)) {
        const data = inner(r, 'calendar-data');
        if (data) out.push(...eventsFromIcs(decode(data), resolve(hrefOf(r), url), from, to, userTz));
      }
      return out;
    },
    async getEvent(_calendarId, eventId) {
      const url = resourceUrl(eventId);
      const res = await request(url, 'GET');
      if (res.status === 404 || res.status === 410) return null;
      expectOk(res, 'CalDAV');
      return eventsFromIcs(res.text, url, -8.64e12, 8.64e12, userTz)[0] ?? null;
    },
    async createEvent(calendarId, event) {
      const url = resolve(`${encodeURIComponent(event.uid)}.ics`, `${resolve(calendarId).replace(/\/$/, '')}/`);
      const res = await put(url, event, { 'if-none-match': '*' });
      if (res.status !== 412) expectOk(res, 'CalDAV tulis');
      else expectOk(await put(url, event), 'CalDAV tulis');
      return { id: url };
    },
    async updateEvent(_calendarId, eventId, event) {
      const res = await put(resourceUrl(eventId), event, { 'if-match': '*' });
      if (res.status === 404 || res.status === 410 || res.status === 412) return null;
      expectOk(res, 'CalDAV tulis');
      return { id: eventId };
    },
    async deleteEvent(_calendarId, eventId) {
      const res = await request(resourceUrl(eventId), 'DELETE');
      if (res.status !== 404 && res.status !== 410) expectOk(res, 'CalDAV hapus');
    },
  };
}
