/**
 * Konversi ke platform iklan (Fase 31): Meta Conversions API & TikTok Events API.
 * Opt-in per platform (butuh kredensial + saklar aktif); data pribadi di-hash SHA-256 sebelum keluar; dedup lewat event_id;
 * setiap upaya dicatat di `ad_conversions`. Gagal kirim TIDAK pernah menggagalkan alur pesanan/chat.
 * CATATAN: format payload mengikuti dokumentasi publik yang kami ketahui; WAJIB diverifikasi dengan "Kirim event uji" memakai kode uji dari akun iklan.
 */
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { adConversions, contacts, type FirstTouch } from '@omni/db';
import { db, log } from '../context.ts';
import { devBaseUrl, loadIntegration } from './integrations-store.ts';

export interface MetaAdsCfg { baseUrl?: string; accessToken: string; datasetId: string; wabaId?: string; apiVersion?: string; testEventCode?: string; enabled: boolean }
export interface TiktokAdsCfg { baseUrl?: string; accessToken: string; eventSourceId: string; testEventCode?: string; enabled: boolean }
export type ConversionKind = 'lead' | 'purchase';

const metaBase = (o?: string) => (devBaseUrl(o) ?? 'https://graph.facebook.com').replace(/\/$/, '');
const tiktokBase = (o?: string) => (devBaseUrl(o) ?? 'https://business-api.tiktok.com').replace(/\/$/, '');
export const sha256 = (v: string) => createHash('sha256').update(v.trim().toLowerCase()).digest('hex');
const digits = (p?: string | null) => (p ?? '').replace(/\D/g, '');

export interface Subject { contactId: string; phone: string | null; email: string | null; firstTouch: FirstTouch | null }
export const metaEvent = (kind: ConversionKind) => (kind === 'purchase' ? 'Purchase' : 'Lead');
export const tiktokEvent = (kind: ConversionKind) => (kind === 'purchase' ? 'CompletePayment' : 'SubmitForm');

/** Murni: payload Meta CAPI. Klik iklan CTWA → business_messaging; selain itu `chat` dengan identitas ter-hash. */
export function buildMetaPayload(cfg: MetaAdsCfg, kind: ConversionKind, s: Subject, eventId: string, value?: number, now = Math.floor(Date.now() / 1000)) {
  const ctwa = s.firstTouch?.type === 'ctwa' ? s.firstTouch.ctwaClid : undefined;
  const user_data: Record<string, unknown> = { external_id: [sha256(s.contactId)] };
  const ph = digits(s.phone);
  if (ph) user_data.ph = [sha256(ph)];
  if (s.email) user_data.em = [sha256(s.email)];
  const bm = !!(ctwa && cfg.wabaId);
  if (bm) { user_data.ctwa_clid = ctwa; user_data.whatsapp_business_account_id = cfg.wabaId; }
  const ev: Record<string, unknown> = { event_name: metaEvent(kind), event_time: now, event_id: eventId, action_source: bm ? 'business_messaging' : 'chat', ...(bm ? { messaging_channel: 'whatsapp' } : {}), user_data };
  if (kind === 'purchase' && value != null) ev.custom_data = { currency: 'IDR', value };
  return { data: [ev], ...(cfg.testEventCode ? { test_event_code: cfg.testEventCode } : {}) };
}

export function buildTiktokPayload(cfg: TiktokAdsCfg, kind: ConversionKind, s: Subject, eventId: string, value?: number, now = Math.floor(Date.now() / 1000)) {
  const user: Record<string, unknown> = { external_id: sha256(s.contactId) };
  const ph = digits(s.phone);
  if (ph) user.phone_number = sha256(`+${ph}`);
  if (s.email) user.email = sha256(s.email);
  const ev: Record<string, unknown> = { event: tiktokEvent(kind), event_time: now, event_id: eventId, user, ...(kind === 'purchase' && value != null ? { properties: { currency: 'IDR', value } } : {}) };
  return { event_source: 'crm', event_source_id: cfg.eventSourceId, data: [ev], ...(cfg.testEventCode ? { test_event_code: cfg.testEventCode } : {}) };
}

async function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(12_000) });
  const text = await res.text();
  return { status: res.status, ok: res.ok, text: text.slice(0, 300) };
}

async function record(workspaceId: string, platform: 'meta' | 'tiktok', eventName: string, eventId: string, contactId: string | null, orderId: string | null, value: number | null, status: string, httpStatus: number | null, error: string | null) {
  await db.insert(adConversions).values({ workspaceId, platform, eventName, eventId, contactId, orderId, value, status, httpStatus, error }).onConflictDoUpdate({ target: [adConversions.workspaceId, adConversions.platform, adConversions.eventId], set: { status, httpStatus, error, createdAt: new Date() } });
}

/** Kirim konversi ke semua platform yang aktif. Tidak melempar. Mengembalikan ringkasan per platform. */
export async function sendConversion(workspaceId: string, kind: ConversionKind, o: { contactId: string; orderId?: string; value?: number }): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  try {
    const [meta, tt] = await Promise.all([loadIntegration<MetaAdsCfg>(workspaceId, 'meta_ads'), loadIntegration<TiktokAdsCfg>(workspaceId, 'tiktok_ads')]);
    if (!meta?.enabled && !tt?.enabled) return out;
    const [c] = await db.select({ phone: contacts.phone, email: contacts.email, firstTouch: contacts.firstTouch }).from(contacts).where(eq(contacts.id, o.contactId));
    if (!c) return out;
    const subject: Subject = { contactId: o.contactId, ...c };
    const eventId = kind === 'purchase' ? `purchase:${o.orderId ?? o.contactId}` : `lead:${o.contactId}`;
    const dup = async (platform: string) => (await db.select({ s: adConversions.status }).from(adConversions).where(and(eq(adConversions.workspaceId, workspaceId), eq(adConversions.platform, platform), eq(adConversions.eventId, eventId))))[0]?.s === 'sent';
    if (meta?.enabled && meta.accessToken && meta.datasetId) {
      if (await dup('meta')) out.meta = 'sudah terkirim';
      else {
        try {
          const r = await post(`${metaBase(meta.baseUrl)}/${meta.apiVersion ?? 'v21.0'}/${encodeURIComponent(meta.datasetId)}/events?access_token=${encodeURIComponent(meta.accessToken)}`, buildMetaPayload(meta, kind, subject, eventId, o.value));
          await record(workspaceId, 'meta', metaEvent(kind), eventId, o.contactId, o.orderId ?? null, o.value ?? null, r.ok ? 'sent' : 'error', r.status, r.ok ? null : r.text.replace(meta.accessToken, '***'));
          out.meta = r.ok ? 'terkirim' : `gagal (${r.status})`;
        } catch (err) {
          await record(workspaceId, 'meta', metaEvent(kind), eventId, o.contactId, o.orderId ?? null, o.value ?? null, 'error', null, (err as Error).message.slice(0, 200));
          out.meta = 'gagal';
        }
      }
    }
    if (tt?.enabled && tt.accessToken && tt.eventSourceId) {
      if (await dup('tiktok')) out.tiktok = 'sudah terkirim';
      else {
        try {
          const r = await post(`${tiktokBase(tt.baseUrl)}/open_api/v1.3/event/track/`, buildTiktokPayload(tt, kind, subject, eventId, o.value), { 'Access-Token': tt.accessToken });
          const okBody = r.ok && !/"code"\s*:\s*(?!0\b)\d+/.test(r.text);
          await record(workspaceId, 'tiktok', tiktokEvent(kind), eventId, o.contactId, o.orderId ?? null, o.value ?? null, okBody ? 'sent' : 'error', r.status, okBody ? null : r.text.replace(tt.accessToken, '***'));
          out.tiktok = okBody ? 'terkirim' : `gagal (${r.status})`;
        } catch (err) {
          await record(workspaceId, 'tiktok', tiktokEvent(kind), eventId, o.contactId, o.orderId ?? null, o.value ?? null, 'error', null, (err as Error).message.slice(0, 200));
          out.tiktok = 'gagal';
        }
      }
    }
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'pengiriman konversi iklan gagal');
  }
  return out;
}

/** Event uji (tidak dihitung sebagai konversi nyata bila kode uji diisi di akun iklan). */
export async function sendTestEvent(workspaceId: string, platform: 'meta' | 'tiktok', contactId: string) {
  const [c] = await db.select({ phone: contacts.phone, email: contacts.email, firstTouch: contacts.firstTouch }).from(contacts).where(eq(contacts.id, contactId));
  const subject: Subject = { contactId, phone: c?.phone ?? null, email: c?.email ?? null, firstTouch: c?.firstTouch ?? null };
  const eventId = `test:${Date.now()}`;
  if (platform === 'meta') {
    const cfg = await loadIntegration<MetaAdsCfg>(workspaceId, 'meta_ads');
    if (!cfg?.accessToken || !cfg.datasetId) return { ok: false, message: 'Meta Ads belum dikonfigurasi' };
    const r = await post(`${metaBase(cfg.baseUrl)}/${cfg.apiVersion ?? 'v21.0'}/${encodeURIComponent(cfg.datasetId)}/events?access_token=${encodeURIComponent(cfg.accessToken)}`, buildMetaPayload(cfg, 'lead', subject, eventId));
    await record(workspaceId, 'meta', 'Lead', eventId, null, null, null, 'test', r.status, r.ok ? null : r.text.replace(cfg.accessToken, '***'));
    return { ok: r.ok, message: r.ok ? 'Event uji diterima Meta' : `Meta menolak (${r.status}): ${r.text.replace(cfg.accessToken, '***')}` };
  }
  const cfg = await loadIntegration<TiktokAdsCfg>(workspaceId, 'tiktok_ads');
  if (!cfg?.accessToken || !cfg.eventSourceId) return { ok: false, message: 'TikTok Ads belum dikonfigurasi' };
  const r = await post(`${tiktokBase(cfg.baseUrl)}/open_api/v1.3/event/track/`, buildTiktokPayload(cfg, 'lead', subject, eventId), { 'Access-Token': cfg.accessToken });
  const ok = r.ok && !/"code"\s*:\s*(?!0\b)\d+/.test(r.text);
  await record(workspaceId, 'tiktok', 'SubmitForm', eventId, null, null, null, 'test', r.status, ok ? null : r.text.replace(cfg.accessToken, '***'));
  return { ok, message: ok ? 'Event uji diterima TikTok' : `TikTok menolak (${r.status}): ${r.text.replace(cfg.accessToken, '***')}` };
}
