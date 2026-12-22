/**
 * Panggilan WhatsApp (ADR-0047) — konstanta & keputusan murni, dipakai gateway, API, dan web.
 *
 * BATAS: paket inti `baileys` yang dipakai hanya MENDETEKSI panggilan (event `call`) dan MENOLAKNYA (`rejectCall`).
 * Menjawab panggilan butuh paket terpisah `baileys-voip` (belum dipasang; lihat opsi di ADR-0047).
 */
export const CALL_ACTIONS = ['none', 'outside_hours', 'always'] as const;
export type CallAction = (typeof CALL_ACTIONS)[number];
export const CALL_REPLY_MODES = ['off', 'rejected', 'all'] as const;
export type CallReplyMode = (typeof CALL_REPLY_MODES)[number];

/** Status panggilan dari WhatsApp yang diteruskan gateway (ringing/preaccept/transport/relaylatency adalah kebisingan, tidak diteruskan). */
export const CALL_STATUSES = ['offer', 'accept', 'reject', 'timeout', 'terminate'] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

/** Hasil akhir yang tampil di riwayat. */
export const CALL_OUTCOMES = ['ringing', 'missed', 'cancelled', 'rejected_auto', 'declined', 'answered'] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];
export const CALL_OUTCOME_LABEL: Record<CallOutcome, string> = {
  ringing: 'Berdering',
  missed: 'Tak terjawab',
  cancelled: 'Berakhir tanpa dijawab',
  rejected_auto: 'Ditolak otomatis',
  declined: 'Ditolak di HP',
  answered: 'Dijawab di HP',
};
/** Hasil yang berarti tim belum bicara dengan pelanggan → layak ditindaklanjuti. */
export const CALL_NEEDS_FOLLOWUP: readonly CallOutcome[] = ['missed', 'cancelled', 'rejected_auto'];

export interface CallEventPayload {
  channelId: string;
  callId: string;
  status: CallStatus;
  /** JID asal panggilan apa adanya (bisa @lid) — dipakai untuk menolak */
  from: string;
  /** Identitas stabil pelanggan: nomor telepon bila diketahui, kalau tidak JID/LID */
  identifier: string;
  phone?: string;
  /** JID untuk membalas lewat chat */
  replyAddress: string;
  isVideo?: boolean;
  isGroup?: boolean;
  groupJid?: string;
  /** epoch ms */
  at: number;
  /** panggilan yang dikirim ulang WhatsApp setelah koneksi pulih (sudah lewat) */
  offline: boolean;
}

/** Panggilan lebih tua dari ini sudah selesai di sisi penelepon → tidak ditolak lagi. */
export const CALL_REJECT_MAX_AGE_SEC = 45;
/** Panggilan terlewat lebih tua dari ini tidak lagi dibalas otomatis (hindari pesan "basi"/mirip spam). */
export const CALL_REPLY_MAX_AGE_SEC = 30 * 60;

export interface CallPolicyInput {
  action: CallAction;
  reply: CallReplyMode;
  /** tim sedang bertugas (jam kerja) pada saat panggilan */
  teamOnShift: boolean;
  /** nomor ada di daftar pengecualian */
  allowed: boolean;
  isGroup: boolean;
  /** umur panggilan (detik) saat diproses */
  ageSec: number;
  /** pelanggan berhenti menerima pesan otomatis (STOP) */
  optedOut: boolean;
  /** balasan otomatis ke nomor ini baru saja dikirim */
  cooldownActive: boolean;
  /** percakapan dikarantina (spam) */
  quarantined?: boolean;
}
export interface CallDecision {
  reject: boolean;
  reply: boolean;
  /** isi catatan audit/penjelasan singkat */
  why: string;
}

/** Keputusan murni: tolak? balas? Bawaan konservatif — tanpa pengaturan eksplisit tidak ada yang ditolak/dibalas. */
export function decideCall(p: CallPolicyInput): CallDecision {
  if (p.isGroup) return { reject: false, reply: false, why: 'Panggilan grup: hanya dicatat' };
  if (p.quarantined) return { reject: false, reply: false, why: 'Pengirim dikarantina: hanya dicatat' };
  if (p.allowed) return { reject: false, reply: false, why: 'Nomor ada di daftar pengecualian' };
  const wantReject = p.action === 'always' || (p.action === 'outside_hours' && !p.teamOnShift);
  const reject = wantReject && p.ageSec <= CALL_REJECT_MAX_AGE_SEC;
  let reply = false;
  if (p.reply !== 'off' && !p.optedOut && !p.cooldownActive && p.ageSec <= CALL_REPLY_MAX_AGE_SEC) {
    reply = p.reply === 'all' || (p.reply === 'rejected' && reject);
  }
  const why = reject ? (p.action === 'always' ? 'Tolak: semua panggilan' : 'Tolak: di luar jam kerja') : wantReject ? 'Panggilan sudah lewat: tidak ditolak' : 'Tidak ditolak';
  return { reject, reply, why };
}

/** Daftar pengecualian (satu nomor per baris/koma) → himpunan nomor ternormalisasi. */
export function parseCallAllowList(raw: string | null | undefined, normalize: (p: string) => string | null): Set<string> {
  const out = new Set<string>();
  for (const part of String(raw ?? '').split(/[\n,;]+/)) {
    const n = normalize(part.trim());
    if (n) out.add(n);
  }
  return out;
}

/** Teks catatan di thread percakapan. */
export function callThreadText(o: { isVideo?: boolean | null; outcome: CallOutcome }): string {
  const kind = o.isVideo ? 'video' : 'suara';
  switch (o.outcome) {
    case 'ringing': return `📞 Panggilan ${kind} masuk…`;
    case 'missed': return `📞 Panggilan ${kind} tak terjawab`;
    case 'cancelled': return `📞 Panggilan ${kind} berakhir tanpa dijawab`;
    case 'rejected_auto': return `📞 Panggilan ${kind} ditolak otomatis oleh sistem`;
    case 'declined': return `📞 Panggilan ${kind} ditolak di HP`;
    case 'answered': return `📞 Panggilan ${kind} dijawab di HP`;
  }
}

/** Transisi hasil: kembalikan hasil baru dari hasil lama + status baru dari WhatsApp (urutan event bisa terbalik/terulang). */
export function nextCallOutcome(prev: CallOutcome, status: CallStatus): CallOutcome {
  switch (status) {
    case 'offer': return prev;
    case 'accept': return prev === 'rejected_auto' ? prev : 'answered';
    case 'reject': return prev === 'rejected_auto' || prev === 'answered' ? prev : 'declined';
    case 'timeout': return prev === 'ringing' ? 'missed' : prev;
    case 'terminate': return prev === 'ringing' ? 'cancelled' : prev;
  }
}
