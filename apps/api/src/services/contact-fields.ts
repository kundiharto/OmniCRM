import { asc, eq } from 'drizzle-orm';
import { contactFieldDefs } from '@omni/db';
import { cleanSocialLink, normalizePhone } from '@omni/shared';
import { db } from '../context.ts';

/** Field dinamis kontak (ADR-0020 §1): tipe, preset Indonesia, konversi & validasi nilai. */

export const FIELD_TYPES = ['text', 'textarea', 'number', 'currency', 'date', 'select', 'multiselect', 'boolean', 'url', 'email', 'phone', 'social'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
type Def = typeof contactFieldDefs.$inferSelect;

type PresetField = { key: string; label: string; type: FieldType; group: string; options?: string[]; placeholder?: string; helpText?: string; showInList?: boolean };
/** Preset siap pakai untuk bisnis Indonesia — admin dapat memasang per grup, lalu mengubah/menyembunyikan. */
export const PRESET_FIELDS: PresetField[] = [
  { group: 'Identitas', key: 'nama_panggilan', label: 'Nama panggilan', type: 'text', placeholder: 'mis. Kak Dina', helpText: 'Dipakai sebagai {{nama_panggilan}} di pesan' },
  { group: 'Identitas', key: 'jenis_kelamin', label: 'Jenis kelamin', type: 'select', options: ['Laki-laki', 'Perempuan'] },
  { group: 'Identitas', key: 'tanggal_lahir', label: 'Tanggal lahir', type: 'date', helpText: 'Dipakai otomasi ucapan ulang tahun & segmen' },
  { group: 'Identitas', key: 'pekerjaan', label: 'Pekerjaan', type: 'text' },
  { group: 'Identitas', key: 'jabatan', label: 'Jabatan', type: 'text' },
  { group: 'Identitas', key: 'status_pernikahan', label: 'Status pernikahan', type: 'select', options: ['Lajang', 'Menikah', 'Cerai'] },
  { group: 'Kontak lain', key: 'telepon_lain', label: 'Telepon lain', type: 'phone' },
  { group: 'Kontak lain', key: 'email_lain', label: 'Email lain', type: 'email' },
  { group: 'Kontak lain', key: 'instagram', label: 'Instagram', type: 'social', placeholder: '@username' },
  { group: 'Kontak lain', key: 'tiktok', label: 'TikTok', type: 'social', placeholder: '@username' },
  { group: 'Kontak lain', key: 'facebook', label: 'Facebook', type: 'url', placeholder: 'https://facebook.com/…' },
  { group: 'Kontak lain', key: 'website', label: 'Website', type: 'url', placeholder: 'https://…' },
  { group: 'Alamat', key: 'alamat', label: 'Alamat', type: 'textarea', placeholder: 'Jalan, nomor, RT/RW' },
  { group: 'Alamat', key: 'kelurahan', label: 'Kelurahan/Desa', type: 'text' },
  { group: 'Alamat', key: 'kecamatan', label: 'Kecamatan', type: 'text' },
  { group: 'Alamat', key: 'kota', label: 'Kota/Kabupaten', type: 'text', showInList: true },
  { group: 'Alamat', key: 'provinsi', label: 'Provinsi', type: 'text' },
  { group: 'Alamat', key: 'kode_pos', label: 'Kode pos', type: 'text' },
  { group: 'Alamat', key: 'patokan', label: 'Patokan / catatan kurir', type: 'text', placeholder: 'mis. pagar hijau, sebelah masjid' },
  { group: 'Bisnis', key: 'tipe_pelanggan', label: 'Tipe pelanggan', type: 'select', options: ['Perorangan', 'Reseller', 'Dropshipper', 'Distributor', 'Korporat / Instansi'], showInList: true },
  { group: 'Bisnis', key: 'nama_usaha', label: 'Nama usaha / toko', type: 'text' },
  { group: 'Bisnis', key: 'bidang_usaha', label: 'Bidang usaha', type: 'text' },
  { group: 'Bisnis', key: 'termin_pembayaran', label: 'Termin pembayaran', type: 'select', options: ['Tunai', 'Transfer', 'COD', 'Tempo 7 hari', 'Tempo 14 hari', 'Tempo 30 hari'] },
  { group: 'Bisnis', key: 'limit_kredit', label: 'Limit kredit', type: 'currency' },
  { group: 'Bisnis', key: 'referensi_dari', label: 'Direferensikan oleh', type: 'text' },
  { group: 'Preferensi', key: 'channel_favorit', label: 'Channel favorit', type: 'select', options: ['WhatsApp', 'Telepon', 'Email', 'Instagram', 'Telegram'] },
  { group: 'Preferensi', key: 'waktu_dihubungi', label: 'Waktu terbaik dihubungi', type: 'multiselect', options: ['Pagi', 'Siang', 'Sore', 'Malam', 'Akhir pekan'] },
  { group: 'Preferensi', key: 'bahasa', label: 'Bahasa', type: 'select', options: ['Indonesia', 'English', 'Jawa', 'Sunda', 'Lainnya'] },
  { group: 'Preferensi', key: 'minat', label: 'Minat / kategori produk', type: 'multiselect', options: ['Fashion', 'Kecantikan', 'Elektronik', 'Makanan & minuman', 'Rumah tangga', 'Hobi', 'Jasa'] },
  { group: 'Preferensi', key: 'ukuran', label: 'Ukuran', type: 'select', options: ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'] },
  { group: 'Preferensi', key: 'catatan_preferensi', label: 'Catatan preferensi', type: 'textarea', placeholder: 'mis. suka warna pastel, tidak mau ditelepon' },
];
export const PRESET_GROUPS = [...new Set(PRESET_FIELDS.map((f) => f.group))];

export async function installPreset(workspaceId: string, groups: string[]) {
  const [last] = await db.select({ p: contactFieldDefs.position }).from(contactFieldDefs).where(eq(contactFieldDefs.workspaceId, workspaceId)).orderBy(asc(contactFieldDefs.position)).limit(1);
  let pos = (last?.p ?? 0) + 1;
  const rows = PRESET_FIELDS.filter((f) => groups.includes(f.group)).map((f) => ({
    workspaceId,
    key: f.key,
    label: f.label,
    type: f.type,
    group: f.group,
    options: f.options ?? [],
    placeholder: f.placeholder ?? null,
    helpText: f.helpText ?? null,
    showInList: f.showInList ?? false,
    preset: true,
    position: pos++ * 10,
  }));
  if (!rows.length) return 0;
  const inserted = await db.insert(contactFieldDefs).values(rows).onConflictDoNothing().returning({ id: contactFieldDefs.id });
  return inserted.length;
}

export class FieldError extends Error {}

/** Konversi & validasi nilai mentah (UI, API, impor CSV) menurut tipe field. null = kosongkan. */
export function coerceField(d: Pick<Def, 'type' | 'label' | 'options'>, raw: unknown): unknown {
  if (raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && !raw.length)) return null;
  const str = typeof raw === 'string' ? raw.trim() : String(raw);
  const fail = (m: string) => {
    throw new FieldError(`${d.label}: ${m}`);
  };
  switch (d.type as FieldType) {
    case 'number':
    case 'currency': {
      const n = typeof raw === 'number' ? raw : Number(str.replace(/^rp\.?\s*/i, '').replace(/[.\s](?=\d{3}(\D|$))/g, '').replace(',', '.'));
      if (!Number.isFinite(n)) fail('harus angka');
      return d.type === 'currency' ? Math.round(n) : n;
    }
    case 'boolean':
      if (typeof raw === 'boolean') return raw;
      if (/^(ya|y|yes|true|1|benar)$/i.test(str)) return true;
      if (/^(tidak|t|no|false|0|salah)$/i.test(str)) return false;
      return fail('harus ya/tidak');
    case 'date': {
      let iso = str;
      const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(str); // 31/12/1990
      if (dmy) iso = `${dmy[3]}-${dmy[2]!.padStart(2, '0')}-${dmy[1]!.padStart(2, '0')}`;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || Number.isNaN(Date.parse(iso))) fail('format tanggal YYYY-MM-DD atau DD/MM/YYYY');
      return iso;
    }
    case 'select': {
      const o = d.options.find((x) => x.toLowerCase() === str.toLowerCase());
      if (!o) fail(`pilihan tidak valid (${d.options.slice(0, 6).join(', ')}${d.options.length > 6 ? ', …' : ''})`);
      return o;
    }
    case 'multiselect': {
      const items = (Array.isArray(raw) ? raw.map(String) : str.split(/[,;|]/)).map((x) => x.trim()).filter(Boolean);
      const out = items.map((x) => d.options.find((o) => o.toLowerCase() === x.toLowerCase()) ?? fail(`"${x}" bukan pilihan yang valid`));
      return [...new Set(out)];
    }
    case 'url': {
      const u = /^https?:\/\//i.test(str) ? str : `https://${str}`;
      try {
        new URL(u);
      } catch {
        fail('URL tidak valid');
      }
      // Buang parameter pelacak (utm_, igsh, fbclid, …)
      return (cleanSocialLink(u)?.url ?? u).slice(0, 500);
    }
    case 'email':
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str)) fail('email tidak valid');
      return str.toLowerCase().slice(0, 200);
    case 'phone': {
      const p = normalizePhone(str);
      if (!p) fail('nomor tidak valid');
      return p;
    }
    case 'social':
      if (/[./]/.test(str) && /\.(com|me|be)\//i.test(str)) {
        const link = cleanSocialLink(str);
        if (link?.handle) return `@${link.handle.slice(0, 60)}`;
      }
      return `@${str.replace(/^https?:\/\/(www\.)?[^/]+\//i, '').replace(/^@/, '').replace(/\/.*$/, '').slice(0, 60)}`;
    case 'textarea':
      return str.slice(0, 2000);
    default:
      return str.slice(0, 500);
  }
}

/** Nilai field → teks untuk variabel pesan ({{kota}}, {{tipe_pelanggan}}, …). */
export function fieldVars(customAttrs: Record<string, unknown> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(customAttrs ?? {})) {
    if (v == null) continue;
    out[k] = Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Ya' : 'Tidak') : String(v);
  }
  return out;
}

export async function fieldDefs(workspaceId: string) {
  return db.select().from(contactFieldDefs).where(eq(contactFieldDefs.workspaceId, workspaceId)).orderBy(asc(contactFieldDefs.position), asc(contactFieldDefs.createdAt));
}


