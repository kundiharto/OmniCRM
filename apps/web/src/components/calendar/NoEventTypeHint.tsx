/** "Belum ada jenis acara aktif ber-anggota" → perbaiki di tempat tanpa meninggalkan chat/booking (ADR-0034). */
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { hint } from '@omni/shared';
import { api } from '../../lib/api';
import { ActionHint, useMe, type UiAction } from '../ActionHint';
import { newTypeInitial, TypeForm } from './EventTypes';
import type { CalendarOptions, EventTypeRow } from './types';

export function NoEventTypeHint({ types }: { types: EventTypeRow[] }) {
  const me = useMe();
  const manage = !!me?.permissions.includes('calendar.manage');
  const [creating, setCreating] = useState(false);
  const options = useQuery({ queryKey: ['calendar', 'options'], queryFn: () => api<CalendarOptions>('/calendar/options'), enabled: manage });

  // Satu-klik untuk jenis acara yang sudah ada tetapi nonaktif / belum ber-anggota
  const noHost = types.find((t) => t.active && !t.hosts.length);
  const inactive = types.find((t) => !t.active && t.hosts.length);
  const fix: UiAction[] = noHost
    ? [{ label: `Tambahkan saya ke "${noHost.name}"`, run: 'calendar.join_type', params: { typeId: noHost.id }, perm: 'calendar.manage' }]
    : inactive
      ? [{ label: `Aktifkan "${inactive.name}"`, run: 'calendar.activate_type', params: { typeId: inactive.id }, perm: 'calendar.manage' }]
      : [];
  const create: UiAction = options.data
    ? { label: 'Buat jenis acara', onClick: () => setCreating(true), perm: 'calendar.manage' }
    : hint('calendar.no_event_type').actions[0]!;

  return (
    <>
      <ActionHint code="calendar.no_event_type" actions={[...fix, create]} />
      {creating && options.data && me && <TypeForm initial={newTypeInitial('Demo online 30 menit', [me.id])} options={options.data} onClose={() => setCreating(false)} />}
    </>
  );
}
