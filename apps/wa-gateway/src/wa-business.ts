import { isLidUser, jidDecode, jidNormalizedUser, type ConnectionState, type NewChatMessageCapInfo, type WASocket, type proto } from 'baileys';
import type { Storage } from '@omni/server';
import type { WaCatalogItem, WaLimits } from '@omni/shared';

/** Penerjemah data WhatsApp Business → bentuk netral (ADR-0048). */
const CAP = ['NONE', 'FIRST_WARNING', 'SECOND_WARNING', 'CAPPED'] as const;
const epochMs = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? (n < 1e12 ? n * 1000 : n) : null; };
const intOrNull = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

export const lockOf = (s: NonNullable<ConnectionState['reachoutTimeLock']>): WaLimits['lock'] => ({ active: !!s.isActive, until: s.timeEnforcementEnds ? s.timeEnforcementEnds.getTime() : null, type: s.enforcementType ?? null });

export function capOf(c: NewChatMessageCapInfo | null | undefined): WaLimits['cap'] | undefined {
  const status = CAP.find((s) => s === c?.capping_status);
  if (!c || !status) return undefined;
  return { status, used: intOrNull(c.used_quota), total: intOrNull(c.total_quota), endsAt: epochMs(c.cycle_end_timestamp) };
}

/** Identitas chat sama dengan pesan masuk: nomor bila diketahui, kalau tidak JID. */
export async function chatIdentifier(sock: WASocket, chatId: string) {
  const jid = jidNormalizedUser(chatId) || chatId;
  if (jid.endsWith('@g.us')) return jid;
  const pn = isLidUser(jid) ? await sock.signalRepository.lidMapping.getPNForLID(jid).catch(() => null) : jid;
  return (pn && jidDecode(pn)?.user) || jid;
}

const money = (n: number, currency?: string | null) => `${currency === 'IDR' || !currency ? 'Rp' : `${currency} `}${n.toLocaleString('id-ID')}`;
const thousandth = (v: unknown) => { const n = Number(v ?? NaN); return Number.isFinite(n) && n > 0 ? n / 1000 : null; };

/** Pesan pesanan / produk dari pelanggan → teks yang terbaca + data untuk CRM. */
export function commerceContent(m: proto.IMessage): { text: string; meta: Record<string, unknown> } | undefined {
  const o = m.orderMessage;
  if (o?.orderId) {
    const total = thousandth(o.totalAmount1000);
    const currency = o.totalCurrencyCode ?? null;
    const head = `🛒 Pesanan WhatsApp${o.itemCount ? `: ${o.itemCount} barang` : ''}${total ? ` · ${money(total, currency)}` : ''}`;
    return { text: [head, o.message].filter(Boolean).join('\n'), meta: o.token ? { waOrder: { orderId: o.orderId, token: o.token, itemCount: o.itemCount ?? null, total, currency } } : {} };
  }
  const p = m.productMessage?.product;
  if (p) {
    const price = thousandth(p.priceAmount1000);
    return { text: [`🛍️ Produk: ${p.title ?? 'tanpa nama'}${price ? ` · ${money(price, p.currencyCode)}` : ''}`, p.url, m.productMessage?.body].filter(Boolean).join('\n'), meta: { waProduct: { id: p.productId ?? null, name: p.title ?? null } } };
  }
  return undefined;
}

/** Seluruh katalog nomor sendiri (maks. 500 produk). */
export async function fetchCatalog(sock: WASocket): Promise<{ items: WaCatalogItem[]; truncated: boolean }> {
  const items = new Map<string, WaCatalogItem>();
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const r = await sock.getCatalog({ jid: jidNormalizedUser(sock.user!.id), limit: 50, cursor });
    for (const p of r.products) items.set(p.id, { id: p.id, name: p.name, description: p.description, rawPrice: p.price, currency: p.currency, retailerId: p.retailerId || null, url: p.url || null, imageUrl: p.imageUrls.original || p.imageUrls.requested || null, hidden: !!p.isHidden });
    if (!r.nextPageCursor || r.nextPageCursor === cursor || !r.products.length) return { items: [...items.values()], truncated: false };
    cursor = r.nextPageCursor;
  }
  return { items: [...items.values()], truncated: true };
}

/** Salin foto produk (URL-nya kedaluwarsa). Hanya host media WhatsApp/Meta — mencegah SSRF. */
export async function saveCatalogImage(raw: string, storage: Pick<Storage, 'put'>) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || !/(^|\.)(whatsapp\.net|fbcdn\.net)$/.test(url.hostname)) throw new Error('Alamat foto tidak dikenal');
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
  const mime = (res.headers.get('content-type') ?? '').split(';')[0]!;
  if (!res.ok || !/^image\/(jpeg|png|webp)$/.test(mime)) throw new Error('Foto tidak dapat diunduh');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 5 * 1024 * 1024) throw new Error('Foto terlalu besar');
  const name = `produk.${mime.split('/')[1]}`;
  const { key, size } = await storage.put(buf, { filename: name, mime });
  return { kind: 'image' as const, key, mime, name, size };
}

/**
 * Baca ulang koleksi `regular` (label) dari awal — hanya atas permintaan pengguna. WhatsApp tidak mengirim ulang label lama
 * ke perangkat yang sudah tertaut. Yang dihapus hanya penanda versi sinkron, bukan kredensial; dikembalikan bila gagal.
 */
export async function rereadLabels(sock: WASocket) {
  const keys = sock.authState.keys;
  const { regular } = await keys.get('app-state-sync-version', ['regular']);
  await keys.set({ 'app-state-sync-version': { regular: null } });
  try {
    await sock.resyncAppState(['regular'], true);
  } catch (err) {
    if (regular) await keys.set({ 'app-state-sync-version': { regular } });
    throw err;
  }
}
