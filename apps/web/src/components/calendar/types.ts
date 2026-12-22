export interface EventTypeRow {
  id: string;
  name: string;
  description: string | null;
  kind: 'online' | 'onsite' | 'demo';
  durationMin: number;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  minNoticeMin: number;
  horizonDays: number;
  slotStepMin: number;
  meetingProvider: 'auto' | 'custom' | 'none';
  meetingUrl: string | null;
  contactStatusId: string | null;
  prepTaskEnabled: boolean;
  prepTaskTitle: string | null;
  prepTaskDaysBefore: number;
  messagesEnabled: boolean;
  reminderTemplateId: string | null;
  publicEnabled: boolean;
  active: boolean;
  hostIds: string[];
  hosts: { id: string; name: string }[];
  resourceIds: string[];
  publicUrl: string | null;
}
export interface CalendarOptions {
  users: { id: string; name: string }[];
  resources: { id: string; name: string; productId: string | null; active: boolean }[];
  leadStatuses: { id: string; name: string }[];
  products: { id: string; name: string }[];
  templates: { id: string; name: string; language: string }[];
}
export interface BookingRow {
  id: string;
  title: string;
  kind: 'online' | 'onsite' | 'demo';
  status: 'confirmed' | 'completed' | 'no_show' | 'cancelled';
  source: string;
  startsAt: string;
  endsAt: string;
  contactId: string | null;
  contactName: string | null;
  contactPhone: string | null;
  conversationId: string | null;
  hostUserId: string | null;
  hostName: string | null;
  resourceName: string | null;
  meetingUrl: string | null;
  locationText: string | null;
  maps: { google: string; apple: string } | null;
  notes: string | null;
  cancelReason: string | null;
  pendingChange: { type: 'moved' | 'deleted'; previousStartsAt: string; conflict?: boolean } | null;
  syncError: string | null;
  manageUrl?: string;
}
export interface StaffSlots {
  sticky: boolean;
  slots: { start: string; end: string; areaScore: number; hosts: { id: string; name: string }[] }[];
  recommended: string[];
}
export const myZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Jakarta';
