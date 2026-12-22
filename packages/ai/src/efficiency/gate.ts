import { and, eq } from 'drizzle-orm';
import { aiQuickReplies } from '@omni/db';
import { ai } from '../context.ts';
import { fillName, type Suggestion, type TrivialKind } from './text.ts';

/** Balasan cepat statis (default Indonesia) — disemai ke database per workspace, lalu dapat diubah admin. */
export const DEFAULT_QUICK_REPLIES: Record<TrivialKind, { variant: string; text: string }[]> = {
  greeting: [
    { variant: 'informative', text: 'Halo {{nama}}, selamat datang. Ada yang bisa kami bantu?' },
    { variant: 'friendly', text: 'Hai {{nama}} 😊 ada yang bisa kami bantu hari ini?' },
    { variant: 'closing', text: 'Halo {{nama}}, silakan sampaikan kebutuhannya, kami siap membantu.' },
  ],
  ack: [
    { variant: 'informative', text: 'Baik, terima kasih. Kabari kami bila ada yang ingin ditanyakan.' },
    { variant: 'friendly', text: 'Siap {{nama}} 😊 kabari saja kalau ada yang bisa kami bantu lagi ya.' },
    { variant: 'closing', text: 'Baik. Kalau sudah siap, kami bisa lanjut ke langkah berikutnya ya.' },
  ],
  thanks: [
    { variant: 'informative', text: 'Sama-sama {{nama}}, senang bisa membantu.' },
    { variant: 'friendly', text: 'Sama-sama {{nama}} 😊 kabari kami kalau butuh bantuan lagi ya!' },
    { variant: 'closing', text: 'Terima kasih kembali. Kami tunggu pesanan atau pertanyaan berikutnya ya.' },
  ],
  sticker: [
    { variant: 'informative', text: 'Terima kasih {{nama}}. Ada yang bisa kami bantu?' },
    { variant: 'friendly', text: 'Halo {{nama}} 😊 ada yang bisa kami bantu?' },
    { variant: 'closing', text: 'Baik. Silakan sampaikan kebutuhannya ya.' },
  ],
};

/** Pastikan workspace punya set balasan cepat (disemai sekali). */
export async function ensureQuickReplies(workspaceId: string) {
  const { db } = ai();
  const [any] = await db.select({ id: aiQuickReplies.id }).from(aiQuickReplies).where(eq(aiQuickReplies.workspaceId, workspaceId)).limit(1);
  if (any) return;
  const rows = Object.entries(DEFAULT_QUICK_REPLIES).flatMap(([kind, list]) => list.map((r) => ({ workspaceId, kind, variant: r.variant, text: r.text })));
  await db.insert(aiQuickReplies).values(rows);
}

/** Saran statis dari database untuk jenis basa-basi tertentu — tanpa token. */
export async function quickRepliesFor(workspaceId: string, kind: TrivialKind, contactName?: string | null): Promise<Suggestion[]> {
  await ensureQuickReplies(workspaceId);
  const rows = await ai().db.select().from(aiQuickReplies).where(and(eq(aiQuickReplies.workspaceId, workspaceId), eq(aiQuickReplies.kind, kind), eq(aiQuickReplies.active, true)));
  const out: Suggestion[] = [];
  for (const v of ['informative', 'friendly', 'closing']) {
    const r = rows.find((x) => x.variant === v) ?? rows.find((x) => !out.some((o) => o.text === fillName(x.text, contactName)));
    if (r) out.push({ variant: v, text: fillName(r.text, contactName) });
  }
  if (!out.length) return DEFAULT_QUICK_REPLIES[kind].map((r) => ({ variant: r.variant, text: fillName(r.text, contactName) }));
  return out;
}

/** Cadangan bila keluaran model tidak dapat dipakai sama sekali (format rusak) — tetap ada saran untuk staf. */
export const FALLBACK_REPLIES: { variant: string; text: string }[] = [
  { variant: 'informative', text: 'Terima kasih atas pesannya, {{nama}}. Mohon ditunggu sebentar, kami cek dulu ya.' },
  { variant: 'friendly', text: 'Baik {{nama}} 😊 kami cek dulu ya, mohon ditunggu sebentar.' },
  { variant: 'closing', text: 'Pesannya sudah kami terima. Kami kabari secepatnya setelah dicek ya.' },
];
