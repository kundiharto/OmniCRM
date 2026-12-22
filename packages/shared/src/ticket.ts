/** Tiket & komplain (Fase 30, ADR-0038): deteksi deterministik tanpa AI & konstanta bersama. */
export const TICKET_STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = { open: 'Baru', in_progress: 'Diproses', waiting: 'Menunggu pelanggan', resolved: 'Selesai', closed: 'Ditutup' };
export const TICKET_CATEGORIES = ['komplain', 'permintaan', 'pertanyaan', 'lainnya'] as const;
export const TICKET_PRIORITIES = ['normal', 'high', 'urgent'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export const TICKET_PRIORITY_LABEL: Record<TicketPriority, string> = { normal: 'Normal', high: 'Tinggi', urgent: 'Mendesak' };
export const isTicketOpen = (s: string) => s !== 'resolved' && s !== 'closed';

const URGENT = /\b(penipu(an)?|tipu|menipu|lapor(kan)?|polisi|pengacara|somasi|viralkan|refund|uang (saya |kami )?kembali|kembalikan uang|dana kembali|chargeback)\b/i;
const HIGH = /\b(komplain|complain|keluhan|kecewa|mengecewakan|marah|parah|rusak|cacat|pecah|salah kirim|salah barang|tidak sesuai|ga sesuai|gak sesuai|belum sampai|belum datang|tidak datang|tak kunjung|lama banget|kapan sampai|barang(nya)? (tidak|ga|gak) |tidak berfungsi|error|gagal|dobel|double charge|terpotong)\b/i;

/** Mengembalikan kategori+prioritas bila pesan tampak komplain; null bila tidak. */
export function detectComplaint(text: string | null | undefined): { category: 'komplain'; priority: TicketPriority; matched: string } | null {
  const t = (text ?? '').trim();
  if (t.length < 4) return null;
  const u = URGENT.exec(t);
  if (u) return { category: 'komplain', priority: 'urgent', matched: u[0].toLowerCase() };
  const h = HIGH.exec(t);
  if (h) return { category: 'komplain', priority: 'high', matched: h[0].toLowerCase() };
  return null;
}
export const ticketNumber = (seq: number) => `TKT-${String(seq).padStart(4, '0')}`;
