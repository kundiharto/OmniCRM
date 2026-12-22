/** Aksi kontak yang menyesuaikan kondisi (ADR-0031): chat, sapa ulang, lengkapi data — dengan saluran cadangan. */
import { useQueryClient } from '@tanstack/react-query';
import { Cake, ClipboardPen, Mail, MessageCircle, Phone, RotateCcw, Star } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { renderVariables } from '@omni/shared';
import { api, can, type ContactBadge, type ContactDetail, type Me, type PreferredChannel } from '../lib/api';
import { toastError } from '../lib/store';
import { NewConversationModal } from './NewConversation';

const TEMPLATES = {
  followup: 'Halo {{sapaan}} {{nama}}, apa kabar? Kami ingin menanyakan apakah ada yang bisa kami bantu.',
  birthday: 'Selamat ulang tahun, {{sapaan}} {{nama}}! Semoga sehat selalu dan dilancarkan segala urusannya.',
};

type Intent = 'chat' | 'followup' | 'birthday';

export interface ActionTarget {
  id: string;
  preferredChannel?: PreferredChannel;
  needsFollowUp?: boolean;
  birthdayInDays?: number | null;
  completeness?: number;
}

/** Buka percakapan/sapaan sesuai saluran yang valid. Tidak ada yang terkirim tanpa tombol kirim ditekan. */
export function useContactChat(me?: Me) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState<{ contact: ContactDetail; intent: Intent; channel: PreferredChannel } | null>(null);
  /** `via` memaksa saluran (tombol Chat WA / Email di kartu tugas); tanpa itu dipakai saluran cadangan. */
  const run = async (contactId: string, intent: Intent, via?: 'whatsapp' | 'email') => {
    try {
      const c = await qc.fetchQuery({ queryKey: ['contact', contactId], queryFn: () => api<ContactDetail>(`/contacts/${contactId}`), staleTime: 5_000 });
      const channel = via ?? c.smart.preferredChannel;
      if (channel === 'phone') return void (window.location.href = `tel:+${c.phone}`);
      const existing = c.conversations.find((v) => (channel === 'email' ? v.channelType === 'email' : v.channelType.startsWith('wa_') || v.channelType === 'simulator')) ?? (via ? undefined : c.conversations[0]);
      if (intent === 'chat' && existing) return void navigate(`/inbox/${existing.id}`);
      if (!can(me ?? qc.getQueryData<Me>(['me']), 'inbox.start')) {
        if (existing) return void navigate(`/inbox/${existing.id}`);
        return toastError(new Error('Anda tidak berizin memulai percakapan'));
      }
      setOpen({ contact: c, intent, channel });
    } catch (err) {
      toastError(err);
    }
  };
  const modal = open && (
    <NewConversationModal
      contact={open.contact}
      preferType={open.channel === 'email' ? 'email' : 'whatsapp'}
      title={open.intent === 'chat' ? undefined : open.intent === 'birthday' ? 'Ucapan ulang tahun' : 'Sapa ulang'}
      initialMessage={open.intent === 'chat' ? '' : renderVariables(TEMPLATES[open.intent], { sapaan: open.contact.smart.salutation, nama: open.contact.name ?? '' })}
      greeting={open.intent === 'chat' ? undefined : open.intent}
      onClose={() => setOpen(null)}
    />
  );
  return { run, modal };
}

/** Satu tombol utama per baris, dipilih dari kondisi kontak. */
export function RowAction({ c, onChat, onComplete }: { c: ActionTarget; onChat: (id: string, intent: Intent) => void; onComplete: (id: string) => void }) {
  const birthday = c.birthdayInDays != null && c.birthdayInDays <= 7;
  const [label, Icon, tone, act] = !c.preferredChannel
    ? (['Lengkapi data', ClipboardPen, 'text-amber-700', () => onComplete(c.id)] as const)
    : birthday
      ? (['Ucapkan', Cake, 'text-pink-700', () => onChat(c.id, 'birthday')] as const)
      : c.needsFollowUp
        ? (['Sapa ulang', RotateCcw, 'text-indigo-700', () => onChat(c.id, 'followup')] as const)
        : (c.completeness ?? 100) < 40
          ? (['Lengkapi data', ClipboardPen, 'text-amber-700', () => onComplete(c.id)] as const)
          : c.preferredChannel === 'email'
            ? (['Email', Mail, 'text-slate-700', () => onChat(c.id, 'chat')] as const)
            : c.preferredChannel === 'phone'
              ? (['Telepon', Phone, 'text-slate-700', () => onChat(c.id, 'chat')] as const)
              : (['Chat WA', MessageCircle, 'text-emerald-700', () => onChat(c.id, 'chat')] as const);
  return (
    <button type="button" className={`btn-outline whitespace-nowrap px-2 py-1 text-xs ${tone}`} onClick={(e) => (e.stopPropagation(), act())}>
      <Icon size={13} /> {label}
    </button>
  );
}

export function Badges({ badges, needsFollowUp, birthdayInDays }: { badges?: ContactBadge[]; needsFollowUp?: boolean; birthdayInDays?: number | null }) {
  const cls = 'inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-semibold';
  return (
    <>
      {badges?.includes('vip') && <span className={`${cls} tone-amber`}><Star size={10} /> VIP</span>}
      {badges?.includes('loyal') && <span className={`${cls} tone-emerald`}>Loyal</span>}
      {needsFollowUp && <span className={`${cls} bg-red-50 text-red-700`}>Perlu follow-up</span>}
      {birthdayInDays != null && birthdayInDays <= 7 && <span className={`${cls} bg-pink-50 text-pink-700`}><Cake size={10} /> {birthdayInDays === 0 ? 'Hari ini' : `H-${birthdayInDays}`}</span>}
    </>
  );
}
