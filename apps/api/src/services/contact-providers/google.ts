/** Google Contacts lewat People API v1 (OAuth). BELUM diuji dengan akun Google nyata — diuji dengan Http tiruan (ADR-0040). */
import { emptySync, normalizeBirthday, type SyncContact, type SyncValues } from '@omni/shared';
import { expectOk, json, type Http } from '../calendar-providers/types.ts';
import type { ContactProvider, RemoteLabel } from './types.ts';

const API = 'https://people.googleapis.com/v1';
const FIELDS = 'names,phoneNumbers,emailAddresses,organizations,birthdays,addresses,memberships,metadata';
const UPDATE_FIELDS = 'names,phoneNumbers,emailAddresses,organizations,birthdays,addresses';

interface Person {
  resourceName: string;
  etag?: string;
  names?: { displayName?: string; givenName?: string; familyName?: string }[];
  phoneNumbers?: { value?: string; canonicalForm?: string }[];
  emailAddresses?: { value?: string }[];
  organizations?: { name?: string; title?: string }[];
  birthdays?: { date?: { year?: number; month?: number; day?: number } }[];
  addresses?: { streetAddress?: string; city?: string; region?: string; postalCode?: string; country?: string }[];
  memberships?: { contactGroupMembership?: { contactGroupResourceName?: string } }[];
}

const pad = (n: number) => String(n).padStart(2, '0');

export function fromPerson(p: Person, groupNames: Map<string, string>): SyncContact {
  const c = emptySync();
  c.externalId = p.resourceName;
  c.etag = p.etag;
  const n = p.names?.[0];
  c.name = n?.displayName ?? ([n?.givenName, n?.familyName].filter(Boolean).join(' ') || null);
  c.givenName = n?.givenName ?? null;
  c.familyName = n?.familyName ?? null;
  c.phones = (p.phoneNumbers ?? []).map((x) => x.canonicalForm ?? x.value ?? '').filter(Boolean);
  c.emails = (p.emailAddresses ?? []).map((x) => x.value ?? '').filter(Boolean);
  c.company = p.organizations?.[0]?.name ?? null;
  c.jobTitle = p.organizations?.[0]?.title ?? null;
  const d = p.birthdays?.find((b) => b.date?.month && b.date?.day)?.date;
  c.birthday = d ? normalizeBirthday(d.year ? `${d.year}-${pad(d.month!)}-${pad(d.day!)}` : `--${pad(d.month!)}-${pad(d.day!)}`) : null;
  const a = p.addresses?.[0];
  if (a) [c.street, c.city, c.region, c.postal, c.country] = [a.streetAddress ?? null, a.city ?? null, a.region ?? null, a.postalCode ?? null, a.country ?? null];
  c.labels = (p.memberships ?? []).map((m) => groupNames.get(m.contactGroupMembership?.contactGroupResourceName ?? '') ?? '').filter(Boolean);
  return c;
}

/** Terapkan field CRM ke person yang sudah ada (nilai pertama diganti, sisanya dipertahankan). */
export function applyValues(p: Person, v: Partial<SyncValues>): Person {
  const out: Person = { ...p };
  if (v.name) out.names = [{ ...(p.names?.[0] ?? {}), displayName: undefined, givenName: v.name, familyName: '' }, ...(p.names?.slice(1) ?? [])];
  if (v.phone) out.phoneNumbers = [{ ...(p.phoneNumbers?.[0] ?? {}), value: /^\d+$/.test(v.phone) ? `+${v.phone}` : v.phone, canonicalForm: undefined }, ...(p.phoneNumbers?.slice(1) ?? [])];
  if (v.email) out.emailAddresses = [{ ...(p.emailAddresses?.[0] ?? {}), value: v.email }, ...(p.emailAddresses?.slice(1) ?? [])];
  if (v.company) out.organizations = [{ ...(p.organizations?.[0] ?? {}), name: v.company }, ...(p.organizations?.slice(1) ?? [])];
  if (v.birthday) {
    const m = /^(?:(\d{4})-|--)(\d{2})-(\d{2})$/.exec(v.birthday);
    if (m) out.birthdays = [{ date: { ...(m[1] ? { year: +m[1] } : {}), month: +m[2]!, day: +m[3]! } }];
  }
  if (v.alamat !== undefined || v.kota !== undefined || v.provinsi !== undefined || v.kode_pos !== undefined) {
    const cur = p.addresses?.[0] ?? {};
    out.addresses = [{ ...cur, ...(v.alamat != null ? { streetAddress: v.alamat } : {}), ...(v.kota != null ? { city: v.kota } : {}), ...(v.provinsi != null ? { region: v.provinsi } : {}), ...(v.kode_pos != null ? { postalCode: v.kode_pos } : {}) }, ...(p.addresses?.slice(1) ?? [])];
  }
  return out;
}

export function toPerson(c: SyncContact, labelResource: string | null): Person {
  const p: Person = { resourceName: '' };
  const base = applyValues(p, { name: c.name, phone: c.phones[0] ?? null, email: c.emails[0] ?? null, company: c.company, birthday: c.birthday, alamat: c.street, kota: c.city, provinsi: c.region, kode_pos: c.postal });
  if (c.givenName != null || c.familyName != null) base.names = [{ givenName: c.givenName ?? '', familyName: c.familyName ?? '' }];
  if (labelResource) base.memberships = [{ contactGroupMembership: { contactGroupResourceName: labelResource } }];
  delete (base as { resourceName?: string }).resourceName;
  return base;
}

export function googleContacts(token: () => Promise<string>, http: Http): ContactProvider {
  const call = async (url: string, method = 'GET', body?: unknown) =>
    http(url, { method, body: body ? JSON.stringify(body) : undefined, headers: { authorization: `Bearer ${await token()}`, ...(body ? { 'content-type': 'application/json' } : {}) } });

  async function groups(): Promise<(RemoteLabel & { type: string })[]> {
    const res = json<{ contactGroups?: { resourceName: string; name?: string; formattedName?: string; groupType?: string }[] }>(expectOk(await call(`${API}/contactGroups?pageSize=200`), 'Google Contacts'));
    return (res.contactGroups ?? []).map((g) => ({ id: g.resourceName, name: g.formattedName ?? g.name ?? g.resourceName, type: g.groupType ?? '' }));
  }

  return {
    async labels() {
      return (await groups()).filter((g) => g.type === 'USER_CONTACT_GROUP').map(({ id, name }) => ({ id, name }));
    },
    async list(label) {
      const names = new Map((await groups()).map((g) => [g.id, g.name]));
      const out: SyncContact[] = [];
      let page = '';
      do {
        const q = new URLSearchParams({ personFields: FIELDS, pageSize: '1000', ...(page ? { pageToken: page } : {}) });
        const res = json<{ connections?: Person[]; nextPageToken?: string }>(expectOk(await call(`${API}/people/me/connections?${q}`), 'Google Contacts'));
        for (const p of res.connections ?? []) {
          if (label && !p.memberships?.some((m) => m.contactGroupMembership?.contactGroupResourceName === label)) continue;
          out.push(fromPerson(p, names));
        }
        page = res.nextPageToken ?? '';
      } while (page);
      return out;
    },
    async ensureLabel(name) {
      const found = (await groups()).find((g) => g.name.toLowerCase() === name.toLowerCase() && g.type === 'USER_CONTACT_GROUP');
      if (found) return found.id;
      const res = json<{ resourceName: string }>(expectOk(await call(`${API}/contactGroups`, 'POST', { contactGroup: { name } }), 'Google Contacts'));
      return res.resourceName;
    },
    async create(c, label) {
      const res = json<Person>(expectOk(await call(`${API}/people:createContact?personFields=${FIELDS}`, 'POST', toPerson(c, label)), 'Google Contacts'));
      return { externalId: res.resourceName, etag: res.etag ?? null };
    },
    async update(externalId, etag, v) {
      // Ambil person terbaru → ganti hanya field yang dikirim → tulis dengan etag terbaru (bila berubah di Google → 400/409 → pratinjau ulang)
      const cur = json<Person>(expectOk(await call(`${API}/${externalId}?personFields=${FIELDS}`), 'Google Contacts'));
      if (etag && cur.etag && cur.etag !== etag) throw Object.assign(new Error('Kontak berubah di Google sejak pratinjau — buat pratinjau ulang'), { code: 'STALE' });
      const next = applyValues(cur, v);
      const res = json<Person>(expectOk(await call(`${API}/${externalId}:updateContact?updatePersonFields=${UPDATE_FIELDS}&personFields=${FIELDS}`, 'PATCH', { ...next, etag: cur.etag }), 'Google Contacts'));
      return { etag: res.etag ?? null };
    },
  };
}
