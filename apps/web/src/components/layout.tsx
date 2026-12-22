/** Primitif tata letak responsif (ADR-0028): breakpoint, lebar elemen, popover/sheet, panel samping. */
import { X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function useMediaQuery(query: string) {
  const subscribe = useCallback(
    (cb: () => void) => {
      const m = matchMedia(query);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => matchMedia(query).matches);
}

/** Layar sempit (< 640px): popover menjadi sheet bawah. */
export const useIsPhone = () => useMediaQuery('(max-width: 639px)');

/** Lebar elemen aktual — dipakai header yang menyesuaikan ruang yang tersedia, bukan lebar layar. */
export function useElementWidth<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    const ro = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width] as const;
}

/**
 * Tombol + isi mengambang. Desktop: menempel di bawah tombol (dijaga tetap di dalam layar);
 * ponsel: sheet dari bawah. Dirender lewat portal agar tidak terpotong wadah yang bisa digulir.
 */
export function Popover({
  trigger,
  children,
  title,
  className = '',
  label,
  width = 256,
}: {
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  title: string;
  className?: string;
  label?: string;
  width?: number;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; maxHeight: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const phone = useIsPhone();
  const close = useCallback(() => setOpen(false), []);

  useLayoutEffect(() => {
    if (!open || phone) return;
    const r = button.current!.getBoundingClientRect();
    const below = innerHeight - r.bottom - 12;
    const up = below < 260 && r.top > below;
    setPos({
      left: Math.max(8, Math.min(r.left, innerWidth - width - 8)),
      // Membuka ke atas ditambatkan lewat `bottom` agar tetap menempel pada tombol walau isinya pendek
      ...(up ? { bottom: innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
      maxHeight: up ? Math.min(420, r.top - 12) : below,
    });
  }, [open, phone, width]);

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && close();
    addEventListener('keydown', h);
    // Sheet ponsel tidak ditutup saat ukuran berubah: membuka keyboard juga memicu resize
    if (!phone) addEventListener('resize', close);
    return () => {
      removeEventListener('keydown', h);
      removeEventListener('resize', close);
    };
  }, [open, close, phone]);

  return (
    <>
      <button ref={button} type="button" className={className} title={label ?? title} aria-label={label ?? title} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {trigger}
      </button>
      {open &&
        createPortal(
          <div className={`fixed inset-0 z-[55] ${phone ? 'flex items-end bg-slate-900/25' : ''}`} onClick={close}>
            <div
              role="dialog"
              aria-label={title}
              onClick={(e) => e.stopPropagation()}
              className={
                phone
                  ? 'scroll-thin pb-safe max-h-[75dvh] w-full overflow-y-auto rounded-t-2xl bg-white py-1 shadow-2xl'
                  : 'scroll-thin fixed overflow-y-auto rounded-xl bg-white py-1 shadow-lg ring-1 ring-slate-200'
              }
              style={phone ? undefined : { width, ...(pos ?? { visibility: 'hidden' }) }}
            >
              {phone && (
                <div className="flex items-center justify-between px-4 py-1">
                  <span className="text-sm font-semibold">{title}</span>
                  <button className="btn-ghost p-2" onClick={close} aria-label="Tutup">
                    <X size={18} />
                  </button>
                </div>
              )}
              {children(close)}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export const menuItem = 'flex min-h-10 w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-slate-50 disabled:opacity-50 sm:min-h-8';

/** Panel detail: menempel di samping bila `docked`, selain itu drawer (tablet) / layar penuh (ponsel). */
export function SidePanel({ docked, onClose, title, children }: { docked: boolean; onClose: () => void; title: string; children: ReactNode }) {
  useEffect(() => {
    if (docked) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', h);
    return () => removeEventListener('keydown', h);
  }, [docked, onClose]);

  const body = (
    <>
      <div className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-white py-1 pl-4 pr-1">
        <span className="text-sm font-semibold">{title}</span>
        <button className="btn-ghost p-2" onClick={onClose} aria-label="Tutup panel detail" title="Tutup">
          <X size={18} />
        </button>
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </>
  );
  if (docked) return <div className="flex w-80 shrink-0 flex-col border-l border-slate-200 bg-white">{body}</div>;
  return createPortal(
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/25" onClick={onClose}>
      <div role="dialog" aria-label={title} className="pb-safe pt-safe flex h-full w-full flex-col border-l border-slate-200 bg-white shadow-xl sm:w-96" onClick={(e) => e.stopPropagation()}>
        {body}
      </div>
    </div>,
    document.body,
  );
}
