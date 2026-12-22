import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { channels, waAuthKeys } from '@omni/db';
import { decrypt, encrypt } from '@omni/server';
import { requirePerm } from '../auth.ts';
import { HttpError, db, redis, waControlQueue, hintError } from '../context.ts';
import { audit } from '../services/audit.ts';
import { reauth } from './governance.ts';

/**
 * Menautkan nomor TANPA scan QR di server (ADR-0025):
 *  1. Kode tautan 8 karakter (pairing code) — diketik di HP, tidak butuh kamera/QR.
 *  2. Pindah sesi antar-server: nomor yang sudah tertaut (mis. di laptop) diekspor sebagai berkas
 *     terenkripsi lalu diimpor di server — identitas perangkat yang SAMA dipindahkan, bukan disalin.
 * Kami sengaja TIDAK mengambil sesi dari web.whatsapp.com di browser staf (ekstensi): itu mengambil kredensial
 * perangkat lain dan membuat dua klien memakai identitas yang sama.
 */

async function ownWa(workspaceId: string, id: string) {
  const [ch] = await db.select().from(channels).where(and(eq(channels.id, id), eq(channels.workspaceId, workspaceId)));
  if (!ch) throw new HttpError(404, 'Channel tidak ditemukan');
  if (ch.type !== 'wa_baileys') throw new HttpError(400, 'Hanya untuk channel WhatsApp (scan QR)');
  return ch;
}

// ── Format berkas sesi: gzip(JSON) → AES-256-GCM dengan kunci scrypt(passphrase) ──
interface Bundle {
  v: 1;
  kind: 'omni-wa-session';
  createdAt: string;
  rows: number;
  salt: string;
  iv: string;
  tag: string;
  data: string;
}
const scryptKey = (pass: string, salt: Buffer) => scryptSync(pass, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });

function seal(rows: { k: string; v: string }[], passphrase: string): Bundle {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', scryptKey(passphrase, salt), iv);
  const data = Buffer.concat([cipher.update(gzipSync(Buffer.from(JSON.stringify(rows)))), cipher.final()]);
  return { v: 1, kind: 'omni-wa-session', createdAt: new Date().toISOString(), rows: rows.length, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

function open(b: Bundle, passphrase: string): { k: string; v: string }[] {
  if (b?.kind !== 'omni-wa-session' || b.v !== 1) throw new HttpError(400, 'Bukan berkas sesi Omni CRM');
  try {
    const d = createDecipheriv('aes-256-gcm', scryptKey(passphrase, Buffer.from(b.salt, 'base64')), Buffer.from(b.iv, 'base64'));
    d.setAuthTag(Buffer.from(b.tag, 'base64'));
    return JSON.parse(gunzipSync(Buffer.concat([d.update(Buffer.from(b.data, 'base64')), d.final()])).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Passphrase salah atau berkas rusak');
  }
}

async function waitFor(cond: () => Promise<boolean>, ms: number) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

export async function waSessionRoutes(app: FastifyInstance) {
  // ── Kesehatan koneksi ──
  app.get('/channels/:id/health', async (req) => {
    const me = requirePerm(req, 'channels.operate');
    const { id } = req.params as { id: string };
    const ch = await ownWa(me.workspaceId, id);
    const [snap, hist, rebuilds, stalls, owner] = await Promise.all([redis.get(`wa:health:${id}`), redis.lrange(`wa:hist:${id}`, 0, 29), redis.get(`wa:rebuilds:${id}`), redis.get(`wa:stalls:${id}`), redis.get(`wa:owner:${id}`)]);
    const live = snap ? (JSON.parse(snap) as { lastRecvAt: number; updatedAt: number }) : null;
    return {
      live: live && Date.now() - live.updatedAt < 90_000 ? live : null, // null = gateway tidak melapor
      history: hist.map((h) => JSON.parse(h)),
      totals: { rebuilds: Number(rebuilds ?? 0), stalls: Number(stalls ?? 0) },
      owner,
      limits: ch.waLimits,
    };
  });

  /** Rakit ulang socket dari sesi tersimpan — tanpa logout, tanpa scan ulang. */
  app.post('/channels/:id/rebuild', async (req) => {
    const me = requirePerm(req, 'channels.operate');
    const { id } = req.params as { id: string };
    await ownWa(me.workspaceId, id);
    await waControlQueue.add('rebuild', { type: 'rebuild', channelId: id });
    return { ok: true };
  });

  // ── Tautkan dengan kode (tanpa QR) ──
  app.post('/channels/:id/pair', async (req) => {
    const me = requirePerm(req, 'channels.operate');
    const { id } = req.params as { id: string };
    const { phone } = z.object({ phone: z.string().min(8).max(20) }).parse(req.body);
    await ownWa(me.workspaceId, id);
    const digits = phone.replace(/\D/g, '').replace(/^0/, '62');
    if (!/^\d{8,16}$/.test(digits)) throw new HttpError(400, 'Nomor tidak valid (contoh: 0812xxxxxxx)');
    await waControlQueue.add('pair', { type: 'pair', channelId: id, phone: digits });
    return { ok: true };
  });
  app.get('/channels/:id/pair', async (req) => {
    const me = requirePerm(req, 'channels.operate');
    const { id } = req.params as { id: string };
    await ownWa(me.workspaceId, id);
    return { code: await redis.get(`wa:pair:${id}`) };
  });

  // ── Ekspor sesi (pindah server) ──
  app.post('/channels/:id/session/export', async (req, reply) => {
    const me = requirePerm(req, 'channels.session_transfer');
    const { id } = req.params as { id: string };
    const b = z.object({ password: z.string().max(500), passphrase: z.string().min(10, 'Passphrase minimal 10 karakter').max(200) }).parse(req.body);
    await reauth(me, b.password);
    const ch = await ownWa(me.workspaceId, id);
    const creds = await db.select({ n: waAuthKeys.key }).from(waAuthKeys).where(and(eq(waAuthKeys.channelId, id), eq(waAuthKeys.key, 'creds')));
    if (!creds.length) throw hintError(400, 'channel.wa_not_linked', { id }, 'Nomor ini belum tertaut — tidak ada sesi untuk diekspor');
    // Dua server tidak boleh memakai sesi yang sama: hentikan di sini lebih dulu & nonaktifkan
    await waControlQueue.add('stop', { type: 'stop', channelId: id });
    const released = await waitFor(async () => !(await redis.get(`wa:owner:${id}`)), 20_000);
    if (!released) throw new HttpError(503, 'Gateway belum melepas sesi — coba lagi sebentar lagi');
    const rows = await db.select().from(waAuthKeys).where(eq(waAuthKeys.channelId, id));
    const plain = rows.map((r) => ({ k: r.key, v: decrypt(r.value) }));
    const bundle = seal(plain, b.passphrase);
    await db.update(channels).set({ active: false, connStatus: 'disconnected', connDetail: 'Sesi diekspor ke server lain — jangan dihubungkan lagi di sini (dua server dengan sesi sama saling memutus).' }).where(eq(channels.id, id));
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role }, 'wa_session.export', 'channel', id, null, { rows: rows.length, channel: ch.name }, req.ip);
    reply.header('content-type', 'application/json').header('content-disposition', `attachment; filename="sesi-wa-${ch.name.replace(/[^\w-]+/g, '_')}.omniwa"`);
    return bundle;
  });

  // ── Impor sesi ──
  app.post('/channels/:id/session/import', async (req) => {
    const me = requirePerm(req, 'channels.session_transfer');
    const { id } = req.params as { id: string };
    const ch = await ownWa(me.workspaceId, id);
    let text = '';
    const f: Record<string, string> = {};
    for await (const part of req.parts()) {
      if (part.type === 'file') text = (await part.toBuffer()).toString('utf8');
      else f[part.fieldname] = String(part.value);
    }
    if (!text) throw new HttpError(400, 'Pilih berkas .omniwa');
    await reauth(me, f.password);
    if (await redis.get(`wa:owner:${id}`)) throw new HttpError(409, 'Nomor ini sedang berjalan di gateway — putuskan dulu sebelum mengimpor sesi');
    let bundle: Bundle;
    try {
      bundle = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'Berkas tidak valid');
    }
    const rows = open(bundle, f.passphrase ?? '');
    const credsRow = rows.find((r) => r.k === 'creds');
    if (!credsRow) throw new HttpError(400, 'Berkas tidak berisi kredensial sesi');
    let me_: string | undefined;
    try {
      const c = JSON.parse(credsRow.v) as { me?: { id?: string }; registered?: boolean };
      if (!c.registered && !c.me?.id) throw new Error('belum tertaut');
      me_ = c.me?.id?.split(':')[0]?.split('@')[0];
    } catch {
      throw new HttpError(400, 'Kredensial dalam berkas tidak valid');
    }
    await db.transaction(async (tx) => {
      await tx.delete(waAuthKeys).where(eq(waAuthKeys.channelId, id));
      for (let i = 0; i < rows.length; i += 500) {
        await tx.insert(waAuthKeys).values(rows.slice(i, i + 500).map((r) => ({ channelId: id, key: r.k, value: encrypt(r.v) })));
      }
      await tx.update(channels).set({ active: true, connStatus: 'disconnected', connDetail: null, displayIdentifier: me_ ? `+${me_}` : ch.displayIdentifier }).where(eq(channels.id, id));
    });
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role }, 'wa_session.import', 'channel', id, null, { rows: rows.length, number: me_ }, req.ip);
    await waControlQueue.add('start', { type: 'start', channelId: id });
    return { ok: true, number: me_ ? `+${me_}` : null, rows: rows.length };
  });
}
