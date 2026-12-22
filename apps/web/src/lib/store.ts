import { create } from 'zustand';
import type { HintAction, ViewerInfo } from '@omni/shared';

interface Toast {
  id: number;
  text: string;
  tone: 'error' | 'info';
  /** Toast notifikasi: diklik → buka objeknya */
  link?: string;
  /** Tombol aksi di dalam toast (ADR-0034) */
  actions?: HintAction[];
}

interface PendingSuggestion {
  conversationId: string;
  suggestionId: string;
  text: string;
}

interface UiState {
  replyTo: { conversationId: string; id: string; body: string; direction: 'in' | 'out' } | null;
  setReplyTo: (r: UiState['replyTo']) => void;
  pendingSuggestion: PendingSuggestion | null;
  setPendingSuggestion: (p: PendingSuggestion | null) => void;
  viewers: Record<string, ViewerInfo[]>;
  qr: Record<string, string | null>;
  toasts: Toast[];
  setViewers: (convId: string, viewers: ViewerInfo[]) => void;
  setQr: (channelId: string, qr: string | null) => void;
  toast: (text: string, tone?: Toast['tone'], link?: string, actions?: HintAction[]) => void;
  notificationsOpen: boolean;
  setNotificationsOpen: (open: boolean) => void;
  dismiss: (id: number) => void;
}

let toastSeq = 0;

export const useUi = create<UiState>((set, get) => ({
  replyTo: null,
  setReplyTo: (r) => set({ replyTo: r }),
  pendingSuggestion: null,
  setPendingSuggestion: (p) => set({ pendingSuggestion: p }),
  viewers: {},
  qr: {},
  toasts: [],
  setViewers: (convId, viewers) => set((s) => ({ viewers: { ...s.viewers, [convId]: viewers } })),
  setQr: (channelId, qr) => set((s) => ({ qr: { ...s.qr, [channelId]: qr } })),
  notificationsOpen: false,
  setNotificationsOpen: (notificationsOpen) => set({ notificationsOpen }),
  toast: (text, tone = 'error', link, actions) => {
    const id = ++toastSeq;
    // Paling banyak 4 toast sekaligus agar layar tidak tertutup
    set((s) => ({ toasts: [...s.toasts, { id, text, tone, link, actions }].slice(-4) }));
    setTimeout(() => get().dismiss(id), actions?.length ? 12_000 : 4500);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toastError = (err: unknown) =>
  useUi.getState().toast(err instanceof Error ? err.message : String(err), 'error', undefined, (err as { hint?: { actions: HintAction[] } })?.hint?.actions);
