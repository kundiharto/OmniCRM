import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Loader2, PlugZap } from 'lucide-react';
import { useState } from 'react';
import type { ChannelType } from '@omni/shared';
import { api, type Channel, type ChannelSetup } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { ChannelBadge, Modal, ListSkeleton } from './ui';

interface Field {
  key: string;
  label: string;
  type?: 'text' | 'password' | 'number' | 'select' | 'checkbox' | 'email';
  options?: { value: string; label: string }[];
  placeholder?: string;
  hint?: string;
  default?: string | number | boolean;
  optional?: boolean;
}

interface ChannelKind {
  type: ChannelType;
  label: string;
  hint: string;
  fields: Field[];
  docs?: string;
}

/** Form konfigurasi per jenis channel — field rahasia tidak pernah ditampilkan ulang dari server. */
export const CHANNEL_KINDS: ChannelKind[] = [
  { type: 'wa_baileys', label: 'WhatsApp (scan QR)', hint: 'Nomor WA biasa / Business app', fields: [] },
  {
    type: 'wa_cloud',
    label: 'WhatsApp Cloud API',
    hint: 'Nomor bisnis resmi Meta, template pesan',
    docs: 'Meta for Developers → WhatsApp → API Setup',
    fields: [
      { key: 'phoneNumberId', label: 'Phone Number ID' },
      { key: 'wabaId', label: 'WhatsApp Business Account ID' },
      { key: 'accessToken', label: 'Access token (System User, permanen)', type: 'password' },
      { key: 'appSecret', label: 'App secret (verifikasi webhook)', type: 'password' },
      { key: 'graphVersion', label: 'Versi Graph API', default: 'v25.0' },
    ],
  },
  {
    type: 'telegram',
    label: 'Telegram',
    hint: 'Bot dari @BotFather',
    fields: [
      { key: 'botToken', label: 'Bot token', type: 'password', placeholder: '123456:ABC…' },
      {
        key: 'mode',
        label: 'Mode penerimaan',
        type: 'select',
        default: 'polling',
        options: [
          { value: 'polling', label: 'Polling (tanpa URL publik)' },
          { value: 'webhook', label: 'Webhook (butuh PUBLIC_BASE_URL)' },
        ],
      },
    ],
  },
  {
    type: 'messenger',
    label: 'Facebook Messenger',
    hint: 'Pesan ke Halaman Facebook',
    fields: [
      { key: 'pageId', label: 'Page ID' },
      { key: 'pageAccessToken', label: 'Page access token', type: 'password' },
      { key: 'appSecret', label: 'App secret', type: 'password' },
      { key: 'graphVersion', label: 'Versi Graph API', default: 'v25.0' },
    ],
  },
  {
    type: 'instagram',
    label: 'Instagram DM',
    hint: 'Akun profesional yang terhubung ke Halaman. Di webhook Meta, langgani juga bidang "comments" agar komentar masuk sebagai percakapan (dibalas lewat DM pribadi).',
    fields: [
      { key: 'igAccountId', label: 'Instagram account ID' },
      { key: 'pageAccessToken', label: 'Page access token', type: 'password' },
      { key: 'appSecret', label: 'App secret', type: 'password' },
      { key: 'graphVersion', label: 'Versi Graph API', default: 'v25.0' },
    ],
  },
  {
    type: 'email',
    label: 'Email',
    hint: 'IMAP untuk masuk, SMTP untuk balas',
    fields: [
      { key: 'fromAddress', label: 'Alamat email', type: 'email' },
      { key: 'fromName', label: 'Nama pengirim', optional: true },
      { key: 'imapHost', label: 'IMAP host', placeholder: 'imap.domain.com' },
      { key: 'imapPort', label: 'IMAP port', type: 'number', default: 993 },
      { key: 'imapSecure', label: 'IMAP TLS', type: 'checkbox', default: true },
      { key: 'imapUser', label: 'IMAP username' },
      { key: 'imapPassword', label: 'IMAP password', type: 'password' },
      { key: 'smtpHost', label: 'SMTP host', placeholder: 'smtp.domain.com' },
      { key: 'smtpPort', label: 'SMTP port', type: 'number', default: 587 },
      { key: 'smtpSecure', label: 'SMTP TLS langsung (port 465)', type: 'checkbox', default: false },
      { key: 'smtpUser', label: 'SMTP username' },
      { key: 'smtpPassword', label: 'SMTP password', type: 'password' },
      { key: 'pollIntervalSec', label: 'Cek email tiap (detik)', type: 'number', default: 60 },
    ],
  },
  {
    type: 'tiktok',
    label: 'TikTok DM (eksperimental)',
    hint: 'Butuh persetujuan API Business Messaging dari TikTok; tidak tersedia di EEA/UK/Swiss',
    docs: 'TikTok for Business → Developer → Business Messaging (webhook: event im_receive_msg)',
    fields: [
      { key: 'businessId', label: 'Business ID (open_id akun bisnis)' },
      { key: 'accessToken', label: 'Access token', type: 'password' },
      { key: 'appSecret', label: 'Client secret aplikasi (verifikasi webhook)', type: 'password' },
    ],
  },
  { type: 'web', label: 'Live Chat Website', hint: 'Widget chat berAI untuk website Anda (tanpa kode, 1 baris script)', fields: [] },
  { type: 'custom', label: 'Channel Custom (API)', hint: 'Hubungkan aplikasi atau kanal lain lewat API: pesan masuk dikirim ke API, balasan diterima lewat webhook', fields: [] },
  { type: 'simulator', label: 'Simulator', hint: 'Uji coba tanpa akun apa pun', fields: [] },
];

export const kindOf = (t: ChannelType) => CHANNEL_KINDS.find((k) => k.type === t);

function defaults(kind: ChannelKind) {
  return Object.fromEntries(kind.fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]));
}

function ConfigFields({
  kind,
  value,
  onChange,
  editing,
}: {
  kind: ChannelKind;
  value: Record<string, unknown>;
  onChange: (v: Record<string, unknown>) => void;
  editing?: boolean;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {kind.fields.map((f) => {
        const v = value[f.key];
        const set = (nv: unknown) => onChange({ ...value, [f.key]: nv });
        if (f.type === 'checkbox') {
          return (
            <label key={f.key} className="col-span-1 flex items-center gap-2 self-end pb-2 text-sm text-slate-600">
              <input type="checkbox" checked={!!v} onChange={(e) => set(e.target.checked)} /> {f.label}
            </label>
          );
        }
        return (
          <div key={f.key} className={f.type === 'password' || f.key === 'fromAddress' ? 'col-span-2' : ''}>
            <label className="label">
              {f.label}
              {f.optional && <span className="text-slate-400"> (opsional)</span>}
            </label>
            {f.type === 'select' ? (
              <select className="input" value={String(v ?? f.default ?? '')} onChange={(e) => set(e.target.value)}>
                {f.options!.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                className="input"
                type={f.type === 'number' ? 'number' : f.type === 'password' ? 'password' : f.type === 'email' ? 'email' : 'text'}
                autoComplete={f.type === 'password' ? 'new-password' : 'off'}
                placeholder={editing && f.type === 'password' ? 'Kosongkan bila tidak diubah' : f.placeholder}
                value={f.type === 'password' && editing && typeof v === 'string' && v.startsWith('••••') ? '' : String(v ?? '')}
                onChange={(e) => set(f.type === 'number' ? Number(e.target.value) : e.target.value)}
                required={!f.optional && !(editing && f.type === 'password')}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

export function AddChannelModal({ onClose, initialType }: { onClose: () => void; initialType?: string }) {
  const qc = useQueryClient();
  const [type, setType] = useState<ChannelType>(() => (initialType && kindOf(initialType as ChannelType) ? (initialType as ChannelType) : 'wa_baileys'));
  const [name, setName] = useState('');
  const kind = kindOf(type)!;
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const create = useMutation({
    mutationFn: () => api<Channel>('/channels', { body: { type, name, ...(kind.fields.length ? { config: { ...defaults(kind), ...config } } : {}) } }),
    onSuccess: async (ch) => {
      if (ch.type === 'wa_baileys') await api(`/channels/${ch.id}/connect`, { method: 'POST' });
      else if (kind.fields.length) {
        const r = await api<{ ok: boolean; detail?: string }>(`/channels/${ch.id}/test`, { method: 'POST' });
        useUi.getState().toast(r.ok ? 'Channel terhubung' : `Channel dibuat, tetapi tes koneksi gagal: ${r.detail}`, r.ok ? 'info' : 'error');
      }
      await qc.invalidateQueries({ queryKey: ['channels'] });
      onClose();
    },
    onError: toastError,
  });

  return (
    <Modal title="Tambah channel" onClose={onClose} width="max-w-2xl">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {CHANNEL_KINDS.map((k) => (
            <button
              type="button"
              key={k.type}
              onClick={() => {
                setType(k.type);
                setConfig({});
              }}
              className={`rounded-xl p-2.5 text-left ring-1 ${type === k.type ? 'bg-indigo-50 ring-indigo-400' : 'ring-slate-200 hover:bg-slate-50'}`}
            >
              <ChannelBadge type={k.type} />
              <div className="mt-1 text-xs font-medium">{k.label}</div>
              <div className="text-[11px] leading-tight text-slate-500">{k.hint}</div>
            </button>
          ))}
        </div>
        <div>
          <label className="label">Nama channel</label>
          <input className="input" placeholder="mis. CS Utama" value={name} onChange={(e) => setName(e.target.value)} required />
        </div>
        {kind.fields.length > 0 && (
          <div className="rounded-xl bg-slate-50 p-4">
            {kind.docs && <p className="mb-3 text-xs text-slate-500">Ambil data dari: <a className="text-indigo-600 underline" href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer">{kind.docs}</a></p>}
            <ConfigFields kind={kind} value={{ ...defaults(kind), ...config }} onChange={setConfig} />
            <p className="mt-3 text-xs text-slate-500">Kredensial disimpan terenkripsi dan tidak pernah ditampilkan ulang.</p>
          </div>
        )}
        <button className="btn-primary w-full" disabled={create.isPending}>
          {create.isPending && <Loader2 size={16} className="animate-spin" />}
          {type === 'wa_baileys' ? 'Buat & tampilkan QR' : kind.fields.length ? 'Simpan & tes koneksi' : 'Buat channel'}
        </button>
      </form>
    </Modal>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <div className="label">{label}</div>
      <div className="flex gap-2">
        <input className="input font-mono text-xs" readOnly value={value} onFocus={(e) => e.target.select()} />
        <button
          type="button"
          className="btn-outline px-2"
          onClick={() => {
            void navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
    </div>
  );
}

export function ChannelSetupModal({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const qc = useQueryClient();
  const kind = kindOf(channel.type)!;
  const setup = useQuery({ queryKey: ['channel-setup', channel.id], queryFn: () => api<ChannelSetup>(`/channels/${channel.id}/setup`) });
  const [config, setConfig] = useState<Record<string, unknown> | null>(null);
  const current = config ?? setup.data?.config ?? {};
  const save = useMutation({
    mutationFn: async () => {
      await api(`/channels/${channel.id}/config`, { method: 'PATCH', body: current });
      return api<{ ok: boolean; identity?: string; detail?: string }>(`/channels/${channel.id}/test`, { method: 'POST' });
    },
    onSuccess: (r) => {
      useUi.getState().toast(r.ok ? `Terhubung${r.identity ? ` sebagai ${r.identity}` : ''}` : `Tes koneksi gagal: ${r.detail}`, r.ok ? 'info' : 'error');
      void qc.invalidateQueries({ queryKey: ['channels'] });
      void qc.invalidateQueries({ queryKey: ['channel-setup', channel.id] });
    },
    onError: toastError,
  });

  return (
    <Modal title={`Konfigurasi ${channel.name}`} onClose={onClose} width="max-w-2xl">
      {!setup.data ? (
        <ListSkeleton rows={3} />
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {setup.data.usesWebhook && (
            <div className="space-y-3 rounded-xl bg-indigo-50/60 p-4">
              <p className="text-sm font-medium text-indigo-900">Pasang webhook ini di dashboard provider</p>
              {setup.data.webhookUrl ? (
                <CopyField label="Callback URL" value={setup.data.webhookUrl} />
              ) : (
                <p className="text-xs text-amber-700">Set PUBLIC_BASE_URL di server agar URL webhook dapat dibuat.</p>
              )}
              {setup.data.verifyToken && <CopyField label="Verify token" value={setup.data.verifyToken} />}
            </div>
          )}
          <ConfigFields kind={kind} value={current} onChange={setConfig} editing />
          <button className="btn-primary w-full" disabled={save.isPending}>
            {save.isPending ? <Loader2 size={16} className="animate-spin" /> : <PlugZap size={16} />} Simpan & tes koneksi
          </button>
        </form>
      )}
    </Modal>
  );
}
