import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, History, RotateCcw, Search, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { SETTING_GROUPS, matchesSetting, renderImpact, type LinkedSetting, type SettingDef, type SettingValue } from '@omni/shared';
import { Modal, Empty, PageSkeleton } from '../components/ui';
import { api } from '../lib/api';
import { relativeTime } from '../lib/format';
import { toastError, useUi } from '../lib/store';

/**
 * Menu Konfigurasi (ADR-0036): SELURUH daftar dirender dari registry di server (@omni/shared SETTINGS_REGISTRY).
 * Menambah parameter baru tidak memerlukan perubahan UI.
 */
type Def = SettingDef & { editable: boolean };
interface Payload {
  groups: typeof SETTING_GROUPS;
  definitions: Def[];
  values: Record<string, SettingValue>;
  defaults: Record<string, SettingValue>;
  changed: Record<string, { updatedAt: string; updatedBy: string | null }>;
  linked: LinkedSetting[];
  canManage: boolean;
}
interface HistoryRow { id: string; key: string; label: string; oldValue: unknown; newValue: unknown; action: string; by: string | null; at: string }

const show = (v: unknown) => (typeof v === 'boolean' ? (v ? 'Ya' : 'Tidak') : String(v ?? '—'));

function Control({ def, value, disabled, onChange }: { def: Def; value: SettingValue; disabled: boolean; onChange: (v: SettingValue) => void }) {
  const id = `cfg-${def.key}`;
  if (def.type === 'boolean')
    return (
      <label className="inline-flex items-center gap-2 text-sm">
        <input id={id} type="checkbox" className="h-4 w-4" checked={!!value} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        {value ? 'Aktif' : 'Nonaktif'}
      </label>
    );
  if (def.type === 'select')
    return (
      <select id={id} className="input max-w-xs" value={String(value)} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {def.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    );
  if (def.type === 'text')
    return def.multiline || String(value).length > 70 ? (
      <textarea id={id} className="input min-h-[4.5rem] w-full" maxLength={def.maxLength} value={String(value)} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    ) : (
      <input id={id} className="input w-full" maxLength={def.maxLength} value={String(value)} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    );
  return (
    <div className="flex items-center gap-2">
      <input id={id} type="number" inputMode="numeric" className="input w-28" min={def.min} max={def.max} step={def.step ?? 1} value={Number.isFinite(value as number) ? (value as number) : ''} disabled={disabled} onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))} />
      {def.unit && <span className="text-xs text-slate-500">{def.unit}</span>}
    </div>
  );
}

function HistoryModal({ keyName, onClose }: { keyName?: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['app-config-history', keyName ?? ''], queryFn: () => api<{ history: HistoryRow[] }>(`/settings/config/history?limit=100${keyName ? `&key=${encodeURIComponent(keyName)}` : ''}`) });
  return (
    <Modal title={keyName ? 'Riwayat perubahan parameter' : 'Riwayat perubahan konfigurasi'} onClose={onClose} width="max-w-xl">
      {q.isLoading ? (
        <PageSkeleton cards={0} />
      ) : !q.data?.history.length ? (
        <p className="text-sm text-slate-500">Belum ada perubahan — semua nilai masih bawaan.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {q.data.history.map((h) => (
            <li key={h.id} className="py-2.5 text-sm">
              <div className="font-medium text-slate-900">{h.label}</div>
              <div className="text-slate-600">
                <span className="line-through decoration-slate-300">{show(h.oldValue)}</span> → <b>{show(h.newValue)}</b>
                {h.action === 'reset' && <span className="badge tone-slate ml-2">dikembalikan ke bawaan</span>}
              </div>
              <div className="text-xs text-slate-400">{h.by ?? 'Sistem'} · {relativeTime(h.at)}</div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export function ConfigSettingsTab() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['app-config'], queryFn: () => api<Payload>('/settings/config') });
  const [draft, setDraft] = useState<Record<string, SettingValue>>({});
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('all');
  const [history, setHistory] = useState<{ key?: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  // Deep link dari pencarian menu (ADR-0044): /settings/config?key=… → tampilkan, gulir, dan sorot opsi itu
  const [params, setParams] = useSearchParams();
  const { key: navKey } = useLocation();
  const target = params.get('key');
  const [flash, setFlash] = useState<string | null>(null);

  const apply = (p: Payload) => {
    qc.setQueryData(['app-config'], (old: Payload | undefined) => (old ? { ...old, values: p.values, changed: p.changed, defaults: p.defaults } : old));
    void qc.invalidateQueries({ queryKey: ['app-config-history'] });
  };
  const save = useMutation({
    mutationFn: (values: Record<string, SettingValue>) => api<Payload & { changes: { key: string; clamped: boolean }[] }>('/settings/config', { method: 'PATCH', body: { values } }),
    onSuccess: (r) => {
      apply(r);
      setDraft({});
      setConfirm(false);
      const clamped = r.changes.filter((c) => c.clamped).length;
      useUi.getState().toast(r.changes.length ? `${r.changes.length} pengaturan disimpan${clamped ? ` (${clamped} nilai dijepit ke batas aman)` : ''}` : 'Tidak ada perubahan', 'info');
    },
    onError: toastError,
  });
  const reset = useMutation({
    mutationFn: (body: { keys?: string[]; group?: string }) => api<Payload & { changes: unknown[] }>('/settings/config/reset', { method: 'POST', body }),
    onSuccess: (r, body) => {
      apply(r);
      setDraft((d) => {
        const keys = new Set(body.keys ?? q.data?.definitions.filter((x) => x.group === body.group).map((x) => x.key));
        return Object.fromEntries(Object.entries(d).filter(([k]) => !keys.has(k)));
      });
      useUi.getState().toast(r.changes.length ? 'Dikembalikan ke bawaan' : 'Sudah bawaan', 'info');
    },
    onError: toastError,
  });

  const data = q.data;
  const valueOf = (d: Def) => (d.key in draft ? draft[d.key]! : data!.values[d.key]!);
  const dirtyKeys = useMemo(() => Object.keys(draft).filter((k) => data && JSON.stringify(draft[k]) !== JSON.stringify(data.values[k])), [draft, data]);
  const careful = useMemo(() => data?.definitions.filter((d) => d.risk === 'careful' && dirtyKeys.includes(d.key)) ?? [], [data, dirtyKeys]);

  const visible = useMemo(() => (data?.definitions ?? []).filter((d) => (group === 'all' || d.group === group) && matchesSetting(d, search)), [data, group, search]);
  const byGroup = useMemo(() => SETTING_GROUPS.map((g) => ({ g, items: visible.filter((d) => d.group === g.id) })).filter((x) => x.items.length), [visible]);
  const changedIn = (gid: string) => data?.definitions.filter((d) => d.group === gid && d.key in data.changed).length ?? 0;

  useEffect(() => {
    if (!target || !data) return;
    setSearch('');
    setGroup('all');
    if (!data.definitions.some((d) => d.key === target)) {
      setParams((p) => (p.delete('key'), p), { replace: true });
      return;
    }
    setFlash(target);
    const t1 = setTimeout(() => {
      const el = document.getElementById(`cfgrow-${target}`);
      el?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      (document.getElementById(`cfg-${target}`) as HTMLElement | null)?.focus({ preventScroll: true });
    }, 60);
    const t2 = setTimeout(() => setFlash((f) => (f === target ? null : f)), 3500);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [target, navKey, !!data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isLoading || !data) return <PageSkeleton />;
  const totalChanged = Object.keys(data.changed).length;
  const linkedFor = (gid: string) => data.linked.filter((l) => l.group === gid && (!search || `${l.label} ${l.description}`.toLowerCase().includes(search.toLowerCase())));

  return (
    <div className="pb-24">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-xl font-semibold text-slate-900">Konfigurasi</h3>
          <p className="mt-1 text-sm text-slate-500">Batas, jadwal, dan teks otomatis yang dapat Anda ubah kapan saja tanpa menyentuh kode. Nilai di luar batas aman dijepit otomatis.</p>
        </div>
        <button className="btn-outline" onClick={() => setHistory({})}><History size={14} /> Riwayat</button>
      </div>

      <div className="relative mb-3">
        <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input className="input pl-9" type="search" placeholder="Cari pengaturan, mis. “jam tenang”, “retensi”, “undangan”…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Cari pengaturan" />
      </div>
      <div className="scroll-thin mb-4 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Kelompok pengaturan">
        <button role="tab" aria-selected={group === 'all'} className={`whitespace-nowrap rounded-full px-3 py-1 text-xs ${group === 'all' ? 'chip-on' : 'chip-off'}`} onClick={() => setGroup('all')}>Semua{totalChanged ? ` · ${totalChanged} diubah` : ''}</button>
        {SETTING_GROUPS.map((g) => (
          <button key={g.id} role="tab" aria-selected={group === g.id} className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs ${group === g.id ? 'chip-on' : 'chip-off'}`} onClick={() => setGroup(g.id)}>
            {g.label}
            {changedIn(g.id) > 0 && <span className="ml-1 text-indigo-600">●</span>}
          </button>
        ))}
      </div>

      {!byGroup.length && !data.linked.some((l) => linkedFor(l.group).length) ? (
        <Empty icon={<Search />} title="Tidak ada pengaturan yang cocok" hint={`Tidak ada hasil untuk “${search}”. Coba kata lain.`} />
      ) : null}

      {SETTING_GROUPS.filter((g) => group === 'all' || group === g.id).map((g) => {
        const items = byGroup.find((x) => x.g.id === g.id)?.items ?? [];
        const links = linkedFor(g.id);
        if (!items.length && !links.length) return null;
        return (
          <section key={g.id} className="mb-6" aria-label={g.label}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold text-slate-900">{g.label}</h4>
                <p className="text-xs text-slate-500">{g.description}</p>
              </div>
              {data.canManage && changedIn(g.id) > 0 && (
                <button className="btn-ghost text-xs" disabled={reset.isPending} onClick={() => reset.mutate({ group: g.id })}><RotateCcw size={13} /> Kembalikan grup ke bawaan</button>
              )}
            </div>
            <div className="card divide-y divide-slate-100">
              {items.map((d) => {
                const v = valueOf(d);
                const isChanged = d.key in data.changed;
                const dirty = dirtyKeys.includes(d.key);
                const shown = d.type === 'number' && typeof v === 'number' && !Number.isNaN(v) ? Math.min(d.max ?? v, Math.max(d.min ?? v, v)) : v;
                const impact = renderImpact(d, shown);
                const adjusted = shown !== v;
                const bad = d.type === 'number' && (typeof v !== 'number' || Number.isNaN(v));
                return (
                  <div key={d.key} id={`cfgrow-${d.key}`} className={`grid scroll-mt-24 gap-2 p-4 transition-colors duration-700 md:grid-cols-[minmax(0,1fr)_minmax(0,16rem)] md:gap-4 ${flash === d.key ? 'bg-amber-50 ring-2 ring-inset ring-amber-300' : ''}`}>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <label htmlFor={`cfg-${d.key}`} className="text-sm font-medium text-slate-900">{d.label}</label>
                        {isChanged && <span className="badge tone-indigo" title={`Bawaan: ${show(data.defaults[d.key])}`}>Diubah dari bawaan</span>}
                        {d.risk === 'careful' && <span className="badge tone-amber" title="Mempengaruhi kepatuhan, biaya, atau risiko blokir"><TriangleAlert size={11} /> hati-hati</span>}
                        {!d.editable && <span className="badge tone-slate">Hanya lihat</span>}
                        {d.live ? null : <span className="badge tone-slate" title="Perlu restart layanan">perlu restart</span>}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500">{d.description}</p>
                      {impact && <p className="mt-1 text-xs text-indigo-700">↳ {impact}</p>}
                    </div>
                    <div className="min-w-0 md:justify-self-end md:text-right">
                      <Control def={d} value={v} disabled={!d.editable} onChange={(nv) => setDraft((x) => ({ ...x, [d.key]: nv }))} />
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400 md:justify-end">
                        <span>
                          bawaan {show(data.defaults[d.key])}
                          {d.type === 'number' && ` · batas ${d.min}–${d.max}`}
                        </span>
                        {d.editable && (isChanged || dirty) && (
                          <button className="inline-flex items-center gap-1 text-indigo-600 hover:underline" onClick={() => (isChanged ? reset.mutate({ keys: [d.key] }) : setDraft((x) => { const { [d.key]: _, ...rest } = x; return rest; }))}>
                            <RotateCcw size={11} /> {isChanged ? 'Kembalikan bawaan' : 'Batalkan'}
                          </button>
                        )}
                        {isChanged && <button className="inline-flex items-center gap-1 hover:underline" onClick={() => setHistory({ key: d.key })}><History size={11} /> riwayat</button>}
                      </div>
                      {bad && <p className="mt-1 text-xs text-red-600">Isi dengan angka.</p>}
                      {adjusted && <p className="mt-1 text-xs text-amber-700">Di luar batas — akan dijepit menjadi {String(shown)}.</p>}
                    </div>
                  </div>
                );
              })}
              {links.map((l) => (
                <Link key={l.to} to={l.to} className="flex items-center justify-between gap-3 p-4 text-sm hover:bg-slate-50">
                  <span className="min-w-0">
                    <span className="font-medium text-slate-900">{l.label}</span>
                    <span className="block text-xs text-slate-500">{l.description}</span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs text-indigo-600">Buka <ArrowUpRight size={13} /></span>
                </Link>
              ))}
            </div>
          </section>
        );
      })}

      {dirtyKeys.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 p-3 backdrop-blur max-md:pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:left-auto md:right-6 md:bottom-4 md:w-auto md:rounded-xl md:border md:shadow-lg" role="region" aria-label="Perubahan belum disimpan">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm text-slate-700">{dirtyKeys.length} perubahan belum disimpan</span>
            <span className="flex gap-2">
              <button className="btn-outline" onClick={() => setDraft({})}>Batalkan</button>
              <button className="btn-primary" disabled={save.isPending || dirtyKeys.some((k) => typeof draft[k] === 'number' && Number.isNaN(draft[k]))} onClick={() => (careful.length ? setConfirm(true) : save.mutate(Object.fromEntries(dirtyKeys.map((k) => [k, draft[k]!]))))}>Simpan</button>
            </span>
          </div>
        </div>
      )}

      {confirm && (
        <Modal title="Konfirmasi perubahan" onClose={() => setConfirm(false)}>
          <p className="mb-2 text-sm text-slate-600">Perubahan berikut mempengaruhi kepatuhan, biaya, atau keamanan nomor Anda. Lanjutkan?</p>
          <ul className="mb-4 space-y-1 text-sm">
            {careful.map((d) => (
              <li key={d.key}><b>{d.label}</b>: {show(data.values[d.key])} → <b>{show(typeof draft[d.key] === 'number' ? Math.min(d.max ?? Infinity, Math.max(d.min ?? -Infinity, draft[d.key] as number)) : draft[d.key])}</b></li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <button className="btn-outline" onClick={() => setConfirm(false)}>Periksa lagi</button>
            <button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate(Object.fromEntries(dirtyKeys.map((k) => [k, draft[k]!])))}>Ya, simpan</button>
          </div>
        </Modal>
      )}
      {history && <HistoryModal keyName={history.key} onClose={() => setHistory(null)} />}
    </div>
  );
}
