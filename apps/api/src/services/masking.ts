import type { MaskableField } from '@omni/shared';

/** Penyamaran bidang sensitif (ADR-0027) — diterapkan pada semua respons API & event realtime milik peran terbatas. */
const MARK = '••••';
export const maskPhone = (v: string) => (v.includes(MARK) ? v : `${MARK}${v.replace(/@.*$/, '').slice(-3)}`);
export const maskEmail = (v: string) => (v.includes(MARK) ? v : v.replace(/^(.).*?(@.*)?$/, (_, a: string, d?: string) => `${a}${MARK}${d ?? ''}`));
export const isMasked = (v: unknown) => typeof v === 'string' && v.includes('••');

const PHONE_KEYS = new Set(['phone', 'contactPhone', 'contact_phone', 'participantPhone', 'identifier', 'replyAddress', 'jid', 'chatJid', 'participant', 'sender', 'a_info', 'b_info']);
const EMAIL_KEYS = new Set(['email', 'contactEmail', 'contact_email']);
const NAME_KEYS = new Set(['name', 'contactName', 'contact_name', 'a_name', 'b_name', 'displayName', 'title']);
const MONEY_KEYS = new Set(['dealValue', 'deal_value', 'ltv', 'avgOrder', 'won_value', 'order_value', 'revenue', 'attributed_revenue', 'subtotal', 'discount', 'shipping']);
const COST_KEYS = new Set(['cost', 'standardCost', 'standard_cost', 'landedCost', 'landed_cost', 'hpp', 'costPrice', 'unitCost']);
const MARGIN_KEYS = new Set(['margin', 'marginPct', 'markup', 'markupPct', 'grossProfit', 'gross_profit']);
const SUPPLIER_KEYS = new Set(['supplierPrice', 'supplier_price', 'purchasePrice', 'purchase_price', 'vendorPrice']);
const LOOKS_PHONE = /^\+?\d[\d\s()-]{7,}$/;
const LOOKS_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function maskString(v: string, masked: ReadonlySet<MaskableField>) {
  if (masked.has('phone') && LOOKS_PHONE.test(v) && !/^\d{4}-\d{2}-\d{2}/.test(v)) return maskPhone(v);
  if (masked.has('email') && LOOKS_EMAIL.test(v)) return maskEmail(v);
  return v;
}

export function maskPayload<T>(value: T, masked: ReadonlySet<MaskableField>): T {
  if (!masked.size) return value;
  return walk(value, masked) as T;
}

function walk(value: unknown, masked: ReadonlySet<MaskableField>): unknown {
  if (Array.isArray(value)) return value.map((v) => walk(v, masked));
  if (!value || typeof value !== 'object' || value instanceof Date || Buffer.isBuffer(value)) return value;
  const src = value as Record<string, unknown>;
  // `value`/`total`/`price` hanya disamarkan pada objek yang jelas berupa deal, tahap, atau pesanan
  const isDeal = 'stageId' in src || 'pipelineId' in src || 'stageName' in src;
  const isMoneyRow = 'cards' in src || 'subtotal' in src || 'qty' in src;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (v != null && typeof v !== 'object' && ((masked.has('cost') && COST_KEYS.has(k)) || (masked.has('margin') && MARGIN_KEYS.has(k)) || (masked.has('supplier_price') && SUPPLIER_KEYS.has(k)))) out[k] = null;
    else if (masked.has('deal_value') && v != null && typeof v !== 'object' && (MONEY_KEYS.has(k) || (k === 'value' && isDeal) || ((k === 'total' || k === 'price') && isMoneyRow))) out[k] = null;
    else if (typeof v === 'string') {
      if (masked.has('phone') && PHONE_KEYS.has(k) && /\d{6,}/.test(v)) out[k] = LOOKS_EMAIL.test(v) && !/@(s\.whatsapp\.net|lid|g\.us)$/.test(v) ? (masked.has('email') ? maskEmail(v) : v) : maskPhone(v);
      else if (masked.has('email') && EMAIL_KEYS.has(k) && v) out[k] = maskEmail(v);
      else if (NAME_KEYS.has(k)) out[k] = maskString(v, masked);
      else out[k] = v;
    } else if (k === 'customAttrs' && v && typeof v === 'object') {
      out[k] = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([ak, av]) => [ak, typeof av === 'string' ? maskString(av, masked) : av]));
    } else out[k] = walk(v, masked);
  }
  return out;
}
