/**
 * Sinkron & impor/ekspor kontak eksternal (ADR-0040) — logika MURNI (tanpa I/O) agar server dan web identik:
 * vCard 3.0/4.0, CSV (Google/Outlook/Indonesia/format ekspor sendiri), pemetaan field, dan diff tiga arah.
 */
import { normalizePhone } from './smart.ts';

export interface SyncContact {
  /** ID di penyedia (resource name Google, href CardDAV, UID vCard) */
  externalId?: string;
  etag?: string;
  name: string | null;
  givenName?: string | null;
  familyName?: string | null;
  phones: string[];
  emails: string[];
  company: string | null;
  jobTitle?: string | null;
  /** YYYY-MM-DD, atau --MM-DD bila tanpa tahun */
  birthday: string | null;
  street: string | null;
  city: string | null;
  region: string | null;
  postal: string | null;
  country: string | null;
  labels: string[];
}

export const emptySync = (): SyncContact => ({ name: null, phones: [], emails: [], company: null, birthday: null, street: null, city: null, region: null, postal: null, country: null, labels: [] });

// ── Field yang disinkronkan (nama = kunci tampilan; alamat memakai kunci field alamat CRM) ───────
export const SYNC_FIELDS = ['name', 'phone', 'email', 'company', 'birthday', 'alamat', 'kota', 'provinsi', 'kode_pos'] as const;
export type SyncField = (typeof SYNC_FIELDS)[number];
export type SyncValues = Record<SyncField, string | null>;
export const SYNC_FIELD_LABEL: Record<SyncField, string> = { name: 'Nama', phone: 'Nomor HP', email: 'Email', company: 'Perusahaan', birthday: 'Tanggal lahir', alamat: 'Alamat', kota: 'Kota', provinsi: 'Provinsi', kode_pos: 'Kode pos' };

const clean = (v: string | null | undefined) => {
  const t = (v ?? '').replace(/\s+/g, ' ').trim();
  return t || null;
};

export function normalizeBirthday(raw: string | null | undefined): string | null {
  const t = (raw ?? '').trim();
  let m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(t);
  if (m && +m[2]! >= 1 && +m[2]! <= 12 && +m[3]! >= 1 && +m[3]! <= 31) return m[1] === '0000' || m[1] === '1604' ? `--${m[2]}-${m[3]}` : `${m[1]}-${m[2]}-${m[3]}`;
  m = /^--(\d{2})-?(\d{2})$/.exec(t);
  if (m && +m[1]! >= 1 && +m[1]! <= 12 && +m[2]! >= 1 && +m[2]! <= 31) return `--${m[1]}-${m[2]}`;
  m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(t); // dd/mm/yyyy (format Indonesia)
  if (m && +m[2]! >= 1 && +m[2]! <= 12 && +m[1]! >= 1 && +m[1]! <= 31) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  return null;
}

export function toValues(c: SyncContact, countryCode = '62'): SyncValues {
  return {
    name: clean(c.name),
    phone: c.phones.map((p) => normalizePhone(p, countryCode)).find(Boolean) ?? null,
    email: c.emails.map((e) => e.trim().toLowerCase()).find((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) ?? null,
    company: clean(c.company),
    birthday: normalizeBirthday(c.birthday),
    alamat: clean(c.street),
    kota: clean(c.city),
    provinsi: clean(c.region),
    kode_pos: clean(c.postal),
  };
}

/** Semua nomor & email (ternormalisasi) untuk pencocokan duplikat — termasuk yang tidak ikut diimpor. */
export function matchKeys(c: SyncContact, countryCode = '62') {
  return {
    phones: [...new Set(c.phones.map((p) => normalizePhone(p, countryCode)).filter((p): p is string => !!p))],
    emails: [...new Set(c.emails.map((e) => e.trim().toLowerCase()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)))],
  };
}

// ── Diff tiga arah ─────────────────────────────────────────────────────────────────────────────
export type FieldPolicy = 'ask' | 'crm' | 'remote';
export type SyncMode = 'import_only' | 'export_only' | 'two_way';
export type FieldKind = 'fill_local' | 'fill_remote' | 'remote_changed' | 'local_changed' | 'conflict';
export type Resolution = 'remote' | 'local' | 'skip';
export interface FieldChange {
  field: SyncField;
  local: string | null;
  remote: string | null;
  base: string | null;
  kind: FieldKind;
  /** Usulan awal; pengguna dapat mengubahnya di pratinjau. 'local' = kirim nilai CRM ke penyedia, 'remote' = ambil nilai penyedia ke CRM */
  default: Resolution;
}

const same = (a: string | null, b: string | null) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

/**
 * Aturan sumber kebenaran per field:
 *  - kosong di salah satu sisi → isi sisi yang kosong (tidak menimpa apa pun);
 *  - kedua sisi berbeda: bila hanya satu sisi berubah sejak sinkron terakhir (base) → perubahan itu yang diusulkan;
 *    bila keduanya berubah (atau belum ada base) → KONFLIK, usulan "lewati" kecuali kebijakan field = crm/remote;
 *  - kebijakan `crm` = CRM sumber kebenaran (nilai penyedia tidak pernah diambil); `remote` = penyedia sumber kebenaran.
 *  - mode `import_only` tidak pernah mengirim ke penyedia; `export_only` tidak pernah mengambil.
 */
export function diffFields(local: SyncValues, remote: SyncValues, base: Partial<SyncValues> | null, policy: Partial<Record<SyncField, FieldPolicy>>, mode: SyncMode): FieldChange[] {
  const out: FieldChange[] = [];
  for (const f of SYNC_FIELDS) {
    const l = local[f];
    const r = remote[f];
    if (same(l, r)) continue;
    const b = base ? (base[f] ?? null) : null;
    const pol = policy[f] ?? 'ask';
    let kind: FieldKind;
    let def: Resolution;
    if (!l) [kind, def] = ['fill_local', 'remote'];
    else if (!r) [kind, def] = ['fill_remote', 'local'];
    else if (base && same(l, b) && !same(r, b)) [kind, def] = ['remote_changed', 'remote'];
    else if (base && same(r, b) && !same(l, b)) [kind, def] = ['local_changed', 'local'];
    else [kind, def] = ['conflict', 'skip'];
    if (l && r) {
      if (pol === 'crm') def = 'local';
      else if (pol === 'remote') def = 'remote';
    }
    // Kebijakan CRM: nilai CRM selalu menang → field kosong di CRM tetap boleh diisi dari penyedia
    if (mode === 'import_only' && def === 'local') def = 'skip';
    if (mode === 'export_only' && def === 'remote') def = 'skip';
    out.push({ field: f, local: l, remote: r, base: b, kind, default: def });
  }
  return out;
}

// ── vCard ──────────────────────────────────────────────────────────────────────────────────────────
const unescapeV = (s: string) => s.replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
const escapeV = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');

/** Pisah di `sep` yang tidak di-escape. */
function splitUnescaped(s: string, sep: string) {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) {
      cur += s[i]! + s[i + 1]!;
      i++;
    } else if (s[i] === sep) {
      out.push(cur);
      cur = '';
    } else cur += s[i];
  }
  out.push(cur);
  return out;
}

function decodeQp(s: string) {
  const bytes: number[] = [];
  const t = s.replace(/=\r?\n/g, '');
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '=' && /^[0-9a-f]{2}$/i.test(t.slice(i + 1, i + 3))) {
      bytes.push(parseInt(t.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(...new TextEncoder().encode(t[i]!));
  }
  return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
}

export interface VcardParse {
  contacts: SyncContact[];
  /** Kartu yang dilewati beserta alasannya (nomor baris kartu 1-based) */
  skipped: { index: number; reason: string }[];
}

export const MAX_VCARDS = 5000;

export function parseVcards(text: string): VcardParse {
  const src = text.replace(/^\ufeff/, '');
  // Unfolding (RFC 6350 §3.2) + lanjutan quoted-printable vCard 2.1
  const raw = src.split(/\r\n|\n|\r/);
  const lines: string[] = [];
  for (const l of raw) {
    if (/^[ \t]/.test(l) && lines.length) lines[lines.length - 1] += l.slice(1);
    else if (lines.length && /ENCODING=QUOTED-PRINTABLE/i.test(lines[lines.length - 1]!) && /=$/.test(lines[lines.length - 1]!)) lines[lines.length - 1] = lines[lines.length - 1]!.slice(0, -1) + l;
    else lines.push(l);
  }
  const result: VcardParse = { contacts: [], skipped: [] };
  let cur: SyncContact | null = null;
  let n: [string, string, string, string, string] | null = null;
  let fn: string | null = null;
  let version = '3.0';
  let idx = 0;
  const finish = () => {
    if (!cur) return;
    idx++;
    const given = n?.[1] ?? null;
    const family = n?.[0] ?? null;
    const composed = [n?.[3], given, n?.[2], family, n?.[4]].map((x) => (x ?? '').trim()).filter(Boolean).join(' ');
    cur.givenName = given || null;
    cur.familyName = family || null;
    cur.name = clean(fn) ?? clean(composed) ?? (cur.company ? null : null);
    if (!cur.name && !cur.phones.length && !cur.emails.length) result.skipped.push({ index: idx, reason: 'Kartu kosong (tanpa nama, nomor, maupun email)' });
    else if (result.contacts.length >= MAX_VCARDS) result.skipped.push({ index: idx, reason: `Melebihi batas ${MAX_VCARDS} kontak per impor` });
    else result.contacts.push(cur);
    cur = null;
    n = null;
    fn = null;
  };
  for (const line of lines) {
    if (!line.trim()) continue;
    const up = line.trim().toUpperCase();
    if (up === 'BEGIN:VCARD') {
      cur = emptySync();
      n = null;
      fn = null;
      version = '3.0';
      continue;
    }
    if (up === 'END:VCARD') {
      finish();
      continue;
    }
    if (!cur) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const head = line.slice(0, colon);
    let value = line.slice(colon + 1);
    const parts = head.split(';');
    const name = parts[0]!.replace(/^[\w-]+\./, '').toUpperCase(); // buang awalan grup (item1.TEL)
    const params = parts.slice(1).join(';').toUpperCase();
    if (/ENCODING=QUOTED-PRINTABLE/.test(params)) value = decodeQp(value);
    switch (name) {
      case 'VERSION':
        version = value.trim();
        break;
      case 'FN':
        fn = unescapeV(value);
        break;
      case 'N': {
        const p = splitUnescaped(value, ';').map(unescapeV);
        n = [p[0] ?? '', p[1] ?? '', p[2] ?? '', p[3] ?? '', p[4] ?? ''];
        break;
      }
      case 'TEL':
        if (value.trim()) cur.phones.push(unescapeV(value).replace(/^tel:/i, '').trim());
        break;
      case 'EMAIL':
        if (value.trim()) cur.emails.push(unescapeV(value).replace(/^mailto:/i, '').trim());
        break;
      case 'ORG':
        cur.company = clean(splitUnescaped(value, ';').map(unescapeV)[0]) ?? cur.company;
        break;
      case 'TITLE':
        cur.jobTitle = clean(unescapeV(value));
        break;
      case 'BDAY':
        cur.birthday = normalizeBirthday(value);
        break;
      case 'ADR': {
        if (cur.street || cur.city) break; // hanya alamat pertama
        const p = splitUnescaped(value, ';').map((x) => unescapeV(x).trim());
        cur.street = clean([p[1], p[2]].filter(Boolean).join(' ')) ;
        cur.city = clean(p[3]);
        cur.region = clean(p[4]);
        cur.postal = clean(p[5]);
        cur.country = clean(p[6]);
        break;
      }
      case 'CATEGORIES':
        cur.labels.push(...splitUnescaped(value, ',').map((x) => unescapeV(x).trim()).filter(Boolean));
        break;
      case 'UID':
        cur.externalId = value.trim();
        break;
      default:
        break;
    }
  }
  void version;
  if (cur) finish(); // BEGIN tanpa END
  return result;
}

const fold = (line: string) => {
  // Lipat pada 75 oktet, jangan memotong karakter multibyte
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = '';
  let size = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (size + b > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      size = 0;
    }
    cur += ch;
    size += b;
  }
  out.push(cur);
  return out.join('\r\n ');
};

export function buildVcard(c: SyncContact, uid: string, rev = new Date()): string {
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`];
  const name = c.name ?? '';
  // Nama Indonesia sering satu kata/banyak kata tanpa nama keluarga: tanpa N eksplisit, seluruh nama masuk "given"
  const [given, family] = c.givenName != null || c.familyName != null ? [c.givenName ?? '', c.familyName ?? ''] : [name, ''];
  lines.push(`N:${escapeV(family)};${escapeV(given)};;;`, `FN:${escapeV(name || c.phones[0] || c.emails[0] || 'Tanpa nama')}`);
  for (const p of c.phones) lines.push(`TEL;TYPE=CELL:${p.startsWith('+') || !/^\d+$/.test(p) ? p : `+${p}`}`);
  for (const e of c.emails) lines.push(`EMAIL;TYPE=INTERNET:${e}`);
  if (c.company) lines.push(`ORG:${escapeV(c.company)}`);
  if (c.jobTitle) lines.push(`TITLE:${escapeV(c.jobTitle)}`);
  if (c.birthday) lines.push(`BDAY:${c.birthday.startsWith('--') ? `--${c.birthday.slice(2).replace('-', '')}` : c.birthday}`);
  if (c.street || c.city || c.region || c.postal || c.country) lines.push(`ADR;TYPE=HOME:;;${escapeV(c.street ?? '')};${escapeV(c.city ?? '')};${escapeV(c.region ?? '')};${escapeV(c.postal ?? '')};${escapeV(c.country ?? '')}`);
  if (c.labels.length) lines.push(`CATEGORIES:${c.labels.map(escapeV).join(',')}`);
  lines.push(`REV:${rev.toISOString().replace(/[-:]|\.\d+/g, '')}`, 'END:VCARD');
  return lines.map(fold).join('\r\n') + '\r\n';
}

// ── CSV ────────────────────────────────────────────────────────────────────────────────────────────────
/** Parser CSV RFC 4180 (kutip ganda, newline dalam sel, BOM, pemisah , ; atau tab terdeteksi otomatis). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\ufeff/, '');
  const first = src.split(/\r?\n/, 1)[0] ?? '';
  const delim = [',', ';', '\t'].map((d) => [d, first.split(d).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') (cell += '"', i++);
        else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) (row.push(cell), (cell = ''));
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');
type CsvKey = 'name' | 'given' | 'family' | 'phone' | 'email' | 'company' | 'title' | 'birthday' | 'street' | 'city' | 'region' | 'postal' | 'country' | 'labels';
const CSV_ALIAS: Record<CsvKey, string[]> = {
  name: ['name', 'fullname', 'displayname', 'nama', 'namalengkap', 'contactname'],
  given: ['givenname', 'firstname', 'namadepan'],
  family: ['familyname', 'lastname', 'surname', 'namabelakang'],
  phone: ['phone', 'telepon', 'telephone', 'hp', 'nohp', 'nomorhp', 'mobile', 'mobilephone', 'phone1value', 'primaryphone', 'whatsapp', 'nomor', 'handphone', 'phonenumber'],
  email: ['email', 'emailaddress', 'surel', 'email1value', 'ematladdress', 'primaryemail'],
  company: ['company', 'perusahaan', 'organization', 'organizationname', 'organization1name', 'organisasi', 'instansi'],
  title: ['jobtitle', 'title', 'jabatan', 'organization1title', 'organizationtitle'],
  birthday: ['birthday', 'tanggallahir', 'tgllahir', 'dob', 'birthdate'],
  street: ['alamat', 'street', 'address', 'address1street', 'homestreet', 'businessstreet', 'address1formatted'],
  city: ['kota', 'city', 'address1city', 'homecity', 'kabupaten'],
  region: ['provinsi', 'state', 'region', 'address1region', 'homestate'],
  postal: ['kodepos', 'postalcode', 'zip', 'address1postalcode', 'homepostalcode', 'postcode'],
  country: ['negara', 'country', 'address1country', 'homecountryregion'],
  labels: ['labels', 'label', 'groups', 'group', 'categories', 'tag', 'tags', 'grup'],
};

export interface CsvMapping {
  /** indeks kolom per kunci (kolom nomor/email boleh lebih dari satu) */
  cols: Partial<Record<CsvKey, number[]>>;
  unmapped: string[];
}

export function mapCsvHeaders(headers: string[]): CsvMapping {
  const cols: CsvMapping['cols'] = {};
  const unmapped: string[] = [];
  headers.forEach((h, i) => {
    const n = norm(h);
    // Kolom bernomor Google ("Phone 2 - Value", "E-mail 2 - Value") ikut sebagai kolom tambahan
    const multi = /^(phone|email)\d+value$/.test(n) ? n.replace(/\d+/, '1') : n;
    const key = (Object.keys(CSV_ALIAS) as CsvKey[]).find((k) => CSV_ALIAS[k].includes(n) || CSV_ALIAS[k].includes(multi) || (k === 'email' && n === 'email1value'));
    if (key) (cols[key] ??= []).push(i);
    else if (n) unmapped.push(h);
  });
  return { cols, unmapped };
}

export function csvToContacts(rows: string[][]): { contacts: SyncContact[]; mapping: CsvMapping; skipped: { index: number; reason: string }[] } {
  const [head, ...body] = rows;
  const mapping = mapCsvHeaders(head ?? []);
  const get = (r: string[], k: CsvKey) => (mapping.cols[k] ?? []).map((i) => (r[i] ?? '').trim()).filter(Boolean);
  const out: SyncContact[] = [];
  const skipped: { index: number; reason: string }[] = [];
  body.slice(0, MAX_VCARDS + 1).forEach((r, i) => {
    const c = emptySync();
    c.givenName = get(r, 'given')[0] ?? null;
    c.familyName = get(r, 'family')[0] ?? null;
    c.name = get(r, 'name')[0] ?? ([c.givenName, c.familyName].filter(Boolean).join(' ') || null);
    // Sel Google bisa memuat beberapa nilai dipisah " ::: "
    c.phones = get(r, 'phone').flatMap((v) => v.split(/\s*:::\s*/));
    c.emails = get(r, 'email').flatMap((v) => v.split(/\s*:::\s*/));
    c.company = get(r, 'company')[0] ?? null;
    c.jobTitle = get(r, 'title')[0] ?? null;
    c.birthday = normalizeBirthday(get(r, 'birthday')[0]);
    c.street = get(r, 'street')[0] ?? null;
    c.city = get(r, 'city')[0] ?? null;
    c.region = get(r, 'region')[0] ?? null;
    c.postal = get(r, 'postal')[0] ?? null;
    c.country = get(r, 'country')[0] ?? null;
    c.labels = get(r, 'labels').flatMap((v) => v.split(/\s*(?::::|:::|;|,)\s*/)).filter(Boolean);
    if (!c.name && !c.phones.length && !c.emails.length) skipped.push({ index: i + 1, reason: 'Baris kosong (tanpa nama, nomor, maupun email)' });
    else if (out.length >= MAX_VCARDS) skipped.push({ index: i + 1, reason: `Melebihi batas ${MAX_VCARDS} kontak per impor` });
    else out.push(c);
  });
  return { contacts: out, mapping, skipped };
}

export const CSV_EXPORT_HEADER = ['Name', 'Given Name', 'Family Name', 'E-mail 1 - Value', 'Phone 1 - Value', 'Organization Name', 'Birthday', 'Address 1 - Street', 'Address 1 - City', 'Address 1 - Region', 'Address 1 - Postal Code', 'Address 1 - Country', 'Labels'];

/** Sel CSV aman: kutip ganda + awalan ' untuk mencegah injeksi formula spreadsheet. */
export function csvCell(v: unknown) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^\+?\d[\d\s-]*$/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function contactsToCsv(list: SyncContact[]): string {
  const lines = list.map((c) => [c.name, c.givenName, c.familyName, c.emails[0], c.phones[0] ? (/^\d+$/.test(c.phones[0]) ? `+${c.phones[0]}` : c.phones[0]) : '', c.company, c.birthday, c.street, c.city, c.region, c.postal, c.country, c.labels.join(' ::: ')].map(csvCell).join(','));
  return `\ufeff${[CSV_EXPORT_HEADER.map(csvCell).join(','), ...lines].join('\r\n')}\r\n`;
}

// ── Patch vCard yang sudah ada (menjaga properti lain: foto, grup, X-*) ──────────────────────────────
/**
 * Ubah hanya properti yang dipetakan (FN/N, TEL pertama, EMAIL pertama, ORG, BDAY, ADR pertama) pada teks vCard mentah.
 * Properti lain (foto, catatan, grup, X-*) dibiarkan utuh — penting agar tulis-balik ke Apple tidak menghilangkan data.
 */
export function patchVcardText(raw: string, v: Partial<SyncValues>): string {
  const lines: string[] = [];
  for (const l of raw.split(/\r\n|\n|\r/)) {
    if (/^[ \t]/.test(l) && lines.length) lines[lines.length - 1] += l.slice(1);
    else lines.push(l);
  }
  const propName = (l: string) => l.split(':', 1)[0]!.split(';')[0]!.replace(/^[\w-]+\./, '').toUpperCase();
  const endIdx = lines.findIndex((l) => l.trim().toUpperCase() === 'END:VCARD');
  const body = endIdx >= 0 ? lines.slice(0, endIdx) : lines.filter((l) => l.trim());
  const replaceFirst = (name: string, nl: string | null) => {
    const i = body.findIndex((l) => propName(l) === name);
    if (nl === null) return;
    if (i >= 0) body[i] = nl;
    else body.push(nl);
  };
  if (v.name !== undefined && v.name !== null) {
    replaceFirst('FN', `FN:${escapeV(v.name)}`);
    // N: hanya bila ada; isi ulang dengan seluruh nama di "given" agar konsisten dengan FN
    const ni = body.findIndex((l) => propName(l) === 'N');
    if (ni >= 0) body[ni] = `N:;${escapeV(v.name)};;;`;
  }
  if (v.phone) {
    const t = /^\d+$/.test(v.phone) ? `+${v.phone}` : v.phone;
    const i = body.findIndex((l) => propName(l) === 'TEL');
    if (i >= 0) body[i] = body[i]!.replace(/:[^:]*$/, `:${t}`);
    else body.push(`TEL;TYPE=CELL:${t}`);
  }
  if (v.email) {
    const i = body.findIndex((l) => propName(l) === 'EMAIL');
    if (i >= 0) body[i] = body[i]!.replace(/:[^:]*$/, `:${v.email}`);
    else body.push(`EMAIL;TYPE=INTERNET:${v.email}`);
  }
  if (v.company) {
    const i = body.findIndex((l) => propName(l) === 'ORG');
    body[i >= 0 ? i : body.length] = `ORG:${escapeV(v.company)}`;
  }
  if (v.birthday) replaceFirst('BDAY', `BDAY:${v.birthday.startsWith('--') ? `--${v.birthday.slice(2).replace('-', '')}` : v.birthday}`);
  if (v.alamat !== undefined || v.kota !== undefined || v.provinsi !== undefined || v.kode_pos !== undefined) {
    const i = body.findIndex((l) => propName(l) === 'ADR');
    const cur = i >= 0 ? splitUnescaped(body[i]!.slice(body[i]!.indexOf(':') + 1), ';') : [];
    const f = [cur[0] ?? '', cur[1] ?? '', v.alamat != null ? escapeV(v.alamat) : (cur[2] ?? ''), v.kota != null ? escapeV(v.kota) : (cur[3] ?? ''), v.provinsi != null ? escapeV(v.provinsi) : (cur[4] ?? ''), v.kode_pos != null ? escapeV(v.kode_pos) : (cur[5] ?? ''), cur[6] ?? ''];
    const head = i >= 0 ? body[i]!.slice(0, body[i]!.indexOf(':')) : 'ADR;TYPE=HOME';
    body[i >= 0 ? i : body.length] = `${head}:${f.join(';')}`;
  }
  const rev = body.findIndex((l) => propName(l) === 'REV');
  const revLine = `REV:${new Date().toISOString().replace(/[-:]|\.\d+/g, '')}`;
  if (rev >= 0) body[rev] = revLine;
  return [...body, 'END:VCARD'].map(fold).join('\r\n') + '\r\n';
}

/** Terapkan nilai field sinkron pada SyncContact (nilai pertama diganti; sisanya tetap). Dipakai penyedia tiruan & uji. */
export function applyPatchValues(c: SyncContact, v: Partial<SyncValues>): SyncContact {
  const out: SyncContact = { ...c, phones: [...c.phones], emails: [...c.emails], labels: [...c.labels] };
  if (v.name != null) out.name = v.name;
  if (v.phone != null) out.phones = [v.phone, ...c.phones.slice(1)];
  if (v.email != null) out.emails = [v.email, ...c.emails.slice(1)];
  if (v.company != null) out.company = v.company;
  if (v.birthday != null) out.birthday = v.birthday;
  if (v.alamat != null) out.street = v.alamat;
  if (v.kota != null) out.city = v.kota;
  if (v.provinsi != null) out.region = v.provinsi;
  if (v.kode_pos != null) out.postal = v.kode_pos;
  return out;
}
