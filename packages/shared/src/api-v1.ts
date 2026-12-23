/** Kontrak bersama API publik /api/v1 (ADR-0049): scope kunci & katalog event webhook. Dipakai API, dokumentasi, dan UI. */

export const API_V1_SCOPES = {
  'channels:read': 'Lihat channel & status koneksi',
  'channels:manage': 'Kirim pesan masuk ke Channel Custom',
  'messages:read': 'Baca isi pesan',
  'messages:send': 'Kirim pesan ke pelanggan',
  'conversations:read': 'Lihat percakapan & catatan internal',
  'conversations:write': 'Ubah status, tugaskan, serahkan, dan catat',
  'contacts:read': 'Lihat kontak & riwayatnya',
  'contacts:write': 'Buat, ubah, dan hapus kontak',
  'deals:read': 'Lihat pipeline & deal',
  'deals:write': 'Buat, ubah, dan pindahkan deal',
  'tickets:read': 'Lihat tiket',
  'tickets:write': 'Buat, ubah, dan selesaikan tiket',
  'orders:read': 'Lihat pesanan & cek ongkir',
  'orders:write': 'Buat pesanan & konfirmasi pembayaran',
  'broadcasts:read': 'Lihat template & hasil broadcast',
  'broadcasts:write': 'Buat, jadwalkan, dan batalkan broadcast',
  'ai:read': 'Lihat agen AI, pengetahuan, evaluasi, dan serah terima',
  'ai:manage': 'Ubah agen & pengetahuan AI, jalankan uji coba',
  'events:write': 'Kirim event pelacakan, tautan, dan picu alur manual',
  'analytics:read': 'Lihat analitik',
  'webhooks:manage': 'Kelola webhook & riwayat pengiriman',
  'audit:read': 'Baca log audit',
} as const;
export type ApiV1Scope = keyof typeof API_V1_SCOPES;
export const API_V1_SCOPE_KEYS = Object.keys(API_V1_SCOPES) as ApiV1Scope[];

export const WEBHOOK_V1_EVENTS = {
  'message.received': 'Pesan masuk dari pelanggan',
  'message.sent': 'Pesan keluar diterima channel',
  'message.status_updated': 'Status kirim berubah (terkirim, sampai, dibaca)',
  'message.failed': 'Pesan keluar gagal dikirim',
  'conversation.created': 'Percakapan baru dibuat',
  'conversation.assigned': 'Penanggung jawab percakapan berubah',
  'conversation.handover_to_human': 'AI menyerahkan percakapan ke staf',
  'conversation.resolved': 'Percakapan diselesaikan',
  'contact.created': 'Kontak baru dibuat',
  'contact.updated': 'Data kontak berubah',
  'contact.merged': 'Dua kontak digabung',
  'deal.created': 'Deal baru dibuat',
  'deal.stage_changed': 'Deal pindah tahap',
  'deal.won': 'Deal dimenangkan',
  'deal.lost': 'Deal kalah',
  'ticket.created': 'Tiket baru dibuat',
  'ticket.updated': 'Tiket diubah',
  'ticket.resolved': 'Tiket diselesaikan',
  'order.created': 'Pesanan baru dibuat',
  'order.paid': 'Pesanan dibayar',
  'order.cancelled': 'Pesanan dibatalkan',
  'broadcast.completed': 'Broadcast selesai dikirim',
  'ai.out_of_kb': 'Pertanyaan di luar pengetahuan AI',
} as const;
export type WebhookV1Event = keyof typeof WEBHOOK_V1_EVENTS;
export const WEBHOOK_V1_EVENT_KEYS = Object.keys(WEBHOOK_V1_EVENTS) as WebhookV1Event[];
