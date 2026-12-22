import { useMutation, useQuery } from '@tanstack/react-query';
import { Loader2, Send } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type Channel, type ContactDetail, type MessageTemplate } from '../lib/api';
import { toastError } from '../lib/store';
import { MessageVariations } from './AiAssist';
import { ChannelBadge, Modal } from './ui';
import { ActionHint } from './ActionHint';

const REPLY_ONLY = ['telegram', 'messenger', 'instagram'];

/** Mulai percakapan baru: ke nomor/email baru, atau ke kontak yang ada lewat channel lain. */
export function NewConversationModal({ contact, onClose, initialMessage = '', preferType, title, greeting }: { contact?: ContactDetail; onClose: () => void; initialMessage?: string; preferType?: 'whatsapp' | 'email'; title?: string; greeting?: 'followup' | 'birthday' }) {
  const navigate = useNavigate();
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const usable = (channels.data ?? []).filter((c) => c.active && (!REPLY_ONLY.includes(c.type) || contact?.identities.some((i) => i.channelId === c.id)));
  const [channelId, setChannelId] = useState('');
  // Saluran cadangan (ADR-0031): pilih jenis yang valid untuk kontak ini
  const ofType = (t?: string) => (c: Channel) => (t === 'email' ? c.type === 'email' : t === 'whatsapp' ? c.type.startsWith('wa_') : false);
  const ch = usable.find((c) => c.id === channelId) ?? usable.find(ofType(preferType)) ?? usable[0];
  const [phone, setPhone] = useState(contact?.phone ? `+${contact.phone}` : '');
  const [email, setEmail] = useState(contact?.email ?? '');
  const [name, setName] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState(initialMessage);
  const [templateId, setTemplateId] = useState('');
  const [params, setParams] = useState<string[]>([]);
  const [force, setForce] = useState(false);
  const templates = useQuery({
    queryKey: ['templates', ch?.id],
    queryFn: () => api<MessageTemplate[]>(`/channels/${ch!.id}/templates`),
    enabled: ch?.type === 'wa_cloud',
  });
  const tpl = templates.data?.find((t) => t.id === templateId);
  const tplBody = tpl?.components.find((c) => c.type === 'BODY')?.text ?? '';
  const nParams = Math.max(0, ...Array.from(tplBody.matchAll(/\{\{(\d+)\}\}/g)).map((m) => Number(m[1])));
  const existing = contact?.identities.find((i) => i.channelId === ch?.id);
  const optedOut = contact?.consentStatus === 'opted_out';

  const start = useMutation({
    mutationFn: () =>
      api<{ conversationId: string }>('/conversations/start', {
        body: {
          channelId: ch!.id,
          ...(contact ? { contactId: contact.id } : {}),
          ...(ch!.type === 'email' ? { email, subject: subject || undefined } : { phone }),
          ...(name ? { name } : {}),
          ...(ch!.type === 'wa_cloud' ? (templateId ? { template: { id: templateId, params: params.slice(0, nParams) } } : {}) : message.trim() ? { message } : {}),
          force,
        },
      }),
    onSuccess: (r) => (onClose(), navigate(`/inbox/${r.conversationId}`)),
    onError: toastError,
  });

  return (
    <Modal title={title ?? (contact ? `Hubungi ${contact.name ?? 'kontak'} lewat channel lain` : 'Percakapan baru')} onClose={onClose} width="max-w-lg">
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), start.mutate())}>
        <div>
          <label className="label">Kirim lewat</label>
          <div className="flex flex-wrap gap-1.5">
            {usable.map((c) => (
              <button type="button" key={c.id} onClick={() => setChannelId(c.id)}
                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs ring-1 ${ch?.id === c.id ? 'bg-indigo-50 ring-indigo-400' : 'ring-slate-200 hover:bg-slate-50'}`}>
                <ChannelBadge type={c.type} /> {c.name}
                {c.connStatus !== 'connected' && <span className="text-amber-600">· {c.connStatus}</span>}
              </button>
            ))}
          </div>
          {!usable.length && channels.isSuccess && <ActionHint code="channel.none" onDone={onClose}>Tidak ada channel yang dapat memulai percakapan.</ActionHint>}
          {ch?.type === 'wa_baileys' && ch.connStatus !== 'connected' && <ActionHint code="channel.wa_disconnected" params={{ id: ch.id, name: ch.name }} onDone={onClose} className="mt-2" />}
          <p className="mt-1 text-[11px] text-slate-400">Telegram, Instagram & Messenger hanya bisa membalas orang yang pernah menghubungi lebih dulu (aturan platform).</p>
        </div>
        {ch && existing && <p className="rounded-lg bg-slate-50 p-2 text-xs text-slate-600">Kontak ini sudah punya percakapan di {ch.name} ({existing.identifier}) — percakapan itu akan dibuka.</p>}
        {ch && !existing && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {ch.type === 'email' ? (
              <>
                <div className="col-span-2"><label className="label">Email tujuan</label><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></div>
                <div className="col-span-2"><label className="label">Subjek</label><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} required /></div>
              </>
            ) : (
              <div className={contact ? 'col-span-2' : ''}><label className="label">Nomor WhatsApp</label><input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0812… atau +62812…" required /></div>
            )}
            {!contact && <div><label className="label">Nama (opsional)</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>}
          </div>
        )}
        {ch?.type === 'wa_cloud' ? (
          <div className="space-y-2">
            <label className="label">Template pembuka (wajib untuk WhatsApp Cloud API)</label>
            <select className="input" value={templateId} onChange={(e) => (setTemplateId(e.target.value), setParams([]))}>
              <option value="">— pilih template —</option>
              {templates.data?.filter((t) => t.status === 'APPROVED').map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}
            </select>
            {Array.from({ length: nParams }, (_, i) => (
              <input key={i} className="input" placeholder={`Isi {{${i + 1}}}`} value={params[i] ?? ''} onChange={(e) => setParams((p) => Object.assign([...p], { [i]: e.target.value }))} />
            ))}
            {tpl && <div className="rounded-lg bg-emerald-50 p-2 text-xs">{tplBody.replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1] || `{{${n}}}`)}</div>}
          </div>
        ) : (
          ch && <div><label className="label">Pesan pertama (opsional)</label><textarea className="input" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} /></div>
        )}
        {greeting && contact && ch && ch.type !== 'wa_cloud' && <MessageVariations contactId={contact.id} intent={greeting} draft={message} onPick={setMessage} />}
        {optedOut && message && (
          <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
            <input type="checkbox" className="mt-0.5" checked={force} onChange={(e) => setForce(e.target.checked)} />
            Kontak ini sudah STOP. Tetap kirim hanya bila ini pesan layanan yang diminta pelanggan (bukan promosi).
          </label>
        )}
        <button className="btn-primary w-full" disabled={!ch || start.isPending || (ch.type === 'wa_cloud' && !existing && !templateId)}>
          {start.isPending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
          {ch?.type === 'wa_baileys' && !existing ? 'Cek nomor & mulai' : 'Mulai percakapan'}
        </button>
      </form>
    </Modal>
  );
}
