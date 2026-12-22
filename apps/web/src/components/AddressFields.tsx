/** Alamat berjenjang yang dipakai di semua form (ADR-0029): negara → provinsi → kab/kota → kecamatan → kelurahan/desa, + kode pos dua arah. */
import { useQuery } from '@tanstack/react-query';
import { COUNTRIES, REGION_LEVELS, type AddressInput, type RegionItem, type RegionPath } from '@omni/shared';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { Popover, useIsPhone } from './layout';

export interface AddressForm {
  country: string;
  regionCode: string;
  postalCode: string;
  street: string;
  landmark: string;
  province: string;
  city: string;
  district: string;
  village: string;
}

export const emptyAddress: AddressForm = { country: 'ID', regionCode: '', postalCode: '', street: '', landmark: '', province: '', city: '', district: '', village: '' };

export interface StoredAddress {
  countryCode?: string | null;
  regionCode?: string | null;
  postalCode?: string | null;
}

/** Bentuk form dari data tersimpan (custom_attrs kontak atau snapshot pengiriman). */
export function addressForm(text: Record<string, unknown> | null | undefined, cols: StoredAddress = {}): AddressForm {
  const t = (k: string) => String(text?.[k] ?? '');
  const country = cols.countryCode || 'ID';
  return {
    country,
    regionCode: cols.regionCode ?? '',
    postalCode: cols.postalCode ?? (/^\d{5}$/.test(t('kode_pos')) ? t('kode_pos') : ''),
    street: t('alamat'),
    landmark: t('patokan'),
    ...(country === 'ID' ? { province: '', city: '', district: '', village: '' } : { province: t('provinsi'), city: t('kota'), district: t('kecamatan'), village: t('kelurahan') }),
  };
}

export function toAddressInput(f: AddressForm): AddressInput {
  const base = { country: f.country, street: f.street.trim(), landmark: f.landmark.trim(), postalCode: f.postalCode.trim() };
  return f.country === 'ID' ? { ...base, regionCode: f.regionCode || null } : { ...base, province: f.province, city: f.city, district: f.district, village: f.village };
}

export const isAddressEmpty = (f: AddressForm) => !(f.regionCode || f.postalCode || f.street.trim() || f.landmark.trim() || f.province || f.city || f.district || f.village);

/** Ringkasan satu alamat tersimpan: "Jl. …\nDago, Coblong, Kota Bandung, Jawa Barat 40135". */
export function addressLines(text: Record<string, unknown> | null | undefined): string[] {
  const t = (k: string) => String(text?.[k] ?? '').trim();
  const area = [t('kelurahan'), t('kecamatan'), t('kota'), t('provinsi'), t('negara')].filter(Boolean).join(', ');
  return [t('alamat'), [area, t('kode_pos')].filter(Boolean).join(' '), t('patokan') && `Patokan: ${t('patokan')}`].filter(Boolean) as string[];
}

const staticData = { staleTime: 60 * 60_000, gcTime: 60 * 60_000 };
const useRegion = (code: string) => useQuery({ queryKey: ['region', code], queryFn: () => api<RegionPath>(`/regions/${code}`), enabled: !!code, ...staticData });
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Fokus ke kotak cari setelah popover diposisikan (autoFocus terlalu dini: elemennya masih tersembunyi). Di ponsel tidak, agar daftar tidak tertutup keyboard. */
function useSearchFocus() {
  const ref = useRef<HTMLInputElement>(null);
  const phone = useIsPhone();
  useEffect(() => {
    if (phone) return;
    const t = setTimeout(() => ref.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [phone]);
  return ref;
}

const searchBox = 'sticky top-0 z-10 border-b border-slate-100 bg-white p-2';
const option = 'flex min-h-10 w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-slate-50 sm:min-h-8';

function LevelOptions({ parent, selected, onPick }: { parent: string; selected?: string; onPick: (r: RegionItem) => void }) {
  const [q, setQ] = useState('');
  const input = useSearchFocus();
  const list = useQuery({ queryKey: ['regions', parent], queryFn: () => api<RegionItem[]>(`/regions${parent ? `?parent=${parent}` : ''}`), ...staticData });
  const shown = (list.data ?? []).filter((r) => norm(r.name).includes(norm(q)));
  return (
    <>
      <div className={searchBox}>
        <input
          className="input py-1.5"
          placeholder="Ketik untuk mencari…"
          aria-label="Cari wilayah"
          ref={input}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (shown[0]) onPick(shown[0]);
          }}
        />
      </div>
      {list.isLoading && <p className="px-3 py-2 text-xs text-slate-400">Memuat…</p>}
      {list.isError && <p className="px-3 py-2 text-xs text-red-600">Gagal memuat daftar wilayah.</p>}
      {!list.isLoading && !shown.length && !list.isError && <p className="px-3 py-2 text-xs text-slate-400">Tidak ada yang cocok.</p>}
      <div role="listbox">
        {shown.map((r) => (
          <button key={r.code} type="button" role="option" aria-selected={r.code === selected} className={option} onClick={() => onPick(r)}>
            <span className="flex-1">{r.name}</span>
            {r.level === 4 && <span className="text-[11px] text-slate-400">{r.kind === 'desa' ? 'Desa' : 'Kel.'} · {r.postalCode}</span>}
            {r.code === selected && <Check size={14} className="text-indigo-600" />}
          </button>
        ))}
      </div>
    </>
  );
}

function RegionSelect({ label, parent, value, disabled, onPick }: { label: string; parent: string; value?: RegionItem; disabled: boolean; onPick: (r: RegionItem) => void }) {
  const cls = 'input flex items-center justify-between gap-1 py-1.5 text-left';
  const face = (
    <>
      <span className={`truncate ${value ? '' : 'text-slate-400'}`}>{value?.name ?? `Pilih ${label.toLowerCase()}…`}</span>
      <ChevronDown size={14} className="shrink-0 text-slate-400" />
    </>
  );
  return (
    <div className="min-w-0">
      <span className="label">{label}</span>
      {disabled ? (
        <button type="button" className={`${cls} cursor-not-allowed bg-slate-50 opacity-60`} disabled aria-label={label}>{face}</button>
      ) : (
        <Popover title={`Pilih ${label}`} label={label} width={300} className={cls} trigger={face}>
          {(close) => <LevelOptions parent={parent} selected={value?.code} onPick={(r) => (onPick(r), close())} />}
        </Popover>
      )}
    </div>
  );
}

export function AddressFields({ value, onChange }: { value: AddressForm; onChange: (v: AddressForm) => void }) {
  const set = (patch: Partial<AddressForm>) => onChange({ ...value, ...patch });
  const domestic = value.country === 'ID';
  const region = useRegion(domestic ? value.regionCode : '');
  const path = value.regionCode ? (region.data?.path ?? []) : [];

  // Kode pos → wilayah. `typed` membedakan ketikan pengguna dari nilai awal.
  const typed = useRef(false);
  const postal = domestic && /^\d{5}$/.test(value.postalCode) ? value.postalCode : '';
  const lookup = useQuery({ queryKey: ['region-postal', postal], queryFn: () => api<{ villages: RegionPath[]; common: RegionPath | null }>(`/regions/postal/${postal}`), enabled: !!postal, ...staticData });
  useEffect(() => {
    if (!typed.current || !postal || !lookup.data) return;
    typed.current = false;
    const { villages, common } = lookup.data;
    if (!villages.length) return;
    if (villages.length === 1) return set({ regionCode: villages[0]!.code });
    if (villages.some((v) => v.code === value.regionCode)) return;
    set({ regionCode: common?.code ?? '' });
  }, [postal, lookup.data]);

  const inside = (lookup.data?.villages ?? []).filter((v) => !value.regionCode || v.code === value.regionCode || v.code.startsWith(`${value.regionCode}.`));
  const needVillage = !!postal && value.regionCode.split('.').length < 4 && inside.length > 1;

  const pick = (r: RegionItem) => set({ regionCode: r.code, postalCode: r.level === 4 ? (r.postalCode ?? '') : '' });

  return (
    <div className="space-y-3">
      <label className="block">
        <span className="label">Alamat (jalan, nomor, RT/RW)</span>
        <textarea className="input resize-none" rows={2} maxLength={2000} value={value.street} onChange={(e) => set({ street: e.target.value })} />
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="min-w-0">
          <span className="label">Negara</span>
          <select className="input py-1.5" value={value.country} onChange={(e) => set({ country: e.target.value, regionCode: '', postalCode: '', province: '', city: '', district: '', village: '' })}>
            {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </label>
        <label className="min-w-0">
          <span className="label">Kode pos</span>
          <input
            className="input py-1.5"
            inputMode={domestic ? 'numeric' : 'text'}
            maxLength={domestic ? 5 : 12}
            placeholder={domestic ? '5 angka — wilayah terisi otomatis' : ''}
            value={value.postalCode}
            onChange={(e) => {
              typed.current = true;
              set({ postalCode: domestic ? e.target.value.replace(/\D/g, '') : e.target.value });
            }}
          />
          {postal && lookup.data && !lookup.data.villages.length && <span className="mt-1 block text-[11px] text-red-600">Kode pos tidak ada di data wilayah.</span>}
        </label>
        {domestic
          ? REGION_LEVELS.map((l, i) => (
              <RegionSelect
                key={l.key}
                label={l.label}
                parent={i ? (path[i - 1]?.code ?? '') : ''}
                value={path[i]}
                disabled={i > 0 && !path[i - 1]}
                onPick={pick}
              />
            ))
          : ([['province', 'Provinsi / negara bagian'], ['city', 'Kota'], ['district', 'Distrik'], ['village', 'Area']] as const).map(([k, l]) => (
              <label key={k} className="min-w-0">
                <span className="label">{l}</span>
                <input className="input py-1.5" maxLength={200} value={value[k]} onChange={(e) => set({ [k]: e.target.value })} />
              </label>
            ))}
      </div>
      {needVillage && (
        <div className="rounded-lg bg-indigo-50 p-2">
          <p className="mb-1 text-xs text-indigo-900">Kode pos {postal} mencakup {inside.length} kelurahan/desa — pilih salah satu:</p>
          <div className="scroll-thin flex max-h-28 flex-wrap gap-1 overflow-y-auto">
            {inside.map((v) => (
              <button key={v.code} type="button" className="rounded-full bg-white px-2 py-1 text-xs ring-1 ring-indigo-200 hover:bg-indigo-100" title={v.label} onClick={() => set({ regionCode: v.code })}>
                {v.name}
              </button>
            ))}
          </div>
        </div>
      )}
      <label className="block">
        <span className="label">Patokan / catatan kurir</span>
        <input className="input py-1.5" maxLength={500} placeholder="mis. pagar hijau, sebelah masjid" value={value.landmark} onChange={(e) => set({ landmark: e.target.value })} />
      </label>
    </div>
  );
}

// ── Pencarian wilayah (filter, segmen, kampanye, Aksi Otomatis) ──────────────
function SearchOptions({ onPick, exclude }: { onPick: (r: RegionPath) => void; exclude: string[] }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const input = useSearchFocus();
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const found = useQuery({ queryKey: ['region-search', debounced], queryFn: () => api<RegionPath[]>(`/regions/search?limit=30&q=${encodeURIComponent(debounced)}`), enabled: debounced.length >= 2, ...staticData });
  const shown = (found.data ?? []).filter((r) => !exclude.includes(r.code));
  return (
    <>
      <div className={searchBox}>
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input className="input py-1.5 pl-8" placeholder="Provinsi, kota, kecamatan…" aria-label="Cari wilayah" ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} />
        </div>
      </div>
      {debounced.length < 2 && <p className="px-3 py-2 text-xs text-slate-400">Ketik minimal 2 huruf, mis. "bandung" atau "dago, coblong".</p>}
      {debounced.length >= 2 && found.data && !shown.length && <p className="px-3 py-2 text-xs text-slate-400">Tidak ada yang cocok.</p>}
      <div role="listbox">
        {shown.map((r) => (
          <button key={r.code} type="button" role="option" aria-selected={false} className={option} onClick={() => onPick(r)}>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{r.name}</span>
              <span className="block truncate text-[11px] text-slate-400">{REGION_LEVELS[r.level - 1]!.label}{r.level > 1 ? ` · ${r.path.slice(0, -1).reverse().map((p) => p.name).join(', ')}` : ''}</span>
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

export function useRegionLabels(codes: string[]) {
  const key = codes.join(',');
  const q = useQuery({ queryKey: ['region-labels', key], queryFn: () => api<RegionPath[]>(`/regions/labels?codes=${key}`), enabled: !!codes.length, ...staticData });
  return (code: string) => q.data?.find((r) => r.code === code);
}

/** Pilih satu atau beberapa wilayah pada level mana pun; setiap pilihan mencakup semua turunannya. */
export function RegionPicker({ value, onChange, multiple = true, placeholder = 'Tambah wilayah', className = '' }: { value: string[]; onChange: (v: string[]) => void; multiple?: boolean; placeholder?: string; className?: string }) {
  const label = useRegionLabels(value);
  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-1 ${className}`}>
      {value.map((c) => (
        <span key={c} className="inline-flex max-w-full items-center gap-1 rounded-full bg-indigo-50 py-0.5 pl-2 pr-1 text-xs text-indigo-700" title={label(c)?.label}>
          <span className="truncate">{label(c)?.name ?? c}</span>
          <button type="button" className="rounded-full p-0.5 hover:bg-indigo-100" aria-label={`Hapus ${label(c)?.name ?? c}`} onClick={() => onChange(value.filter((x) => x !== c))}>
            <X size={12} />
          </button>
        </span>
      ))}
      <Popover title="Cari wilayah" label={placeholder} width={320} className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 hover:bg-slate-50 max-md:min-h-10" trigger={<><Search size={12} /> {value.length && !multiple ? 'Ganti' : placeholder}</>}>
        {(close) => <SearchOptions exclude={value} onPick={(r) => (onChange(multiple ? [...value, r.code] : [r.code]), close())} />}
      </Popover>
    </div>
  );
}
