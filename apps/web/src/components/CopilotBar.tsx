import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Loader2, Pencil, RefreshCw, Send, Sparkles } from 'lucide-react';
import { api, type Conversation, type Message, type SuggestionSet } from '../lib/api';
import { appendMessage } from '../lib/realtime';
import { toastError, useUi } from '../lib/store';
import type { Hint } from '@omni/shared';
import { ActionHint, LinkedText } from './ActionHint';

const LABEL: Record<string, string> = { informative: 'Informatif', friendly: 'Ramah', closing: 'Closing' };

type Resp = SuggestionSet | { unavailable: true; message: string; hint?: Hint } | null;

/** Kartu saran Co-Pilot di atas kolom ketik (phase-5-ai.md §8–9). */
export function CopilotBar({ conversation }: { conversation: Conversation }) {
  const qc = useQueryClient();
  const id = conversation.id;
  const setPending = useUi((s) => s.setPendingSuggestion);
  const data = useQuery({
    queryKey: ['ai-suggestions', id],
    queryFn: () => api<Resp>(`/conversations/${id}/ai/suggestions`),
    staleTime: Infinity,
  });
  const gen = useMutation({
    mutationFn: (regenerate: boolean) => api<Resp>(`/conversations/${id}/ai/suggestions`, { body: { regenerate } }),
    onSuccess: (r) => qc.setQueryData(['ai-suggestions', id], r),
    onError: toastError,
  });
  const sendNow = useMutation({
    mutationFn: async (s: { id: string; text: string }) => {
      const msg = await api<Message>(`/conversations/${id}/messages`, { body: { body: s.text } });
      appendMessage(qc, msg);
      await api(`/ai/suggestions/${s.id}/feedback`, { body: { action: 'picked', finalText: s.text } }).catch(() => undefined);
    },
    onSuccess: () => qc.setQueryData(['ai-suggestions', id], null),
    onError: toastError,
  });

  if (conversation.aiMode !== 'copilot') return null;
  const r = data.data;
  const set = r && 'suggestions' in r ? r : null;
  const unavailable = r && 'unavailable' in r ? r : null;

  return (
    <div className="border-t border-violet-100 bg-violet-50/40 px-4 pb-1 pt-2">
      <div className="mb-1.5 flex items-center gap-2 text-xs">
        <Sparkles size={13} className="text-violet-500" />
        <span className="font-medium text-violet-700">Co-Pilot</span>
        {set && (
          <span className="text-slate-400">
            via {set.servedBy}
            {set.fallbackUsed && <span className="ml-1 rounded tone-amber px-1">fallback</span>}
          </span>
        )}
        {set?.knowledgeRefs.length ? (
          <span className="flex items-center gap-1 truncate text-slate-400" title={set.knowledgeRefs.map((k) => k.title).join(', ')}>
            <BookOpen size={11} /> {set.knowledgeRefs.length} sumber
          </span>
        ) : null}
        <button className="ml-auto inline-flex items-center gap-1 text-violet-600 hover:text-violet-800 disabled:opacity-50" disabled={gen.isPending} onClick={() => gen.mutate(!!set)}>
          {gen.isPending ? <Loader2 size={12} className="animate-spin" /> : set ? <RefreshCw size={12} /> : <Sparkles size={12} />}
          {set ? 'Buat ulang' : 'Minta saran AI'}
        </button>
      </div>
      {unavailable && <ActionHint hint={unavailable.hint} actions={unavailable.hint?.actions ?? []} className="mb-1.5">AI tidak tersedia saat ini — <LinkedText text={unavailable.message.replace(/\.$/, '')} />. Anda tetap bisa membalas manual.</ActionHint>}
      {set && (
        <div className="no-scrollbar mb-1 flex snap-x gap-2 overflow-x-auto pb-0.5">
          {set.suggestions.map((s) => (
            <div key={s.id} className="group flex min-w-52 flex-1 snap-start flex-col rounded-xl bg-white p-2.5 text-sm shadow-sm ring-1 ring-violet-100 hover:ring-violet-300">
              <span className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-violet-500">{LABEL[s.variant] ?? s.variant}</span>
              <p className="line-clamp-4 flex-1 whitespace-pre-wrap text-xs leading-relaxed text-slate-700">{s.text}</p>
              <div className="mt-2 flex gap-1">
                <button className="btn-primary flex-1 py-1 text-xs" disabled={sendNow.isPending} onClick={() => sendNow.mutate(s)}>
                  <Send size={12} /> Kirim
                </button>
                <button className="btn-outline px-2 py-1 text-xs" title="Edit sebelum kirim" onClick={() => setPending({ conversationId: id, suggestionId: s.id, text: s.text })}>
                  <Pencil size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
