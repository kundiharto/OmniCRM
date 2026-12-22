/**
 * Aksi satu-klik dari petunjuk (ADR-0034). Server hanya menyebut nama aksi + id;
 * request dibuat di sini dan izinnya tetap ditegakkan API.
 */
import type { QueryClient } from '@tanstack/react-query';
import type { HintRun } from '@omni/shared';
import type { EventTypeRow } from '../components/calendar/types';
import { api, type Me } from './api';
import { enablePush } from './notifications';

interface RunContext {
  me: Me;
  qc: QueryClient;
  navigate: (to: string) => void;
  params: Record<string, string>;
}

const refresh = (qc: QueryClient, ...keys: string[]) => qc.invalidateQueries({ predicate: (q) => keys.includes(String(q.queryKey[0])) });

/** Mengembalikan pesan sukses untuk toast. */
export const HINT_RUNS: Record<HintRun, (ctx: RunContext) => Promise<string>> = {
  'calendar.join_type': async ({ me, qc, params }) => {
    const type = (await api<EventTypeRow[]>('/calendar/event-types')).find((t) => t.id === params.typeId);
    if (!type) throw new Error('Jenis acara tidak ditemukan');
    await api(`/calendar/event-types/${type.id}`, { method: 'PATCH', body: { hostIds: [...new Set([...type.hostIds, me.id])] } });
    await refresh(qc, 'calendar');
    return `Anda ditambahkan sebagai anggota "${type.name}"`;
  },
  'calendar.activate_type': async ({ qc, params }) => {
    await api(`/calendar/event-types/${params.typeId}`, { method: 'PATCH', body: { active: true } });
    await refresh(qc, 'calendar');
    return 'Jenis acara diaktifkan';
  },
  'channel.connect': async ({ qc, navigate, params }) => {
    await api(`/channels/${params.channelId}/connect`, { method: 'POST' });
    await refresh(qc, 'channels');
    navigate(`/settings/channels?focus=${encodeURIComponent(params.channelId!)}`); // QR tampil di kartu channel
    return 'Menghubungkan… ikuti petunjuk di kartu channel';
  },
  'channel.sync_templates': async ({ qc, params }) => {
    const r = await api<{ count: number }>(`/channels/${params.channelId}/templates/sync`, { method: 'POST' });
    await refresh(qc, 'templates');
    return `${r.count} template disinkronkan`;
  },
  'push.enable': async ({ me, qc }) => {
    await enablePush(me.id);
    await refresh(qc, 'notifications');
    return 'Push diaktifkan di perangkat ini';
  },
};
