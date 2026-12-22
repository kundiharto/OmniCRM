import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { channels, conversations, messages, products, tags, waLabelChats, waLabels } from '@omni/db';
import { WS, orderPriceDivisor, type Attachment, type WaCatalogItem, type WaOrderDetails, type WaOrderMeta } from '@omni/shared';
import { loadAccessibleConversation, requirePerm, visibleChannelIds, type AuthUser } from '../auth.ts';
import { HttpError, db, isUniqueViolation, log, redis, settings } from '../context.ts';
import { emitToChannel } from '../realtime.ts';
import { audit } from '../services/audit.ts';
import { messageView } from '../views.ts';
import { createOrder } from './crm-plus.ts';
import { waOp } from './whatsapp.ts';

const idOf = (p: unknown) => z.object({ id: z.string().uuid() }).parse(p).id;

async function ownWa(me: AuthUser, id: string) {
  const [ch] = (await visibleChannelIds(me)).includes(id) ? await db.select().from(channels).where(and(eq(channels.id, id), eq(channels.workspaceId, me.workspaceId))) : [];
  if (!ch) throw new HttpError(404, 'Channel tidak ditemukan');
  if (ch.type !== 'wa_baileys') throw new HttpError(400, 'Hanya untuk channel WhatsApp (scan QR)');
  return ch;
}

type Catalog = { items: WaCatalogItem[]; truncated: boolean };
const catalogKey = (id: string) => `wa:catalog:${id}`;
async function loadCatalog(channelId: string, fresh: boolean): Promise<Catalog> {
  const hit = fresh ? null : await redis.get(catalogKey(channelId));
  if (hit) return JSON.parse(hit);
  const c = await waOp<Catalog>(channelId, 'catalog', {}, 90_000);
  await redis.set(catalogKey(channelId), JSON.stringify(c), 'EX', 900);
  return c;
}

/** Keranjang WhatsApp → pesanan draft. Sekali per pesan; harga yang satuannya tidak pasti ditolak, bukan ditebak. */
export async function orderFromMessage(me: { workspaceId: string; id: string }, m: typeof messages.$inferSelect, details: (wo: WaOrderMeta) => Promise<WaOrderDetails>, ip?: string) {
  const wo = m.meta.waOrder as WaOrderMeta | undefined;
  if (!wo) throw new HttpError(400, 'Pesan ini bukan pesanan WhatsApp');
  if (wo.crmOrderId) throw new HttpError(409, `Sudah dibuat sebagai ${wo.crmOrderNumber}`);
  const lock = `wa:order:${m.id}`;
  if (!(await redis.set(lock, '1', 'EX', 60, 'NX'))) throw new HttpError(409, 'Pesanan sedang dibuat');
  try {
    const [now] = await db.select({ meta: messages.meta }).from(messages).where(eq(messages.id, m.id)); // klik ganda: baca ulang setelah kunci
    if ((now?.meta.waOrder as WaOrderMeta | undefined)?.crmOrderId) throw new HttpError(409, 'Pesanan sudah dibuat');
    const d = await details(wo);
    if (!d.products.length) throw new HttpError(502, 'WhatsApp tidak mengirim isi pesanan. Buat pesanan secara manual.');
    if (d.currency && d.currency !== 'IDR') throw new HttpError(400, `Pesanan memakai mata uang ${d.currency}. Buat pesanan secara manual.`);
    const divisor = orderPriceDivisor(d.total, wo.total);
    if (!divisor) throw new HttpError(422, 'Harga pesanan tidak bisa dipastikan. Buat pesanan secara manual.');
    const known = await db.select({ id: products.id, wa: products.waProductId }).from(products).where(and(eq(products.workspaceId, me.workspaceId), inArray(products.waProductId, d.products.map((p) => p.id))));
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, m.conversationId));
    const o = await createOrder(me, {
      contactId: conv!.contactId, conversationId: conv!.id, status: 'draft', source: 'chat', notes: `Dari keranjang WhatsApp #${wo.orderId}`,
      items: d.products.map((p) => ({ productId: known.find((k) => k.wa === p.id)?.id, name: p.name, price: Math.round(p.price / divisor), qty: Math.max(1, p.quantity) })),
    });
    await db.update(messages).set({ meta: { ...m.meta, waOrder: { ...wo, crmOrderId: o.id, crmOrderNumber: o.number } } }).where(eq(messages.id, m.id));
    await audit(me, 'order.from_whatsapp', 'order', o.id, null, { number: o.number }, ip);
    emitToChannel(m.workspaceId, m.channelId, WS.messageChanged, await messageView(m.id));
    return { id: o.id, number: o.number };
  } finally {
    await redis.del(lock);
  }
}

/** Label, katalog, dan pesanan WhatsApp Business (ADR-0048). */
export async function waBusinessRoutes(app: FastifyInstance) {
  // ── Label ↔ tag ──
  app.get('/channels/:id/labels', async (req) => {
    const me = requirePerm(req, 'channels.wa_manage');
    const ch = await ownWa(me, idOf(req.params));
    const [labels, mode] = await Promise.all([
      db
        .select({
          labelId: waLabels.labelId, name: waLabels.name, tagId: waLabels.tagId, tagName: tags.name,
          chats: sql<number>`(select count(*)::int from ${waLabelChats} c where c.channel_id = ${waLabels.channelId} and c.label_id = ${waLabels.labelId} and c.labeled)`,
        })
        .from(waLabels)
        .leftJoin(tags, eq(tags.id, waLabels.tagId))
        .where(and(eq(waLabels.channelId, ch.id), eq(waLabels.deleted, false)))
        .orderBy(asc(waLabels.name)),
      settings.get<string>(me.workspaceId, 'walabel.mode'),
    ]);
    return { labels, mode };
  });

  app.patch('/channels/:id/labels/:labelId', async (req) => {
    const me = requirePerm(req, 'channels.wa_manage');
    const ch = await ownWa(me, idOf(req.params));
    const { labelId } = z.object({ labelId: z.string().max(40) }).parse(req.params);
    const { tagId } = z.object({ tagId: z.string().uuid().nullable() }).parse(req.body);
    if (tagId && !(await db.select({ id: tags.id }).from(tags).where(and(eq(tags.id, tagId), eq(tags.workspaceId, me.workspaceId)))).length) throw new HttpError(404, 'Tag tidak ditemukan');
    const where = and(eq(waLabels.channelId, ch.id), eq(waLabels.labelId, labelId));
    const [old] = await db.select().from(waLabels).where(where);
    if (!old) throw new HttpError(404, 'Label tidak ditemukan');
    if (old.tagId === tagId) return { ok: true };
    try {
      await db.transaction(async (tx) => {
        await tx.update(waLabels).set({ tagId, autoLink: false, updatedAt: new Date() }).where(where);
        // Pasangan baru: chat yang sudah berlabel diterapkan ulang ke tag baru; tag lama di kontak dibiarkan
        await tx.update(waLabelChats).set({ applied: false }).where(and(eq(waLabelChats.channelId, ch.id), eq(waLabelChats.labelId, labelId)));
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'Tag ini sudah dipasangkan dengan label lain');
      throw err;
    }
    await audit(me, 'wa_label.link', 'channel', ch.id, null, { labelId, from: old.tagId, to: tagId }, req.ip);
    return { ok: true };
  });

  app.post('/channels/:id/labels/reread', async (req) => {
    const me = requirePerm(req, 'channels.wa_manage');
    const ch = await ownWa(me, idOf(req.params));
    if (!(await redis.set(`wa:label:reread:${ch.id}`, '1', 'EX', 600, 'NX'))) throw new HttpError(429, 'Label baru saja dibaca ulang. Coba lagi dalam 10 menit.');
    await audit(me, 'wa_label.reread', 'channel', ch.id, null, undefined, req.ip);
    await waOp(ch.id, 'labelsReread', {}, 60_000);
    return { ok: true };
  });

  // ── Katalog → produk ──
  app.get('/channels/:id/catalog', async (req) => {
    const me = requirePerm(req, 'catalog.manage');
    const ch = await ownWa(me, idOf(req.params));
    const { refresh } = z.object({ refresh: z.enum(['1']).optional() }).parse(req.query);
    const { items, truncated } = await loadCatalog(ch.id, refresh === '1');
    const skus = items.map((i) => i.retailerId).filter((s): s is string => !!s);
    const existing = items.length ? await db.select({ id: products.id, name: products.name, price: products.price, sku: products.sku, wa: products.waProductId }).from(products).where(and(eq(products.workspaceId, me.workspaceId), or(inArray(products.waProductId, items.map((i) => i.id)), skus.length ? inArray(products.sku, skus) : undefined))) : [];
    return { truncated, items: items.map(({ imageUrl, ...i }) => ({ ...i, hasImage: !!imageUrl, product: existing.find((e) => e.wa === i.id) ?? existing.find((e) => !e.wa && i.retailerId && e.sku === i.retailerId) ?? null })) };
  });

  /** Impor produk terpilih. `divisor` dipilih pengguna dari pratinjau karena satuan harga WhatsApp tidak didokumentasikan. */
  app.post('/channels/:id/catalog/import', async (req) => {
    const me = requirePerm(req, 'catalog.manage');
    const ch = await ownWa(me, idOf(req.params));
    const b = z.object({ ids: z.array(z.string().max(80)).min(1).max(50), divisor: z.union([z.literal(1), z.literal(1000)]), updateExisting: z.boolean().default(false) }).parse(req.body);
    const { items } = await loadCatalog(ch.id, false);
    const r = { created: 0, updated: 0, linked: 0, failed: [] as string[] };
    for (const it of items.filter((i) => b.ids.includes(i.id))) {
      try {
        const price = Math.round(it.rawPrice / b.divisor);
        const [ex] = await db.select().from(products).where(and(eq(products.workspaceId, me.workspaceId), or(eq(products.waProductId, it.id), it.retailerId ? eq(products.sku, it.retailerId) : undefined))).orderBy(sql`${products.waProductId} is null`).limit(1);
        if (ex) {
          if (ex.waProductId && ex.waProductId !== it.id) throw new Error('SKU sudah terhubung ke produk WhatsApp lain');
          await db.update(products).set({ waProductId: it.id, ...(b.updateExisting ? { name: it.name || ex.name, price, description: it.description || ex.description, updatedAt: new Date() } : {}) }).where(eq(products.id, ex.id));
          if (b.updateExisting) r.updated++; else r.linked++;
          continue;
        }
        const image = it.imageUrl ? await waOp<Attachment>(ch.id, 'catalogImage', { url: it.imageUrl }).catch((err) => (log.info({ err: (err as Error).message }, 'foto katalog dilewati'), null)) : null;
        await db.insert(products).values({ workspaceId: me.workspaceId, name: it.name || 'Tanpa nama', sku: it.retailerId, price, currency: it.currency || 'IDR', description: it.description || null, images: image ? [image] : [], waProductId: it.id, active: !it.hidden });
        r.created++;
      } catch (err) {
        r.failed.push(it.name);
        log.warn({ err: (err as Error).message }, 'impor produk WhatsApp gagal');
      }
    }
    await audit(me, 'catalog.wa_import', 'channel', ch.id, null, { created: r.created, updated: r.updated, linked: r.linked, failed: r.failed.length }, req.ip);
    return r;
  });

  // ── Pesanan WhatsApp → pesanan CRM (draft) ──
  app.post('/messages/:id/wa-order', async (req) => {
    const me = requirePerm(req, 'orders.create');
    const id = idOf(req.params);
    const [m] = await db.select().from(messages).where(and(eq(messages.id, id), eq(messages.workspaceId, me.workspaceId)));
    if (!m) throw new HttpError(404, 'Pesan tidak ditemukan');
    await loadAccessibleConversation(me, m.conversationId);
    return orderFromMessage(me, m, (wo) => waOp<WaOrderDetails>(m.channelId, 'orderDetails', { orderId: wo.orderId, token: wo.token }), req.ip);
  });
}
