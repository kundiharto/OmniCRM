/**
 * Filter kata kasar — lapisan workspace (ADR-0042): memuat pengaturan (ADR-0036) + kata kustom/pengecualian dari DB,
 * lalu menerapkannya pada pesan masuk, balasan keluar, dan grup. Mesin pencocokan murni ada di profanity-engine.ts.
 * Privasi: log hanya jenis/tingkat/jumlah (profanity_events); isi pesan tidak pernah disimpan atau dicatat.
 */
import { and, eq, sql } from 'drizzle-orm';
import { conversations, profanityEvents, profanityTerms } from '@omni/db';
import { PROFANITY_CONFIRM_CODE, PROFANITY_LEVEL_LABEL, PROFANITY_SOURCE_LABEL, type ProfanityConfirmInfo, type ProfanityLevel, type ProfanitySource } from '@omni/shared';
import { can, type AuthUser } from '../auth.ts';
import { HttpError, db, log, settings } from '../context.ts';
import { notifyLater } from './notifications.ts';
import { usersWithPerm } from './notification-sources.ts';
import { atLeast, decideOutbound, detect, type Detection, type EngineConfig } from './profanity-engine.ts';

export interface ProfanityRuntime {
  inbound: 'off' | 'flag' | 'notify';
  outbound: 'off' | 'warn' | 'block';
  min: ProfanityLevel;
  groupAction: 'off' | 'follow';
  cfgIn: EngineConfig;
  cfgOut: EngineConfig;
}

const TTL = 15_000;
const runtimeCache = new Map<string, { at: number; rt: ProfanityRuntime }>();

export function invalidateProfanity(workspaceId: string) {
  runtimeCache.delete(workspaceId);
}

export async function profanityRuntime(workspaceId: string): Promise<ProfanityRuntime> {
  const hit = runtimeCache.get(workspaceId);
  if (hit && Date.now() - hit.at < TTL) return hit.rt;
  const [inbound, outbound, min, matching, expanded, groupAction, terms] = await Promise.all([
    settings.get<string>(workspaceId, 'profanity.inboundAction'),
    settings.get<string>(workspaceId, 'profanity.outboundAction'),
    settings.get<string>(workspaceId, 'profanity.minLevel'),
    settings.get<string>(workspaceId, 'profanity.matching'),
    settings.get<boolean>(workspaceId, 'profanity.expandedList'),
    settings.get<string>(workspaceId, 'profanity.groupAction'),
    db.select({ kind: profanityTerms.kind, term: profanityTerms.term, severity: profanityTerms.severity, scope: profanityTerms.scope }).from(profanityTerms).where(eq(profanityTerms.workspaceId, workspaceId)),
  ]);
  const allow = terms.filter((t) => t.kind === 'allow').map((t) => t.term);
  const custom = terms.filter((t) => t.kind === 'custom');
  const base = { expanded, thorough: matching === 'thorough', allow };
  const rt: ProfanityRuntime = {
    inbound: inbound as ProfanityRuntime['inbound'],
    outbound: outbound as ProfanityRuntime['outbound'],
    min: min as ProfanityLevel,
    groupAction: groupAction as ProfanityRuntime['groupAction'],
    cfgIn: { ...base, custom: custom.filter((t) => t.scope !== 'out') },
    cfgOut: { ...base, custom: custom.filter((t) => t.scope !== 'in') },
  };
  runtimeCache.set(workspaceId, { at: Date.now(), rt });
  return rt;
}

interface EventCtx {
  workspaceId: string;
  channelId?: string | null;
  conversationId?: string | null;
  messageId?: string | null;
  contactId?: string | null;
}

export async function recordProfanity(ctx: EventCtx, d: Detection, direction: 'in' | 'out', source: ProfanitySource, action: string) {
  try {
    await db.insert(profanityEvents).values({
      workspaceId: ctx.workspaceId, channelId: ctx.channelId ?? null, conversationId: ctx.conversationId ?? null, messageId: ctx.messageId ?? null, contactId: ctx.contactId ?? null,
      direction, source, level: d.level, severity: d.severity, matchCount: d.count, categories: d.categories, custom: d.custom, action,
    });
  } catch (err) {
    log.error({ err }, 'log kata kasar gagal'); // tidak boleh menghentikan ingest/kirim
  }
}

/** Pesan pelanggan masuk (non-grup). Tidak mengubah/menahan pesan: hanya menandai & memberi tahu. */
export async function screenInbound(ctx: EventCtx & { conversationId: string; messageId: string }, text: string | null | undefined) {
  const rt = await profanityRuntime(ctx.workspaceId);
  if (rt.inbound === 'off' || !text) return null;
  const d = detect(text, rt.cfgIn);
  if (!atLeast(d, rt.min)) return null;
  await recordProfanity(ctx, d, 'in', 'inbound', rt.inbound);
  await db
    .update(conversations)
    .set({ meta: sql`${conversations.meta} || ${JSON.stringify({ profanity: { level: d.level, count: d.count, at: new Date().toISOString() } })}::jsonb` })
    .where(and(eq(conversations.id, ctx.conversationId), eq(conversations.workspaceId, ctx.workspaceId)));
  if (rt.inbound === 'notify') {
    notifyLater({
      workspaceId: ctx.workspaceId, type: 'profanity.detected', userIds: await usersWithPerm(ctx.workspaceId, 'profanity.view'),
      title: `Pelanggan memakai kata kasar (${PROFANITY_LEVEL_LABEL[d.level].toLowerCase()})`, body: `${d.count} kata terdeteksi — isi pesan tidak disimpan di log`,
      link: `/inbox/${ctx.conversationId}`, conversationId: ctx.conversationId, contactId: ctx.contactId ?? null, channelId: ctx.channelId ?? null, groupKey: `profanity:${ctx.conversationId}`,
      priority: d.level === 'berat' ? 'urgent' : 'normal',
    });
  }
  return d;
}

export interface OutboundScreen {
  /** alasan menahan (AI, mode blokir) → masuk antrean persetujuan supervisor */
  hold?: string;
  /** peringatan untuk ditampilkan ke agen (mode peringatan/konfirmasi) */
  info?: ProfanityConfirmInfo;
}

/**
 * Balasan keluar dari agen/AI. Teks sistem/kampanye/template TIDAK diperiksa di sini (nama pelanggan di variabel bisa
 * kebetulan cocok); kampanye diperiksa saat dirancang lewat /profanity/check.
 */
export async function screenOutbound(actor: { type: 'user' | 'ai'; user?: AuthUser }, ctx: EventCtx & { conversationId: string }, text: string, confirmed?: boolean): Promise<OutboundScreen> {
  const rt = await profanityRuntime(ctx.workspaceId);
  if (rt.outbound === 'off') return {};
  const d = detect(text, rt.cfgOut);
  if (!atLeast(d, rt.min)) return {};
  const info: ProfanityConfirmInfo = { code: PROFANITY_CONFIRM_CODE, level: d.level, count: d.count, custom: d.custom };
  const source: ProfanitySource = actor.type === 'ai' ? 'ai' : 'agent';
  const verdict = decideOutbound({ mode: rt.outbound, actor: actor.type, hit: true, confirmed, canOverride: actor.user ? can(actor.user, 'profanity.override') : false });
  if (verdict === 'warn') {
    await recordProfanity(ctx, d, 'out', source, 'warn');
    return { info };
  }
  if (verdict === 'hold') {
    await recordProfanity(ctx, d, 'out', source, 'block');
    notifyLater({
      workspaceId: ctx.workspaceId, type: 'profanity.detected', userIds: await usersWithPerm(ctx.workspaceId, 'profanity.view'),
      title: 'Balasan AI ditahan: mengandung kata kasar/terlarang', body: 'Tinjau & setujui atau tolak di percakapan', link: `/inbox/${ctx.conversationId}`, conversationId: ctx.conversationId, contactId: ctx.contactId ?? null, channelId: ctx.channelId ?? null, groupKey: `profanity:${ctx.conversationId}`, priority: 'urgent',
    });
    return { hold: `Terdeteksi kata kasar/terlarang (${PROFANITY_LEVEL_LABEL[d.level].toLowerCase()}) pada balasan AI`, info };
  }
  if (verdict === 'need_confirm') throw new HttpError(409, `Pesan mengandung kata kasar/terlarang (${PROFANITY_LEVEL_LABEL[d.level].toLowerCase()}, ${d.count} kata). Ubah kalimat, atau konfirmasi untuk tetap mengirim.`, undefined, info as unknown as Record<string, unknown>);
  if (verdict === 'forbidden') throw new HttpError(403, 'Anda tidak berwenang mengirim pesan yang terdeteksi kata kasar. Ubah kalimatnya.');
  await recordProfanity(ctx, d, 'out', source, 'confirmed');
  return { info };
}

/** Aturan grup `profanity` (ADR-0042): deteksi saja; tindakan hapus/peringatan/keluarkan diurus groups.ts. */
export async function screenGroupText(workspaceId: string, text: string | null | undefined): Promise<{ d: Detection; follow: boolean } | null> {
  const rt = await profanityRuntime(workspaceId);
  if (!text) return null;
  const d = detect(text, rt.cfgIn);
  return atLeast(d, rt.min) ? { d, follow: rt.groupAction === 'follow' } : null;
}

export const sourceLabel = (s: string) => PROFANITY_SOURCE_LABEL[s as ProfanitySource] ?? s;
