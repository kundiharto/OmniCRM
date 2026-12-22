import { Worker, type Job } from 'bullmq';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  BufferJSON,
  getAggregateVotesInPollMessage,
  isJidGroup,
  isLidUser,
  jidDecode,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  type AnyMessageContent,
  type BinaryNode,
  type ConnectionState,
  type GroupMetadata,
  type WAMessage,
  type WAMessageUpdate,
  type WASocket,
  type proto,
} from 'baileys';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { channels } from '@omni/db';
import {
  QUEUES,
  type Attachment,
  type ChannelConnStatus,
  type DeliveryStatus,
  type InboundGroupInfo,
  type OutboundJob,
  type WaOp,
  type WaSendExtras,
  PUBSUB,
} from '@omni/shared';
import { clearAuthState, useDbAuthState } from './auth-state.ts';
import { baileysLogger, bullConnection, db, emitEvent, log, publishLive, redis, storage } from './context.ts';
import { callPayload, endedElsewhere } from './calls.ts';
import { capOf, chatIdentifier, commerceContent, lockOf } from './wa-business.ts';
import { INSTANCE_ID, OwnerLock, STALL_LABEL, StallError, pushHistory, saveSnapshot, withTimeout } from './health.ts';
import { chatAddress, extractContent, forwardingScoreOf, quotedIdOf } from './normalize.ts';
import { runOp } from './ops.ts';
import { toVoiceNote } from './voice.ts';

/** Ekstensi berbahaya — sama dengan Gatekeeper API (ADR-0019) */
const DANGEROUS_EXT = /\.(apk|xapk|apks|exe|scr|bat|cmd|vbs|vbe|js|jse|wsf|msi|jar|com|pif|ps1|lnk|hta|cpl|dll|reg)$/i;

const MAX_QR = 5; // setelah ~5 QR tidak dipindai, berhenti agar tidak boros
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Jeda "sedang mengetik" yang terasa manusiawi: sebanding panjang teks + sedikit acak. */
function typingDelay(text?: string) {
  const base = text ? Math.min(6000, 800 + text.length * 45) : 1200;
  return base + Math.floor(Math.random() * 700);
}

function tsToMs(t: WAMessage['messageTimestamp']): number {
  if (!t) return Date.now();
  const n = typeof t === 'number' ? t : Number(t.toString());
  return n * 1000;
}

const WA_STATUS: Record<number, DeliveryStatus | undefined> = { 0: 'failed', 2: 'sent', 3: 'delivered', 4: 'read', 5: 'read' };

let cachedVersion: [number, number, number] | undefined;
async function waVersion() {
  if (cachedVersion) return cachedVersion;
  try {
    const { version } = await fetchLatestBaileysVersion();
    cachedVersion = version;
  } catch {
    /* pakai versi bawaan Baileys */
  }
  return cachedVersion;
}

export class WaSession {
  private sock?: WASocket;
  private worker?: Worker<OutboundJob>;
  private stopped = true;
  private retry = 0;
  private qrCount = 0;
  private reconnectTimer?: NodeJS.Timeout;
  // ── Kesehatan koneksi (ADR-0025) ──
  private lock: OwnerLock;
  private heartbeat?: NodeJS.Timeout;
  private stableTimer?: NodeJS.Timeout;
  private lastRecvAt = Date.now();
  private lastSendOkAt: number | null = null;
  private openedAt: number | null = null;
  private connectingSince: number | null = null;
  private consecutiveStalls = 0;
  private rebuilding = false;
  private rebuildTimes: number[] = [];
  private replacedTimes: number[] = [];
  private pairPhone?: string;
  private pairRequested = false;
  private pairTimer?: NodeJS.Timeout;
  /** Pesan yang dikirim dari CRM: untuk getMessage (retry) & agar echo-nya tidak tercatat dobel */
  private sent = new Map<string, proto.IMessage | undefined>();
  status: ChannelConnStatus = 'disconnected';

  constructor(readonly channelId: string) {
    this.lock = new OwnerLock(channelId);
  }

  async start() {
    if (!this.stopped && this.sock) return;
    this.stopped = false;
    this.qrCount = 0;
    await this.ensureWorker();
    await this.connect();
  }

  private limitsTimer?: NodeJS.Timeout;
  /** Baca status pembatasan akun (query baca saja); diulang tiap 6 jam selama tersambung. */
  private async checkLimits(sock: WASocket) {
    if (sock !== this.sock || this.stopped) return;
    await sock.fetchAccountReachoutTimelock().catch((err) => log.info({ err: (err as Error).message, ch: this.channelId }, 'status pembatasan tidak tersedia')); // hasil lewat connection.update
    const cap = capOf(await sock.fetchNewChatMessageCap().catch(() => null));
    if (cap) await emitEvent({ type: 'channel.limits', payload: { channelId: this.channelId, cap } }).catch(() => undefined);
    this.limitsTimer = setTimeout(() => void this.checkLimits(sock), 6 * 3600_000);
  }

  private clearTimers() {
    clearTimeout(this.limitsTimer);
    clearTimeout(this.reconnectTimer);
    clearInterval(this.heartbeat);
    clearTimeout(this.stableTimer);
    clearTimeout(this.pairTimer);
    this.heartbeat = undefined;
  }

  async stop(detail?: string) {
    this.stopped = true;
    this.clearTimers();
    const sock = this.sock;
    this.sock = undefined;
    sock?.end(undefined);
    await this.lock.release();
    await redis.del(`wa:qr:${this.channelId}`, `wa:pair:${this.channelId}`);
    await this.setStatus('disconnected', detail);
  }

  async logout() {
    this.stopped = true;
    this.clearTimers();
    try {
      await this.sock?.logout('Logout dari Omni CRM');
    } catch {
      /* socket mungkin sudah tertutup */
    }
    this.sock = undefined;
    await clearAuthState(db, this.channelId);
    await this.lock.release();
    await this.worker?.close();
    this.worker = undefined;
    await this.setStatus('logged_out', 'Sesi dikeluarkan');
  }

  /** Tandai pesan pelanggan sudah dibaca (centang biru di HP pelanggan). */
  async markRead(jid: string, ids: string[]) {
    if (!this.sock || this.status !== 'connected' || !ids.length) return;
    await this.sock.readMessages(ids.map((id) => ({ remoteJid: jid, id, fromMe: false })));
  }

  /** Teruskan indikator "sedang mengetik" staf ke pelanggan. */
  async presence(jid: string, state: 'composing' | 'paused') {
    if (!this.sock || this.status !== 'connected') return;
    await this.sock.sendPresenceUpdate(state, jid).catch(() => undefined);
  }

  /** Operasi WhatsApp umum (grup, privasi, profil, chat) — lihat ops.ts */
  async op(name: WaOp, args: Record<string, unknown>) {
    if (!this.sock || this.status !== 'connected') throw new Error('WhatsApp belum terhubung');
    const r = await runOp(this.sock, name, args);
    if (name.startsWith('group')) this.groupCache.delete(String(args.jid ?? ''));
    return JSON.parse(JSON.stringify(r ?? { ok: true }, BufferJSON.replacer));
  }

  private groupCache = new Map<string, { at: number; meta: GroupMetadata }>();
  private settingsCache?: { at: number; value: Awaited<ReturnType<WaSession['settings']>> };

  private async cachedSettings() {
    if (!this.settingsCache || Date.now() - this.settingsCache.at > 30_000) this.settingsCache = { at: Date.now(), value: await this.settings() };
    return this.settingsCache.value;
  }

  private async groupMeta(jid: string, maxAgeMs = 10 * 60_000) {
    const c = this.groupCache.get(jid);
    if (c && Date.now() - c.at < maxAgeMs) return c.meta;
    if (!this.sock) throw new Error('WhatsApp belum terhubung');
    const meta = await this.sock.groupMetadata(jid);
    this.groupCache.set(jid, { at: Date.now(), meta });
    return meta;
  }

  private isSelf(p: { id: string; phoneNumber?: string; lid?: string }) {
    const me = jidDecode(this.sock?.user?.id)?.user;
    const myLid = jidDecode(this.sock?.user?.lid ?? '')?.user;
    const users = [p.id, p.phoneNumber, p.lid].filter(Boolean).map((j) => jidDecode(j!)?.user);
    return users.includes(me) || (!!myLid && users.includes(myLid));
  }

  private isAdminIn(meta: GroupMetadata, jid: string) {
    const u = jidDecode(jid)?.user;
    return meta.participants.some((p) => !!p.admin && [p.id, p.phoneNumber, p.lid].some((x) => x && jidDecode(x)?.user === u));
  }

  /**
   * Tindakan moderasi grup (ADR-0018). Status admin nomor kita diperiksa dari metadata segar
   * sebelum setiap tindakan; admin grup tidak pernah ditindak.
   */
  async groupAction(a: { jid: string; action: 'delete' | 'warn' | 'remove' | 'add'; participant: string; externalId?: string; text?: string; deleteAfterSec?: number }) {
    if (!this.sock || this.status !== 'connected') throw new Error('WhatsApp belum terhubung');
    const meta = await this.groupMeta(a.jid, 60_000);
    const self = meta.participants.find((p) => this.isSelf(p));
    if (!self?.admin) throw new Error('Nomor ini bukan admin grup');
    if (a.action !== 'add' && this.isAdminIn(meta, a.participant)) throw new Error('Pelaku adalah admin grup — dilewati');
    if (a.action === 'delete') {
      await this.sock.sendMessage(a.jid, { delete: { remoteJid: a.jid, fromMe: false, id: a.externalId!, participant: a.participant } });
    } else if (a.action === 'warn') {
      const user = jidDecode(a.participant)?.user ?? '';
      const sent = await this.sock.sendMessage(a.jid, { text: `@${user} ${a.text ?? ''}`.trim(), mentions: [a.participant] });
      if (a.deleteAfterSec && sent?.key) {
        const sock = this.sock;
        setTimeout(() => void sock.sendMessage(a.jid, { delete: sent.key }).catch(() => undefined), a.deleteAfterSec * 1000);
      }
    } else {
      const [r] = await this.sock.groupParticipantsUpdate(a.jid, [a.participant], a.action);
      if (r && r.status !== '200') throw new Error(`WhatsApp menolak (${r.status})`);
      this.groupCache.delete(a.jid);
    }
    return { ok: true };
  }

  /** Grup yang diikuti nomor ini (untuk kampanye ke grup & anti-spam). */
  async listGroups() {
    if (!this.sock || this.status !== 'connected') throw new Error('WhatsApp belum terhubung');
    const me = jidDecode(this.sock.user?.id)?.user;
    const groups = await this.sock.groupFetchAllParticipating();
    return Object.values(groups).map((g) => ({
      jid: g.id,
      subject: g.subject,
      size: g.participants.length,
      isAdmin: g.participants.some((p) => (jidDecode(p.id)?.user === me || jidDecode(p.phoneNumber ?? '')?.user === me) && !!p.admin),
    }));
  }

  /** Cek apakah nomor terdaftar di WhatsApp (untuk memulai percakapan baru). */
  async checkNumber(phone: string): Promise<{ exists: boolean; jid?: string }> {
    if (!this.sock || this.status !== 'connected') throw new Error('WhatsApp belum terhubung');
    const [r] = (await this.sock.onWhatsApp(phone)) ?? [];
    return r?.exists ? { exists: true, jid: r.jid } : { exists: false };
  }

  /** Muat ulang pengaturan (rate limit) dengan membuat ulang worker antrian kirim. */
  async reload() {
    await this.worker?.close();
    this.worker = undefined;
    if (!this.stopped) await this.ensureWorker();
  }

  async shutdown() {
    this.stopped = true;
    this.clearTimers();
    this.sock?.end(undefined);
    await this.lock.release(); // proses gateway berikutnya (mis. restart tsx watch) langsung bisa mengambil sesi
    await this.worker?.close();
  }

  // ═══ Pemantau kesehatan koneksi (ADR-0025) ═══════════════════════════════════

  private schedule(ms: number) {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      if (this.stopped) return;
      this.connect().catch((err) => {
        // connect() sendiri gagal (mis. DB/Redis sesaat down): jangan berhenti diam-diam
        log.error({ err, ch: this.channelId }, 'connect gagal — dijadwalkan ulang');
        this.schedule(Math.min(60_000, 3000 * 2 ** Math.min(this.retry++, 5)));
      });
    }, ms);
  }

  private backoff() {
    const base = Math.min(60_000, 2000 * 2 ** this.retry++);
    return Math.round(base * (0.7 + Math.random() * 0.6)); // jitter agar banyak nomor tidak serentak
  }

  /**
   * Rakit ulang socket dari auth state tersimpan: socket lama ditutup TANPA logout, kredensial & kunci
   * tidak dihapus, antrian kirim tetap hidup (job yang gagal diulang BullMQ), tidak perlu scan ulang.
   */
  async rebuild(reason: string, manual = false) {
    if (this.stopped || this.rebuilding) return false;
    this.rebuilding = true;
    try {
      const now = Date.now();
      this.rebuildTimes = this.rebuildTimes.filter((t) => now - t < 10 * 60_000);
      const throttled = !manual && this.rebuildTimes.length >= 5; // flapping: beri jeda, jangan membanjiri WhatsApp
      this.rebuildTimes.push(now);
      await pushHistory(this.channelId, { kind: manual ? 'manual' : throttled ? 'unstable' : 'rebuild', reason, throttled });
      await redis.incr(`wa:rebuilds:${this.channelId}`);
      log.warn({ ch: this.channelId, reason, throttled }, 'merakit ulang socket WhatsApp');
      const old = this.sock;
      this.sock = undefined; // event socket lama diabaikan (guard `sock !== this.sock`)
      clearTimeout(this.reconnectTimer);
      try {
        old?.end(new Error(`rebuild: ${reason}`));
      } catch {
        /* sudah tertutup */
      }
      await this.setStatus('connecting', throttled ? 'Koneksi tidak stabil — jeda 60 detik sebelum mencoba lagi…' : `Merakit ulang koneksi (${STALL_LABEL[reason] ?? reason})…`);
      this.connectingSince = Date.now();
      this.schedule(throttled ? 60_000 : 1500); // jeda singkat agar penulisan kunci Signal terakhir selesai
      return true;
    } finally {
      this.rebuilding = false;
    }
  }

  private async probe(ms: number) {
    const sock = this.sock;
    if (!sock) return false;
    try {
      await withTimeout(sock.query({ tag: 'iq', attrs: { to: '@s.whatsapp.net', type: 'get', xmlns: 'w:p' }, content: [{ tag: 'ping', attrs: {} }] }), ms, 'ping');
      return true;
    } catch {
      return false;
    }
  }

  private async onSendStall(sock: WASocket, jid: string) {
    if (sock !== this.sock) return;
    this.consecutiveStalls++;
    await pushHistory(this.channelId, { kind: 'stall', reason: 'send_stall', detail: `kirim ke ${jid.split('@')[0]} macet (#${this.consecutiveStalls})` });
    await redis.incr(`wa:stalls:${this.channelId}`);
    void this.rebuild('send_stall');
  }

  /** Detak jantung 20 dtk: simpan snapshot, deteksi macet saat menyambung & lalu lintas senyap. */
  private async beat() {
    if (this.stopped || this.rebuilding) return;
    const now = Date.now();
    await saveSnapshot(this.channelId, { instance: INSTANCE_ID, status: this.status, openedAt: this.openedAt, lastRecvAt: this.lastRecvAt, lastSendOkAt: this.lastSendOkAt, consecutiveStalls: this.consecutiveStalls, retry: this.retry, updatedAt: now });
    if (this.status === 'connecting' && this.sock && this.connectingSince && now - this.connectingSince > 90_000) return void this.rebuild('stuck_connecting');
    if (this.status !== 'connected' || !this.sock) return;
    // Baileys sudah memutus bila ping keepalive tak berbalas; ini menangkap kasus "terlihat terhubung tapi senyap"
    if (now - this.lastRecvAt > 75_000 && !(await this.probe(10_000))) void this.rebuild('no_traffic');
  }

  private onLockLost() {
    // Proses gateway lain mengambil sesi ini: lepaskan socket TANPA logout agar tidak saling menendang
    log.error({ ch: this.channelId }, 'kunci pemilik sesi hilang — melepas socket');
    const old = this.sock;
    this.sock = undefined;
    old?.end(undefined);
    void pushHistory(this.channelId, { kind: 'replaced', reason: 'lock_lost' });
    void this.setStatus('connecting', 'Sesi dipakai proses gateway lain — menunggu…');
    this.schedule(10_000);
  }

  private async waitConnected(ms: number) {
    const until = Date.now() + ms;
    while (Date.now() < until && !this.stopped && (this.status !== 'connected' || !this.sock)) await sleep(500);
  }

  /** Tautkan tanpa QR: kode 8 karakter yang diketik di WhatsApp → Perangkat tertaut → Tautkan dengan nomor telepon. */
  async startPairing(phone: string) {
    const digits = phone.replace(/\D/g, '');
    if (!/^\d{8,16}$/.test(digits)) throw new Error('Nomor tidak valid (contoh: 62812xxxxxxx)');
    if (!this.stopped || this.sock) await this.stop();
    this.pairPhone = digits;
    this.stopped = false;
    this.qrCount = 0;
    await this.ensureWorker();
    await this.connect();
  }

  private async settings() {
    const [row] = await db.select().from(channels).where(eq(channels.id, this.channelId));
    return row?.settings ?? {};
  }

  private async setStatus(status: ChannelConnStatus, detail?: string, identity?: string) {
    this.status = status;
    await emitEvent({ type: 'channel.status', payload: { channelId: this.channelId, status, detail, identity } });
  }

  private async connect() {
    // Hanya satu proses gateway yang boleh memegang socket nomor ini (mencegah connectionReplaced)
    if (!(await this.lock.acquire())) {
      await this.setStatus('connecting', 'Menunggu proses gateway lain melepas sesi…');
      this.connectingSince = Date.now();
      this.schedule(5000);
      return;
    }
    this.lock.keepAlive(() => this.onLockLost());
    const { state, saveCreds } = await useDbAuthState(db, this.channelId);
    const version = await waVersion();
    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, baileysLogger) },
      logger: baileysLogger,
      browser: Browsers.macOS('Desktop'),
      markOnlineOnConnect: false, // notifikasi tetap muncul di HP pemilik nomor
      syncFullHistory: false,
      keepAliveIntervalMs: 20_000, // ping lebih rapat dari bawaan (30 dtk) → putus terdeteksi lebih cepat
      connectTimeoutMs: 30_000,
      defaultQueryTimeoutMs: 45_000,
      // Baileys 7.2: getMessage hanya cadangan; kembalikan hanya pesan KITA (fromMe cocok dengan kunci)
      getMessage: async (key) => (key.id && key.fromMe ? this.sent.get(key.id) : undefined),
      // Bawaan 7.2 berubah (256 pesan tanpa batas waktu); pertahankan perilaku 7.1 (512 pesan / 5 menit)
      recentMessageCache: { maxMessages: 512, ttlMs: 300_000 },
    });
    this.sock = sock;
    this.connectingSince = Date.now();
    this.lastRecvAt = Date.now();
    // Setiap frame masuk = koneksi hidup
    sock.ws.on('frame', () => {
      if (sock === this.sock) this.lastRecvAt = Date.now();
    });
    // Penjaga kirim: sendMessage yang tidak kunjung selesai = socket macet → rakit ulang (ADR-0025)
    const rawSend = sock.sendMessage.bind(sock);
    sock.sendMessage = ((jid, content, options) => {
      const heavy = ['image', 'video', 'document', 'audio', 'sticker'].some((k) => k in (content as object));
      return withTimeout(rawSend(jid, content, options), heavy ? 120_000 : 30_000, 'Pengiriman WhatsApp').then(
        (r) => {
          this.lastSendOkAt = Date.now();
          this.consecutiveStalls = 0;
          return r;
        },
        (err) => {
          if (err instanceof StallError) void this.onSendStall(sock, String(jid));
          throw err;
        },
      );
    }) as typeof sock.sendMessage;
    clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => void this.beat().catch((err) => log.error({ err }, 'beat gagal')), 20_000);
    await this.setStatus('connecting');

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (u) => {
      this.onConnection(sock, u).catch((err) => log.error({ err, ch: this.channelId }, 'connection.update gagal'));
    });
    sock.ev.on('messages.upsert', ({ messages, type }) => {
      this.onUpsert(sock, messages, type).catch((err) => log.error({ err, ch: this.channelId }, 'upsert gagal'));
    });
    // Kehadiran pelanggan: online / mengetik / merekam (setelah presenceSubscribe)
    sock.ev.on('presence.update', ({ id, presences }) => {
      for (const [who, p] of Object.entries(presences)) {
        void redis
          .publish(PUBSUB.waPresence, JSON.stringify({ channelId: this.channelId, chatJid: id, jid: who, state: p.lastKnownPresence, lastSeen: p.lastSeen ?? null }))
          .catch(() => undefined);
      }
    });
    // Reaksi terenkripsi (dan reaksi yang tidak lewat upsert)
    sock.ev.on('messages.reaction', (items) => {
      for (const { key, reaction } of items) {
        if (!key.id) continue;
        void emitEvent({ type: 'message.reaction', payload: { channelId: this.channelId, targetExternalId: key.id, emoji: reaction.text ?? '', fromMe: !!reaction.key?.fromMe } }).catch(() => undefined);
      }
    });
    sock.ev.on('group-participants.update', (u) => {
      this.groupCache.delete(u.id);
      if (u.action !== 'add') return;
      for (const p of u.participants) {
        for (const j of [p.id, p.phoneNumber, p.lid]) {
          const user = j ? jidDecode(j)?.user : undefined;
          if (user) redis.set(`wa:gjoin:${this.channelId}:${u.id}:${user}`, String(Date.now()), 'EX', 7 * 86400).catch(() => undefined);
        }
      }
    });
    // Panggilan masuk (ADR-0047): keputusan tolak/balas ada di API, gateway hanya meneruskan
    // WhatsApp Business (ADR-0048): pembatasan nomor & label
    const emitSafe = (ev: Parameters<typeof emitEvent>[0]) => void emitEvent(ev).catch((err) => log.error({ err, ch: this.channelId, type: ev.type }, 'meneruskan event gagal'));
    sock.ev.on('connection.update', ({ reachoutTimeLock }) => {
      if (reachoutTimeLock) emitSafe({ type: 'channel.limits', payload: { channelId: this.channelId, lock: lockOf(reachoutTimeLock) } });
    });
    sock.ev.on('message-capping.update', (c) => {
      const cap = capOf(c);
      if (cap) emitSafe({ type: 'channel.limits', payload: { channelId: this.channelId, cap } });
    });
    sock.ev.on('labels.edit', (l) => emitSafe({ type: 'label.edit', payload: { channelId: this.channelId, labelId: l.id, name: l.name || null, deleted: !!l.deleted } }));
    sock.ev.on('labels.association', ({ association, type }) => {
      if (association.type !== 'label_jid') return; // label per pesan tidak dipetakan ke tag kontak
      const at = Date.now();
      void chatIdentifier(sock, association.chatId).then((identifier) => emitSafe({ type: 'label.chat', payload: { channelId: this.channelId, labelId: association.labelId, identifier, labeled: type === 'add', at } }));
    });
    const elsewhere = new Map<string, 'accept' | 'reject'>();
    sock.ws.on('CB:call', (node: BinaryNode) => {
      const end = endedElsewhere(node);
      if (end) elsewhere.set(end.callId, end.status);
    });
    sock.ev.on('call', (calls) => {
      for (const c of calls) {
        const status = (c.status === 'terminate' && elsewhere.get(c.id)) || c.status;
        if (c.status === 'terminate') elsewhere.delete(c.id);
        const payload = callPayload(this.channelId, { ...c, status }, sock.user?.id);
        if (!payload) continue;
        void emitEvent({ type: 'call.event', payload }).catch((err) => log.error({ err, ch: this.channelId }, 'meneruskan panggilan gagal'));
        // Pengaman: bila event akhir tak pernah tiba (koneksi putus saat berdering), panggilan dianggap tak terjawab
        if (payload.status === 'offer') void emitEvent({ type: 'call.event', payload: { ...payload, status: 'timeout' } }, 120_000).catch(() => undefined);
      }
    });
    sock.ev.on('messages.update', (updates) => {
      this.onUpdates(updates).catch((err) => log.error({ err, ch: this.channelId }, 'update gagal'));
    });
  }

  private async onConnection(sock: WASocket, u: Partial<ConnectionState>) {
    if (sock !== this.sock) return; // event dari socket lama
    if (u.qr && this.pairRequested) return; // mode kode tautan: QR yang diperbarui Baileys diabaikan
    if (u.qr && this.pairPhone) {
      // Mode kode tautan: minta kode sekali; QR diabaikan
      const phone = this.pairPhone;
      this.pairPhone = undefined;
      this.pairRequested = true;
      try {
        const code = await sock.requestPairingCode(phone);
        const pretty = `${code.slice(0, 4)}-${code.slice(4)}`;
        await redis.set(`wa:pair:${this.channelId}`, pretty, 'EX', 150);
        await publishLive({ channelId: this.channelId, pairingCode: pretty });
        await this.setStatus('qr', `Masukkan kode ${pretty} di WhatsApp → Perangkat tertaut → Tautkan dengan nomor telepon`);
        this.pairTimer = setTimeout(() => {
          if (this.status === 'qr' && !this.stopped) void this.stop('Kode tautan kedaluwarsa. Minta kode baru.').then(() => publishLive({ channelId: this.channelId, pairingCode: null }));
        }, 160_000);
      } catch (err) {
        log.error({ err, ch: this.channelId }, 'minta kode tautan gagal');
        this.pairRequested = false;
        await this.stop(`Gagal meminta kode tautan: ${(err as Error).message}`);
      }
      return;
    }
    if (u.qr) {
      this.qrCount++;
      if (this.qrCount > MAX_QR) {
        await this.stop('QR kedaluwarsa. Klik "Hubungkan" untuk mencoba lagi.');
        await publishLive({ channelId: this.channelId, qr: null });
        return;
      }
      await redis.set(`wa:qr:${this.channelId}`, u.qr, 'EX', 60);
      await publishLive({ channelId: this.channelId, qr: u.qr });
      if (this.status !== 'qr') await this.setStatus('qr', 'Pindai QR dari WhatsApp > Perangkat tertaut');
    }

    if (u.connection === 'open') {
      // retry di-nol-kan hanya bila koneksi stabil ≥ 2 menit (mencegah backoff tak pernah naik saat flapping)
      clearTimeout(this.stableTimer);
      this.stableTimer = setTimeout(() => (this.retry = 0), 120_000);
      this.qrCount = 0;
      this.openedAt = Date.now();
      this.lastRecvAt = Date.now();
      this.pairPhone = undefined;
      this.pairRequested = false;
      clearTimeout(this.pairTimer);
      await redis.del(`wa:qr:${this.channelId}`, `wa:pair:${this.channelId}`);
      await publishLive({ channelId: this.channelId, qr: null, pairingCode: null });
      void pushHistory(this.channelId, { kind: 'open' });
      clearTimeout(this.limitsTimer);
      this.limitsTimer = setTimeout(() => void this.checkLimits(sock), 20_000);
      const user = jidDecode(sock.user?.id)?.user;
      await this.setStatus('connected', undefined, user ? `+${user}` : undefined);
      log.info({ ch: this.channelId, user }, 'WhatsApp terhubung');
    }

    if (u.connection === 'close') {
      this.sock = undefined;
      const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
      if (this.stopped) return;

      if (code === DisconnectReason.loggedOut) {
        this.stopped = true;
        this.clearTimers();
        await this.lock.release();
        await clearAuthState(db, this.channelId);
        await this.setStatus('logged_out', 'Perangkat dikeluarkan dari HP. Hubungkan ulang dengan scan QR.');
        return;
      }
      this.openedAt = null;
      clearTimeout(this.stableTimer);
      const why = (u.lastDisconnect?.error as Error | undefined)?.message ?? '';
      void pushHistory(this.channelId, { kind: code === DisconnectReason.connectionReplaced ? 'replaced' : 'close', reason: String(code ?? '?'), detail: why.slice(0, 120) });
      if (code === DisconnectReason.connectionReplaced) {
        // Biasanya dua proses/server memakai sesi yang sama (mis. dua gateway, atau database yang sama dipakai di laptop & VPS).
        // Jangan berhenti selamanya: coba lagi bila hanya sesaat (restart proses); berhenti bila terus saling menendang.
        const now = Date.now();
        this.replacedTimes = this.replacedTimes.filter((t) => now - t < 10 * 60_000);
        this.replacedTimes.push(now);
        if (this.replacedTimes.length >= 3) {
          this.stopped = true;
          this.clearTimers();
          await this.lock.release();
          await this.setStatus('disconnected', 'Sesi terus diambil alih perangkat/proses lain dengan nomor yang sama (3× dalam 10 menit). Pastikan hanya satu server yang memakai sesi ini, lalu klik Hubungkan.');
          return;
        }
        await this.setStatus('connecting', 'Sesi sempat diambil alih proses lain — menyambung ulang…');
        this.schedule(15_000 * this.replacedTimes.length);
        return;
      }
      const delay = code === DisconnectReason.restartRequired ? 0 : this.backoff();
      await this.setStatus('connecting', `Menyambung ulang${delay ? ` dalam ${Math.round(delay / 1000)} dtk` : ''}…`);
      this.connectingSince = Date.now();
      this.schedule(delay);
    }
  }

  private async onUpsert(sock: WASocket, messages: WAMessage[], type: string) {
    for (const msg of messages) {
      if (!msg.message || !msg.key.id) continue;
      const timestamp = tsToMs(msg.messageTimestamp);
      // "append" = sinkronisasi riwayat; hanya ambil yang sangat baru (mis. dikirim dari HP barusan)
      if (type !== 'notify' && Date.now() - timestamp > 120_000) continue;

      const remote = msg.key.remoteJid ?? '';
      const isGroup = !!isJidGroup(remote);
      let groupInbox = false;
      if (isGroup) {
        const st = await this.cachedSettings();
        groupInbox = st.includeGroups === true;
        const moderated = (await redis.sismember(`wa:modgroups:${this.channelId}`, remote)) === 1;
        const shielded = !!(st.gatekeeper?.enabled && st.gatekeeper.groupProtection);
        if (!groupInbox && !moderated && !shielded) continue;
      }
      const addr = isGroup ? { identifier: remote, replyJid: remote, phone: undefined, lid: undefined } : chatAddress(msg);
      if (!addr) continue;
      const fromMe = !!msg.key.fromMe;
      if (fromMe && this.sent.has(msg.key.id)) continue;

      // Reaksi, pesan dihapus, pesan diedit — bukan pesan baru
      const inner = normalizeMessageContent(msg.message);
      if (inner?.reactionMessage?.key?.id) {
        await emitEvent({
          type: 'message.reaction',
          payload: { channelId: this.channelId, targetExternalId: inner.reactionMessage.key.id, emoji: inner.reactionMessage.text ?? '', fromMe },
        });
        continue;
      }
      const proto = inner?.protocolMessage;
      if (proto?.key?.id) {
        if (proto.type === 0) {
          await emitEvent({ type: 'message.delete', payload: { channelId: this.channelId, targetExternalId: proto.key.id } });
        } else if (proto.type === 14) {
          const edited = normalizeMessageContent(proto.editedMessage);
          const newText = edited?.conversation ?? edited?.extendedTextMessage?.text ?? edited?.imageMessage?.caption ?? edited?.videoMessage?.caption;
          if (newText != null) await emitEvent({ type: 'message.edit', payload: { channelId: this.channelId, targetExternalId: proto.key.id, text: newText } });
        }
        continue;
      }

      const commerce = inner ? commerceContent(inner) : undefined;
      const content = commerce ? { text: commerce.text } as ReturnType<typeof extractContent> & object : extractContent(msg);
      if (!content) continue;

      let group: InboundGroupInfo | undefined;
      if (isGroup) {
        const meta = await this.groupMeta(remote).catch(() => undefined);
        const participant = msg.key.participant ?? '';
        const alt = msg.key.participantAlt;
        const pn = isLidUser(participant) ? (alt && !isLidUser(alt) ? alt : undefined) : participant;
        const joined = await redis.get(`wa:gjoin:${this.channelId}:${remote}:${jidDecode(participant)?.user}`);
        group = {
          jid: remote,
          subject: meta?.subject ?? 'Grup',
          participant,
          participantPhone: pn ? jidDecode(pn)?.user : undefined,
          participantName: msg.pushName ?? undefined,
          senderIsAdmin: meta ? this.isAdminIn(meta, participant) : false,
          botIsAdmin: !!meta?.participants.find((p) => this.isSelf(p))?.admin,
          forwardingScore: forwardingScoreOf(inner),
          inbox: groupInbox,
          joinedAt: joined ? Number(joined) : undefined,
        };
        // Hanya dimoderasi (tidak tampil di Inbox): media tidak perlu diunduh
        if (!groupInbox) content.media = undefined;
      }

      const attachments: Attachment[] = [];
      let text = content.text;
      const extraMeta: Record<string, unknown> = { ...commerce?.meta };
      const fwdScore = forwardingScoreOf(inner);
      if (fwdScore) extraMeta.forwardingScore = fwdScore;
      // Berkas berbahaya (APK/EXE/…): tidak diunduh, hanya metadata untuk Gatekeeper (ADR-0019)
      if (content.media?.name && DANGEROUS_EXT.test(content.media.name)) {
        extraMeta.dangerousFile = { name: content.media.name, mime: content.media.mime };
        text = `${text ? text + '\n' : ''}⚠️ Berkas diblokir: ${content.media.name}`;
        content.media = undefined;
      }
      if (content.media) {
        try {
          const buf = await downloadMediaMessage(
            msg,
            'buffer',
            {},
            { logger: baileysLogger, reuploadRequest: sock.updateMediaMessage },
          );
          const ext = content.media.mime.split('/')[1]?.split(';')[0] ?? 'bin';
          const name = content.media.name ?? `${content.media.kind}-${msg.key.id}.${ext}`;
          const { key, size } = await storage.put(buf, { filename: name, mime: content.media.mime });
          attachments.push({ kind: content.media.kind, key, mime: content.media.mime, name, size });
        } catch (err) {
          log.warn({ err, id: msg.key.id }, 'unduh media gagal');
          text = `${text ? text + '\n' : ''}[media tidak dapat diunduh]`;
        }
      }

      await emitEvent({
        type: 'message.inbound',
        payload: {
          channelId: this.channelId,
          externalId: msg.key.id,
          identifier: addr.identifier,
          replyAddress: addr.replyJid,
          phone: addr.phone,
          displayName: group ? group.subject : fromMe ? undefined : (msg.pushName ?? undefined),
          fromMe,
          text,
          attachments,
          timestamp,
          meta: addr.lid || Object.keys(extraMeta).length ? { ...(addr.lid ? { lid: addr.lid } : {}), ...extraMeta } : undefined,
          quotedExternalId: quotedIdOf(inner),
          group,
        },
      });
    }
  }

  private async onUpdates(updates: WAMessageUpdate[]) {
    for (const { key, update } of updates) {
      if (!key.id) continue;
      if (update.pollUpdates?.length) {
        await this.onPollUpdate(key.id, update.pollUpdates);
        continue;
      }
      // Pesan diedit (pelanggan atau dari HP kita). Baileys 7 mengirim editan lewat messages.update,
      // termasuk editan terenkripsi ("messageEdit") yang tidak pernah muncul di messages.upsert.
      const edited = update.message?.editedMessage?.message;
      if (edited) {
        const inner = normalizeMessageContent(edited);
        const text = inner?.conversation ?? inner?.extendedTextMessage?.text ?? inner?.imageMessage?.caption ?? inner?.videoMessage?.caption ?? inner?.documentMessage?.caption;
        if (text != null) await emitEvent({ type: 'message.edit', payload: { channelId: this.channelId, targetExternalId: key.id, text } });
        continue;
      }
      // Pesan dihapus untuk semua
      if (update.message === null && update.messageStubType === 1 /* REVOKE */) {
        await emitEvent({ type: 'message.delete', payload: { channelId: this.channelId, targetExternalId: key.id } });
        continue;
      }
      if (!key.fromMe || update.status == null) continue;
      const status = WA_STATUS[update.status];
      if (!status) continue;
      await emitEvent({ type: 'message.status', payload: { channelId: this.channelId, externalId: key.id, status } });
    }
  }

  private async onPollUpdate(pollId: string, updates: NonNullable<WAMessageUpdate['update']['pollUpdates']>) {
    const raw = await redis.get(`wa:poll:${this.channelId}:${pollId}`);
    const creation = raw ? (JSON.parse(raw, BufferJSON.reviver) as proto.IMessage) : this.sent.get(pollId);
    if (!creation) return;
    const prevKey = `wa:pollvotes:${this.channelId}:${pollId}`;
    const prev = JSON.parse((await redis.get(prevKey)) ?? '[]', BufferJSON.reviver) as typeof updates;
    const all = [...prev, ...updates];
    await redis.set(prevKey, JSON.stringify(all, BufferJSON.replacer), 'EX', 90 * 86400);
    const agg = getAggregateVotesInPollMessage({ message: creation, pollUpdates: all });
    await emitEvent({ type: 'message.poll', payload: { channelId: this.channelId, targetExternalId: pollId, results: agg.map((o) => ({ name: o.name, votes: o.voters.length })) } });
  }

  private remember(msg: WAMessage | undefined) {
    if (!msg?.key.id) return;
    this.sent.set(msg.key.id, msg.message ?? undefined);
    if (this.sent.size > 1000) this.sent.delete(this.sent.keys().next().value!);
  }

  private async ensureWorker() {
    if (this.worker) return;
    const settings = await this.settings();
    const perMinute = settings.rateLimitPerMinute ?? 20;
    this.worker = new Worker<OutboundJob>(QUEUES.waOutbound(this.channelId), (job) => this.handleSend(job), {
      connection: bullConnection,
      concurrency: 1, // urutan pesan per nomor terjaga
      limiter: { max: perMinute, duration: 60_000 },
    });
    this.worker.on('failed', (job, err) => {
      if (!job) return;
      const final = job.attemptsMade >= (job.opts.attempts ?? 1);
      log.warn({ err: err.message, messageId: job.data.messageId, final }, 'kirim WA gagal');
      if (final) {
        void emitEvent({
          type: 'message.status',
          payload: { channelId: this.channelId, messageId: job.data.messageId, externalId: '', status: 'failed', error: err.message },
        });
      }
    });
  }

  private async handleSend(job: Job<OutboundJob>) {
    // Sedang menyambung/merakit ulang? Tunggu dulu agar percobaan ulang BullMQ tidak habis percuma.
    if (this.status !== 'connected' || !this.sock) await this.waitConnected(45_000);
    const sock = this.sock;
    if (!sock || this.status !== 'connected') throw new Error('WhatsApp belum terhubung');
    // ID pesan deterministik per job: bila pengiriman macet lalu diulang, WhatsApp mengenali ID yang sama (tidak terkirim ganda)
    const mid = (i: number) => `3EB0${createHash('md5').update(`${job.data.messageId}:${i}`).digest('hex').slice(0, 28).toUpperCase()}`;
    const withId = (i: number, o?: object) => {
      const messageId = mid(i);
      this.sent.set(messageId, undefined); // echo dari HP untuk ID ini tidak dicatat sebagai pesan "Dari HP"
      return { ...(o ?? {}), messageId };
    };
    const { to, text, attachments = [], action, quoted, status, noTyping, wa } = job.data;
    const settings = await this.settings();

    // Aksi atas pesan yang sudah ada: reaksi, edit, hapus untuk semua
    if (action) {
      const key = { remoteJid: to, id: action.targetExternalId, fromMe: action.type === 'edit' ? true : action.targetFromMe };
      let res: WAMessage | undefined;
      if (action.type === 'react') res = await sock.sendMessage(to, { react: { text: action.emoji, key } });
      else if (action.type === 'edit') res = await sock.sendMessage(to, { text: action.text, edit: key });
      else res = await sock.sendMessage(to, { delete: key });
      this.remember(res);
      return;
    }
    // Status / Story WhatsApp
    if (status) {
      const a = attachments[0];
      const content: AnyMessageContent = a ? buildMedia(a, await storage.get(a.key), text) : { text: text ?? '' };
      const res = await sock.sendMessage('status@broadcast', content, { statusJidList: status.jidList, backgroundColor: status.backgroundColor, font: 1 } as never);
      if (!res?.key.id) throw new Error('Status gagal diposting');
      await emitEvent({ type: 'message.status', payload: { channelId: this.channelId, messageId: job.data.messageId, externalId: res.key.id, status: 'sent' } });
      return;
    }
    const quotedMsg: WAMessage | undefined = quoted
      ? ({ key: { remoteJid: to, id: quoted.externalId, fromMe: quoted.fromMe }, message: { conversation: quoted.text ?? '' } } as WAMessage)
      : undefined;
    const opts = quotedMsg ? { quoted: quotedMsg } : undefined;

    if (settings.typingSimulation !== false && !noTyping && !to.endsWith('@g.us')) {
      await sock.presenceSubscribe(to).catch(() => undefined);
      await sock.sendPresenceUpdate(attachments.length ? 'paused' : 'composing', to);
      await sleep(typingDelay(text));
      await sock.sendPresenceUpdate('paused', to);
    }

    let last: WAMessage | undefined;
    const ctx = wa?.forwarded ? { contextInfo: { isForwarded: true, forwardingScore: 1 } } : {};
    const special = specialContent(wa, text);
    if (special) {
      last = await sock.sendMessage(to, special, withId(0, opts));
      this.remember(last);
      if (wa?.poll && last?.key.id && last.message) {
        await redis.set(`wa:poll:${this.channelId}:${last.key.id}`, JSON.stringify(last.message, BufferJSON.replacer), 'EX', 90 * 86400);
      }
    } else if (!attachments.length) {
      last = await sock.sendMessage(to, { text: text ?? '', ...(wa?.mentions?.length ? { mentions: wa.mentions } : {}), ...ctx } as AnyMessageContent, withId(0, opts));
      this.remember(last);
    } else {
      let captionUsed = false;
      let mi = 0;
      for (const a of attachments) {
        const canCaption = a.kind === 'image' || a.kind === 'video' || a.kind === 'document';
        const caption = !captionUsed && canCaption ? text : undefined;
        if (caption) captionUsed = true;
        let data = await storage.get(a.key);
        let media = a;
        if (a.kind === 'audio' && wa?.ptt && !a.mime.includes('ogg')) {
          data = await toVoiceNote(data).catch(() => data);
          media = { ...a, mime: 'audio/ogg; codecs=opus' };
        }
        const content = buildMedia(media, data, caption, { ptt: wa?.ptt, viewOnce: wa?.viewOnce });
        last = await sock.sendMessage(to, { ...content, ...(caption && wa?.mentions?.length ? { mentions: wa.mentions } : {}), ...ctx } as AnyMessageContent, withId(++mi, captionUsed && caption ? opts : undefined));
        this.remember(last);
      }
      if (text && !captionUsed) {
        last = await sock.sendMessage(to, { text }, withId(99));
        this.remember(last);
      }
    }

    if (!last?.key.id) throw new Error('WhatsApp tidak mengembalikan ID pesan');
    await emitEvent({
      type: 'message.status',
      payload: { channelId: this.channelId, messageId: job.data.messageId, externalId: last.key.id, status: 'sent' },
    });
  }
}

function specialContent(wa: WaSendExtras | undefined, text?: string): AnyMessageContent | null {
  if (wa?.location) return { location: { degreesLatitude: wa.location.lat, degreesLongitude: wa.location.lng, name: wa.location.name, address: wa.location.address } };
  if (wa?.contacts) return { contacts: { displayName: wa.contacts.displayName, contacts: wa.contacts.vcards.map((vcard) => ({ vcard })) } };
  if (wa?.poll) return { poll: { name: wa.poll.name || text || 'Polling', values: wa.poll.options, selectableCount: wa.poll.selectableCount } };
  return null;
}

function buildMedia(a: Attachment, data: Buffer, caption?: string, o: { ptt?: boolean; viewOnce?: boolean } = {}): AnyMessageContent {
  const once = o.viewOnce ? { viewOnce: true } : {};
  switch (a.kind) {
    case 'image':
      return { image: data, caption, mimetype: a.mime, ...once };
    case 'video':
      return { video: data, caption, mimetype: a.mime, ...once };
    case 'audio':
      return { audio: data, mimetype: a.mime, ptt: o.ptt ?? a.mime.includes('ogg'), ...once };
    case 'sticker':
      return { sticker: data };
    default:
      return { document: data, mimetype: a.mime, fileName: a.name ?? 'file', caption };
  }
}
