import { Gate } from '../components/RouteGate';
import { LiveChatSetup } from '../components/LiveChatSetup';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Building2, Activity, Megaphone, Truck, Bell, Database, Lock, Network, ShieldCheck, Archive, Code2, Route as RouteIcon, Wand2, ListPlus, KeyRound, ScrollText, Link2, MessageCircle, Phone, LogOut, MapPin, Plug, Plus, QrCode, RefreshCw, Send, Settings2, ShieldAlert, SlidersHorizontal, Trash2, Upload, UserRound, Users, X, Zap } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { ContactSyncTab } from '../components/ContactSyncSettings';
import { NavLink, Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { AccountSecurity } from './Account';
import { NotificationSettingsTab } from './NotificationSettings';
import { DivisionsTab } from './org/Divisions';
import { RolesTab } from './org/Roles';
import { HealthTab } from './org/Health';
import { SecurityPolicyTab } from './org/Security';
import { ConfigSettingsTab } from './ConfigSettings';
import { BusinessAddressTab } from './org/BusinessAddress';
import { UsersTab } from './org/Users';
import { AddChannelModal, ChannelSetupModal } from '../components/ChannelConfig';
import { LinksTab } from './Integrations';
import { DeveloperTab } from './Developer';
import { ErpSettingsTab } from './ErpSettings';
import { CommerceSettingsTab } from './CommerceSettings';
import { AdsSettingsTab } from './AdsSettings';
import { WhatsAppManageTab } from './WhatsAppManage';
import { ContactFieldsTab } from './ContactFields';
import { CallsTab } from './CallsSettings';
import { ProfanityTab } from './ProfanitySettings';
import { AuditTab, TrashTab } from './Governance';
import { MacrosTab, TeamRoutingTab } from './TeamRouting';
import { WaExportModal, WaHealthLine, WaHealthModal, WaLinkModal } from '../components/WaConnection';
import { Avatar, ChannelBadge, Empty, Modal } from '../components/ui';
import { LinkedText, useDeepLink } from '../components/ActionHint';
import type { Attachment } from '@omni/shared';
import { api, uploadFile, type Canned, type Channel, type ChannelSettings, type Me, type TeamUser, can } from '../lib/api';
import { toastError, useUi } from '../lib/store';

export function SettingsPage({ me }: { me: Me }) {
  const wide = /\/settings\/(team|roles|divisions)/.test(useLocation().pathname);
  const tab = ({ isActive }: { isActive: boolean }) =>
    `nav-item ${isActive ? 'nav-item-on' : 'nav-item-off'}`;
  return (
    <div className="module">
      <aside className="subnav">
        <h2 className="px-3 pb-2 pt-1 text-lg font-semibold">Pengaturan</h2>
        <NavLink to="/settings/profile" className={tab}>
          <UserRound size={16} /> Profil Saya
        </NavLink>
        <NavLink to="/settings/notifications" className={tab}>
          <Bell size={16} /> Notifikasi
        </NavLink>
        {can(me, 'config.view') && (
          <NavLink to="/settings/config" className={tab}>
            <SlidersHorizontal size={16} /> Konfigurasi
          </NavLink>
        )}
        <NavLink to="/settings/channels" className={tab}>
          <Plug size={16} /> Channel
        </NavLink>
        {can(me, 'contacts.sync') && (
          <NavLink to="/settings/contact-sync" className={tab}>
            <ArrowLeftRight size={16} /> Sinkron kontak
          </NavLink>
        )}
        {can(me, 'users.view') && (
          <NavLink to="/settings/team" className={tab}>
            <Users size={16} /> Pengguna
          </NavLink>
        )}
        {can(me, 'users.view') && (
          <NavLink to="/settings/divisions" className={tab}>
            <Network size={16} /> Divisi
          </NavLink>
        )}
        {(can(me, 'users.roles') || can(me, 'users.manage')) && (
          <NavLink to="/settings/roles" className={tab}>
            <ShieldCheck size={16} /> Peran & izin
          </NavLink>
        )}
        {can(me, 'users.policy') && (
          <NavLink to="/settings/security" className={tab}>
            <Lock size={16} /> Keamanan
          </NavLink>
        )}
        {can(me, 'users.policy') && (
          <NavLink to="/settings/address" className={tab}>
            <MapPin size={16} /> Alamat usaha
          </NavLink>
        )}
        <NavLink to="/settings/canned" className={tab}>
          <Zap size={16} /> Template Balasan
        </NavLink>
        <NavLink to="/settings/macros" className={tab}>
          <Wand2 size={16} /> Macro
        </NavLink>
        {can(me, 'team.view') && (
          <NavLink to="/settings/routing" className={tab}>
            <RouteIcon size={16} /> Tim & routing
          </NavLink>
        )}
        {can(me, 'contacts.fields') && (
          <NavLink to="/settings/fields" className={tab}>
            <ListPlus size={16} /> Field kontak
          </NavLink>
        )}
        {can(me, 'profanity.view') && (
          <NavLink to="/settings/profanity" className={tab}>
            <ShieldAlert size={16} /> Kata kasar
          </NavLink>
        )}
        {can(me, 'calls.view') && (
          <NavLink to="/settings/calls" className={tab}>
            <Phone size={16} /> Panggilan
          </NavLink>
        )}
        {can(me, 'channels.wa_manage') && (
          <NavLink to="/settings/whatsapp" className={tab}>
            <MessageCircle size={16} /> WhatsApp
          </NavLink>
        )}
        {can(me, 'marketing.manage') && (
          <NavLink to="/settings/links" className={tab}>
            <Link2 size={16} /> Link & Widget WA
          </NavLink>
        )}
        {can(me, 'governance.trash_view') && (
          <NavLink to="/settings/trash" className={tab}>
            <Archive size={16} /> Sampah
          </NavLink>
        )}
        {can(me, 'governance.audit') && (
          <NavLink to="/settings/audit" className={tab}>
            <ScrollText size={16} /> Audit Log
          </NavLink>
        )}
        {can(me, 'system.health') && (
          <NavLink to="/settings/health" className={tab}>
            <ShieldCheck size={16} /> Kesehatan izin
          </NavLink>
        )}
        {can(me, 'developers.manage') && (
          <NavLink to="/settings/commerce" className={tab}>
            <Truck size={16} /> Ongkir & QRIS
          </NavLink>
        )}
        {can(me, 'developers.manage') && (
          <NavLink to="/settings/ads" className={tab}>
            <Megaphone size={16} /> Integrasi iklan
          </NavLink>
        )}
        {can(me, 'developers.manage') && (
          <NavLink to="/settings/erp" className={tab}>
            <Building2 size={16} /> ClickERP
          </NavLink>
        )}
        {can(me, 'developers.manage') && (
          <NavLink to="/settings/integrations" className={tab}>
            <Code2 size={16} /> Developer
          </NavLink>
        )}
      </aside>
      <div className="module-body page">
        <div className={`mx-auto ${wide ? 'max-w-6xl' : 'max-w-3xl'}`}>
          <Routes>
            <Route index element={<Navigate to="/settings/channels" replace />} />
            <Route path="*" element={<Navigate to="/settings/channels" replace />} />
            <Route path="profile" element={<Gate me={me} to="/settings/profile"><ProfileTab me={me} /></Gate>} />
            <Route path="notifications" element={<Gate me={me} to="/settings/notifications"><NotificationSettingsTab me={me} /></Gate>} />
            <Route path="config" element={<Gate me={me} to="/settings/config"><ConfigSettingsTab /></Gate>} />
            <Route path="channels" element={<Gate me={me} to="/settings/channels"><ChannelsTab me={me} /></Gate>} />
            <Route path="contact-sync" element={<Gate me={me} to="/settings/contact-sync"><ContactSyncTab /></Gate>} />
            <Route path="team" element={<Gate me={me} to="/settings/team"><UsersTab me={me} /></Gate>} />
            <Route path="divisions" element={<Gate me={me} to="/settings/divisions"><DivisionsTab me={me} /></Gate>} />
            <Route path="roles" element={<Gate me={me} to="/settings/roles" perms={['users.roles', 'users.manage']}><RolesTab me={me} /></Gate>} />
            <Route path="health" element={<Gate me={me} to="/settings/health"><HealthTab /></Gate>} />
            <Route path="security" element={<Gate me={me} to="/settings/security"><SecurityPolicyTab /></Gate>} />
            <Route path="address" element={<Gate me={me} to="/settings/address"><BusinessAddressTab me={me} /></Gate>} />
            <Route path="canned" element={<Gate me={me} to="/settings/canned"><CannedTab me={me} /></Gate>} />
            <Route path="links" element={<Gate me={me} to="/settings/links"><LinksTab /></Gate>} />
            <Route path="whatsapp" element={<Gate me={me} to="/settings/whatsapp"><WhatsAppManageTab /></Gate>} />
            <Route path="fields" element={<Gate me={me} to="/settings/fields"><ContactFieldsTab /></Gate>} />
            <Route path="calls" element={<Gate me={me} to="/settings/calls"><CallsTab me={me} /></Gate>} />
            <Route path="profanity" element={<Gate me={me} to="/settings/profanity"><ProfanityTab me={me} /></Gate>} />
            <Route path="trash" element={<Gate me={me} to="/settings/trash"><TrashTab me={me} /></Gate>} />
            <Route path="macros" element={<Gate me={me} to="/settings/macros"><MacrosTab me={me} /></Gate>} />
            <Route path="routing" element={<Gate me={me} to="/settings/routing"><TeamRoutingTab me={me} /></Gate>} />
            <Route path="audit" element={<Gate me={me} to="/settings/audit"><AuditTab /></Gate>} />
            <Route path="commerce" element={<Gate me={me} to="/settings/commerce"><CommerceSettingsTab /></Gate>} />
            <Route path="ads" element={<Gate me={me} to="/settings/ads"><AdsSettingsTab /></Gate>} />
            <Route path="erp" element={<Gate me={me} to="/settings/erp"><ErpSettingsTab /></Gate>} />
            <Route path="integrations" element={<Gate me={me} to="/settings/integrations"><DeveloperTab /></Gate>} />
          </Routes>
        </div>
      </div>
    </div>
  );
}

// ── Profil ───────────────────────────────────────────────────────────────────
function ProfileTab({ me }: { me: Me }) {
  const qc = useQueryClient();
  const [name, setName] = useState(me.name);
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const saveName = useMutation({
    mutationFn: () => api('/me', { method: 'PATCH', body: { name } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['me'] });
      useUi.getState().toast('Profil disimpan', 'info');
    },
    onError: toastError,
  });
  const changePw = useMutation({
    mutationFn: () => api('/me/password', { body: { currentPassword: pw.currentPassword, newPassword: pw.newPassword } }),
    onSuccess: () => {
      setPw({ currentPassword: '', newPassword: '', confirm: '' });
      useUi.getState().toast('Password diganti. Sesi di perangkat lain telah dikeluarkan.', 'info');
    },
    onError: toastError,
  });
  const minLength = me.passwordPolicy.minPasswordLength;
  const mismatch = pw.confirm.length > 0 && pw.confirm !== pw.newPassword;

  return (
    <>
      <h1 className="mb-6 text-xl font-semibold">Profil Saya</h1>
      <div className="mb-8 flex items-center gap-4 rounded-2xl p-5 ring-1 ring-slate-200">
        <Avatar name={me.name} size={56} />
        <form
          className="flex flex-1 items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            saveName.mutate();
          }}
        >
          <div className="flex-1">
            <label className="label">Nama tampilan</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
          </div>
          <div className="flex-1">
            <label className="label">Email</label>
            <input className="input bg-slate-50" value={me.email} disabled />
          </div>
          <button className="btn-primary" disabled={saveName.isPending || name.trim() === me.name}>
            Simpan
          </button>
        </form>
      </div>

      <form
        className="space-y-3 rounded-2xl p-5 ring-1 ring-slate-200"
        onSubmit={(e) => {
          e.preventDefault();
          if (!mismatch) changePw.mutate();
        }}
      >
        <h2 className="flex items-center gap-2 font-semibold">
          <KeyRound size={16} /> Ganti password
        </h2>
        <div>
          <label className="label">Password saat ini</label>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={pw.currentPassword}
            onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })}
            required
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="label">Password baru (min. {minLength} karakter)</label>
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              minLength={minLength}
              value={pw.newPassword}
              onChange={(e) => setPw({ ...pw, newPassword: e.target.value })}
              required
            />
          </div>
          <div>
            <label className="label">Ulangi password baru</label>
            <input
              className={`input ${mismatch ? 'border-red-300' : ''}`}
              type="password"
              autoComplete="new-password"
              value={pw.confirm}
              onChange={(e) => setPw({ ...pw, confirm: e.target.value })}
              required
            />
            {mismatch && <p className="mt-1 text-xs text-red-600">Tidak sama dengan password baru</p>}
          </div>
        </div>
        <p className="text-xs text-slate-500">Setelah diganti, semua sesi login di perangkat lain akan dikeluarkan.</p>
        <button className="btn-primary" disabled={changePw.isPending || mismatch}>
          Ganti password
        </button>
      </form>
      <AccountSecurity me={me} />
    </>
  );
}

// ── Channel ──────────────────────────────────────────────────────────────────
const STATUS: Record<string, { label: string; cls: string }> = {
  connected: { label: 'Terhubung', cls: 'tone-emerald' },
  connecting: { label: 'Menghubungkan…', cls: 'tone-sky' },
  qr: { label: 'Menunggu scan QR', cls: 'tone-amber' },
  disconnected: { label: 'Terputus', cls: 'tone-slate' },
  logged_out: { label: 'Logout', cls: 'tone-red' },
};

function ChannelsTab({ me }: { me: Me }) {
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const [adding, setAdding] = useState(false);
  const [addType, setAddType] = useState<string>();
  const isAdmin = can(me, 'channels.configure');
  useDeepLink('add-channel', (p) => isAdmin && (setAddType(p.type), setAdding(true)));
  // `?focus=<id>`: sorot kartu channel yang dimaksud (notifikasi & petunjuk)
  const [search] = useSearchParams();
  const focus = search.get('focus');
  const loaded = !!channels.data;
  useEffect(() => {
    if (focus && loaded) document.getElementById(`channel-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [focus, loaded]);
  return (
    <>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Channel</h1>
          <p className="text-sm text-slate-500">Nomor WhatsApp dan channel lain yang masuk ke inbox.</p>
        </div>
        {isAdmin && (
          <button className="btn-primary" onClick={() => setAdding(true)}>
            <Plus size={16} /> Tambah channel
          </button>
        )}
      </div>
      <div className="space-y-4">
        {channels.data?.length === 0 && <Empty icon={<Plug size={36} />} title="Belum ada channel" hint="Hubungkan WhatsApp atau channel lain agar pesan masuk ke Inbox." actions={[
          { label: 'Hubungkan WhatsApp', onClick: () => (setAddType('wa_baileys'), setAdding(true)), perm: 'channels.configure' },
          { label: 'Channel lain', onClick: () => (setAddType(undefined), setAdding(true)), perm: 'channels.configure' },
        ]} />}
        {channels.data?.map((c) => <ChannelCard key={c.id} channel={c} me={me} focused={c.id === focus} />)}
      </div>
      {adding && <AddChannelModal initialType={addType} onClose={() => (setAdding(false), setAddType(undefined))} />}
    </>
  );
}

function QrImage({ value }: { value: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    QRCode.toDataURL(value, { width: 240, margin: 1 }).then(setSrc).catch(() => setSrc(''));
  }, [value]);
  return src ? <img src={src} alt="QR WhatsApp" className="h-60 w-60" /> : null;
}

function ChannelCard({ channel: c, me, focused }: { channel: Channel; me: Me; focused?: boolean }) {
  const qc = useQueryClient();
  const qrLive = useUi((s) => s.qr[c.id]);
  const setQr = useUi((s) => s.setQr);
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<TeamUser[]>('/users') });
  const [simOpen, setSimOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [waModal, setWaModal] = useState<'link' | 'health' | 'export' | null>(null);
  const isAdmin = can(me, 'channels.configure');
  const linkTarget = useSearchParams()[0].get('id') === c.id;
  useDeepLink('link-wa', () => isAdmin && setWaModal('link'), linkTarget);
  const adapterType = !['wa_baileys', 'simulator', 'web', 'custom'].includes(c.type);
  const [chatOpen, setChatOpen] = useState(false);
  const st = STATUS[c.connStatus] ?? STATUS.disconnected!;

  // QR mungkin sudah dibuat sebelum halaman ini dibuka
  useEffect(() => {
    if (c.type === 'wa_baileys' && c.connStatus === 'qr' && qrLive === undefined) {
      api<{ qr: string | null }>(`/channels/${c.id}/qr`).then((r) => setQr(c.id, r.qr)).catch(() => undefined);
    }
  }, [c.id, c.connStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => qc.invalidateQueries({ queryKey: ['channels'] });
  const patch = useMutation({
    mutationFn: (body: { settings?: ChannelSettings; memberIds?: string[] }) => api(`/channels/${c.id}`, { method: 'PATCH', body }),
    onSuccess: refresh,
    onError: toastError,
  });
  const action = useMutation({
    mutationFn: (what: 'connect' | 'logout') => api(`/channels/${c.id}/${what}`, { method: 'POST' }),
    onError: toastError,
  });
  const testConn = useMutation({
    mutationFn: () => api<{ ok: boolean; identity?: string; detail?: string }>(`/channels/${c.id}/test`, { method: 'POST' }),
    onSuccess: (r) => {
      useUi.getState().toast(r.ok ? `Terhubung${r.identity ? ` sebagai ${r.identity}` : ''}` : `Tes gagal: ${r.detail}`, r.ok ? 'info' : 'error');
      void refresh();
    },
    onError: toastError,
  });
  const syncTemplates = useMutation({
    mutationFn: () => api<{ count: number }>(`/channels/${c.id}/templates/sync`, { method: 'POST' }),
    onSuccess: (r) => useUi.getState().toast(`${r.count} template disinkronkan`, 'info'),
    onError: toastError,
  });
  const remove = useMutation({
    mutationFn: () => api(`/channels/${c.id}`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: toastError,
  });

  const s = c.settings;
  const showQr = c.connStatus === 'qr' && qrLive;

  return (
    <div id={`channel-${c.id}`} className={`rounded-2xl p-4 sm:p-5 ${focused ? 'ring-2 ring-indigo-400' : 'ring-1 ring-slate-200'}`}>
      <div className="flex flex-wrap items-start gap-3">
        <ChannelBadge type={c.type} className="mt-1 h-6 min-w-8 text-[11px]" />
        <div className="min-w-40 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold">{c.name}</h3>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${st.cls}`}>{st.label}</span>
          </div>
          <p className="text-sm text-slate-500">{c.displayIdentifier ?? (c.type === 'simulator' ? 'Channel uji coba' : c.type === 'custom' ? 'Lewat API /api/v1' : 'Belum terhubung')}</p>
          {c.connDetail && <p className="mt-1 text-xs text-slate-500"><LinkedText text={c.connDetail} /></p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2 max-sm:w-full">
          {adapterType && c.capabilities?.templates && (
            <button className="btn-outline text-xs" onClick={() => syncTemplates.mutate()} disabled={syncTemplates.isPending}>
              <RefreshCw size={14} className={syncTemplates.isPending ? 'animate-spin' : ''} /> Sinkron template
            </button>
          )}
          {adapterType && (
            <button className="btn-outline text-xs" onClick={() => testConn.mutate()} disabled={testConn.isPending}>
              <Plug size={14} /> Tes koneksi
            </button>
          )}
          {adapterType && isAdmin && (
            <button className="btn-outline text-xs" onClick={() => setSetupOpen(true)}>
              <Settings2 size={14} /> Konfigurasi
            </button>
          )}
          {c.type === 'web' && isAdmin && (
            <button className="btn-outline text-xs" onClick={() => setChatOpen(true)}><Settings2 size={14} /> Pasang & atur widget</button>
          )}
          {c.type === 'simulator' && (
            <button className="btn-outline text-xs" onClick={() => setSimOpen(true)}>
              <Send size={14} /> Kirim pesan uji
            </button>
          )}
          {c.type === 'wa_baileys' && c.connStatus !== 'connected' && c.connStatus !== 'qr' && c.connStatus !== 'connecting' && (
            <button className="btn-primary text-xs" onClick={() => action.mutate('connect')}>
              <QrCode size={14} /> Hubungkan
            </button>
          )}
          {c.type === 'wa_baileys' && c.connStatus !== 'connected' && isAdmin && (
            <button className="btn-outline text-xs" title="Kode tautan atau impor sesi — tanpa scan QR" onClick={() => setWaModal('link')}>
              Tanpa QR…
            </button>
          )}
          {c.type === 'wa_baileys' && c.connStatus !== 'logged_out' && (
            <button className="btn-ghost text-xs" onClick={() => setWaModal('health')}>
              <Activity size={14} /> Kesehatan
            </button>
          )}
          {c.type === 'wa_baileys' && c.connStatus === 'connected' && isAdmin && (
            <button className="btn-outline text-xs" onClick={() => confirm('Keluarkan sesi WhatsApp nomor ini?') && action.mutate('logout')}>
              <LogOut size={14} /> Logout
            </button>
          )}
          {isAdmin && (
            <button className="btn-danger px-2" title="Hapus channel" onClick={() => confirm(`Hapus channel "${c.name}" beserta seluruh percakapannya?`) && remove.mutate()}>
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>

      {c.type === 'wa_baileys' && <WaHealthLine channel={c} />}
      {c.type === 'wa_baileys' && c.connStatus === 'connected' && isAdmin && (
        <button className="mt-1 text-[11px] text-slate-400 underline hover:text-slate-600" onClick={() => setWaModal('export')}>Pindahkan sesi ke server lain…</button>
      )}
      {waModal === 'link' && <WaLinkModal channel={c} onClose={() => setWaModal(null)} />}
      {waModal === 'health' && <WaHealthModal channel={c} onClose={() => setWaModal(null)} />}
      {waModal === 'export' && <WaExportModal channel={c} onClose={() => (setWaModal(null), void refresh())} />}
      {showQr && (
        <div className="mt-4 flex items-center gap-6 rounded-xl bg-slate-50 p-4">
          <QrImage value={qrLive!} />
          <ol className="list-decimal space-y-1 pl-4 text-sm text-slate-600">
            <li>Buka WhatsApp di HP nomor ini</li>
            <li>
              Ketuk <b>Perangkat tertaut</b> → <b>Tautkan perangkat</b>
            </li>
            <li>Arahkan kamera ke QR ini (QR berganti otomatis)</li>
          </ol>
        </div>
      )}

      {isAdmin && (
        <div className="mt-4 grid gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2">
          <div className="space-y-2 text-sm">
            <Toggle label="Bagi chat otomatis (round-robin)" checked={s.autoAssign !== false} onChange={(v) => patch.mutate({ settings: { autoAssign: v } })} />
            {c.type === 'wa_baileys' && (
              <>
                <Toggle
                  label="Simulasi jeda mengetik"
                  checked={s.typingSimulation !== false}
                  onChange={(v) => patch.mutate({ settings: { typingSimulation: v } })}
                />
                <Toggle label="Kirim tanda dibaca (centang biru)" checked={s.sendReadReceipts !== false} onChange={(v) => patch.mutate({ settings: { sendReadReceipts: v } })} />
                <Toggle label="Tampilkan 'sedang mengetik' saat staf mengetik" checked={s.forwardTyping !== false} onChange={(v) => patch.mutate({ settings: { forwardTyping: v } })} />
                <Toggle label="Ikutkan chat grup ke Inbox" checked={!!s.includeGroups} onChange={(v) => patch.mutate({ settings: { includeGroups: v } })} />
                <label className="flex items-center justify-between gap-2">
                  <span className="text-slate-600">Batas kirim / menit</span>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    defaultValue={s.rateLimitPerMinute ?? 20}
                    className="input w-20 py-1"
                    onBlur={(e) => {
                      const n = Number(e.target.value);
                      if (n && n !== s.rateLimitPerMinute) patch.mutate({ settings: { rateLimitPerMinute: n } });
                    }}
                  />
                </label>
              </>
            )}
          </div>
          <div>
            <div className="label">Anggota yang menangani channel ini</div>
            <div className="flex flex-wrap gap-1.5">
              {users.data?.filter((u) => u.active || c.memberIds.includes(u.id)).map((u) => {
                const on = c.memberIds.includes(u.id);
                return (
                  <button
                    key={u.id}
                    onClick={() =>
                      patch.mutate({ memberIds: on ? c.memberIds.filter((x) => x !== u.id) : [...c.memberIds, u.id] })
                    }
                    className={`rounded-full px-2.5 py-1 text-xs ring-1 ${on ? 'chip-on' : 'chip-off'}`}
                  >
                    {u.name}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {chatOpen && <LiveChatSetup channel={c} onClose={() => setChatOpen(false)} />}
      {simOpen && <SimulatorModal channel={c} onClose={() => setSimOpen(false)} />}
      {setupOpen && <ChannelSetupModal channel={c} onClose={() => setSetupOpen(false)} />}
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-2">
      <span className="text-slate-600">{label}</span>
      <button
        type="button"
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 rounded-full transition ${checked ? 'bg-indigo-600' : 'bg-slate-300'}`}
      >
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition ${checked ? 'left-4.5' : 'left-0.5'}`} />
      </button>
    </label>
  );
}

function SimulatorModal({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const [phone, setPhone] = useState('6281234567890');
  const [name, setName] = useState('Budi Santoso');
  const [text, setText] = useState('Halo kak, produk ini masih ready?');
  const send = useMutation({
    mutationFn: () => api('/simulator/inbound', { body: { channelId: channel.id, phone, name, text } }),
    onSuccess: () => {
      setText('');
      useUi.getState().toast('Pesan uji masuk ke inbox', 'info');
    },
    onError: toastError,
  });
  return (
    <Modal title="Simulasikan pesan dari pelanggan" onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate();
        }}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="label">Nomor pelanggan</label>
            <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <div>
            <label className="label">Nama</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
        </div>
        <div>
          <label className="label">Pesan</label>
          <textarea className="input" rows={3} value={text} onChange={(e) => setText(e.target.value)} required />
        </div>
        <button className="btn-primary w-full" disabled={send.isPending}>
          <Send size={14} /> Kirim sebagai pelanggan
        </button>
      </form>
    </Modal>
  );
}

// ── Template balasan ─────────────────────────────────────────────────────────
function CannedTab({ me }: { me: Me }) {
  const qc = useQueryClient();
  const canned = useQuery({ queryKey: ['canned'], queryFn: () => api<Canned[]>('/canned') });
  const [shortcode, setShortcode] = useState('');
  const [body, setBody] = useState('');
  const [shared, setShared] = useState(can(me, 'templates.shared'));
  const [files, setFiles] = useState<Attachment[]>([]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['canned'] });
  const create = useMutation({
    mutationFn: () => api('/canned', { body: { shortcode, body, shared, attachments: files } }),
    onSuccess: () => {
      setShortcode('');
      setBody('');
      setFiles([]);
      void refresh();
    },
    onError: toastError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/canned/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: toastError,
  });

  return (
    <>
      <h1 className="text-xl font-semibold">Template Balasan</h1>
      <p className="mb-6 text-sm text-slate-500">
        Ketik <kbd className="rounded bg-slate-100 px-1">/kode</kbd> di kolom balasan untuk memakainya.
      </p>
      <form
        className="mb-6 space-y-3 rounded-2xl bg-slate-50 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <div className="flex gap-3">
          <div className="w-40">
            <label className="label">Kode</label>
            <input className="input" placeholder="ongkir" value={shortcode} onChange={(e) => setShortcode(e.target.value)} required />
          </div>
          <div className="flex-1">
            <label className="label">Isi balasan</label>
            <textarea className="input" rows={2} value={body} onChange={(e) => setBody(e.target.value)} required />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {files.map((f) => (
            <span key={f.key} className="flex items-center gap-1 rounded bg-white px-2 py-1 text-xs ring-1 ring-slate-200">
              {f.name}
              <button type="button" onClick={() => setFiles(files.filter((x) => x.key !== f.key))}><X size={12} /></button>
            </span>
          ))}
          {files.length < 5 && (
            <label className="btn-outline cursor-pointer px-2 py-1 text-xs">
              <Upload size={12} /> Lampiran (foto/video/dokumen)
              <input type="file" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) try { setFiles([...files, await uploadFile(f)]); } catch (err) { toastError(err); } }} />
            </label>
          )}
        </div>
        <div className="flex items-center justify-between">
          {can(me, 'templates.shared') ? (
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Bagikan ke seluruh tim
            </label>
          ) : (
            <span className="text-xs text-slate-500">Template pribadi Anda</span>
          )}
          <button className="btn-primary" disabled={create.isPending}>
            <Plus size={16} /> Simpan
          </button>
        </div>
      </form>
      <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {canned.data?.map((c) => (
          <div key={c.id} className="flex items-start gap-3 px-4 py-3">
            <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-xs text-indigo-700">/{c.shortcode}</span>
            <p className="flex-1 whitespace-pre-wrap text-sm text-slate-600">{c.body}{c.attachments?.length ? <span className="ml-1 text-xs text-indigo-600">📎 {c.attachments.length} lampiran</span> : null}</p>
            <span className="shrink-0 text-[11px] text-slate-400">{c.ownerId ? 'Pribadi' : 'Tim'}</span>
            {(c.ownerId === me.id || (!c.ownerId && can(me, 'templates.shared'))) && (
              <button className="text-slate-400 hover:text-red-600" onClick={() => remove.mutate(c.id)}>
                <Trash2 size={14} />
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
