/** WhatsApp Business lewat Baileys (ADR-0048): pembatasan nomor, label ↔ tag, katalog & pesanan. Murni, tanpa I/O. */

// ── Pembatasan nomor ─────────────────────────────────────────────────────────
export interface WaLimits {
  /** Nomor sedang dibatasi mengirim (reachout timelock) */
  lock?: { active: boolean; until: number | null; type: string | null };
  /** Kuota chat baru */
  cap?: { status: 'NONE' | 'FIRST_WARNING' | 'SECOND_WARNING' | 'CAPPED'; used: number | null; total: number | null; endsAt: number | null };
}
export type WaLimitLevel = 'ok' | 'warning' | 'capped' | 'locked';
export const WA_LIMIT_RANK: Record<WaLimitLevel, number> = { ok: 0, warning: 1, capped: 2, locked: 3 };

/** Tingkat pembatasan saat ini; pembatasan yang masa berlakunya lewat dianggap selesai. */
export function waLimitLevel(l: WaLimits | null | undefined, now = Date.now()): WaLimitLevel {
  if (l?.lock?.active && (l.lock.until === null || l.lock.until > now)) return 'locked';
  if (l?.cap && (l.cap.endsAt === null || l.cap.endsAt > now)) {
    if (l.cap.status === 'CAPPED') return 'capped';
    if (l.cap.status !== 'NONE') return 'warning';
  }
  return 'ok';
}

const at = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' }) + ' WIB' : null);

/** Penjelasan untuk pemilik bisnis. null = tidak ada pembatasan. */
export function waLimitText(l: WaLimits | null | undefined, now = Date.now()): { title: string; body: string } | null {
  const level = waLimitLevel(l, now);
  if (level === 'locked') return { title: 'WhatsApp membatasi nomor ini', body: `Pengiriman ke orang baru bisa gagal${at(l!.lock!.until) ? ` sampai ${at(l!.lock!.until)}` : ''}. Tunda pesan massal dan balas chat yang masuk saja.` };
  const quota = l?.cap?.used != null && l.cap.total ? ` (${l.cap.used} dari ${l.cap.total} terpakai)` : '';
  const end = at(l?.cap?.endsAt) ? ` Kuota kembali ${at(l!.cap!.endsAt)}.` : '';
  if (level === 'capped') return { title: 'Kuota chat baru WhatsApp habis', body: `Nomor ini tidak bisa memulai chat baru${quota}.${end} Chat yang sudah berjalan tetap bisa dibalas.` };
  if (level === 'warning') return { title: 'Kuota chat baru WhatsApp hampir habis', body: `Kurangi memulai chat baru${quota}.${end}` };
  return null;
}

// ── Label ────────────────────────────────────────────────────────────────────
export const WA_LABEL_MODES = ['off', 'in', 'both'] as const;
export type WaLabelMode = (typeof WA_LABEL_MODES)[number];

// ── Katalog & pesanan ────────────────────────────────────────────────────────
export interface WaCatalogItem { id: string; name: string; description: string; rawPrice: number; currency: string; retailerId: string | null; url: string | null; imageUrl: string | null; hidden: boolean }
export interface WaOrderDetails { total: number; currency: string; products: { id: string; name: string; quantity: number; price: number }[] }
/** Pesanan WhatsApp yang dibawa sebuah pesan (messages.meta.waOrder) */
export interface WaOrderMeta { orderId: string; token: string; itemCount: number | null; total: number | null; currency: string | null; crmOrderId?: string; crmOrderNumber?: string }

/**
 * Satuan harga di getOrderDetails tidak didokumentasikan (utuh atau ×1000). Total pada pesan pesanan (`totalAmount1000`)
 * satuannya jelas, jadi dipakai sebagai pembanding. null = tidak cocok dengan keduanya → jangan menebak.
 */
export function orderPriceDivisor(detailTotal: number, messageTotal: number | null): 1 | 1000 | null {
  if (!messageTotal || !detailTotal) return null;
  const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(1, b * 0.001);
  if (near(detailTotal, messageTotal)) return 1;
  if (near(detailTotal / 1000, messageTotal)) return 1000;
  return null;
}
