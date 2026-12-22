/**
 * RajaOngkir (Komerce) API V2 — cek ongkir (Fase 31). Basis: https://rajaongkir.komerce.id/api/v1/ , header `key`.
 * Endpoint: GET destination/domestic-destination, POST calculate/domestic-cost (form-urlencoded: origin, destination, weight(g), courier).
 * URL dasar tetap (bukan input pengguna) → tidak ada risiko SSRF; `baseUrl` hanya berlaku di non-produksi & loopback (uji).
 */
import { HttpError } from '../context.ts';
import { devBaseUrl, loadIntegration } from './integrations-store.ts';

export interface RajaOngkirCfg { baseUrl?: string; apiKey: string; originId: number; originLabel: string; couriers: string[]; defaultWeightGram: number }
export const COURIERS: { code: string; label: string }[] = [
  { code: 'jne', label: 'JNE' }, { code: 'sicepat', label: 'SiCepat' }, { code: 'ide', label: 'ID Express' }, { code: 'sap', label: 'SAP Express' }, { code: 'ninja', label: 'Ninja' },
  { code: 'jnt', label: 'J&T Express' }, { code: 'tiki', label: 'TIKI' }, { code: 'wahana', label: 'Wahana' }, { code: 'pos', label: 'POS Indonesia' }, { code: 'sentral', label: 'Sentral Cargo' },
  { code: 'lion', label: 'Lion Parcel' }, { code: 'rex', label: 'Royal Express' }, { code: 'spx', label: 'SPX' },
];
export const COURIER_CODES = new Set(COURIERS.map((c) => c.code));

const base = (o?: string) => (devBaseUrl(o) ?? 'https://rajaongkir.komerce.id/api/v1').replace(/\/$/, '');

async function call(apiKey: string, path: string, init: { method?: string; form?: Record<string, string>; query?: Record<string, string>; baseUrl?: string } = {}) {
  const url = new URL(`${base(init.baseUrl)}/${path}`);
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? 'GET',
      headers: { key: apiKey, ...(init.form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: init.form ? new URLSearchParams(init.form) : undefined,
      signal: AbortSignal.timeout(12_000),
    });
  } catch (err) {
    throw new HttpError(502, `RajaOngkir tidak dapat dihubungi: ${(err as Error).message.slice(0, 80)}`);
  }
  const j = (await res.json().catch(() => null)) as { meta?: { message?: string; code?: number }; data?: unknown } | null;
  if (res.status === 401 || res.status === 403) throw new HttpError(400, 'API key RajaOngkir ditolak. Pastikan memakai API key "Shipping Cost" dari dashboard Komerce.');
  if (!res.ok || (j?.meta?.code && j.meta.code >= 400 && j.meta.code !== 404)) throw new HttpError(502, `RajaOngkir: ${j?.meta?.message ?? res.statusText}`);
  return (j?.data ?? []) as any;
}

export async function rajaongkirCfg(workspaceId: string): Promise<RajaOngkirCfg> {
  const c = await loadIntegration<RajaOngkirCfg>(workspaceId, 'rajaongkir');
  if (!c?.apiKey) throw new HttpError(400, 'RajaOngkir belum dikonfigurasi (Pengaturan → Integrasi → Ongkir & QRIS)');
  return c;
}

export interface Destination { id: number; label: string; province: string; city: string; district: string; subdistrict: string; zip: string }
export async function searchDestination(apiKey: string, q: string, limit = 10, baseUrl?: string): Promise<Destination[]> {
  const data = await call(apiKey, 'destination/domestic-destination', { query: { search: q.trim(), limit: String(limit), offset: '0' }, baseUrl });
  return (Array.isArray(data) ? data : []).map((d: any) => ({ id: Number(d.id), label: String(d.label ?? ''), province: d.province_name ?? '', city: d.city_name ?? '', district: d.district_name ?? '', subdistrict: d.subdistrict_name ?? '', zip: String(d.zip_code ?? '') }));
}

export interface ShippingOption { courier: string; courierName: string; service: string; description: string; cost: number; etd: string }
export async function calculateCost(cfg: RajaOngkirCfg, o: { destinationId: number; weightGram: number; couriers?: string[] }): Promise<ShippingOption[]> {
  const couriers = [...new Set((o.couriers?.length ? o.couriers : cfg.couriers).filter((c) => COURIER_CODES.has(c)))];
  if (!couriers.length) throw new HttpError(400, 'Belum ada kurir aktif');
  const weight = Math.max(1, Math.round(o.weightGram));
  const one = (courier: string) => call(cfg.apiKey, 'calculate/domestic-cost', { method: 'POST', form: { origin: String(cfg.originId), destination: String(o.destinationId), weight: String(weight), courier }, baseUrl: cfg.baseUrl });
  // Terverifikasi di API asli: beberapa kurir dalam SATU permintaan dipisah titik dua ("jne:jnt:pos").
  let rows: any[] = [];
  try {
    const d = await one(couriers.join(':'));
    rows = Array.isArray(d) ? d : [];
  } catch (err) {
    if (couriers.length === 1) throw err;
  }
  if (!rows.length && couriers.length > 1) {
    // Cadangan: per kurir bila format gabungan tidak diterima
    const settled = await Promise.allSettled(couriers.slice(0, 6).map(one));
    for (const r of settled) if (r.status === 'fulfilled' && Array.isArray(r.value)) rows.push(...r.value);
  }
  const out: ShippingOption[] = [];
  for (const d of rows) {
    const cost = Number(d.cost);
    if (!Number.isFinite(cost) || cost <= 0) continue;
    out.push({ courier: String(d.code ?? '').toLowerCase(), courierName: String(d.name ?? d.code ?? ''), service: String(d.service ?? ''), description: String(d.description ?? ''), cost: Math.round(cost), etd: String(d.etd ?? '') });
  }
  return out.sort((a, b) => a.cost - b.cost);
}

// ── Penyelesaian tujuan dari teks bebas (ongkir mandiri, ADR-0043) ───────────
/** Kandidat kata kunci pencarian dari alamat bebas: kode pos → bagian wilayah (kecamatan/kota) → varian terpendek. Jalan/nomor/RT/RW dibuang. */
export function destinationCandidates(text: string): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  const out: string[] = [];
  const add = (s: string) => { const v = s.replace(/\s+/g, ' ').trim(); if (v.length >= 3 && !out.includes(v.toLowerCase())) out.push(v.toLowerCase()); };
  const zip = /\b(\d{5})\b/.exec(clean);
  if (zip) add(zip[1]!);
  const street = /^(jl|jln|jalan|gang|gg|no|blok|rt|rw|komp|komplek|perumahan|perum)\b/i;
  const parts = clean.split(/[,;\n]/).map((p) => p.trim()).filter(Boolean).filter((p) => !street.test(p) && !/^\d+[\w/-]*$/.test(p) && p !== zip?.[1]);
  const region = parts.map((p) => p.replace(/\b(kota|kab\.?|kabupaten|kec\.?|kecamatan|kel\.?|kelurahan|prov\.?|provinsi)\s+/gi, ''));
  if (region.length) {
    add(region.slice(-2).join(' '));
    add(region[region.length - 1]!);
    if (region.length > 1) add(region[0]!);
  } else {
    // Tanpa koma: ambil ekor kalimat (nama wilayah lazim di akhir) setelah buang "jalan … no …"
    const words = clean.replace(/\b(jl|jln|jalan|gang|gg)\.?\s+[^,]*?\bno\.?\s*[\w/-]+/i, '').replace(/\d+[\w/-]*/g, ' ').trim().split(' ').filter(Boolean);
    for (const n of [3, 2, 1]) if (words.length >= n) add(words.slice(-n).join(' '));
  }
  if (!out.length && clean.length <= 60) add(clean);
  return out.slice(0, 4);
}

export type DestinationResolution =
  | { ok: true; dest: Destination; approx: boolean }
  | { ok: false; reason: 'empty' | 'notfound' | 'ambiguous'; options: string[] };

/** Cari tujuan; pilihan lintas-kota → ambigu (tanya pelanggan). Banyak kecamatan dalam SATU kota → ambil teratas, ditandai perkiraan. */
export async function resolveDestination(cfg: Pick<RajaOngkirCfg, 'apiKey' | 'baseUrl'>, text: string): Promise<DestinationResolution> {
  const cands = destinationCandidates(text);
  if (!cands.length) return { ok: false, reason: 'empty', options: [] };
  for (const q of cands) {
    const dests = await searchDestination(cfg.apiKey, q, 8, cfg.baseUrl);
    if (!dests.length) continue;
    const top = dests[0]!;
    const cities = new Set(dests.map((d) => `${d.city}|${d.province}`));
    if (cities.size > 1 && !/^\d{5}$/.test(q)) {
      const seen = new Set<string>();
      const options = dests.filter((d) => !seen.has(`${d.city}|${d.province}`) && seen.add(`${d.city}|${d.province}`)).slice(0, 4).map((d) => `${d.city}, ${d.province}`);
      return { ok: false, reason: 'ambiguous', options };
    }
    return { ok: true, dest: top, approx: new Set(dests.map((d) => d.district)).size > 1 && !/^\d{5}$/.test(q) };
  }
  return { ok: false, reason: 'notfound', options: [] };
}
