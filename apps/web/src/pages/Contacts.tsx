import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Download, GitMerge, Loader2, MapPin, Plus, Search, Settings2, ShieldCheck, ShieldOff, SlidersHorizontal, Upload, Users, X } from 'lucide-react';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ContactPanel } from '../components/ContactPanel';
import { SidePanel, useMediaQuery } from '../components/layout';
import { Avatar, Empty, ListSkeleton, Modal } from '../components/ui';
import { api, type ContactRow, type LeadStatus, type Me, type PipelineStage, type Tag, can } from '../lib/api';
import { displayName } from '../lib/format';
import { toastError, useUi } from '../lib/store';
import { guessColumn, parseCsv, readTableFile } from '../lib/tabular';
import { ADDRESS_ATTR_KEYS, isAddressKey } from '@omni/shared';
import { RegionPicker } from '../components/AddressFields';
import { Badges, RowAction, useContactChat } from '../components/ContactActions';
import { NewContactModal, QuickAddBar, SmartSettingsModal, SmartTabs } from '../components/ContactList';
import type { FieldDef } from './ContactFields';
import { useDeepLink } from '../components/ActionHint';
import { ReviewQueue } from '../components/ContactDecision';
import { ContactSyncModal } from '../components/ContactSync';

export function ContactsPage({ me }: { me: Me }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filters, setFilters] = useState<{ leadStatusId?: string; tagId?: string; consent?: string; stageId?: string; region?: string; addressIssue?: string }>({});
  const [page, setPage] = useState(1);
  const [fieldFilters, setFieldFilters] = useState<Record<string, string>>({});
  const [sort, setSort] = useState('newest');
  const [selected, setSelected] = useState<string | null>(null);
  // Tautan dari notifikasi: /contacts?id=… membuka detail kontak
  const [search, setSearch] = useSearchParams();
  const linked = search.get('id');
  useEffect(() => {
    if (!linked) return;
    setSelected(linked);
    setSearch((p) => (p.delete('id'), p), { replace: true });
  }, [linked, setSearch]);
  const docked = useMediaQuery('(min-width: 1280px)');
  const closeDetail = useCallback(() => setSelected(null), []);
  const [importOpen, setImportOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tab, setTab] = useState(search.get('tab') ?? '');
  useDeepLink('new-contact', () => can(me, 'contacts.create') && setNewOpen(true));
  useDeepLink('import-contacts', () => can(me, 'contacts.import') && setImportOpen(true));
  const area = search.get('area');
  const chat = useContactChat(me);
  useEffect(() => setPage(1), [area]);
  useEffect(() => {
    const t = setTimeout(() => (setDebounced(q), setPage(1)), 300);
    return () => clearTimeout(t);
  }, [q]);

  const leadStatuses = useQuery({ queryKey: ['lead-statuses'], queryFn: () => api<LeadStatus[]>('/lead-statuses'), staleTime: Infinity });
  const stages = useQuery({ queryKey: ['stages'], queryFn: () => api<PipelineStage[]>('/pipeline-stages'), staleTime: Infinity });
  const allTags = useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/tags') });
  const fields = useQuery({ queryKey: ['contact-fields'], queryFn: () => api<FieldDef[]>('/contact-fields'), staleTime: 60_000 });
  const [showFilters, setShowFilters] = useState(false);
  const activeFilters = Object.values(filters).filter(Boolean).length + Object.keys(fieldFilters).length;
  const listCols = (fields.data ?? []).filter((d) => d.showInList);
  const params = new URLSearchParams({ page: String(page), sort, ...(debounced ? { q: debounced } : {}) });
  for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
  if (tab) params.set('tab', tab);
  if (area) params.set('sameAreaAs', area);
  for (const [k, v] of Object.entries(fieldFilters)) if (v) params.set(`f.${k}`, v);
  const list = useQuery({
    queryKey: ['contacts', params.toString()],
    queryFn: () => api<{ items: ContactRow[]; total: number; pageSize: number }>(`/contacts?${params}`),
  });
  const statusOf = (id: string | null) => leadStatuses.data?.find((s) => s.id === id);
  const stageOf = (id: string | null) => stages.data?.find((s) => s.id === id);
  const canImport = can(me, 'contacts.import');
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;

  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col bg-white">
        <header className="pt-safe flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-200 px-4 py-3 md:px-6 md:py-4">
          <h1 className="text-xl font-semibold">Kontak</h1>
          <span className="text-sm text-slate-400">{list.data?.total ?? '…'} kontak</span>
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            <button className="btn-outline text-xs" onClick={() => setMergeOpen(true)} aria-label="Saran gabung" title="Saran gabung">
              <GitMerge size={14} /> <span className="max-sm:hidden">Saran gabung</span>
            </button>
            {can(me, 'contacts.export') && (
              <a className="btn-outline text-xs" href="/api/contacts/export" download aria-label="Ekspor CSV" title="Ekspor CSV">
                <Download size={14} /> <span className="max-sm:hidden">Ekspor CSV</span>
              </a>
            )}
            {canImport && (
              <button className="btn-outline text-xs" onClick={() => setImportOpen(true)} aria-label="Impor" title="Impor">
                <Upload size={14} /> <span className="max-sm:hidden">Impor</span>
              </button>
            )}
            {(canImport || can(me, 'contacts.export')) && (
              <button className="btn-outline text-xs" onClick={() => setSyncOpen(true)} aria-label="vCard, Google & Apple" title="vCard, Google Contacts & Apple">
                <ArrowLeftRight size={14} /> <span className="max-sm:hidden">vCard / Sinkron</span>
              </button>
            )}
            {can(me, 'contacts.lead_statuses') && (
              <button className="btn-outline text-xs" onClick={() => setSettingsOpen(true)} aria-label="Pengaturan Smart CRM" title="Pengaturan Smart CRM">
                <Settings2 size={14} />
              </button>
            )}
            {can(me, 'contacts.create') && (
              <button className="btn-primary text-xs" onClick={() => setNewOpen(true)}>
                <Plus size={14} /> Kontak baru
              </button>
            )}
          </div>
        </header>
        <SmartTabs value={tab} onChange={(v) => (setTab(v), setPage(1))} />
        <QuickAddBar me={me} onOpen={setSelected} />
        {area && (
          <div className="flex items-center gap-2 bg-indigo-50 px-4 py-1.5 text-xs text-indigo-800 md:px-6">
            <MapPin size={13} /> Kontak di kota/kabupaten yang sama
            <button className="ml-auto font-medium underline" onClick={() => setSearch((p) => (p.delete('area'), p))}>Hapus filter</button>
          </div>
        )}
        {tab === 'duplicate' && (
          <div className="flex items-center gap-2 bg-amber-50 px-4 py-1.5 text-xs text-amber-900 md:px-6">
            Nomor, email, atau nama yang sama.
            <button className="ml-auto font-medium underline" onClick={() => setMergeOpen(true)}>Tinjau & gabungkan</button>
          </div>
        )}
        {tab === 'review' ? (
          <ReviewQueue />
        ) : (
          <>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-2 md:px-6 md:py-3">
          <div className="relative w-full sm:w-72">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="input py-1.5 pl-9" placeholder="Cari nama, nomor, email, alamat, kota, IG…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <button className={`btn-outline text-xs sm:hidden ${activeFilters ? 'border-indigo-300 text-indigo-700' : ''}`} onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters}>
            <SlidersHorizontal size={14} /> Filter{activeFilters ? ` (${activeFilters})` : ''}
          </button>
          <div className={showFilters ? 'contents' : 'contents max-sm:[&>*]:hidden'}>
          <FilterSelect label="Status prospek" value={filters.leadStatusId} onChange={(v) => (setFilters({ ...filters, leadStatusId: v }), setPage(1))}
            options={[{ value: 'none', label: '(belum diisi)' }, ...(leadStatuses.data ?? []).map((s) => ({ value: s.id, label: s.name }))]} />
          <FilterSelect label="Tahap pipeline" value={filters.stageId} onChange={(v) => (setFilters({ ...filters, stageId: v }), setPage(1))}
            options={(stages.data ?? []).map((s) => ({ value: s.id, label: s.name }))} />
          <FilterSelect label="Tag" value={filters.tagId} onChange={(v) => (setFilters({ ...filters, tagId: v }), setPage(1))}
            options={(allTags.data ?? []).map((t) => ({ value: t.id, label: t.name }))} />
          <FilterSelect label="Persetujuan promosi" value={filters.consent} onChange={(v) => (setFilters({ ...filters, consent: v }), setPage(1))}
            options={[{ value: 'opted_in', label: 'Setuju' }, { value: 'unknown', label: 'Belum diketahui' }, { value: 'opted_out', label: 'Berhenti' }]} />
          <RegionPicker placeholder="Filter wilayah" value={filters.region ? filters.region.split(',') : []} onChange={(v) => (setFilters({ ...filters, region: v.join(',') || undefined }), setPage(1))} />
          <label className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs ${filters.addressIssue ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-slate-200 bg-white text-slate-600'}`}>
            <input type="checkbox" checked={!!filters.addressIssue} onChange={(e) => (setFilters({ ...filters, addressIssue: e.target.checked ? '1' : undefined }), setPage(1))} /> Alamat perlu dicek
          </label>
          <FieldFilters defs={(fields.data ?? []).filter((d) => !['negara', 'provinsi', 'kota', 'kecamatan', 'kelurahan', 'kode_pos'].includes(d.key))} value={fieldFilters} onChange={(v) => (setFieldFilters(v), setPage(1))} />
          </div>
          <select className="ml-auto rounded-lg border border-slate-200 px-2 py-1 text-xs" value={sort} onChange={(e) => (setSort(e.target.value), setPage(1))}>
            <option value="newest">Terbaru</option><option value="oldest">Terlama</option><option value="name">Nama A–Z</option>
          </select>
        </div>
        <div className="scroll-thin flex-1 overflow-auto">
          {list.isLoading && <ListSkeleton rows={8} avatar />}
          {list.data?.items.length === 0 && (tab || area || debounced || activeFilters
            ? <Empty icon={<Users size={40} />} title="Tidak ada kontak" hint="Tidak ada kontak yang cocok dengan tab, pencarian, atau filter ini." actions={[{ label: 'Tampilkan semua kontak', onClick: () => (setTab(''), setQ(''), setFilters(Object.fromEntries(Object.keys(filters).map((k) => [k, ''])) as typeof filters), setFieldFilters({}), setSearch((p) => (p.delete('area'), p.delete('tab'), p), { replace: true })) }]} />
            : <Empty icon={<Users size={40} />} title="Tidak ada kontak" hint="Kontak dibuat otomatis saat pelanggan mengirim pesan, atau impor dari CSV/Excel." actions={[{ label: 'Tambah kontak', onClick: () => setNewOpen(true), perm: 'contacts.create' }, { label: 'Impor CSV/Excel', onClick: () => setImportOpen(true), perm: 'contacts.import' }]} />)}
          {/* Ponsel: kartu; ≥ md: tabel */}
          <ul className="divide-y divide-slate-100 md:hidden">
            {list.data?.items.map((c) => {
              const ls = statusOf(c.leadStatusId);
              const st = stageOf(c.pipelineStageId);
              return (
                <li key={c.id} className="flex items-start gap-2 pr-3">
                  <button className="flex min-w-0 flex-1 items-start gap-3 py-3 pl-4 text-left active:bg-slate-50" onClick={() => setSelected(c.id)}>
                    <Avatar name={displayName(c)} size={36} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-slate-900">{displayName(c)}</span>
                        {c.consentStatus === 'opted_in' ? <ShieldCheck size={13} className="shrink-0 text-emerald-600" /> : c.consentStatus === 'opted_out' ? <ShieldOff size={13} className="shrink-0 text-red-500" /> : null}
                      </span>
                      <span className="block truncate text-xs text-slate-500">{[c.phone && `+${c.phone}`, c.email, c.company].filter(Boolean).join(' · ')}</span>
                      {(ls || st || c.tags.length > 0 || c.badges?.length || c.needsFollowUp || (c.birthdayInDays ?? 99) <= 7) && (
                        <span className="mt-1 flex flex-wrap items-center gap-1">
                          <Badges badges={c.badges} needsFollowUp={c.needsFollowUp} birthdayInDays={c.birthdayInDays} />
                          {ls && <span className="badge tone-custom" style={{ '--tone': ls.color } as CSSProperties}>{ls.name}</span>}
                          {st && <span className="tone-slate rounded-md px-2 py-0.5 text-[11px]">{st.name}</span>}
                          {c.tags.slice(0, 3).map((t) => <span key={t.id} className="tone-indigo rounded px-1.5 text-[11px]">{t.name}</span>)}
                        </span>
                      )}
                    </span>
                  </button>
                  <span className="pt-3"><RowAction c={c} onChat={chat.run} onComplete={setSelected} /></span>
                </li>
              );
            })}
          </ul>
          <table className="w-full min-w-[52rem] text-sm max-md:hidden [&_td]:pr-3 [&_th]:whitespace-nowrap [&_th]:pr-3">
            {listCols.length > 0 && (
              <thead className="sticky top-0 z-10 bg-white text-left text-[11px] uppercase tracking-wide text-slate-400">
                <tr><th className="py-2 pl-6 font-medium">Kontak</th><th className="font-medium">Perusahaan</th>{listCols.map((d) => <th key={d.id} className="font-medium">{d.label}</th>)}<th className="font-medium">Status</th><th className="font-medium">Tahap</th><th className="font-medium">Tag</th><th /><th className="pr-6 text-right font-medium">Aksi</th></tr>
              </thead>
            )}
            <tbody>
              {list.data?.items.map((c) => {
                const ls = statusOf(c.leadStatusId);
                const st = stageOf(c.pipelineStageId);
                return (
                  <tr key={c.id} onClick={() => setSelected(c.id)}
                    className={`cursor-pointer border-b border-slate-100 ${selected === c.id ? 'bg-indigo-50/70' : 'hover:bg-slate-50'}`}>
                    <td className="py-2.5 pl-6">
                      <div className="flex items-center gap-3">
                        <Avatar name={displayName(c)} size={32} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5"><span className="truncate font-medium text-slate-900">{displayName(c)}</span><Badges badges={c.badges} needsFollowUp={c.needsFollowUp} birthdayInDays={c.birthdayInDays} /></div>
                          <div className="truncate text-xs text-slate-500">{[c.phone && `+${c.phone}`, c.email, c.timezone].filter(Boolean).join(' · ')}</div>
                        </div>
                      </div>
                    </td>
                    <td className="text-xs text-slate-500">{c.company}</td>
                    {listCols.map((d) => {
                      const v = (c as ContactRow & { customAttrs?: Record<string, unknown> }).customAttrs?.[d.key];
                      return <td key={d.id} className="max-w-40 truncate text-xs text-slate-600">{Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Ya' : 'Tidak') : d.type === 'currency' && v != null ? `Rp${Number(v).toLocaleString('id-ID')}` : String(v ?? '')}</td>;
                    })}
                    <td>{ls && <span className="badge tone-custom" style={{ '--tone': ls.color } as CSSProperties}>{ls.name}</span>}</td>
                    <td className="text-xs text-slate-500">{st?.name}</td>
                    <td className="max-w-48">
                      <div className="flex flex-wrap gap-1">{c.tags.slice(0, 3).map((t) => <span key={t.id} className="tone-indigo rounded px-1.5 text-[11px]">{t.name}</span>)}</div>
                    </td>
                    <td className="text-right">
                      {c.consentStatus === 'opted_in' ? <ShieldCheck size={15} className="inline text-emerald-600" /> : c.consentStatus === 'opted_out' ? <ShieldOff size={15} className="inline text-red-500" /> : null}
                    </td>
                    <td className="pr-6 text-right"><RowAction c={c} onChat={chat.run} onComplete={setSelected} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="flex items-center justify-center gap-3 border-t border-slate-100 py-2 text-xs">
            <button className="btn-ghost text-xs" disabled={page <= 1} onClick={() => setPage(page - 1)}>← Sebelumnya</button>
            Halaman {page} / {pages}
            <button className="btn-ghost text-xs" disabled={page >= pages} onClick={() => setPage(page + 1)}>Berikutnya →</button>
          </div>
        )}
          </>
        )}
      </div>
      {selected && (
        <SidePanel docked={docked} onClose={closeDetail} title="Detail kontak">
          <ContactPanel key={selected} contactId={selected} />
        </SidePanel>
      )}
      {importOpen && <ImportModal onClose={() => setImportOpen(false)} />}
      {syncOpen && <ContactSyncModal me={me} onClose={() => setSyncOpen(false)} />}
      {mergeOpen && <MergeSuggestionsModal onClose={() => setMergeOpen(false)} />}
      {newOpen && <NewContactModal onClose={() => setNewOpen(false)} onCreated={(id) => setSelected(id)} />}
      {settingsOpen && <SmartSettingsModal onClose={() => setSettingsOpen(false)} />}
      {chat.modal}
    </div>
  );
}

function FilterSelect({ label, value, options, onChange }: { label: string; value?: string; options: { value: string; label: string }[]; onChange: (v?: string) => void }) {
  return (
    <select className={`rounded-lg border px-2 py-1.5 text-xs ${value ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600'}`}
      value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{label}: semua</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

const TARGETS = [
  { value: '', label: '— abaikan —' },
  { value: 'name', label: 'Nama' },
  { value: 'phone', label: 'Nomor telepon' },
  { value: 'email', label: 'Email' },
  { value: 'company', label: 'Perusahaan' },
  { value: 'tags', label: 'Tag (pisah koma)' },
  { value: 'leadStatus', label: 'Status prospek' },
  { value: 'consent', label: 'Setuju promosi (ya/tidak)' },
];

const ADDRESS_LABEL: Record<(typeof ADDRESS_ATTR_KEYS)[number], string> = { alamat: 'jalan', patokan: 'patokan', negara: 'negara', provinsi: 'provinsi', kota: 'kota/kabupaten', kecamatan: 'kecamatan', kelurahan: 'kelurahan/desa', kode_pos: 'kode pos' };
const ADDRESS_GUESS: [RegExp, (typeof ADDRESS_ATTR_KEYS)[number]][] = [
  [/kode.?pos|postal|zip/, 'kode_pos'],
  [/prov/, 'provinsi'],
  [/kecamatan|^kec\b/, 'kecamatan'],
  [/kelurahan|^desa|^kel\b/, 'kelurahan'],
  [/^kota|kabupaten|^kab\b|city/, 'kota'],
  [/negara|country/, 'negara'],
  [/patokan/, 'patokan'],
  [/^alamat|address|jalan/, 'alamat'],
];

function ImportModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const fieldDefs = useQuery({ queryKey: ['contact-fields'], queryFn: () => api<FieldDef[]>('/contact-fields') });
  // Kolom alamat selalu tersedia; server mencocokkannya ke data wilayah (ADR-0029)
  const targets = [...TARGETS, ...ADDRESS_ATTR_KEYS.map((k) => ({ value: `field:${k}`, label: `Alamat: ${ADDRESS_LABEL[k]}` })), ...(fieldDefs.data ?? []).filter((d) => !isAddressKey(d.key)).map((d) => ({ value: `field:${d.key}`, label: `Field: ${d.label}` }))];
  /** Tebak kolom: bawaan dulu, lalu cocokkan dengan label/kunci field profil. */
  const guess = (h: string) => {
    const lower = h.trim().toLowerCase();
    const addr = ADDRESS_GUESS.find(([re]) => re.test(lower));
    if (addr && !/e-?mail/.test(lower)) return `field:${addr[1]}`;
    const g = guessColumn(h);
    if (g) return g;
    const n = h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const d = (fieldDefs.data ?? []).find((x) => x.key === n || x.label.toLowerCase() === h.trim().toLowerCase() || n.includes(x.key));
    return d ? `field:${d.key}` : '';
  };
  const [rows, setRows] = useState<string[][] | null>(null);
  const [mapping, setMapping] = useState<string[]>([]);
  const [paste, setPaste] = useState('');
  const [cc, setCc] = useState('62');
  const [attest, setAttest] = useState(false);
  const [result, setResult] = useState<{ created: number; updated: number; skipped: number; errors: { row: number; reason: string }[] } | null>(null);

  const load = (data: string[][]) => {
    if (data.length < 2) return useUi.getState().toast('Data minimal berisi baris judul + 1 baris');
    setRows(data);
    setMapping(data[0]!.map(guess));
  };
  const importing = useMutation({
    mutationFn: () => {
      const body = rows!.slice(1).map((r) => Object.fromEntries(mapping.map((m, i) => [m, r[i]]).filter(([m]) => m)));
      return api<NonNullable<typeof result>>('/contacts/import', { body: { rows: body, defaultCountryCode: cc, consentAttestation: attest } });
    },
    onSuccess: (r) => {
      setResult(r);
      void qc.invalidateQueries({ queryKey: ['contacts'] });
      void qc.invalidateQueries({ queryKey: ['tags'] });
    },
    onError: toastError,
  });
  const hasConsent = mapping.includes('consent');

  return (
    <Modal title="Impor kontak" onClose={onClose} width="max-w-3xl">
      {result ? (
        <div className="space-y-3 text-sm">
          <p>✅ <b>{result.created}</b> kontak baru · <b>{result.updated}</b> diperbarui (hanya field kosong) · <b>{result.skipped}</b> dilewati</p>
          {result.errors.length > 0 && (
            <div className="max-h-40 overflow-y-auto rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
              {result.errors.slice(0, 50).map((e) => <div key={e.row}>Baris {e.row}: {e.reason}</div>)}
            </div>
          )}
          <button className="btn-primary w-full" onClick={onClose}>Selesai</button>
        </div>
      ) : !rows ? (
        <div className="space-y-4">
          <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-slate-200 p-6 text-sm text-slate-500 hover:border-indigo-300">
            <Upload size={22} /> Pilih file CSV atau Excel (.xlsx)
            <input type="file" accept=".csv,.xlsx,.txt" hidden onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) load(await readTableFile(f).catch((err) => (toastError(err), [])));
            }} />
          </label>
          <div>
            <label className="label">…atau tempel tabel (dari Excel/Google Sheets, baris pertama = judul kolom)</label>
            <textarea className="input font-mono text-xs" rows={5} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'Nama\tNo HP\tTag\nDewi\t0812xxxx\treseller'} />
            <button className="btn-outline mt-2 text-xs" disabled={!paste.trim()} onClick={() => load(parseCsv(paste))}>Pakai data tempelan</button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="overflow-x-auto rounded-lg ring-1 ring-slate-200">
            <table className="text-xs">
              <thead className="bg-slate-50">
                <tr>
                  {rows[0]!.map((h, i) => (
                    <th key={i} className="p-2 text-left font-normal">
                      <div className="mb-1 font-semibold text-slate-700">{h}</div>
                      <select className="rounded border border-slate-200 bg-white px-1 py-0.5" value={mapping[i] ?? ''}
                        onChange={(e) => setMapping(Object.assign([...mapping], { [i]: e.target.value }))}>
                        {targets.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                      </select>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(1, 6).map((r, i) => (
                  <tr key={i} className="border-t border-slate-100">{rows[0]!.map((_, j) => <td key={j} className="whitespace-nowrap p-2 text-slate-600">{r[j]}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500">{rows.length - 1} baris data · pratinjau 5 baris pertama</p>
          <div className="flex items-center gap-3 text-sm">
            <label className="flex items-center gap-2">Kode negara untuk nomor berawalan 0:
              <input className="input w-20 py-1" value={cc} onChange={(e) => setCc(e.target.value.replace(/\D/g, ''))} />
            </label>
          </div>
          {hasConsent && (
            <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
              <input type="checkbox" className="mt-0.5" checked={attest} onChange={(e) => setAttest(e.target.checked)} />
              Saya menyatakan kontak yang bernilai "ya" pada kolom persetujuan benar-benar telah setuju menerima pesan promosi dari kami.
              Tanpa centang ini, semua kontak diimpor dengan status persetujuan "belum diketahui" dan tidak akan menerima blast promosi.
            </label>
          )}
          <p className="text-xs text-slate-500">Kontak dengan nomor/email yang sudah ada tidak ditimpa — hanya field kosong yang diisi.</p>
          <div className="flex gap-2">
            <button className="btn-ghost" onClick={() => setRows(null)}>← Ganti data</button>
            <button className="btn-primary flex-1" disabled={importing.isPending || !mapping.some((m) => m === 'phone' || m === 'email')} onClick={() => importing.mutate()}>
              {importing.isPending && <Loader2 size={16} className="animate-spin" />} Impor {rows.length - 1} kontak
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function MergeSuggestionsModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const data = useQuery({
    queryKey: ['merge-suggestions'],
    queryFn: () => api<{ suggestions: { a: string; b: string; reason: string; a_name: string | null; b_name: string | null; a_info: string | null; b_info: string | null }[]; recentMerges: { id: string; mergedName: string | null; createdAt: string }[] }>('/contacts/merge-suggestions'),
  });
  const refresh = () => void qc.invalidateQueries();
  const merge = useMutation({ mutationFn: (p: { a: string; b: string }) => api(`/contacts/${p.a}/merge`, { body: { sourceId: p.b } }), onSuccess: refresh, onError: toastError });
  const undo = useMutation({ mutationFn: (id: string) => api(`/contacts/merge-log/${id}/undo`, { method: 'POST' }), onSuccess: refresh, onError: toastError });
  return (
    <Modal title="Saran gabung kontak" onClose={onClose} width="max-w-2xl">
      <p className="mb-3 text-xs text-slate-500">Sistem tidak pernah menggabungkan otomatis selain nomor telepon yang persis sama (ADR-0006). Tinjau dan gabungkan secara manual.</p>
      <div className="space-y-2">
        {data.data?.suggestions.length === 0 && <p className="py-4 text-center text-sm text-slate-400">Tidak ada kandidat duplikat.</p>}
        {data.data?.suggestions.map((s) => (
          <div key={s.a + s.b} className="flex items-center gap-3 rounded-lg p-2 ring-1 ring-slate-100">
            <div className="flex-1 text-sm">
              <b>{s.a_name ?? s.a_info}</b> <span className="text-slate-400">↔</span> <b>{s.b_name ?? s.b_info}</b>
              <div className="text-xs text-slate-500">{s.reason} · {s.a_info} / {s.b_info}</div>
            </div>
            <button className="btn-outline px-2 py-1 text-xs" onClick={() => merge.mutate({ a: s.a, b: s.b })}>Gabungkan</button>
          </div>
        ))}
      </div>
      <CompanySuggestions />
      {!!data.data?.recentMerges.length && (
        <>
          <h4 className="mb-2 mt-5 text-xs font-semibold uppercase text-slate-400">Penggabungan terakhir</h4>
          {data.data.recentMerges.map((m) => (
            <div key={m.id} className="flex items-center justify-between py-1 text-sm">
              <span>"{m.mergedName ?? 'Tanpa nama'}" · {new Date(m.createdAt).toLocaleString('id-ID')}</span>
              <button className="btn-ghost px-2 py-1 text-xs" onClick={() => undo.mutate(m.id)}>Batalkan</button>
            </div>
          ))}
        </>
      )}
    </Modal>
  );
}

/** Nama perusahaan yang mirip hanya disarankan; penautan atas persetujuan (ADR-0031). */
function CompanySuggestions() {
  const qc = useQueryClient();
  const data = useQuery({ queryKey: ['company-suggestions'], queryFn: () => api<{ name: string; contacts: { id: string; name: string | null }[] }[]>('/companies/suggestions') });
  const link = useMutation({
    mutationFn: (g: { name: string; contacts: { id: string }[] }) => api('/companies/link', { body: { name: g.name, contactIds: g.contacts.map((c) => c.id) } }),
    onSuccess: () => (void qc.invalidateQueries({ queryKey: ['company-suggestions'] }), void qc.invalidateQueries({ queryKey: ['contact'] })),
    onError: toastError,
  });
  if (!data.data?.length) return null;
  return (
    <>
      <h4 className="mb-2 mt-5 text-xs font-semibold uppercase text-slate-400">Mungkin satu perusahaan</h4>
      {data.data.map((g) => (
        <div key={g.name} className="flex items-center gap-3 py-1 text-sm">
          <span className="min-w-0 flex-1"><b>{g.name}</b> · {g.contacts.map((c) => c.name ?? 'Tanpa nama').join(', ')}</span>
          <button className="btn-outline px-2 py-1 text-xs" disabled={link.isPending} onClick={() => link.mutate(g)}>Tautkan</button>
        </div>
      ))}
    </>
  );
}

/** Filter berdasarkan field profil: pilihan, ya/tidak, bulan (tanggal), rentang angka, teks, atau "terisi/kosong". */
function FieldFilters({ defs, value, onChange }: { defs: FieldDef[]; value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const [adding, setAdding] = useState('');
  const active = Object.keys(value);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const set = (k: string, v: string) => onChange({ ...value, [k]: v });
  const remove = (k: string) => onChange(Object.fromEntries(Object.entries(value).filter(([x]) => x !== k)));
  if (!defs.length) return null;
  return (
    <>
      {active.map((k) => {
        const d = defs.find((x) => x.key === k);
        if (!d) return null;
        const cls = 'rounded border-0 bg-transparent py-0 text-xs focus:ring-0';
        let control: React.ReactNode;
        if (d.type === 'select' || d.type === 'multiselect') control = <select className={cls} value={value[k]} onChange={(e) => set(k, e.target.value)}><option value="*">terisi</option><option value="!">kosong</option>{d.options.map((o) => <option key={o} value={o}>{o}</option>)}</select>;
        else if (d.type === 'boolean') control = <select className={cls} value={value[k]} onChange={(e) => set(k, e.target.value)}><option value="true">Ya</option><option value="false">Tidak</option><option value="!">kosong</option></select>;
        else if (d.type === 'date') control = <select className={cls} value={value[k]} onChange={(e) => set(k, e.target.value)}><option value="*">terisi</option><option value="!">kosong</option>{MONTHS.map((m, i) => <option key={m} value={`month:${i + 1}`}>bulan {m}</option>)}</select>;
        else if (d.type === 'number' || d.type === 'currency') control = <input className={`${cls} w-28`} placeholder="min-maks" value={value[k] === '*' ? '' : value[k]} onChange={(e) => set(k, e.target.value || '*')} />;
        else control = <input className={`${cls} w-28`} placeholder="mengandung…" value={value[k] === '*' ? '' : value[k]} onChange={(e) => set(k, e.target.value || '*')} />;
        return (
          <span key={k} className="flex items-center gap-1 rounded-lg bg-indigo-50 px-2 py-0.5 text-xs text-indigo-800 ring-1 ring-indigo-200">
            {d.label}: {control}
            <button onClick={() => remove(k)} className="text-indigo-400 hover:text-indigo-700"><X size={12} /></button>
          </span>
        );
      })}
      <select className="rounded-lg border border-dashed border-slate-300 px-2 py-1 text-xs text-slate-500" value={adding} onChange={(e) => (e.target.value && set(e.target.value, '*'), setAdding(''))}>
        <option value="">+ Filter field…</option>
        {defs.filter((d) => !active.includes(d.key)).map((d) => <option key={d.key} value={d.key}>{d.group} · {d.label}</option>)}
      </select>
    </>
  );
}
