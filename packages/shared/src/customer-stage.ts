/** Tahapan Customer (Fase 29, ADR-0037): Visitor → Lead → Buyer, diturunkan dari perilaku nyata (bukan input manual). */
export type CustomerStage = 'visitor' | 'lead' | 'buyer';

export const STAGE_LABEL: Record<CustomerStage, string> = { visitor: 'Visitor', lead: 'Lead', buyer: 'Buyer' };
export const STAGE_HINT: Record<CustomerStage, string> = {
  visitor: 'Belum pernah membalas kita',
  lead: 'Sudah berinteraksi, belum membeli',
  buyer: 'Sudah membeli',
};

export interface StageFacts {
  hasInbound: boolean;
  paidOrders: number;
  isCustomerStatus: boolean;
  lastActivityAt: Date | null;
  unpaidOrderNumber?: string | null;
}
export interface StageResult {
  stage: CustomerStage;
  idleDays: number | null;
  dormant: boolean;
  next: { key: string; label: string };
}

/** Lead diam > 7 hari, Buyer diam > 45 hari dianggap perlu disapa ulang. */
export const DORMANT_DAYS: Record<CustomerStage, number> = { visitor: 3, lead: 7, buyer: 45 };

export function deriveStage(f: StageFacts, now = new Date()): StageResult {
  const stage: CustomerStage = f.paidOrders > 0 || f.isCustomerStatus ? 'buyer' : f.hasInbound ? 'lead' : 'visitor';
  const idleDays = f.lastActivityAt ? Math.floor((now.getTime() - f.lastActivityAt.getTime()) / 86_400_000) : null;
  const dormant = idleDays !== null && idleDays >= DORMANT_DAYS[stage];
  let next: StageResult['next'];
  if (f.unpaidOrderNumber) next = { key: 'collect-payment', label: `Ingatkan pembayaran pesanan ${f.unpaidOrderNumber}` };
  else if (stage === 'visitor') next = { key: 'greet', label: 'Sapa dengan pesan pembuka yang relevan' };
  else if (stage === 'lead') next = dormant ? { key: 'revive-lead', label: `Follow-up: ${idleDays} hari tanpa interaksi — tawarkan bantuan atau promo` } : { key: 'offer', label: 'Kirim penawaran atau jadwalkan demo/kunjungan' };
  else next = dormant ? { key: 'reorder', label: `Tawarkan pembelian ulang (${idleDays} hari sejak interaksi terakhir)` } : { key: 'review', label: 'Minta ulasan atau tawarkan produk pelengkap' };
  return { stage, idleDays, dormant, next };
}
