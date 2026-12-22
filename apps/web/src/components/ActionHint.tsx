/** Petunjuk yang bisa diklik (ADR-0034): tombol/tautan menggantikan "buka menu X → Y". */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Loader2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { hint, readDeepLink, splitActions, textLinks, type Hint, type HintAction, type HintCode } from '@omni/shared';
import { api, ApiError, type Me } from '../lib/api';
import { HINT_RUNS } from '../lib/hintRuns';
import { toastError, useUi } from '../lib/store';

/** Aksi di web boleh juga berupa fungsi lokal (membuka dialog di tempat). */
export type UiAction = HintAction & { onClick?: () => void; primary?: boolean };

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me'), staleTime: 60_000 }).data;

const SIZE = 'min-h-8 px-2.5 py-1 text-xs max-md:min-h-10';

export function HintActions({ actions, onDone, className = '' }: { actions: UiAction[]; onDone?: () => void; className?: string }) {
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  if (!actions.length || !me) return null;
  const { allowed, who } = splitActions(actions, me.permissions);
  if (!allowed.length) return who ? <p className={`text-xs text-slate-500 ${className}`}>Minta {who} untuk: {actions.map((a) => a.label.charAt(0).toLowerCase() + a.label.slice(1)).join(' atau ')}.</p> : null;

  const run = async (a: UiAction) => {
    setBusy(a.label);
    try {
      useUi.getState().toast(await HINT_RUNS[a.run!]({ me, qc, navigate, params: a.params ?? {} }), 'info');
      onDone?.();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(null);
    }
  };

  return (
    <span className={`flex flex-wrap gap-1.5 ${className}`}>
      {allowed.map((a, i) => {
        const cls = `${(a.primary ?? i === 0) ? 'btn-primary' : 'btn-outline'} ${SIZE}`;
        if (a.onClick) return <button key={a.label} type="button" className={cls} onClick={(e) => (e.stopPropagation(), a.onClick!(), onDone?.())}>{a.label}</button>;
        if (a.to) return <Link key={a.label} to={a.to} className={cls} onClick={(e) => (e.stopPropagation(), onDone?.())}>{a.label} <ArrowRight size={13} /></Link>;
        return <button key={a.label} type="button" className={cls} disabled={busy !== null} onClick={(e) => (e.stopPropagation(), void run(a))}>{busy === a.label && <Loader2 size={13} className="animate-spin" />}{a.label}</button>;
      })}
    </span>
  );
}

const TONE = {
  warning: 'rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900',
  error: 'rounded-lg border border-red-200 bg-red-50 p-3 text-red-700',
  info: 'rounded-lg border border-slate-200 bg-slate-50 p-3 text-slate-600',
  plain: 'text-slate-500',
};

interface ActionHintProps {
  /** Petunjuk dari katalog bersama (atau dari server). */
  code?: HintCode;
  params?: Record<string, string | undefined>;
  hint?: Hint;
  /** Menimpa pesan dari katalog. */
  children?: ReactNode;
  /** Menimpa aksi, mis. membuka dialog di tempat. */
  actions?: UiAction[];
  tone?: keyof typeof TONE;
  onDone?: () => void;
  className?: string;
}

export function ActionHint({ code, params, hint: given, children, actions, tone = 'warning', onDone, className = '' }: ActionHintProps) {
  const h = given ?? (code ? hint(code, params) : null);
  return (
    <div role={tone === 'error' ? 'alert' : undefined} className={`flex flex-wrap items-center gap-x-3 gap-y-2 text-xs ${TONE[tone]} ${className}`}>
      <span className="min-w-0 flex-1 basis-48">{children ?? (h && <LinkedText text={h.message} />)}</span>
      <HintActions actions={actions ?? h?.actions ?? []} onDone={onDone} />
    </div>
  );
}

export const hintOf = (err: unknown) => (err instanceof ApiError ? err.hint : undefined);

/** Error sebaris dari query/mutation; bila server mengirim petunjuk, tombolnya ikut tampil. */
export function ErrorHint({ error, onDone, className }: { error: Error; onDone?: () => void; className?: string }) {
  return <ActionHint tone="error" className={className} onDone={onDone} actions={hintOf(error)?.actions ?? []}><LinkedText text={error.message} /></ActionHint>;
}

/** Teks bebas: jalur menu ("Pengaturan → Channel") dirender sebagai tautan. */
export function LinkedText({ text }: { text: string }) {
  const parts = textLinks(text);
  if (!parts.some((p) => p.to)) return <>{text}</>;
  return <>{parts.map((p, i) => (p.to ? <MenuLink key={i} to={p.to} perm={p.perm}>{p.text}</MenuLink> : <span key={i}>{p.text}</span>))}</>;
}

export function MenuLink({ to, perm, children }: { to: string; perm?: HintAction['perm']; children: ReactNode }) {
  const me = useMe();
  if (perm && !me?.permissions.includes(perm)) return <span>{children}</span>;
  return <Link to={to} className="font-medium text-indigo-600 underline underline-offset-2 hover:text-indigo-800" onClick={(e) => e.stopPropagation()}>{children}</Link>;
}

/**
 * Tautan dalam `?do=<intent>&…` → buka form dengan nilai awal, lalu bersihkan URL.
 * Hanya untuk membuka UI: penyimpanan tetap butuh klik pengguna.
 */
export function useDeepLink(intent: string, open: (params: Record<string, string>) => void, ready = true) {
  const [search, setSearch] = useSearchParams();
  const key = ready && readDeepLink(search, intent) ? search.toString() : null;
  useEffect(() => {
    if (key === null) return;
    const params = readDeepLink(search, intent)!;
    open(params);
    setSearch((p) => {
      p.delete('do');
      for (const k of Object.keys(params)) p.delete(k);
      return p;
    }, { replace: true });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
