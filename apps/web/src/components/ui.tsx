import type { ChannelType } from '@omni/shared';
import { CircleAlert, Info, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useUi } from '../lib/store';
import { avatarColor, initials } from '../lib/format';
import { HintActions, LinkedText, type UiAction } from './ActionHint';

const CHANNEL_STYLE: Record<ChannelType, { label: string; cls: string }> = {
  wa_baileys: { label: 'WA', cls: 'tone-emerald' },
  wa_cloud: { label: 'WA', cls: 'tone-emerald' },
  telegram: { label: 'TG', cls: 'tone-sky' },
  messenger: { label: 'FB', cls: 'tone-indigo' },
  instagram: { label: 'IG', cls: 'tone-pink' },
  email: { label: '@', cls: 'tone-amber' },
  simulator: { label: 'SIM', cls: 'tone-slate' },
  custom: { label: 'API', cls: 'tone-violet' },
  web: { label: 'WEB', cls: 'tone-violet' },
  tiktok: { label: 'TT', cls: 'tone-rose' },
};

export function ChannelBadge({ type, className = '' }: { type: ChannelType; className?: string }) {
  const s = CHANNEL_STYLE[type];
  return (
    <span
      className={`inline-flex h-4 min-w-4 items-center justify-center rounded px-1 text-[9px] font-semibold leading-none ${s.cls} ${className}`}
    >
      {s.label}
    </span>
  );
}

export function Avatar({ name, size = 40, badge }: { name: string; size?: number; badge?: ChannelType }) {
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <div
        className={`flex h-full w-full items-center justify-center rounded-full font-semibold ${avatarColor(name)}`}
        style={{ fontSize: size * 0.36 }}
      >
        {initials(name)}
      </div>
      {badge && <ChannelBadge type={badge} className="absolute -bottom-0.5 -right-1 ring-2 ring-white" />}
    </div>
  );
}

/** Dialog di desktop; sheet penuh dari bawah di ponsel. Portal agar selalu di atas panel/drawer. */
export function Modal({ title, onClose, children, width = 'max-w-md' }: { title: string; onClose: () => void; children: ReactNode; width?: string }) {
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/25 sm:items-center sm:p-4" onMouseDown={onClose} onClick={(e) => e.stopPropagation()}>
      <div
        role="dialog"
        aria-label={title}
        className={`sheet flex max-h-[calc(100dvh-2rem)] w-full flex-col rounded-t-2xl border border-slate-200 bg-white shadow-xl max-sm:h-[calc(100dvh-2rem)] sm:rounded-2xl ${width}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 py-2 pl-5 pr-3">
          <h3 className="min-w-0 truncate text-sm font-semibold">{title}</h3>
          <button type="button" className="btn-ghost p-2" onClick={onClose} aria-label="Tutup">
            <X size={18} />
          </button>
        </div>
        <div className="sheet-body scroll-thin pb-safe-5 min-h-0 overflow-y-auto p-4 sm:p-5">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export function Toasts() {
  const { toasts, dismiss } = useUi();
  const navigate = useNavigate();
  return (
    <div className="toasts fixed right-4 z-[60] flex max-w-[calc(100vw-2rem)] flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.tone === 'error' ? 'alert' : 'status'}
          onClick={() => {
            dismiss(t.id);
            if (t.link) navigate(t.link);
          }}
          className={`flex cursor-pointer items-start gap-2 rounded-lg border bg-white px-4 py-2.5 text-sm shadow-lg ${t.tone === 'error' ? 'border-red-200 text-red-700' : 'border-slate-200 text-slate-900'}`}
        >
          {t.tone === 'error' ? <CircleAlert size={16} className="mt-0.5 shrink-0 text-red-600" /> : <Info size={16} className="mt-0.5 shrink-0 text-indigo-600" />}
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <LinkedText text={t.text} />
            {t.actions && <HintActions actions={t.actions} onDone={() => dismiss(t.id)} className="mt-2" />}
          </span>
        </div>
      ))}
    </div>
  );
}

/** `actions`: langkah berikutnya yang bisa langsung diklik (disaring menurut izin). */
export function Empty({ icon, title, hint, actions }: { icon: ReactNode; title: string; hint?: ReactNode; actions?: UiAction[] }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1.5 p-8 text-center">
      <div className="mb-2 flex h-14 w-14 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-400 [&>svg]:h-6 [&>svg]:w-6">{icon}</div>
      <p className="text-sm font-semibold text-slate-900">{title}</p>
      {hint && <p className="max-w-xs text-sm text-slate-500">{typeof hint === 'string' ? <LinkedText text={hint} /> : hint}</p>}
      {actions && <HintActions actions={actions} className="mt-2 justify-center" />}
    </div>
  );
}

/** Kerangka muat untuk daftar/tabel: bentuknya mengikuti baris berisi data. */
export function ListSkeleton({ rows = 5, avatar = false, className = '' }: { rows?: number; avatar?: boolean; className?: string }) {
  return (
    <div role="status" aria-label="Memuat" className={`w-full divide-y divide-slate-100 ${className}`}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-3">
          {avatar && <div className="skeleton h-9 w-9 shrink-0 rounded-full" />}
          <div className="min-w-0 flex-1 space-y-2">
            <div className="skeleton h-3" style={{ width: `${45 + ((i * 17) % 30)}%` }} />
            <div className="skeleton h-2.5" style={{ width: `${25 + ((i * 11) % 25)}%` }} />
          </div>
          <div className="skeleton h-5 w-14 shrink-0" />
        </div>
      ))}
    </div>
  );
}

/** Kerangka muat untuk halaman berisi kartu ringkasan + daftar. */
export function PageSkeleton({ cards = 4 }: { cards?: number }) {
  return (
    <div role="status" aria-label="Memuat" className="w-full space-y-4">
      {cards > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: cards }, (_, i) => (
            <div key={i} className="card space-y-3 p-4">
              <div className="skeleton h-2.5 w-1/2" />
              <div className="skeleton h-5 w-2/3" />
            </div>
          ))}
        </div>
      )}
      <div className="card">
        <ListSkeleton rows={4} />
      </div>
    </div>
  );
}
