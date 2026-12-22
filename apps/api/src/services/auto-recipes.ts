import type { AutoAction, AutoFilter, AutoTimeConfig } from '@omni/db';

/** Resep siap pakai (dibuat NONAKTIF; admin memeriksa lalu mengaktifkan). */
export interface Recipe {
  key: string;
  name: string;
  description: string;
  group: string;
  model: string;
  trigger: string;
  triggerFields?: string[];
  filter?: AutoFilter;
  beforeFilter?: AutoFilter;
  time?: AutoTimeConfig;
  actions: AutoAction[];
  cooldownMinutes?: number;
}
const a = (id: string, type: string, params: Record<string, unknown>, extra: Partial<AutoAction> = {}): AutoAction => ({ id, type, params, ...extra });

export const RECIPES: Recipe[] = [
  { key: 'welcome-new-contact', name: 'Sapaan untuk kontak baru', description: 'Saat percakapan baru dibuat, tulis catatan internal agar tim tahu.', group: 'Inbox', model: 'conversations', trigger: 'on_create',
    actions: [a('a1', 'internal_note', { body: 'Percakapan baru dari {{record.contact.name | default:pelanggan}}' })] },
  { key: 'unassigned-alert', name: 'Peringatan percakapan belum ditangani', description: 'Bila 15 menit setelah dibuat belum ada penangan, beri notifikasi ke supervisor.', group: 'Inbox', model: 'conversations', trigger: 'on_create',
    actions: [a('a1', 'wait', { minutes: 15, recheck: true }), a('a2', 'notify', { to: 'supervisors', title: 'Percakapan belum ditangani', body: '{{record.contact.name | default:Pelanggan}} menunggu 15 menit', link: '/inbox' }, { if: { mode: 'all', items: [{ field: 'assignee_id', op: 'is_empty' }] } })] },
  { key: 'birthday-greeting', name: 'Ucapan ulang tahun', description: 'Setiap tahun pada tanggal lahir, kirim ucapan (hanya bila kontak tidak STOP).', group: 'Kontak', model: 'contacts', trigger: 'on_time',
    time: { field: 'custom_attrs.tanggal_lahir', delayValue: 0, delayUnit: 'days', direction: 'after', recurrence: 'yearly', graceHours: 24 },
    actions: [a('a1', 'send_message', { to: 'contact', category: 'service', body: 'Selamat ulang tahun, {{record.name | first_name}}! 🎉 Semoga sehat dan sukses selalu.' })] },
  { key: 'task-overdue', name: 'Tugas lewat tenggat', description: 'Beri tahu penanggung jawab saat tenggat tugas terlewat.', group: 'Tim', model: 'tasks', trigger: 'on_time',
    time: { field: 'due_at', delayValue: 0, delayUnit: 'minutes', direction: 'after', recurrence: 'none', graceHours: 6 },
    filter: { mode: 'all', items: [{ field: 'done_at', op: 'is_empty' }] },
    actions: [a('a1', 'notify', { to: 'assignee', title: 'Tugas lewat tenggat', body: '{{record.title}}', link: '/tasks' })] },
  { key: 'order-paid-thanks', name: 'Terima kasih setelah pesanan dibayar', description: 'Saat status pesanan menjadi "paid", kirim pesan konfirmasi.', group: 'Penjualan', model: 'orders', trigger: 'on_update', triggerFields: ['status'],
    filter: { mode: 'all', items: [{ field: 'status', op: 'changed_to', value: 'paid' }] },
    actions: [a('a1', 'send_message', { to: 'contact', category: 'service', body: 'Terima kasih! Pembayaran pesanan {{record.number}} sebesar {{record.total | rupiah}} sudah kami terima. 🙏' })] },
  { key: 'order-followup', name: 'Follow-up pesanan belum dibayar', description: 'Tunggu 1 hari setelah pesanan dibuat; jika belum dibayar, buat tugas follow-up.', group: 'Penjualan', model: 'orders', trigger: 'on_create',
    actions: [a('a1', 'wait', { minutes: 1440, recheck: false }), a('a2', 'create_task', { title: 'Follow-up pembayaran {{record.number}}', dueMinutes: 120, assignee: 'none' }, { if: { mode: 'all', items: [{ field: 'status', op: 'in', value: 'pending,new,unpaid' }] } })] },
  { key: 'big-order-alert', name: 'Pesanan besar', description: 'Notifikasi ke admin bila total pesanan ≥ Rp 5.000.000.', group: 'Penjualan', model: 'orders', trigger: 'on_create',
    filter: { mode: 'all', items: [{ field: 'total', op: 'gte', value: 5000000 }] },
    actions: [a('a1', 'notify', { to: 'admins', title: 'Pesanan besar masuk', body: '{{record.number}} · {{record.total | rupiah}}', link: '/orders' })] },
  { key: 'hot-lead-task', name: 'Prospek hot → tugas', description: 'Saat status prospek berubah, buat tugas follow-up cepat.', group: 'CRM', model: 'contacts', trigger: 'on_update', triggerFields: ['lead_status_id'],
    actions: [a('a1', 'create_task', { title: 'Hubungi {{record.name}} (prospek berubah status)', dueMinutes: 60, assignee: 'none' })], cooldownMinutes: 60 },
  { key: 'lead-webhook-intake', name: 'Terima lead dari website (webhook)', description: 'Endpoint webhook masuk → buat kontak baru dari payload {name, phone}.', group: 'Integrasi', model: 'contacts', trigger: 'on_webhook',
    actions: [a('a1', 'create_record', { model: 'contacts', values: [{ field: 'name', value: '{{payload.name}}' }, { field: 'phone', value: '{{payload.phone}}' }] })] },
  { key: 'contact-deleted-log', name: 'Kabari admin saat kontak dihapus', description: 'Notifikasi saat kontak dihapus.', group: 'Keamanan', model: 'contacts', trigger: 'on_delete',
    actions: [a('a1', 'notify', { to: 'admins', title: 'Kontak dihapus', body: '{{old.name | default:(tanpa nama)}}' })] },
  { key: 'spam-quarantine-notify', name: 'Notifikasi pesan dikarantina', description: 'Beri tahu supervisor ada pesan ditahan anti-spam.', group: 'Keamanan', model: 'spam_events', trigger: 'on_create',
    actions: [a('a1', 'notify', { to: 'supervisors', title: 'Pesan ditahan anti-spam', body: 'Periksa antrean karantina', link: '/spam' })], cooldownMinutes: 30 },
  { key: 'profanity-severe-notify', name: 'Pelanggan memakai kata kasar berat', description: 'Saat filter kata kasar mencatat pesan pelanggan bertingkat "berat", beri tahu supervisor (isi pesan tidak disertakan).', group: 'Keamanan', model: 'profanity_events', trigger: 'on_create',
    filter: { mode: 'all', items: [{ field: 'direction', op: 'eq', value: 'in' }, { field: 'level', op: 'eq', value: 'berat' }] },
    actions: [a('a1', 'notify', { to: 'supervisors', title: 'Kata kasar berat dari pelanggan', body: 'Periksa percakapan dan tangani dengan hati-hati', link: '/inbox' })], cooldownMinutes: 15 },
  { key: 'profanity-agent-reply', name: 'Balasan keluar mengandung kata kasar/terlarang', description: 'Bila agen/AI mengirim (atau ditahan karena) kata kasar atau kata terlarang pesan keluar, beri tahu supervisor.', group: 'Keamanan', model: 'profanity_events', trigger: 'on_create',
    filter: { mode: 'all', items: [{ field: 'direction', op: 'eq', value: 'out' }] },
    actions: [a('a1', 'notify', { to: 'supervisors', title: 'Balasan keluar bermasalah', body: 'Tingkat: {{record.level}}, sumber: {{record.source}}', link: '/inbox' })], cooldownMinutes: 15 },
  { key: 'manual-tag-vip', name: 'Tandai VIP (manual)', description: 'Dijalankan manual pada kontak terpilih: tambah tag VIP.', group: 'CRM', model: 'contacts', trigger: 'manual',
    actions: [a('a1', 'tag', { names: 'VIP', op: 'add' })] },
];
