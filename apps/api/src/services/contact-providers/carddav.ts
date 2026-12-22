/** Apple iCloud Contacts / CardDAV (app-specific password). BELUM diuji dengan akun Apple nyata — diuji dengan server CardDAV tiruan (ADR-0040). */
import { parseVcards, buildVcard, patchVcardText, type SyncContact, type SyncValues } from '@omni/shared';
import { CalendarError, expectOk, type Http } from '../calendar-providers/types.ts';
import { decode, hrefOf, inner, responses, siteOf } from '../calendar-providers/caldav.ts';
import type { ContactProvider, RemoteLabel } from './types.ts';

export interface CarddavCredentials {
  serverUrl: string;
  username: string;
  password: string;
}
export const ICLOUD_CARDDAV = 'https://contacts.icloud.com/';
const NS = 'xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav"';

export function carddavProvider(creds: CarddavCredentials, http: Http): ContactProvider {
  const server = new URL(creds.serverUrl);
  const auth = `Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString('base64')}`;
  /** Kredensial hanya dikirim ke situs yang sama dengan server yang diisi pengguna (cegah redirect/SSRF). */
  function resolve(href: string, base: URL | string = server) {
    const u = new URL(href, base);
    if (u.protocol !== server.protocol || (u.host !== server.host && siteOf(u.hostname) !== siteOf(server.hostname))) throw new CalendarError('Server CardDAV mengarahkan ke situs lain — ditolak');
    return u.toString();
  }
  const request = (url: string, method: string, body?: string, headers: Record<string, string> = {}) => http(url, { method, body, headers: { authorization: auth, ...(body ? { 'content-type': method === 'PUT' ? 'text/vcard; charset=utf-8' : 'application/xml; charset=utf-8' } : {}), ...headers } });
  async function propfind(url: string, props: string, depth: '0' | '1') {
    return expectOk(await request(url, 'PROPFIND', `<?xml version="1.0"?><D:propfind ${NS}><D:prop>${props}</D:prop></D:propfind>`, { depth }), 'CardDAV').text;
  }

  let books: (RemoteLabel & { url: string })[] | null = null;
  async function addressBooks() {
    if (books) return books;
    const principal = hrefOf(inner(await propfind(server.toString(), '<D:current-user-principal/>', '0'), 'current-user-principal'));
    if (!principal) throw new CalendarError('Server tidak memberi principal CardDAV. Periksa URL server.');
    const principalUrl = resolve(principal);
    const home = hrefOf(inner(await propfind(principalUrl, '<C:addressbook-home-set/>', '0'), 'addressbook-home-set'));
    if (!home) throw new CalendarError('Server tidak memberi lokasi buku alamat');
    const homeUrl = resolve(home, principalUrl);
    const xml = await propfind(homeUrl, '<D:displayname/><D:resourcetype/>', '1');
    books = [];
    for (const r of responses(xml)) {
      if (!/<(?:[\w-]+:)?addressbook\b/i.test(inner(r, 'resourcetype') ?? '')) continue;
      const url = resolve(hrefOf(r), homeUrl);
      books.push({ id: url, url, name: decode(inner(r, 'displayname')?.trim() ?? '') || 'Kontak' });
    }
    return books;
  }

  const isGroup = (raw: string) => /^X-ADDRESSBOOKSERVER-KIND:group/im.test(raw);
  /** Cache vCard mentah per href agar update dapat menambal tanpa menghilangkan properti lain */
  const raws = new Map<string, string>();

  async function fetchBook(book: string): Promise<SyncContact[]> {
    const body = `<?xml version="1.0"?><C:addressbook-query ${NS}><D:prop><D:getetag/><C:address-data/></D:prop></C:addressbook-query>`;
    const res = expectOk(await request(book, 'REPORT', body, { depth: '1' }), 'CardDAV');
    const out: SyncContact[] = [];
    for (const r of responses(res.text)) {
      const data = inner(r, 'address-data');
      if (!data) continue;
      const raw = decode(data);
      if (isGroup(raw)) continue;
      const href = resolve(hrefOf(r), book);
      const etag = decode(inner(r, 'getetag')?.trim() ?? '') || undefined;
      for (const c of parseVcards(raw).contacts) {
        raws.set(href, raw);
        out.push({ ...c, externalId: href, etag });
      }
    }
    return out;
  }

  return {
    async labels() {
      return (await addressBooks()).map(({ id, name }) => ({ id, name }));
    },
    async list(label) {
      const all = await addressBooks();
      const sel = label ? all.filter((b) => b.id === label) : all;
      const out: SyncContact[] = [];
      for (const b of sel) out.push(...(await fetchBook(b.url)));
      return out;
    },
    async create(c, label) {
      const all = await addressBooks();
      const book = (label ? all.find((b) => b.id === label) : all[0]) ?? all[0];
      if (!book) throw new CalendarError('Tidak ada buku alamat di akun ini');
      const uid = crypto.randomUUID().toUpperCase();
      const url = resolve(`${uid}.vcf`, `${book.url.replace(/\/$/, '')}/`);
      const res = await request(url, 'PUT', buildVcard(c, uid), { 'if-none-match': '*' });
      expectOk(res, 'CardDAV tulis');
      return { externalId: url, etag: await etagOf(url) };
    },
    async update(externalId, etag, v) {
      const url = resolve(externalId);
      let raw = raws.get(url);
      if (!raw) {
        const g = await request(url, 'GET');
        raw = expectOk(g, 'CardDAV').text;
      }
      const res = await request(url, 'PUT', patchVcardText(raw, v), { ...(etag ? { 'if-match': etag } : {}) });
      if (res.status === 412) throw Object.assign(new Error('Kontak berubah di Apple sejak pratinjau — buat pratinjau ulang'), { code: 'STALE' });
      expectOk(res, 'CardDAV tulis');
      raws.delete(url);
      return { etag: await etagOf(url) };
    },
  };

  async function etagOf(url: string) {
    try {
      return decode(inner(await propfind(url, '<D:getetag/>', '0'), 'getetag')?.trim() ?? '') || null;
    } catch {
      return null;
    }
  }
}
