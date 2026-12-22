/** Ongkir pesanan: berat dari item + pilihan kurir, harga SELALU dihitung ulang di server (Fase 31). */
import { eq, inArray } from 'drizzle-orm';
import { orderItems, orders, products } from '@omni/db';
import { HttpError, db } from '../context.ts';
import { calculateCost, rajaongkirCfg } from './rajaongkir.ts';

export async function orderWeight(orderId: string, defaultGram: number) {
  const items = await db.select({ qty: orderItems.qty, productId: orderItems.productId }).from(orderItems).where(eq(orderItems.orderId, orderId));
  const ids = [...new Set(items.map((i) => i.productId).filter((x): x is string => !!x))];
  const w = ids.length ? await db.select({ id: products.id, w: products.weightGrams }).from(products).where(inArray(products.id, ids)) : [];
  const map = new Map(w.map((x) => [x.id, x.w]));
  return Math.max(1, items.reduce((a, i) => a + i.qty * ((i.productId && map.get(i.productId)) || defaultGram), 0));
}

export async function applyOrderShipping(workspaceId: string, orderId: string, b: { destinationId: number; destinationLabel: string; courier: string; service: string }) {
  const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!o || o.workspaceId !== workspaceId) throw new HttpError(404, 'Pesanan tidak ditemukan');
  if (!['draft', 'confirmed'].includes(o.status)) throw new HttpError(400, 'Ongkir hanya bisa diubah sebelum pesanan dibayar');
  const cfg = await rajaongkirCfg(workspaceId);
  const weightGram = await orderWeight(o.id, cfg.defaultWeightGram);
  const opt = (await calculateCost(cfg, { destinationId: b.destinationId, weightGram, couriers: [b.courier] })).find((x) => x.courier === b.courier && x.service === b.service);
  if (!opt) throw new HttpError(400, 'Layanan kurir tidak tersedia untuk tujuan ini');
  const total = Math.max(0, o.subtotal - o.discount + opt.cost);
  const [row] = await db.update(orders).set({ shipping: opt.cost, total, shippingInfo: { courier: opt.courier, service: opt.service, etd: opt.etd, cost: opt.cost, destinationId: b.destinationId, destinationLabel: b.destinationLabel, weightGram }, updatedAt: new Date() }).where(eq(orders.id, o.id)).returning();
  return row!;
}
