import { Gate } from './components/RouteGate';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { BarChart3, LifeBuoy, CalendarDays, Contact, Inbox, KanbanSquare, ListTodo, LogOut, Menu, Package, Search, Settings, Megaphone, LayoutDashboard, ShieldCheck, Sparkles, Workflow, X } from 'lucide-react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { Availability } from '@omni/shared';
import { Avatar, PageSkeleton, Toasts } from './components/ui';
import { CommandPalette, usePaletteShortcut } from './components/CommandPalette';
import { BellButton, NotificationDrawer, NotificationsPage } from './components/NotificationCenter';
import { disablePush, resyncPush, useTabBadge, useUnreadCount } from './lib/notifications';
import { ApiError, api, can, type Me } from './lib/api';
import { useRealtime } from './lib/realtime';
import { toastError } from './lib/store';
import { AiPage } from './pages/AI';
import { AutomationPage } from './pages/Automation';
import { CampaignsPage } from './pages/Campaigns';
import { AnalyticsPage } from './pages/Analytics';
import { CatalogPage } from './pages/Catalog';
import { CalendarPage } from './pages/Calendar';
import { BookingPublicPage } from './pages/BookingPublic';
import { ContactsPage } from './pages/Contacts';
import { InboxPage } from './pages/Inbox';
import { PipelinePage } from './pages/Pipeline';
import { TicketsPage } from './pages/Tickets';
import { TasksPage } from './pages/Tasks';
import { LoginPage } from './pages/Login';
import { SettingsPage } from './pages/Settings';
import { InvitePage, PendingGate } from './pages/Account';

const AVAIL: Record<Availability, { label: string; dot: string }> = {
  online: { label: 'Online', dot: 'bg-emerald-500' },
  away: { label: 'Away', dot: 'bg-amber-400' },
  offline: { label: 'Offline', dot: 'bg-slate-400' },
};

export function App() {
  // Halaman booking untuk pelanggan: tanpa login dan tanpa permintaan data staf
  if (location.pathname.startsWith('/book/')) return <><BookingPublicPage /><Toasts /></>;
  return <StaffApp />;
}

function StaffApp() {
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api<Me>('/me'),
    retry: (count, err) => !(err instanceof ApiError && err.status === 401) && count < 2,
  });
  useRealtime(me.data?.pending ? undefined : me.data);
  const navigate = useNavigate();
  const [paletteOpen, setPaletteOpen] = useState(false);
  usePaletteShortcut(() => setPaletteOpen((o) => !o));
  const signedIn = me.data && !me.data.pending ? me.data.id : undefined;
  useEffect(() => {
    if (signedIn) void resyncPush(signedIn);
  }, [signedIn]);
  // Klik notifikasi push saat aplikasi sudah terbuka → pindah halaman tanpa memuat ulang
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === 'omni:navigate' && typeof e.data.link === 'string') navigate(e.data.link);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [navigate]);

  if (location.pathname === '/invite') return <><InvitePage /><Toasts /></>;
  if (me.isLoading) return <div className="mx-auto flex h-full max-w-2xl items-center p-6"><PageSkeleton /></div>;
  if (!me.data) {
    return (
      <>
        <LoginPage />
        <Toasts />
      </>
    );
  }

  if (me.data.pending) {
    return (
      <>
        <PendingGate me={me.data} />
        <Toasts />
      </>
    );
  }
  // Halaman awal: modul pertama yang boleh diakses
  const home = can(me.data, 'inbox.view') ? '/inbox' : can(me.data, 'contacts.view') ? '/contacts' : '/settings';

  return (
    <div className="flex h-full flex-col md:flex-row">
      <Nav me={me.data} onSearch={() => setPaletteOpen(true)} />
      <main className="min-h-0 min-w-0 flex-1 overflow-hidden">
        <Routes>
          <Route path="/" element={<Navigate to={home} replace />} />
          <Route path="/inbox/:conversationId?" element={<Gate me={me.data} to="/inbox"><InboxPage me={me.data} /></Gate>} />
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/contacts" element={<Gate me={me.data} to="/contacts"><ContactsPage me={me.data} /></Gate>} />
          <Route path="/pipeline" element={<Gate me={me.data} to="/pipeline"><PipelinePage /></Gate>} />
          <Route path="/tasks" element={<Gate me={me.data} to="/tasks"><TasksPage me={me.data} /></Gate>} />
          <Route path="/tickets" element={<Gate me={me.data} to="/tickets"><TicketsPage me={me.data} /></Gate>} />
          <Route path="/calendar/*" element={<Gate me={me.data} to="/calendar"><CalendarPage me={me.data} /></Gate>} />
          <Route path="/catalog" element={<Gate me={me.data} to="/catalog"><CatalogPage me={me.data} /></Gate>} />
          <Route path="/ai/*" element={<Gate me={me.data} to="/ai"><AiPage me={me.data} /></Gate>} />
          <Route path="/automation/*" element={<Gate me={me.data} to="/automation"><AutomationPage me={me.data} /></Gate>} />
          <Route path="/campaigns/*" element={<Gate me={me.data} to="/campaigns"><CampaignsPage /></Gate>} />
          <Route path="/analytics" element={<Gate me={me.data} to="/analytics"><AnalyticsPage /></Gate>} />
          <Route path="/settings/*" element={<SettingsPage me={me.data} />} />
          <Route path="*" element={<Navigate to={home} replace />} />
        </Routes>
      </main>
      <CommandPalette me={me.data} open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <NotificationDrawer />
      <TabBadge />
      <Toasts />
    </div>
  );
}

function TabBadge() {
  useTabBadge(useUnreadCount());
  return null;
}

const NAV: { to: string; label: string; icon: typeof Inbox; perm?: Parameters<typeof can>[1] }[] = [
  { to: '/inbox', label: 'Inbox', icon: Inbox, perm: 'inbox.view' },
  { to: '/contacts', label: 'Kontak', icon: Contact, perm: 'contacts.view' },
  { to: '/pipeline', label: 'Pipeline', icon: KanbanSquare, perm: 'pipeline.view' },
  { to: '/tasks', label: 'Tugas', icon: ListTodo, perm: 'tasks.view' },
  { to: '/tickets', label: 'Tiket', icon: LifeBuoy, perm: 'tickets.view' },
  { to: '/calendar', label: 'Kalender', icon: CalendarDays, perm: 'calendar.view' },
  { to: '/catalog', label: 'Katalog', icon: Package, perm: 'catalog.view' },
  { to: '/campaigns', label: 'Kampanye', icon: Megaphone, perm: 'campaigns.view' },
  { to: '/analytics', label: 'Analitik', icon: BarChart3, perm: 'analytics.view' },
  { to: '/automation', label: 'Otomasi', icon: Workflow, perm: 'automation.view' },
  { to: '/ai', label: 'AI', icon: Sparkles, perm: 'ai.use' },
  { to: '/settings', label: 'Pengaturan', icon: Settings },
];

/** Navigasi utama: rel samping di ≥ md; bilah bawah + lembar "Lainnya" di ponsel. */
function Nav({ me, onSearch }: { me: Me; onSearch: () => void }) {
  const qc = useQueryClient();
  const { pathname } = useLocation();
  const [more, setMore] = useState(false);
  const setAvail = useMutation({
    mutationFn: (availability: Availability) => api('/me', { method: 'PATCH', body: { availability } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
    onError: toastError,
  });
  const logout = async () => {
    await disablePush().catch(() => undefined); // perangkat bersama: berhenti menerima setelah keluar
    await api('/auth/logout', { method: 'POST' });
    qc.clear();
    location.href = '/';
  };
  const next: Record<Availability, Availability> = { online: 'away', away: 'offline', offline: 'online' };

  // Tab modul yang aktif selalu terlihat pada deretan tab ponsel
  useEffect(() => {
    setMore(false);
    const t = setTimeout(() => document.querySelector('.subnav a[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), 0);
    return () => clearTimeout(t);
  }, [pathname]);

  const items = NAV.filter((n) => !n.perm || can(me, n.perm));
  const primary = items.slice(0, 4);
  const rest = items.slice(4);
  const inChat = /^\/inbox\/./.test(pathname); // di dalam percakapan, seluruh layar untuk chat

  const avatar = (
    <button
      title={`Status: ${AVAIL[me.availability].label} (klik untuk ganti)`}
      aria-label={`Status: ${AVAIL[me.availability].label}, ganti status`}
      onClick={() => setAvail.mutate(next[me.availability])}
      className="relative flex h-10 w-10 items-center justify-center"
    >
      <Avatar name={me.name} size={36} />
      <span className={`absolute bottom-0.5 right-0.5 h-3 w-3 rounded-full ring-2 ring-white ${AVAIL[me.availability].dot}`} />
    </button>
  );
  const tabCls = (active: boolean) => `flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${active ? 'text-indigo-600' : 'text-slate-500'}`;

  return (
    <>
      <nav aria-label="Navigasi utama" className="scroll-thin hidden w-16 shrink-0 flex-col items-center gap-1.5 overflow-y-auto border-r border-slate-200 bg-white py-4 md:flex">
        <div className="mb-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-sm font-bold text-white">
          O
        </div>
        <button onClick={onSearch} title="Cari menu (Ctrl/⌘ K)" aria-label="Cari menu dan pengaturan" aria-keyshortcuts="Control+K Meta+K" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900">
          <Search size={20} />
        </button>
        <BellButton className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900" />
        {items.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            title={n.label}
            aria-label={n.label}
            className={({ isActive }) => `flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-all duration-150 ${isActive ? 'bg-indigo-50 text-indigo-600' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'}`}
          >
            <n.icon size={20} />
          </NavLink>
        ))}
        <div className="mt-auto flex flex-col items-center gap-2">
          {avatar}
          <button onClick={logout} title="Keluar" aria-label="Keluar" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-900">
            <LogOut size={18} />
          </button>
        </div>
      </nav>

      <nav aria-label="Navigasi utama" className={`pb-safe order-last flex shrink-0 border-t border-slate-200 bg-white md:hidden ${inChat ? 'hidden' : ''}`}>
        {primary.map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => tabCls(isActive)}>
            <n.icon size={20} />
            <span className="max-w-full truncate">{n.label}</span>
          </NavLink>
        ))}
        <BellButton className={tabCls(pathname === '/notifications')} label />
        <button className={tabCls(rest.some((n) => pathname.startsWith(n.to)))} onClick={() => setMore(true)} aria-expanded={more}>
          <Menu size={20} />
          Lainnya
        </button>
      </nav>

      {more &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-end bg-slate-900/25 md:hidden" onClick={() => setMore(false)}>
            <div role="dialog" aria-label="Menu lainnya" className="pb-safe-5 w-full rounded-t-2xl border-t border-slate-200 bg-white p-4 text-slate-900 shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <div className="mb-3 flex items-center gap-3">
                {avatar}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">{me.name}</div>
                  <div className="text-xs text-slate-400">{AVAIL[me.availability].label} · ketuk avatar untuk ganti</div>
                </div>
                <button className="flex h-10 w-10 items-center justify-center text-slate-400" onClick={() => setMore(false)} aria-label="Tutup menu">
                  <X size={20} />
                </button>
              </div>
              <button onClick={() => { setMore(false); onSearch(); }} className="mb-3 flex min-h-11 w-full items-center gap-2 rounded-xl border border-slate-200 px-3 text-sm text-slate-500">
                <Search size={16} /> Cari menu atau pengaturan…
              </button>
              <div className="grid grid-cols-3 gap-2">
                {rest.map((n) => (
                  <NavLink
                    key={n.to}
                    to={n.to}
                    onClick={() => setMore(false)}
                    className={({ isActive }) => `flex min-h-18 flex-col items-center justify-center gap-1 rounded-xl text-xs font-medium ${isActive ? 'chip-on' : 'chip-off'}`}
                  >
                    <n.icon size={20} />
                    {n.label}
                  </NavLink>
                ))}
                <button onClick={logout} className="flex min-h-18 flex-col items-center justify-center gap-1 rounded-xl text-xs font-medium chip-off">
                  <LogOut size={20} />
                  Keluar
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
