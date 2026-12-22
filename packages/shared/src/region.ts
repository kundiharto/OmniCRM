// Alamat & wilayah administratif Indonesia (ADR-0029) — dipakai API, importer, dan web.

/** Level kode wilayah Kemendagri: 1 provinsi · 2 kab/kota · 3 kecamatan · 4 kelurahan/desa. */
export const REGION_LEVELS = [
  { level: 1, key: 'provinsi', label: 'Provinsi' },
  { level: 2, key: 'kota', label: 'Kabupaten/Kota' },
  { level: 3, key: 'kecamatan', label: 'Kecamatan' },
  { level: 4, key: 'kelurahan', label: 'Kelurahan/Desa' },
] as const;
export type RegionLevelKey = (typeof REGION_LEVELS)[number]['key'];

/** Kunci field alamat pada kontak (custom_attrs) & snapshot pengiriman pesanan. */
export const REGION_ATTR_KEYS = ['negara', 'provinsi', 'kota', 'kecamatan', 'kelurahan', 'kode_pos'] as const;
export const ADDRESS_ATTR_KEYS = ['alamat', 'patokan', ...REGION_ATTR_KEYS] as const;
export type AddressAttrKey = (typeof ADDRESS_ATTR_KEYS)[number];
export type AddressText = Partial<Record<AddressAttrKey, string>>;

export const isAddressKey = (k: string): k is AddressAttrKey => (ADDRESS_ATTR_KEYS as readonly string[]).includes(k);

/** Masukan alamat terstruktur (UI & API). Untuk Indonesia wilayah dipilih lewat kode; negara lain teks bebas. */
export interface AddressInput {
  /** ISO 3166-1 alpha-2; kosong = Indonesia */
  country?: string | null;
  regionCode?: string | null;
  postalCode?: string | null;
  street?: string | null;
  landmark?: string | null;
  /** Hanya dipakai untuk negara selain Indonesia */
  province?: string | null;
  city?: string | null;
  district?: string | null;
  village?: string | null;
}

export interface RegionItem {
  code: string;
  level: number;
  name: string;
  kind: string;
  postalCode: string | null;
}
export interface RegionPath extends RegionItem {
  /** Dari provinsi sampai wilayah ini */
  path: RegionItem[];
  /** "Dago, Coblong, Kota Bandung, Jawa Barat" */
  label: string;
}

export const COUNTRIES: { code: string; name: string }[] = [
  { code: 'ID', name: 'Indonesia' },
  { code: 'MY', name: 'Malaysia' },
  { code: 'SG', name: 'Singapura' },
  { code: 'BN', name: 'Brunei Darussalam' },
  { code: 'TL', name: 'Timor Leste' },
  { code: 'TH', name: 'Thailand' },
  { code: 'VN', name: 'Vietnam' },
  { code: 'PH', name: 'Filipina' },
  { code: 'AU', name: 'Australia' },
  { code: 'NZ', name: 'Selandia Baru' },
  { code: 'CN', name: 'Tiongkok' },
  { code: 'HK', name: 'Hong Kong' },
  { code: 'TW', name: 'Taiwan' },
  { code: 'JP', name: 'Jepang' },
  { code: 'KR', name: 'Korea Selatan' },
  { code: 'IN', name: 'India' },
  { code: 'SA', name: 'Arab Saudi' },
  { code: 'AE', name: 'Uni Emirat Arab' },
  { code: 'NL', name: 'Belanda' },
  { code: 'DE', name: 'Jerman' },
  { code: 'GB', name: 'Inggris Raya' },
  { code: 'US', name: 'Amerika Serikat' },
  { code: 'XX', name: 'Negara lain' },
];

export const countryName = (code?: string | null) => COUNTRIES.find((c) => c.code === (code || 'ID'))?.name ?? code ?? 'Indonesia';
export const countryCodeOf = (name: string): string | null => {
  const n = name.trim().toLowerCase();
  if (!n || n === 'ri' || n === 'indonesia' || n === 'id') return 'ID';
  return COUNTRIES.find((c) => c.name.toLowerCase() === n || c.code.toLowerCase() === n)?.code ?? null;
};

const PREFIX: Record<number, RegExp> = {
  1: /^(provinsi|propinsi|prov|prop)\b\.?\s*/,
  2: /^(kabupaten administrasi|kab\.? administrasi|kab\.? adm\.?|kabupaten|kab|kota administrasi|kota adm\.?|kota|kotamadya|kodya)(\.\s*|\s+)/,
  3: /^(kecamatan|kec|distrik)(\.\s*|\s+)/,
  4: /^(kelurahan|kel|desa|ds|kampung|nagari|gampong)(\.\s*|\s+)/,
};

const ALIASES: Record<number, Record<string, string>> = {
  1: {
    dkijakarta: 'daerahkhususibukotajakarta', jakarta: 'daerahkhususibukotajakarta', dki: 'daerahkhususibukotajakarta', daerahkhususjakarta: 'daerahkhususibukotajakarta', dkj: 'daerahkhususibukotajakarta',
    diyogyakarta: 'daerahistimewayogyakarta', diy: 'daerahistimewayogyakarta', yogyakarta: 'daerahistimewayogyakarta', jogja: 'daerahistimewayogyakarta', jogjakarta: 'daerahistimewayogyakarta',
    nad: 'aceh', nanggroeacehdarussalam: 'aceh', daerahistimewaaceh: 'aceh',
    sumut: 'sumaterautara', sumbar: 'sumaterabarat', sumsel: 'sumateraselatan', kepri: 'kepulauanriau', babel: 'kepulauanbangkabelitung', bangkabelitung: 'kepulauanbangkabelitung',
    jabar: 'jawabarat', jateng: 'jawatengah', jatim: 'jawatimur', ntb: 'nusatenggarabarat', ntt: 'nusatenggaratimur',
    kalbar: 'kalimantanbarat', kalteng: 'kalimantantengah', kalsel: 'kalimantanselatan', kaltim: 'kalimantantimur', kaltara: 'kalimantanutara',
    sulut: 'sulawesiutara', sulteng: 'sulawesitengah', sulsel: 'sulawesiselatan', sultra: 'sulawesitenggara', sulbar: 'sulawesibarat',
  },
  2: { jakpus: 'jakartapusat', jakbar: 'jakartabarat', jaksel: 'jakartaselatan', jaktim: 'jakartatimur', jakut: 'jakartautara', jogja: 'yogyakarta', jogjakarta: 'yogyakarta', solo: 'surakarta', tangsel: 'tangerangselatan' },
};

/**
 * Kunci pencocokan nama wilayah: tanpa awalan jenis ("Kab.", "Kecamatan"), tanpa spasi/tanda baca,
 * dan singkatan umum diseragamkan. "Kab. Tanjung Pinang" ≡ "tanjungpinang".
 */
export function regionKey(name: string, level: number): string {
  const s = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
  const k = s.replace(PREFIX[level] ?? /^$/, '').replace(/[^a-z0-9]+/g, '');
  return ALIASES[level]?.[k] ?? k;
}

/** Jenis kab/kota yang disebut secara eksplisit pada teks, bila ada. */
export function cityKindHint(name: string): 'kota' | 'kabupaten' | null {
  const s = name.trim().toLowerCase();
  if (/^(kota|kotamadya|kodya)\b/.test(s)) return 'kota';
  if (/^(kabupaten|kab)\b/.test(s)) return 'kabupaten';
  return null;
}
