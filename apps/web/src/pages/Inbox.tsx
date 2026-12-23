import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, MessagesSquare } from 'lucide-react';
import { useCallback, useState } from 'react';
import { hint } from '@omni/shared';
import { Link, useParams } from 'react-router-dom';
import { ChatPanel } from '../components/ChatPanel';
import { ContactPanel } from '../components/ContactPanel';
import { ConversationList } from '../components/ConversationList';
import { ErpPanel } from '../components/ErpPanel';
import { SidePanel, useMediaQuery } from '../components/layout';
import { Empty } from '../components/ui';
import { api, type Channel, type Conversation, type Me, can } from '../lib/api';
import type { ConversationListKey } from '../lib/realtime';

type DetailView = 'contact' | 'erp';

/**
 * Panel detail kontak tertutup secara bawaan (ADR-0028). Di layar lebar ia menempel di samping dan
 * pilihan buka/tutupnya diingat per pengguna; di layar sempit ia drawer yang selalu mulai tertutup.
 */
function useDetailPanel(userId: string, conversationId?: string) {
  const docked = useMediaQuery('(min-width: 1280px)');
  const key = `omni.inbox.detail.${userId}`;
  const [pinned, setPinned] = useState(() => localStorage.getItem(key) === '1');
  const [drawerFor, setDrawerFor] = useState<string>();
  const open = docked ? pinned : !!conversationId && drawerFor === conversationId;
  const setOpen = useCallback(
    (v: boolean) => {
      if (!docked) return setDrawerFor(v ? conversationId : undefined);
      setPinned(v);
      localStorage.setItem(key, v ? '1' : '0');
    },
    [docked, key, conversationId],
  );
  // Kontak atau ERP: dua isi untuk satu tempat, supaya kolom chat tidak makin sempit.
  const viewKey = `omni.inbox.panel.${userId}`;
  const [view, setView] = useState<DetailView>(() => (localStorage.getItem(viewKey) === 'erp' ? 'erp' : 'contact'));
  const toggle = (v: DetailView) => {
    if (open && view === v) return setOpen(false);
    setView(v);
    localStorage.setItem(viewKey, v);
    setOpen(true);
  };
  return { docked, open, setOpen, view, toggle };
}

export function InboxPage({ me }: { me: Me }) {
  const { conversationId } = useParams();
  const [listKey, setListKey] = useState<ConversationListKey>({ filter: can(me, 'inbox.assign') ? 'all' : 'mine' });
  const panel = useDetailPanel(me.id, conversationId);
  const close = useCallback(() => panel.setOpen(false), [panel.setOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const conversation = useQuery({
    queryKey: ['conversation', conversationId],
    queryFn: () => api<Conversation>(`/conversations/${conversationId}`),
    enabled: !!conversationId,
  });
  const canViewContact = can(me, 'contacts.view');
  const erp = useQuery({ queryKey: ['erp-status'], queryFn: () => api<{ enabled: boolean }>('/erp/status'), enabled: canViewContact, staleTime: 60_000 });
  const erpOn = !!erp.data?.enabled && canViewContact && !conversation.data?.meta?.isGroup;
  const view = erpOn ? panel.view : 'contact';
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const noChannel = channels.data?.length === 0;

  return (
    <div className="flex h-full min-w-0">
      {/* Ponsel: satu kolom — daftar ATAU percakapan */}
      <ConversationList me={me} listKey={listKey} onChange={setListKey} activeId={conversationId} className={conversationId ? 'max-md:hidden' : ''} />
      <section className={`flex min-w-0 flex-1 flex-col bg-slate-50 ${conversationId ? '' : 'max-md:hidden'}`}>
        {conversation.data ? (
          <ChatPanel
            key={conversation.data.id}
            me={me}
            conversation={conversation.data}
            detailOpen={panel.open && view === 'contact'}
            onToggleDetail={canViewContact ? () => (panel.open && view === 'contact' ? panel.setOpen(false) : panel.toggle('contact')) : undefined}
            erpOpen={panel.open && view === 'erp'}
            onToggleErp={erpOn ? () => panel.toggle('erp') : undefined}
          />
        ) : (
          <>
            {conversationId && (
              <Link to="/inbox" className="btn-ghost self-start md:hidden">
                <ArrowLeft size={18} /> Kembali
              </Link>
            )}
            <Empty
              icon={<MessagesSquare size={48} />}
              title={conversationId && conversation.isError ? 'Percakapan tidak ditemukan' : 'Pilih percakapan'}
              hint="Semua pesan dari WhatsApp dan channel lain masuk ke sini."
              actions={noChannel ? hint('channel.none').actions : undefined}
            />
          </>
        )}
      </section>
      {conversation.data && canViewContact && panel.open && (
        <SidePanel docked={panel.docked} onClose={close} title={view === 'erp' ? 'ClickERP' : 'Detail kontak'}>
          {view === 'erp' ? <ErpPanel key={conversation.data.id} me={me} conversation={conversation.data} />
            : <ContactPanel key={conversation.data.contact.id} contactId={conversation.data.contact.id} conversationId={conversation.data.id} />}
        </SidePanel>
      )}
    </div>
  );
}
