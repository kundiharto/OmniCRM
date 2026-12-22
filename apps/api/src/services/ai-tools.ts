/**
 * Function Calling AI (Fase 31, ADR-0039): alat yang boleh dipakai Auto-Pilot.
 * Prinsip: (1) semua mati secara bawaan; (2) AI tidak pernah menentukan harga/URL/kunci — hanya memilih alat & argumen;
 * (3) harga, stok, ongkir dihitung ulang server dari katalog/RajaOngkir; (4) alat HTTP hanya yang didaftarkan admin, lewat egress policy;
 * (5) hasil alat adalah data, bukan perintah (dilabeli saat dikembalikan ke model).
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import { egressPolicyOf, loadPolicy, searchProducts } from '@omni/ai';
import { aiHttpTools, conversations, orders, products } from '@omni/db';
import { decrypt, egressRequest } from '@omni/server';
import { createOrder } from '../routes/crm-plus.ts';
import { db, settings } from '../context.ts';
import { loadIntegration } from './integrations-store.ts';
import { createOrderPayment, rupiahText, sendPaymentToCustomer } from './payments.ts';
import { COURIER_CODES, calculateCost, rajaongkirCfg, resolveDestination, type RajaOngkirCfg } from './rajaongkir.ts';
import type { QrislyCfg } from './qrisly.ts';
import { applyOrderShipping, orderWeight } from './shipping.ts';

type Conv = typeof conversations.$inferSelect;
export interface ToolResult { ok: boolean; text: string; handover?: string; /** Kalimat jembatan ke pelanggan bila alat memaksa handover */ handoverReply?: string }

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v: unknown, lo: number, hi: number, d: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

/** `shippingBlock` = alasan nyata cek_ongkir tidak tersedia (null bila siap) — dipakai pesan eskalasi, bukan tebakan. */
export async function toolCatalog(workspaceId: string): Promise<{ prompt: string; names: Set<string>; shippingBlock: string | null }> {
  const [enabled, ship, create, pay, http] = await Promise.all(['aitools.enabled', 'aitools.shipping', 'aitools.createOrder', 'aitools.sendPayment', 'aitools.http'].map((k) => settings.get<boolean>(workspaceId, k)));
  const names = new Set<string>();
  if (!enabled) return { prompt: '', names, shippingBlock: 'alat AI (Function Calling) belum diaktifkan — Pengaturan → Alat AI' };
  const lines: string[] = [];
  const ro = ship || create ? await loadIntegration<RajaOngkirCfg>(workspaceId, 'rajaongkir') : null;
  let shippingBlock: string | null = null;
  if (ship && ro?.apiKey && ro.originId) {
    names.add('cek_ongkir');
    lines.push('- cek_ongkir {"tujuan":"kecamatan/kota/kode pos tujuan (boleh alamat lengkap)","berat_kg":3 (berat paket; ATAU "produk":[{"nama":"…","jumlah":1}] bila pelanggan menyebut produk),"kurir":"opsional: jne|sicepat|jnt|…"} — hitung ongkir; TIDAK butuh produk, cukup berat + tujuan. Hasilnya memuat daftar layanan, atau meminta data yang kurang.');
  } else shippingBlock = !ship ? 'alat cek ongkir dimatikan — Pengaturan → Alat AI' : !ro?.apiKey ? 'RajaOngkir/Komerce belum dikonfigurasi — Pengaturan → Integrasi' : 'asal pengiriman RajaOngkir belum diatur — Pengaturan → Integrasi';
  if (create) {
    names.add('buat_pesanan');
    lines.push('- buat_pesanan {"items":[{"produk":"nama produk persis dari katalog","jumlah":1}],"tujuan_id":123,"tujuan_label":"…","kurir":"jne","layanan":"REG"} — buat pesanan dari katalog; tujuan_id/kurir/layanan opsional (isi bila pelanggan sudah memilih ongkir dari hasil cek_ongkir). Panggil HANYA setelah pelanggan jelas setuju memesan dan produk/jumlah pasti.');
  }
  const qr = pay ? await loadIntegration<QrislyCfg>(workspaceId, 'qrisly') : null;
  if (pay && qr?.apiKey && qr.qrisId) {
    names.add('kirim_qris');
    lines.push('- kirim_qris {} — buat & kirim QRIS pembayaran untuk pesanan terakhir yang belum dibayar di percakapan ini. Panggil setelah pesanan dibuat dan pelanggan siap membayar.');
  }
  if (http) {
    const custom = await db.select().from(aiHttpTools).where(and(eq(aiHttpTools.workspaceId, workspaceId), eq(aiHttpTools.active, true)));
    for (const t of custom) {
      names.add(`http_${t.name}`);
      lines.push(`- http_${t.name} {${t.params.map((p) => `"${p.name}":${p.type === 'number' ? 'angka' : 'teks'}${p.required ? '' : ' (opsional)'}`).join(',')}} — ${t.description}`);
    }
  }
  return { prompt: lines.join('\n'), names, shippingBlock };
}

async function resolveItems(workspaceId: string, raw: unknown) {
  const arr = Array.isArray(raw) ? raw.slice(0, 10) : [];
  const out: { productId: string; qty: number; name: string; price: number }[] = [];
  for (const r of arr) {
    const name = str((r as Record<string, unknown>)?.produk ?? (r as Record<string, unknown>)?.nama, 120);
    const qty = int((r as Record<string, unknown>)?.jumlah, 1, 50, 1);
    if (!name) continue;
    const hits = await searchProducts(workspaceId, name, 3);
    const lower = name.toLowerCase();
    const hit = hits.find((h) => h.name.toLowerCase() === lower) ?? (hits.length === 1 ? hits[0] : undefined);
    if (!hit) throw new Error(hits.length ? `Produk "${name}" ambigu: ${hits.map((h) => h.name).join(' / ')}` : `Produk "${name}" tidak ada di katalog`);
    if (hit.price <= 0) throw new Error(`Harga produk "${hit.name}" belum diatur`);
    if (hit.stock != null && hit.stock < qty) throw new Error(`Stok "${hit.name}" tersisa ${hit.stock}`);
    const [p] = await db.select({ active: products.active }).from(products).where(eq(products.id, hit.id));
    if (!p?.active) throw new Error(`Produk "${hit.name}" tidak aktif`);
    out.push({ productId: hit.id, qty, name: hit.name, price: hit.price });
  }
  if (!out.length) throw new Error('Tidak ada item pesanan');
  return out;
}


/** Panggil alat HTTP terdaftar (dipakai AI dan tombol Uji admin). Argumen divalidasi menurut skema alat. */
export async function callHttpTool(ws: string, t: typeof aiHttpTools.$inferSelect, args: Record<string, unknown>): Promise<ToolResult> {
  const vals: Record<string, string> = {};
  for (const p of t.params) {
    const v = args[p.name];
    if ((v === undefined || v === '') && p.required) return { ok: false, text: `Argumen wajib "${p.name}" belum ada. Tanyakan ke pelanggan.` };
    if (v !== undefined) vals[p.name] = p.type === 'number' ? String(Number(v)) : String(v).slice(0, 200);
    if (p.type === 'number' && vals[p.name] === 'NaN') return { ok: false, text: `Argumen "${p.name}" harus angka.` };
  }
  const url = t.url.replace(/\{(\w+)\}/g, (_m, k: string) => encodeURIComponent(vals[k] ?? ''));
  const headers = t.headersEncrypted ? (JSON.parse(decrypt(t.headersEncrypted)) as Record<string, string>) : {};
  const policy = egressPolicyOf(await loadPolicy(ws));
  const res = await egressRequest(url, { method: t.method, headers: { accept: 'application/json, text/plain', ...(t.method === 'POST' ? { 'content-type': 'application/json' } : {}), ...headers }, body: t.method === 'POST' ? JSON.stringify(vals) : undefined, timeoutMs: 10_000, policy });
  const text = res.body.toString('utf8').slice(0, 3000);
  return { ok: res.status < 400, text: `Respons ${res.status}: ${text}` };
}

export async function runTool(conv: Conv, name: string, args: Record<string, unknown>, allowed: Set<string>): Promise<ToolResult> {
  if (!allowed.has(name)) return { ok: false, text: `Alat "${name}" tidak tersedia.` };
  const ws = conv.workspaceId;
  try {
    if (name === 'cek_ongkir') {
      const cfg = await rajaongkirCfg(ws);
      // Ongkir = intent mandiri: cukup berat + tujuan. Data kurang → satu pertanyaan klarifikasi (bukan handover).
      const q = str(args.tujuan ?? args.alamat, 200);
      if (q.length < 3) return { ok: false, text: 'Tujuan belum diketahui. Tanyakan SATU hal saja ke pelanggan: kecamatan/kota atau kode pos tujuan pengiriman.' };
      let weight = 0;
      const kg = Number(String(args.berat_kg ?? '').replace(',', '.'));
      const gr = Number(args.berat_gram ?? args.berat_g);
      if (Number.isFinite(kg) && kg > 0) weight = Math.round(kg * 1000);
      else if (Number.isFinite(gr) && gr > 0) weight = Math.round(gr);
      if (weight > 100_000) return { ok: false, text: 'Berat melebihi 100 kg; ongkir kargo dihitung staf. Beri tahu pelanggan bahwa staf akan membantu.' };
      if (!weight && Array.isArray(args.produk)) {
        for (const r of args.produk.slice(0, 10)) {
          const nm = str((r as Record<string, unknown>).produk ?? (r as Record<string, unknown>).nama, 100);
          const hit = nm ? (await searchProducts(ws, nm, 1))[0] : undefined;
          if (!hit) continue;
          const [p] = await db.select({ w: products.weightGrams }).from(products).where(eq(products.id, hit.id));
          weight += int((r as Record<string, unknown>).jumlah, 1, 50, 1) * (p?.w ?? cfg.defaultWeightGram);
        }
      }
      if (!weight) {
        const [lastOrder] = await db.select({ id: orders.id }).from(orders).where(and(eq(orders.conversationId, conv.id), inArray(orders.status, ['draft', 'confirmed']))).orderBy(desc(orders.createdAt)).limit(1);
        if (lastOrder) weight = await orderWeight(lastOrder.id, cfg.defaultWeightGram);
      }
      const dr = await resolveDestination(cfg, q);
      if (!dr.ok) {
        if (dr.reason === 'ambiguous') return { ok: false, text: `Tujuan "${q.slice(0, 60)}" cocok dengan beberapa kota: ${dr.options.join(' | ')}. Tanyakan SATU hal: kota/kecamatan yang mana.` };
        return { ok: false, text: `Tujuan "${q.slice(0, 60)}" tidak ditemukan. Tanyakan SATU hal: kecamatan dan kota (atau kode pos) yang lebih jelas.` };
      }
      if (!weight) return { ok: false, text: `Tujuan ${dr.dest.label} sudah ketemu, tetapi berat paket belum diketahui. Tanyakan SATU hal saja ke pelanggan: perkiraan berat (kg) atau produk yang dibeli.` };
      const top = dr.dest;
      const kurir = str(args.kurir, 12).toLowerCase();
      const opts = await calculateCost(cfg, { destinationId: top.id, weightGram: weight, couriers: kurir && COURIER_CODES.has(kurir) ? [kurir] : undefined });
      if (!opts.length) return { ok: false, text: 'Tidak ada layanan kurir untuk tujuan ini.' };
      return { ok: true, text: `Tujuan: ${top.label} (tujuan_id=${top.id}), berat ${weight} gram.${dr.approx ? ' (Perkiraan tingkat kota; ongkir final bisa sedikit berbeda menurut kecamatan/kode pos.)' : ''}\nPilihan ongkir (termurah dulu):\n${opts.slice(0, 5).map((o) => `- ${o.courierName} ${o.service} (kurir=${o.courier}, layanan=${o.service}): ${rupiahText(o.cost)}${o.etd ? `, estimasi ${o.etd}` : ''}`).join('\n')}` };
    }
    if (name === 'buat_pesanan') {
      const items = await resolveItems(ws, args.items);
      const subtotal = items.reduce((a, i) => a + i.price * i.qty, 0);
      const cap = await settings.get<number>(ws, 'aitools.maxOrderValue');
      if (subtotal > cap) return { ok: false, text: `Nilai pesanan ${rupiahText(subtotal)} melebihi batas pembuatan otomatis. Beri tahu pelanggan bahwa staf akan memprosesnya.`, handover: `Pesanan ${rupiahText(subtotal)} melebihi batas AI` };
      let o = await createOrder({ workspaceId: ws, id: null }, { contactId: conv.contactId, conversationId: conv.id, items: items.map((i) => ({ productId: i.productId, qty: i.qty })), status: 'confirmed', notes: 'Dibuat otomatis oleh AI dari percakapan' } as never);
      let ship = '';
      const dest = int(args.tujuan_id, 1, 1e9, 0);
      const courier = str(args.kurir, 12).toLowerCase();
      const service = str(args.layanan, 40);
      if (dest && courier && service) {
        try {
          o = await applyOrderShipping(ws, o.id, { destinationId: dest, destinationLabel: str(args.tujuan_label, 200) || `ID ${dest}`, courier, service });
          ship = `, ongkir ${rupiahText(o.shipping)} (${courier.toUpperCase()} ${service})`;
        } catch (err) {
          ship = `, ongkir BELUM terpasang (${(err as Error).message})`;
        }
      }
      return { ok: true, text: `Pesanan ${o.number} dibuat: ${items.map((i) => `${i.qty}× ${i.name} @${rupiahText(i.price)}`).join('; ')}${ship}. Total ${rupiahText(o.total)}. Status: menunggu pembayaran.` };
    }
    if (name === 'kirim_qris') {
      const [o] = await db.select().from(orders).where(and(eq(orders.conversationId, conv.id), inArray(orders.status, ['draft', 'confirmed']))).orderBy(desc(orders.createdAt)).limit(1);
      if (!o) return { ok: false, text: 'Belum ada pesanan yang menunggu pembayaran di percakapan ini.' };
      if (o.total < 1000) return { ok: false, text: 'Total pesanan di bawah Rp1.000, tidak bisa dibuatkan QRIS.' };
      const { payment } = await createOrderPayment(ws, o.id);
      await sendPaymentToCustomer(payment.id, { type: 'ai' });
      return { ok: true, text: `QRIS untuk pesanan ${o.number} sebesar ${rupiahText(payment.amount)} sudah dikirim ke pelanggan. Cukup beri tahu pelanggan untuk memindai QR di atas; pesanan diproses otomatis setelah bayar.` };
    }
    if (name.startsWith('http_')) {
      const [t] = await db.select().from(aiHttpTools).where(and(eq(aiHttpTools.workspaceId, ws), eq(aiHttpTools.name, name.slice(5)), eq(aiHttpTools.active, true)));
      if (!t) return { ok: false, text: 'Alat tidak ditemukan.' };
      return await callHttpTool(ws, t, args);
    }
    return { ok: false, text: 'Alat tidak dikenal.' };
  } catch (err) {
    const msg = (err as Error).message.slice(0, 200);
    // Cek ongkir gagal di sisi sistem (API/konfigurasi) → serahkan dengan alasan yang sebenarnya, jangan "harga/stok tanpa data"
    if (name === 'cek_ongkir') return { ok: false, text: `Gagal: ${msg}`, handover: `Alat cek ongkir gagal (${msg}) — hitung ongkir manual`, handoverReply: 'Mohon maaf kak, ongkirnya kami hitungkan dulu bersama tim ya, mohon ditunggu sebentar 🙏' };
    return { ok: false, text: `Gagal: ${msg}` };
  }
}
