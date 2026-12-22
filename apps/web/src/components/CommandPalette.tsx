import { ArrowUpRight, CornerDownLeft, FileText, Search, SlidersHorizontal, Zap, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { buildSearchIndex, highlight, searchIndex, snippet, type SearchEntry, type SearchKind } from '@omni/shared';
import { can, type Me } from '../lib/api';

/**
 * Pencarian menu global / command palette (ADR-0044). Cmd/Ctrl+K atau tombol Cari.
 * Data: indeks pusat `@omni/shared` (halaman + opsi Konfigurasi dari registry + aksi cepat), difilter izin user.
 */

const KIND: Record<SearchKind, { label: string; icon: typeof FileText }> = {
  page: { label: 'Halaman', icon: FileText },
  setting: { label: 'Opsi pengaturan', icon: SlidersHorizontal },
  action: { label: 'Aksi cepat', icon: Zap },
};
const KIND_ORDER: SearchKind[] = ['page', 'setting', 'action'];
const RECENT_KEY = 'omni.palette.recent';

/** Pengguna melihat entri bila ia memegang salah satu izin yang disyaratkan (kosong = semua yang login). */
export const canSeeEntry = (me: Me, e: SearchEntry) => e.perm.length === 0 || e.perm.some((p) => can(me, p));

function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}
function pushRecent(id: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, 5)));
  } catch {
    /* penyimpanan penuh/dimatikan — abaikan */
  }
}

function Marked({ text, terms }: { text: string; terms: string[] }): ReactNode {
  return highlight(text, terms).map((s, i) => (s.hit ? <strong key={i} className="font-semibold text-slate-900">{s.text}</strong> : <span key={i}>{s.text}</span>));
}

interface Row { entry: SearchEntry; terms: string[] }

export function CommandPalette({ me, open, onClose }: { me: Me; open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<Element | null>(null);
  const uid = useId();
  const index = useMemo(() => buildSearchIndex(), []);

  useEffect(() => {
    if (!open) return;
    returnTo.current = document.activeElement;
    setQuery('');
    setActive(0);
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      clearTimeout(t);
      (returnTo.current as HTMLElement | null)?.focus?.();
    };
  }, [open]);

  const rows: Row[] = useMemo(() => {
    if (!open) return [];
    const visible = (e: SearchEntry) => canSeeEntry(me, e);
    if (!query.trim()) {
      const byId = new Map(index.map((e) => [e.id, e]));
      const recent = readRecent().map((id) => byId.get(id)).filter((e): e is SearchEntry => !!e && visible(e));
      const top = index.filter((e) => e.kind === 'page' && e.path.length === 0 && visible(e) && !recent.includes(e));
      return [...recent, ...top].slice(0, 12).map((entry) => ({ entry, terms: [] }));
    }
    return searchIndex(index, query, visible).map((h) => ({ entry: h.entry, terms: h.terms }));
  }, [open, query, index, me]);

  // Urutan tampil = per kelompok; keyboard mengikuti urutan tampil
  const groups = useMemo(() => {
    if (!query.trim()) return [{ label: readRecent().length ? 'Terakhir & pintasan' : 'Pintasan halaman', kind: 'page' as SearchKind, rows }];
    return KIND_ORDER.map((k) => ({ label: KIND[k].label, kind: k, rows: rows.filter((r) => r.entry.kind === k) })).filter((g) => g.rows.length);
  }, [rows, query]);
  const flat = useMemo(() => groups.flatMap((g) => g.rows), [groups]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open) return null;

  const go = (r: Row | undefined) => {
    if (!r) return;
    pushRecent(r.entry.id);
    onClose();
    navigate(r.entry.to);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (flat.length ? (i + 1) % flat.length : 0)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (flat.length ? (i - 1 + flat.length) % flat.length : 0)); }
    else if (e.key === 'Home' && e.ctrlKey) { e.preventDefault(); setActive(0); }
    else if (e.key === 'End' && e.ctrlKey) { e.preventDefault(); setActive(Math.max(0, flat.length - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); go(flat[active]); }
    else if (e.key === 'Tab') { e.preventDefault(); inputRef.current?.focus(); } // fokus tetap di kolom cari (pola combobox)
  };

  const listId = `${uid}-list`;
  let idx = -1;
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-slate-900/30 sm:p-4 sm:pt-[12vh]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Cari menu dan pengaturan"
        onKeyDown={onKey}
        onMouseDown={(e) => e.stopPropagation()}
        className="flex h-dvh w-full flex-col overflow-hidden bg-white shadow-2xl sm:h-auto sm:max-h-[72vh] sm:max-w-2xl sm:rounded-2xl sm:border sm:border-slate-200"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-3">
          <Search size={18} className="shrink-0 text-slate-400" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={flat.length ? `${uid}-opt-${active}` : undefined}
            aria-autocomplete="list"
            aria-label="Cari menu, pengaturan, atau fitur"
            placeholder="Cari menu, pengaturan, atau fitur… mis. ongkir, jam tenang"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            className="min-h-12 min-w-0 flex-1 bg-transparent py-3 text-base text-slate-900 outline-none placeholder:text-slate-400 sm:text-sm"
          />
          <kbd className="hidden shrink-0 rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-400 sm:block">Esc</kbd>
          <button type="button" onClick={onClose} aria-label="Tutup pencarian" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 sm:hidden">
            <X size={18} />
          </button>
        </div>

        <div ref={listRef} id={listId} role="listbox" aria-label="Hasil pencarian" className="scroll-thin min-h-0 flex-1 overflow-y-auto p-2">
          {!flat.length && (
            <div className="px-4 py-10 text-center text-sm text-slate-500" role="status">
              {query.trim() ? <>Tidak ada menu yang cocok dengan “<b>{query.trim()}</b>”.<br />Coba kata lain, mis. nama fitur atau isi pengaturannya.</> : 'Belum ada menu yang bisa Anda akses.'}
            </div>
          )}
          {groups.map((g) => (
            <div key={g.label} role="group" aria-label={g.label} className="mb-1">
              <div className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{g.label}</div>
              {g.rows.map((r) => {
                idx++;
                const i = idx;
                const on = i === active;
                const Icon = KIND[r.entry.kind].icon;
                const crumb = r.entry.path.join(' › ');
                return (
                  <div
                    key={r.entry.id}
                    id={`${uid}-opt-${i}`}
                    data-idx={i}
                    role="option"
                    aria-selected={on}
                    onMouseMove={() => i !== active && setActive(i)}
                    onClick={() => go(r)}
                    className={`flex min-h-12 cursor-pointer items-start gap-3 rounded-lg px-2.5 py-2 ${on ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}
                  >
                    <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${on ? 'bg-white text-indigo-600' : 'bg-slate-100 text-slate-500'}`}>
                      <Icon size={15} aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-slate-900"><Marked text={r.entry.title} terms={r.terms} /></span>
                      {crumb && <span className="block truncate text-[11px] text-slate-400">{crumb}</span>}
                      {r.entry.description && (
                        <span className="mt-0.5 line-clamp-2 text-xs text-slate-500">
                          <Marked text={snippet(r.entry.description, r.terms)} terms={r.terms} />
                        </span>
                      )}
                    </span>
                    <span className={`mt-1 hidden shrink-0 items-center gap-1 text-[11px] sm:inline-flex ${on ? 'text-indigo-600' : 'text-transparent'}`} aria-hidden>
                      {r.entry.kind === 'setting' ? 'Sorot opsi' : 'Buka'} <CornerDownLeft size={11} />
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
        </div>

        <div className="hidden shrink-0 items-center gap-3 border-t border-slate-100 px-4 py-2 text-[11px] text-slate-400 sm:flex">
          <span><kbd className="rounded border border-slate-200 px-1">↑</kbd> <kbd className="rounded border border-slate-200 px-1">↓</kbd> pilih</span>
          <span><kbd className="rounded border border-slate-200 px-1">Enter</kbd> buka</span>
          <span><kbd className="rounded border border-slate-200 px-1">Esc</kbd> tutup</span>
          <span className="ml-auto inline-flex items-center gap-1">Hanya menu yang boleh Anda akses <ArrowUpRight size={11} aria-hidden /></span>
        </div>
        <div className="sr-only" aria-live="polite">{query.trim() ? `${flat.length} hasil` : ''}</div>
      </div>
    </div>,
    document.body,
  );
}

/** Pintasan global Cmd/Ctrl+K. */
export function usePaletteShortcut(toggle: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);
}
