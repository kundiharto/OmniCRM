import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PROFANITY_CATEGORY_LABEL, PROFANITY_LEVEL_LABEL, PROFANITY_SCOPE_LABEL, PROFANITY_SOURCE_LABEL, type ProfanityLevel, type ProfanityTermScope } from '@omni/shared';
import { api, can, type Me } from '../lib/api';
import { toastError } from '../lib/store';

interface Term { id: string; kind: 'custom' | 'allow'; term: string; severity: number | null; scope: ProfanityTermScope }
interface EventRow { id: string; direction: string; source: string; level: ProfanityLevel; matchCount: number; categories: string[]; custom: boolean; action: string; createdAt: string }
interface Overview {
  library: { name: string; version: string; license: string; source: string };
  settings: { inbound: string; outbound: string; min: string; groupAction: string; thorough: boolean; expanded: boolean };
  terms: Term[];
  stats: { days: number; byLevel: { level: string; n: number }[]; bySource: { source: string; n: number }[] };
  recent: EventRow[];
  limits: { maxTerms: number };
}
interface CheckResult { clean: boolean; detection: { level: ProfanityLevel; count: number; categories: string[]; custom: boolean } | null; wouldAct: boolean }

const MODE: Record<string, string> = { off: 'Mati', flag: 'Tandai saja', notify: 'Tandai & beri tahu supervisor', warn: 'Peringatkan agen', block: 'Blokir kirim (konfirmasi agen)' };
const TONE: Record<string, string> = { ringan: 'tone-amber', sedang: 'tone-orange', berat: 'tone-red' };
const ACTION_LABEL: Record<string, string> = { flag: 'Ditandai', notify: 'Ditandai + notifikasi', warn: 'Diperingatkan', block: 'Ditahan', confirmed: 'Dikirim setelah konfirmasi', group: 'Tindakan grup' };
const SEVERITY_LABEL: Record<number, string> = { 1: 'Ringan', 2: 'Sedang', 3: 'Berat' };

/** Pengaturan → Kata kasar (ADR-0042): kata kustom, pengecualian, uji teks, dan log deteksi tanpa isi pesan. */
export function ProfanityTab({ me }: { me: Me }) {
  const qc = useQueryClient();
  const manage = can(me, 'profanity.manage');
  const ov = useQuery({ queryKey: ['profanity'], queryFn: () => api<Overview>('/profanity/overview') });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['profanity'] });
  const [kind, setKind] = useState<'custom' | 'allow'>('custom');
  const [term, setTerm] = useState('');
  const [severity, setSeverity] = useState(2);
  const [scope, setScope] = useState<ProfanityTermScope>('both');
  const add = useMutation({
    mutationFn: () => api('/profanity/terms', { body: { kind, term, ...(kind === 'custom' ? { severity, scope } : {}) } }),
    onSuccess: () => (setTerm(''), refresh()),
    onError: toastError,
  });
  const del = useMutation({ mutationFn: (id: string) => api(`/profanity/terms/${id}`, { method: 'DELETE' }), onSuccess: refresh, onError: toastError });
  const [text, setText] = useState('');
  const [dir, setDir] = useState<'in' | 'out'>('in');
  const check = useMutation({ mutationFn: () => api<CheckResult>('/profanity/check', { body: { text, direction: dir } }), onError: toastError });

  if (ov.isLoading || !ov.data) return <div className="page"><div className="skeleton h-40 rounded-xl" /></div>;
  const d = ov.data;
  const custom = d.terms.filter((t) => t.kind === 'custom');
  const allow = d.terms.filter((t) => t.kind === 'allow');
  const total = d.stats.byLevel.reduce((a, b) => a + b.n, 0);

  return (
    <div className="page space-y-4">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-900"><ShieldAlert size={20} /> Filter kata kasar</h1>
        <p className="mt-1 text-sm text-slate-500">Deteksi kata kasar bahasa Indonesia tanpa AI (tanpa biaya token). Log hanya mencatat jenis, tingkat, dan jumlah — isi pesan tidak disimpan.</p>
      </div>

      <div className="card space-y-2 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Pengaturan saat ini</h2>
          {can(me, 'config.view') && <Link to="/settings/config" className="btn-outline text-xs">Ubah di Konfigurasi</Link>}
        </div>
        <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <div><dt className="label">Pesan masuk pelanggan</dt><dd>{MODE[d.settings.inbound]}</dd></div>
          <div><dt className="label">Pesan keluar (agen, AI)</dt><dd>{MODE[d.settings.outbound]}</dd></div>
          <div><dt className="label">Ambang tingkat</dt><dd>{PROFANITY_LEVEL_LABEL[d.settings.min as ProfanityLevel]} ke atas</dd></div>
          <div><dt className="label">Kecermatan</dt><dd>{d.settings.thorough ? 'Teliti (pemisah & huruf berulang)' : 'Standar'}{d.settings.expanded ? ' + kata berkonteks ganda' : ''}</dd></div>
          <div><dt className="label">Grup WhatsApp</dt><dd>{d.settings.groupAction === 'follow' ? 'Ikuti aksi aturan grup' : 'Hanya dicatat'}</dd></div>
        </dl>
      </div>

      <div className="card space-y-3 p-4">
        <h2 className="text-sm font-semibold text-slate-900">Uji teks</h2>
        <p className="text-xs text-slate-500">Teks yang diuji tidak disimpan dan tidak memicu notifikasi/aksi. Dapat dipakai untuk memeriksa rancangan kampanye atau balasan sebelum dikirim.</p>
        <textarea className="input min-h-20 text-sm" value={text} maxLength={4096} onChange={(e) => (setText(e.target.value), check.reset())} placeholder="Tempel teks di sini…" />
        <div className="flex flex-wrap items-center gap-2">
          <select className="input w-auto text-sm" value={dir} onChange={(e) => setDir(e.target.value as 'in' | 'out')}>
            <option value="in">Sebagai pesan masuk</option>
            <option value="out">Sebagai pesan keluar</option>
          </select>
          <button className="btn-primary" disabled={!text.trim() || check.isPending} onClick={() => check.mutate()}>Periksa</button>
        </div>
        {check.data && (
          <div className={`rounded-xl p-3 text-sm ${check.data.clean ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}>
            {check.data.clean || !check.data.detection ? 'Bersih — tidak ada kata kasar terdeteksi.' : (
              <>
                Terdeteksi <b>{check.data.detection.count}</b> kata, tingkat <b>{PROFANITY_LEVEL_LABEL[check.data.detection.level]}</b>
                {check.data.detection.categories.length > 0 && <> ({check.data.detection.categories.map((c) => PROFANITY_CATEGORY_LABEL[c] ?? c).join(', ')})</>}
                {check.data.detection.custom && <> · mengandung kata kustom</>}.{' '}
                {check.data.wouldAct ? 'Akan ditindak sesuai pengaturan.' : 'Di bawah ambang — tidak ditindak.'}
              </>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <TermList title="Kata kustom" hint="Tambahan khusus bisnis Anda, mis. nama pesaing atau istilah terlarang pada pesan keluar (melindungi merek). Dicocokkan sebagai kata utuh." terms={custom} manage={manage} onDelete={(id) => del.mutate(id)} render={(t) => `${SEVERITY_LABEL[t.severity ?? 2]} · ${PROFANITY_SCOPE_LABEL[t.scope]}`} />
        <TermList title="Pengecualian" hint="Frasa yang tidak boleh ditandai, mis. nama tempat atau marga seperti “Bajingan Sidoarjo”, istilah daerah yang ramah." terms={allow} manage={manage} onDelete={(id) => del.mutate(id)} />
      </div>

      {manage ? (
        <div className="card space-y-3 p-4">
          <h2 className="text-sm font-semibold text-slate-900">Tambah</h2>
          <div className="flex flex-wrap gap-2">
            <button className={kind === 'custom' ? 'chip-on' : 'chip-off'} onClick={() => setKind('custom')}>Kata kustom</button>
            <button className={kind === 'allow' ? 'chip-on' : 'chip-off'} onClick={() => setKind('allow')}>Pengecualian</button>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input className="input flex-1 text-sm" value={term} maxLength={60} onChange={(e) => setTerm(e.target.value)} placeholder={kind === 'custom' ? 'mis. kompetitor xyz' : 'mis. bajingan sidoarjo'} />
            {kind === 'custom' && (
              <>
                <select className="input w-full text-sm sm:w-auto" value={severity} onChange={(e) => setSeverity(Number(e.target.value))}>
                  {[1, 2, 3].map((s) => <option key={s} value={s}>{SEVERITY_LABEL[s]}</option>)}
                </select>
                <select className="input w-full text-sm sm:w-auto" value={scope} onChange={(e) => setScope(e.target.value as ProfanityTermScope)}>
                  {(['both', 'in', 'out'] as const).map((s) => <option key={s} value={s}>{PROFANITY_SCOPE_LABEL[s]}</option>)}
                </select>
              </>
            )}
            <button className="btn-primary" disabled={term.trim().length < 2 || add.isPending} onClick={() => add.mutate()}>Tambah</button>
          </div>
          <p className="text-xs text-slate-500">Maksimum {d.limits.maxTerms} entri. Huruf besar/kecil diabaikan; kata ditulis tanpa angka pengganti huruf (g0bl0k otomatis dikenali).</p>
        </div>
      ) : (
        <p className="text-xs text-slate-500">Mengelola kata kustom & pengecualian membutuhkan izin “Kelola kata kustom, pengecualian & pengaturan filter”.</p>
      )}

      <div className="card space-y-3 p-4">
        <h2 className="text-sm font-semibold text-slate-900">Deteksi {d.stats.days} hari terakhir {total > 0 && <span className="font-normal text-slate-500">· {total} kejadian</span>}</h2>
        {d.stats.bySource.length > 0 && (
          <div className="flex flex-wrap gap-2 text-xs">
            {d.stats.bySource.map((s) => <span key={s.source} className="badge tone-slate">{PROFANITY_SOURCE_LABEL[s.source as keyof typeof PROFANITY_SOURCE_LABEL] ?? s.source}: {s.n}</span>)}
          </div>
        )}
        {d.recent.length === 0 ? <p className="text-sm text-slate-500">Belum ada deteksi.</p> : (
          <ul className="divide-y divide-slate-100">
            {d.recent.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className={`badge ${TONE[e.level]}`}>{PROFANITY_LEVEL_LABEL[e.level]}</span>
                <span>{PROFANITY_SOURCE_LABEL[e.source as keyof typeof PROFANITY_SOURCE_LABEL] ?? e.source}</span>
                <span className="text-slate-500">{e.matchCount} kata{e.custom ? ' · kustom' : ''} · {ACTION_LABEL[e.action] ?? e.action}</span>
                <span className="ml-auto text-xs text-slate-400">{new Date(e.createdAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="text-xs text-slate-400">
        Daftar kata bawaan: <a className="underline" href={d.library.source} target="_blank" rel="noreferrer">{d.library.name}</a> v{d.library.version} (lisensi {d.library.license}, © Dwi Rizki Irawan). Versi dikunci; pembaruan dilakukan terkontrol oleh pengembang, tanpa unduhan saat berjalan.
      </p>
    </div>
  );
}

function TermList({ title, hint, terms, manage, onDelete, render }: { title: string; hint: string; terms: Term[]; manage: boolean; onDelete: (id: string) => void; render?: (t: Term) => string }) {
  return (
    <div className="card space-y-2 p-4">
      <h2 className="text-sm font-semibold text-slate-900">{title} <span className="font-normal text-slate-400">({terms.length})</span></h2>
      <p className="text-xs text-slate-500">{hint}</p>
      {terms.length === 0 ? <p className="text-sm text-slate-400">Belum ada.</p> : (
        <ul className="divide-y divide-slate-100">
          {terms.map((t) => (
            <li key={t.id} className="flex items-center gap-2 py-1.5 text-sm">
              <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{t.term}</span>
              {render && <span className="shrink-0 text-xs text-slate-500">{render(t)}</span>}
              {manage && <button className="btn-ghost p-1" aria-label={`Hapus ${t.term}`} onClick={() => { if (confirm(`Hapus “${t.term}”?`)) onDelete(t.id); }}><Trash2 size={14} /></button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
