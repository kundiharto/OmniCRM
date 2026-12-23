import { Queue, Worker } from 'bullmq';
import { and, asc, count, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { decideAutopilot, searchProducts, type AutopilotAction } from '@omni/ai';
import {
  automationRules,
  automationRuns,
  contactIdentities,
  contactTags,
  contacts,
  conversations,
  flowSessions,
  flows,
  leadStatuses,
  messages,
  pipelineStages,
  serviceForms,
  serviceRecords,
  tags,
  tasks,
  type FlowNode,
  type FormField,
  type KeywordMatch,
} from '@omni/db';
import { CHANNEL_CAPABILITIES, HANDOVER_REASONS, REGION_ATTR_KEYS, WS, regionKey, renderNumberedOptions, type HandoverActor, type HandoverReasonCode, type InteractivePayload, type RegionPath } from '@omni/shared';
import { addressOf, applyResolved, resolveAddress } from './address.ts';
import { getRegion, regionsByPostal, searchRegions } from './regions.ts';
import { bullConnection, db, io, log, redis, settings } from '../context.ts';
import { emitToChannel, rooms } from '../realtime.ts';
import { conversationView } from '../views.ts';
import { activeHandover, handoverToHuman } from './handover.ts';
import { applyShiftChange, evaluateAiHours } from './ai-hours.ts';
import { handleCsatReply } from './csat.ts';
import { runTool, toolCatalog } from './ai-tools.ts';
import { maybeAutoTicket } from './tickets.ts';
import { getChannel } from './ingest.ts';
import { sendMessage } from './outbound.ts';
import { notifyLater } from './notifications.ts';
import { supervisorsOf } from './notification-sources.ts';

type Conv = typeof conversations.$inferSelect;
type Session = typeof flowSessions.$inferSelect;
interface Inbound {
  id: string;
  text: string;
  interactiveReplyId?: string;
}

// ── Antrian: satu job per pesan masuk, diproses berurutan per percakapan ──────
export const automationQueue = new Queue<{ conversationId: string; messageId: string }>('automation', {
  connection: bullConnection,
  defaultJobOptions: { attempts: 40, backoff: { type: 'fixed', delay: 1500 }, removeOnComplete: 2000, removeOnFail: 2000 },
});

export function startAutomationWorker() {
  const worker = new Worker<{ conversationId: string; messageId: string }>(
    'automation',
    async (job) => {
      const lock = `auto:lock:${job.data.conversationId}`;
      if (!(await redis.set(lock, job.id ?? '1', 'PX', 120_000, 'NX'))) throw new Error('percakapan sedang diproses — antre');
      try {
        await handleInbound(job.data.conversationId, job.data.messageId);
      } finally {
        await redis.del(lock);
      }
    },
    { connection: bullConnection, concurrency: 6 },
  );
  worker.on('failed', (job, err) => {
    if (!err.message.startsWith('percakapan sedang diproses')) log.error({ err, data: job?.data }, 'otomasi gagal');
  });
  return worker;
}

// ── Utilitas ──────────────────────────────────────────────────────────────────
export function matchKeyword(m: KeywordMatch, text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;
  return m.keywords.some((k) => {
    const kw = k.trim().toLowerCase();
    if (!kw) return false;
    if (m.mode === 'exact') return t === kw;
    if (m.mode === 'starts_with') return t.startsWith(kw);
    if (m.mode === 'regex') {
      try {
        return kw.length <= 200 && new RegExp(k, 'i').test(text);
      } catch {
        return false;
      }
    }
    return new RegExp(`(^|[^\\p{L}\\p{N}])${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'iu').test(t);
  });
}

async function say(conv: Conv, text: string, actor: 'system' | 'ai' = 'system', interactive?: InteractivePayload) {
  const channel = await getChannel(conv.channelId);
  if (!channel) return;
  if (interactive && !CHANNEL_CAPABILITIES[channel.type].interactiveButtons) {
    // ADR-0016: engine tanpa tombol → teks bernomor
    await sendMessage({ type: actor }, conv, { body: renderNumberedOptions(interactive) }, { reply: true });
    return;
  }
  await sendMessage({ type: actor }, conv, { body: interactive ? interactive.body : text, interactive }, { reply: true });
}

async function note(conv: Conv, text: string) {
  await sendMessage({ type: 'system' }, conv, { body: text, isPrivateNote: true });
}

async function refreshConv(conv: Conv) {
  const view = await conversationView(conv.id);
  emitToChannel(conv.workspaceId, conv.channelId, WS.conversationUpsert, view);
}

/** Serahkan ke manusia (ADR-0049). Percakapan yang masih dalam serah terima aktif tidak diserahkan dua kali. */
export async function handover(conv: Conv, reason: string, code: HandoverReasonCode, from: HandoverActor) {
  if (await activeHandover(conv.id)) return;
  await handoverToHuman(conv.id, { reasonCode: code, reasonLabel: reason, from });
}

async function addTag(workspaceId: string, contactId: string, name: string) {
  const n = name.trim().slice(0, 40);
  if (!n) return;
  await db.insert(tags).values({ workspaceId, name: n }).onConflictDoNothing();
  const [t] = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.workspaceId, workspaceId), eq(tags.name, n)));
  await db.insert(contactTags).values({ contactId, tagId: t!.id }).onConflictDoNothing();
}

// ── STOP / MULAI (ADR-0015 §3) ───────────────────────────────────────────────
/** Berhenti total: semua pesan otomatis & ERP (ADR-0050) */
const STOP_WORDS = ['stop', 'berhenti', 'unsubscribe', 'unsub', 'stop semua', 'berhenti semua'];
/** Berhenti dari promosi saja */
const STOP_PROMO_WORDS = ['stop promo', 'stop promosi', 'berhenti promo', 'berhenti promosi'];
/** Balasan harus sesuai level yang benar-benar diterapkan dan menjelaskan cara memilih level lain */
export const STOP_REPLY = {
  all: 'Baik, semua pesan otomatis dari kami dihentikan, termasuk promosi serta pemberitahuan pesanan dan tagihan. Kode verifikasi yang Anda minta sendiri tetap dapat kami kirim, dan kami tetap membalas bila Anda mengirim chat.\n\nHanya ingin berhenti dari promosi? Balas STOP PROMO.\nIngin menerima semuanya lagi? Balas MULAI.',
  marketing: 'Baik, Anda tidak akan menerima pesan promosi lagi. Pemberitahuan pesanan dan tagihan masih dapat kami kirim.\n\nIngin berhenti dari semua pesan otomatis? Balas STOP.\nIngin menerima promosi lagi? Balas MULAI.',
} as const;
const START_WORDS = ['mulai', 'start', 'subscribe'];

/** Hook yang dipanggil saat kontak berhenti berlangganan — Fase 7 mendaftarkan pembatalan kampanye/sequence. */
type OptOutHook = (contactId: string, level: 'marketing' | 'all') => Promise<void>;
const optOutHooks: OptOutHook[] = [];
export function onOptOut(fn: OptOutHook) {
  optOutHooks.push(fn);
}

/** Kontak ini beserta kontak ganda bernomor sama: permintaan pelanggan berlaku untuk semuanya. */
async function samePerson(conv: Conv) {
  const rows = await db.execute<{ id: string }>(sql`
    select c.id from contacts c join contacts me on me.id = ${conv.contactId}
    where c.workspace_id = me.workspace_id and c.merged_into_id is null and not c.is_group and (c.id = me.id or c.phone = me.phone)`);
  return rows.map((r) => r.id);
}

async function handleStop(conv: Conv, msg: Inbound): Promise<boolean> {
  const t = msg.text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!]+$/, '');
  const level = STOP_WORDS.includes(t) ? 'all' as const : STOP_PROMO_WORDS.includes(t) ? 'marketing' as const : null;
  if (level) {
    const now = new Date();
    const ids = await samePerson(conv);
    await db.update(contacts).set({ consentStatus: 'opted_out', consentSource: 'keyword', optedOutAt: now, transactionalOptOut: level === 'all' }).where(inArray(contacts.id, ids));
    await db.update(contactIdentities).set({ consentStatus: 'opted_out', optedOutAt: now }).where(eq(contactIdentities.id, conv.identityId));
    await db.update(flowSessions).set({ status: 'cancelled' }).where(and(eq(flowSessions.conversationId, conv.id), eq(flowSessions.status, 'active')));
    for (const id of ids) for (const h of optOutHooks) await h(id, level).catch((err) => log.error({ err }, 'hook opt-out gagal'));
    await say(conv, STOP_REPLY[level]);
    return true;
  }
  if (START_WORDS.includes(t)) {
    await db.update(contacts).set({ consentStatus: 'opted_in', consentSource: 'keyword', consentAt: new Date(), optedOutAt: null, transactionalOptOut: false }).where(inArray(contacts.id, await samePerson(conv)));
    await db.update(contactIdentities).set({ consentStatus: 'opted_in', optedOutAt: null }).where(eq(contactIdentities.id, conv.identityId));
    await say(conv, await settings.get<string>(conv.workspaceId, 'msg.optInThanks'));
    return true;
  }
  return false;
}

// ── Mesin alur (flow) ─────────────────────────────────────────────────────────
function nodeOf(nodes: FlowNode[], id?: string) {
  return id ? nodes.find((n) => n.id === id) : undefined;
}

async function startFlow(conv: Conv, flow: typeof flows.$inferSelect, vars: Record<string, unknown> = {}) {
  await db.update(flowSessions).set({ status: 'cancelled' }).where(and(eq(flowSessions.conversationId, conv.id), eq(flowSessions.status, 'active')));
  const [s] = await db
    .insert(flowSessions)
    .values({ workspaceId: conv.workspaceId, conversationId: conv.id, flowId: flow.id, nodeId: flow.startNodeId, vars, expiresAt: new Date(Date.now() + flow.timeoutMinutes * 60_000) })
    .returning();
  await runFrom(conv, flow, s!, flow.startNodeId);
}

async function endSession(s: Session, status = 'done') {
  await db.update(flowSessions).set({ status, updatedAt: new Date() }).where(eq(flowSessions.id, s.id));
}

async function setNode(s: Session, nodeId: string, vars: Record<string, unknown>, flow: typeof flows.$inferSelect) {
  await db
    .update(flowSessions)
    .set({ nodeId, vars, updatedAt: new Date(), expiresAt: new Date(Date.now() + flow.timeoutMinutes * 60_000) })
    .where(eq(flowSessions.id, s.id));
  s.nodeId = nodeId;
  s.vars = vars;
}

/** Jalankan node sampai bertemu node yang menunggu jawaban pelanggan. */
async function runFrom(conv: Conv, flow: typeof flows.$inferSelect, s: Session, startId: string | undefined) {
  let id = startId;
  for (let guard = 0; guard < 30 && id; guard++) {
    const node = nodeOf(flow.nodes, id);
    if (!node) break;
    await setNode(s, node.id, s.vars, flow);
    switch (node.type) {
      case 'message':
        await say(conv, node.text);
        id = node.next;
        continue;
      case 'tag':
        await addTag(conv.workspaceId, conv.contactId, node.tag);
        id = node.next;
        continue;
      case 'choice':
        await say(conv, node.text, 'system', {
          type: node.options.length <= 3 ? 'buttons' : 'list',
          body: node.text,
          buttonLabel: node.buttonLabel,
          options: node.options.map((o) => ({ id: o.id, title: o.label })),
        });
        return;
      case 'collect':
        await say(conv, node.prompt);
        return;
      case 'form': {
        const [form] = await db.select().from(serviceForms).where(eq(serviceForms.id, node.formId));
        if (!form) {
          id = node.next;
          continue;
        }
        const vars = { ...s.vars, __form: { formId: form.id, idx: 0, data: {}, items: [], stage: 'field' } };
        await setNode(s, node.id, vars, flow);
        await askField(conv, form.fields[0]!, form);
        return;
      }
      case 'handover':
        await endSession(s);
        await handover(conv, node.note ?? HANDOVER_REASONS.flow_requested, 'flow_requested', 'bot');
        return;
      case 'ai':
        await endSession(s);
        // Percakapan sudah diserahkan ke staf → alur tidak boleh menyalakan AI lagi (ADR-0049)
        if (await activeHandover(conv.id)) return;
        await db.update(conversations).set({ aiMode: 'auto', handledBy: 'ai' }).where(eq(conversations.id, conv.id));
        await refreshConv(conv);
        return;
      case 'end':
        if (node.text) await say(conv, node.text);
        await endSession(s);
        return;
    }
  }
  await endSession(s);
}

function fieldPrompt(f: FormField) {
  if (f.type === 'select' && f.options?.length) return `${f.label}?\n${f.options.map((o, i) => `${i + 1}. ${o}`).join('\n')}`;
  if (f.type === 'product') return `${f.label}? (sebutkan nama produk)`;
  if (f.type === 'date') return `${f.label}? (format: 2026-12-31)`;
  if (f.type === 'region') return `${f.label}? Ketik kode pos (5 angka), atau nama kelurahan/desa dan kecamatan — mis. "Dago, Coblong"${f.required ? '' : ' (ketik - untuk lewati)'}`;
  return `${f.label}?${f.required ? '' : ' (ketik - untuk lewati)'}`;
}

async function askField(conv: Conv, f: FormField, _form: typeof serviceForms.$inferSelect) {
  await say(conv, fieldPrompt(f));
}

function validate(type: FormField['type'] | 'text', raw: string): { ok: boolean; value?: unknown } {
  const v = raw.trim();
  switch (type) {
    case 'email':
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? { ok: true, value: v.toLowerCase() } : { ok: false };
    case 'phone': {
      const d = v.replace(/[^\d+]/g, '');
      return d.replace('+', '').length >= 8 ? { ok: true, value: d } : { ok: false };
    }
    case 'number': {
      const n = Number(v.replace(/[.,](?=\d{3}\b)/g, '').replace(',', '.'));
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
    }
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? { ok: true, value: v } : { ok: false };
    default:
      return v ? { ok: true, value: v.slice(0, 1000) } : { ok: false };
  }
}

const hasRegionText = (a: Record<string, unknown>) => REGION_ATTR_KEYS.some((k) => a[k]);

/** Jawaban wilayah lewat chat (ADR-0029): kode pos / nama → satu kelurahan, atau daftar bernomor. */
async function pickRegion(text: string, options?: string[]): Promise<{ region: RegionPath } | { options: string[]; message: string }> {
  const n = /^\d{1,2}$/.test(text) ? Number(text) : 0;
  if (options?.length && n) {
    const r = options[n - 1] ? await getRegion(options[n - 1]!) : null;
    if (r) return { region: r };
    return { options, message: `Mohon balas dengan nomor 1–${options.length}.` };
  }
  const postal = /^\d{5}$/.test(text);
  const found = postal ? (await regionsByPostal(text)).villages : await searchRegions(text, { level: 4, limit: 11 });
  const exact = postal ? found : found.filter((r) => regionKey(r.name, 4) === regionKey(text.split(',')[0]!, 4));
  const list = exact.length ? exact : found;
  if (list.length === 1) return { region: list[0]! };
  if (!list.length) return { options: [], message: postal ? 'Kode pos tidak ditemukan. Mohon cek lagi, atau ketik nama kelurahan/desa dan kecamatan.' : 'Wilayah tidak ditemukan. Coba format "Kelurahan, Kecamatan" atau kirim kode pos.' };
  if (!postal && list.length > 10) return { options: [], message: 'Terlalu banyak wilayah bernama itu. Tambahkan kecamatan/kota, mis. "Sukamaju, Cilodong, Depok", atau kirim kode pos.' };
  // Satu kode pos bisa mencakup puluhan desa — daftar sepanjang itu tidak layak dikirim lewat chat
  if (list.length > 30) return { options: [], message: `Kode pos itu mencakup ${list.length} desa. Mohon ketik nama kelurahan/desa dan kecamatan, mis. "${list[0]!.name}, ${list[0]!.path[2]!.name}".` };
  const shown = list;
  return { options: shown.map((r) => r.code), message: `Pilih wilayah Anda (balas nomornya):\n${shown.map((r, i) => `${i + 1}. ${r.label}`).join('\n')}` };
}

/** Isi alamat kontak dari jawaban formulir hanya bila belum punya alamat. */
async function fillContactRegion(contactId: string, code: string) {
  const [c] = await db.select().from(contacts).where(eq(contacts.id, contactId));
  if (!c || c.regionCode || hasRegionText(c.customAttrs)) return;
  const attrs = addressOf(c.customAttrs);
  await db.update(contacts).set(applyResolved(c, await resolveAddress({ regionCode: code, street: attrs.alamat, landmark: attrs.patokan }))).where(eq(contacts.id, c.id));
}

const YES = /^(ya|iya|y|yes|ok|oke|setuju|konfirmasi|benar)$/i;
const NO = /^(batal|tidak|no|n|cancel|gak|nggak)$/i;

async function handleFormReply(conv: Conv, flow: typeof flows.$inferSelect, s: Session, node: Extract<FlowNode, { type: 'form' }>, msg: Inbound) {
  const st = (s.vars.__form ?? {}) as { formId: string; idx: number; data: Record<string, unknown>; items: { productId: string; name: string; qty: number; price: number }[]; stage: string; pendingProduct?: { id: string; name: string; price: number }; recordId?: string; regionOptions?: string[] };
  const [form] = await db.select().from(serviceForms).where(eq(serviceForms.id, st.formId));
  if (!form) return runFrom(conv, flow, s, node.next);
  const text = msg.interactiveReplyId === 'form_yes' ? 'ya' : msg.interactiveReplyId === 'form_no' ? 'batal' : msg.text.trim();

  if (st.stage === 'confirm') {
    if (YES.test(text)) {
      await db.update(serviceRecords).set({ status: 'confirmed', confirmedAt: new Date() }).where(eq(serviceRecords.id, st.recordId!));
      // Formulir berisi produk → pesanan resmi (ADR-0020), dihitung ke LTV setelah dibayar
      if (st.items.length) {
        const { createOrder } = await import('../routes/crm-plus.ts');
        await createOrder({ workspaceId: conv.workspaceId, id: null }, { contactId: conv.contactId, conversationId: conv.id, items: st.items.map((i) => ({ productId: i.productId, qty: i.qty, price: i.price })), status: 'confirmed', source: 'form', notes: `Dari formulir: ${form.name}` }).catch((err) => log.error({ err }, 'buat pesanan dari formulir gagal'));
      }
      await say(conv, form.doneText);
      notifyLater({ workspaceId: conv.workspaceId, type: 'service_record', userIds: [...(await supervisorsOf(conv.workspaceId)), conv.assigneeId], title: `${form.name} baru terkonfirmasi`, link: '/automation/records', contactId: conv.contactId, groupKey: `form:${st.recordId}` });
      await setNode(s, node.id, { ...s.vars, __form: undefined }, flow);
      return runFrom(conv, flow, s, node.next);
    }
    if (NO.test(text)) {
      await db.update(serviceRecords).set({ status: 'cancelled' }).where(eq(serviceRecords.id, st.recordId!));
      await say(conv, 'Baik, data dibatalkan dan tidak kami catat.');
      return endSession(s, 'cancelled');
    }
    return say(conv, 'Balas YA untuk konfirmasi atau BATAL untuk membatalkan.');
  }

  const field = form.fields[st.idx]!;
  if (st.stage === 'qty' && st.pendingProduct) {
    const v = validate('number', text);
    if (!v.ok || (v.value as number) <= 0) return say(conv, 'Mohon isi jumlah dengan angka, mis. 2');
    st.items.push({ productId: st.pendingProduct.id, name: st.pendingProduct.name, qty: v.value as number, price: st.pendingProduct.price });
    st.data[field.key] = `${st.pendingProduct.name} × ${v.value}`;
    st.pendingProduct = undefined;
    st.stage = 'field';
    st.idx++;
  } else if (!field.required && text === '-') {
    st.idx++;
    st.stage = 'field';
  } else if (field.type === 'region') {
    const chosen = await pickRegion(text, st.stage === 'region_pick' ? st.regionOptions : undefined);
    if ('options' in chosen) {
      st.stage = chosen.options.length ? 'region_pick' : 'field';
      st.regionOptions = chosen.options;
      await setNode(s, node.id, { ...s.vars, __form: st }, flow);
      return say(conv, chosen.message);
    }
    const r = chosen.region;
    st.data[field.key] = `${r.label}${r.postalCode ? ` ${r.postalCode}` : ''}`;
    st.data[`${field.key}_kode`] = r.code;
    await fillContactRegion(conv.contactId, r.code);
    st.regionOptions = undefined;
    st.stage = 'field';
    st.idx++;
  } else if (field.type === 'product') {
    const [p] = await searchProducts(conv.workspaceId, text, 1);
    if (!p) return say(conv, 'Produk tidak ditemukan di katalog. Mohon sebutkan nama produk yang tersedia.');
    st.pendingProduct = { id: p.id, name: p.name, price: p.price };
    st.stage = 'qty';
    await setNode(s, node.id, { ...s.vars, __form: st }, flow);
    return say(conv, `${p.name} (${new Intl.NumberFormat('id-ID', { style: 'currency', currency: p.currency, maximumFractionDigits: 0 }).format(p.price)}). Jumlahnya berapa?`);
  } else if (field.type === 'select' && field.options?.length) {
    const idx = Number(text) - 1;
    const opt = field.options[idx] ?? field.options.find((o) => o.toLowerCase() === text.toLowerCase());
    if (!opt) return say(conv, `Mohon pilih salah satu:\n${field.options.map((o, i) => `${i + 1}. ${o}`).join('\n')}`);
    st.data[field.key] = opt;
    st.idx++;
  } else {
    const v = validate(field.type, text);
    if (!v.ok) return say(conv, `Format ${field.label} tidak valid, mohon ulangi.`);
    st.data[field.key] = v.value;
    if (field.key === 'nama' || field.key === 'name') await db.update(contacts).set({ name: String(v.value) }).where(and(eq(contacts.id, conv.contactId), sql`${contacts.name} is null`));
    if (field.type === 'email') await db.update(contacts).set({ email: String(v.value) }).where(and(eq(contacts.id, conv.contactId), sql`${contacts.email} is null`));
    st.idx++;
  }

  if (st.idx < form.fields.length) {
    await setNode(s, node.id, { ...s.vars, __form: st }, flow);
    return askField(conv, form.fields[st.idx]!, form);
  }
  // Semua field terisi → catat sebagai menunggu konfirmasi pelanggan
  const total = st.items.length ? st.items.reduce((n, i) => n + i.qty * i.price, 0) : null;
  const [rec] = await db
    .insert(serviceRecords)
    .values({ workspaceId: conv.workspaceId, formId: form.id, formName: form.name, kind: form.kind, contactId: conv.contactId, conversationId: conv.id, data: st.data, items: st.items, total, createdBy: (s.vars.__by as string) ?? 'flow' })
    .returning({ id: serviceRecords.id });
  st.recordId = rec!.id;
  st.stage = 'confirm';
  await setNode(s, node.id, { ...s.vars, __form: st }, flow);
  const summary = form.fields.map((f) => `• ${f.label}: ${st.data[f.key] ?? '-'}`).join('\n');
  const totalLine = total != null ? `\nTotal: ${new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(total)}` : '';
  await say(conv, '', 'system', {
    type: 'buttons',
    body: `${form.confirmText}\n\n${summary}${totalLine}`,
    options: [
      { id: 'form_yes', title: 'YA' },
      { id: 'form_no', title: 'BATAL' },
    ],
  });
}

async function advanceSession(conv: Conv, s: Session, msg: Inbound) {
  const [flow] = await db.select().from(flows).where(eq(flows.id, s.flowId));
  if (!flow) return endSession(s, 'cancelled');
  const node = nodeOf(flow.nodes, s.nodeId);
  if (!node) return endSession(s);
  if (node.type === 'choice') {
    const t = msg.text.trim().toLowerCase();
    const n = Number(t);
    const opt =
      node.options.find((o) => o.id === msg.interactiveReplyId) ??
      (Number.isInteger(n) && n >= 1 ? node.options[n - 1] : undefined) ??
      node.options.find((o) => o.label.toLowerCase() === t);
    if (!opt) {
      return say(conv, node.invalidText ?? 'Pilihan tidak dikenali.', 'system', {
        type: node.options.length <= 3 ? 'buttons' : 'list',
        body: node.invalidText ?? `Mohon pilih salah satu: ${node.options.map((o) => o.label).join(', ')}`,
        buttonLabel: node.buttonLabel,
        options: node.options.map((o) => ({ id: o.id, title: o.label })),
      });
    }
    await setNode(s, node.id, { ...s.vars, [`choice:${node.id}`]: opt.label }, flow);
    return runFrom(conv, flow, s, opt.next);
  }
  if (node.type === 'collect') {
    const v = validate(node.validate, msg.text);
    if (!v.ok) return say(conv, 'Format tidak valid, mohon ulangi.');
    if (node.field.startsWith('contact.')) {
      const k = node.field.slice(8);
      if (['name', 'email', 'phone', 'company'].includes(k)) await db.update(contacts).set({ [k]: String(v.value) }).where(eq(contacts.id, conv.contactId));
    }
    await setNode(s, node.id, { ...s.vars, [node.field]: v.value }, flow);
    return runFrom(conv, flow, s, node.next);
  }
  if (node.type === 'form') return handleFormReply(conv, flow, s, node, msg);
  return runFrom(conv, flow, s, (node as { next?: string }).next);
}

/** Mulai formulir dari luar alur (mis. diputuskan AI) — memakai alur tersembunyi per formulir. */
export async function startFormForConversation(conv: Conv, formId: string, by: 'ai' | 'user') {
  const name = `__form:${formId}`;
  let [flow] = await db.select().from(flows).where(and(eq(flows.workspaceId, conv.workspaceId), eq(flows.name, name)));
  if (!flow) {
    [flow] = await db
      .insert(flows)
      .values({ workspaceId: conv.workspaceId, name, trigger: { type: 'keyword', match: { mode: 'exact', keywords: [] } }, nodes: [{ id: 'f', type: 'form', formId, next: 'e' }, { id: 'e', type: 'end' }], startNodeId: 'f', active: false })
      .returning();
  }
  await startFlow(conv, flow!, { __by: by });
}

// ── Auto-Pilot ────────────────────────────────────────────────────────────────
async function applyAction(conv: Conv, a: AutopilotAction) {
  switch (a.type) {
    case 'add_tag':
      return addTag(conv.workspaceId, conv.contactId, a.name);
    case 'set_lead_status': {
      const [ls] = await db.select().from(leadStatuses).where(and(eq(leadStatuses.workspaceId, conv.workspaceId), sql`lower(${leadStatuses.name}) = lower(${a.name})`));
      if (ls) await db.update(contacts).set({ leadStatusId: ls.id }).where(eq(contacts.id, conv.contactId));
      return;
    }
    case 'set_pipeline_stage': {
      const [st] = await db.select().from(pipelineStages).where(and(eq(pipelineStages.workspaceId, conv.workspaceId), sql`lower(${pipelineStages.name}) = lower(${a.name})`));
      if (st) await db.update(contacts).set({ pipelineStageId: st.id }).where(eq(contacts.id, conv.contactId));
      return;
    }
    case 'create_task':
      await db.insert(tasks).values({
        workspaceId: conv.workspaceId,
        title: String(a.title).slice(0, 200),
        contactId: conv.contactId,
        conversationId: conv.id,
        assigneeId: conv.assigneeId,
        dueAt: new Date(Date.now() + Math.min(Math.max(a.dueInHours ?? 24, 1), 720) * 3600_000),
      });
      return;
    case 'start_form': {
      const [f] = await db.select({ id: serviceForms.id }).from(serviceForms).where(and(eq(serviceForms.id, a.formId), eq(serviceForms.workspaceId, conv.workspaceId), eq(serviceForms.active, true)));
      if (f) await startFormForConversation(conv, f.id, 'ai');
      return;
    }
  }
}

async function runAutopilot(conv: Conv) {
  // Function Calling (ADR-0039): AI boleh memanggil alat → hasilnya dikembalikan ke AI → baru menjawab pelanggan
  const cat = await toolCatalog(conv.workspaceId);
  const rounds = cat.names.size ? await settings.get<number>(conv.workspaceId, 'aitools.maxRounds') : 0;
  let d = await decideAutopilot(conv.id, { toolsPrompt: cat.prompt || undefined, shippingBlock: cat.shippingBlock });
  const results: string[] = [];
  const toolLog: { name: string; ok: boolean }[] = [];
  for (let r = 0; r < rounds; r++) {
    const calls = d.actions.filter((a): a is Extract<AutopilotAction, { type: 'tool' }> => a.type === 'tool').slice(0, 2);
    if (!calls.length || d.handover) break;
    let forced: string | null = null;
    let forcedReply: string | null = null;
    for (const c of calls) {
      const res = await runTool(conv, String(c.name), (c.args && typeof c.args === 'object' ? c.args : {}) as Record<string, unknown>, cat.names);
      results.push(`[${c.name}] ${res.text}`);
      toolLog.push({ name: String(c.name), ok: res.ok });
      if (res.handover) { forced = res.handover; forcedReply = res.handoverReply ?? null; }
    }
    d = forced ? { reply: forcedReply, handover: true, reason: forced, reasonCode: 'tool_failed', actions: [], grounded: true } : await decideAutopilot(conv.id, { toolsPrompt: cat.prompt, shippingBlock: cat.shippingBlock, toolResults: results });
    if (forced) break;
  }
  // Sisa permintaan alat (melebihi batas putaran) tidak dijalankan; tanpa balasan → serahkan ke manusia
  const pendingTool = d.actions.some((a) => a.type === 'tool');
  d.actions = d.actions.filter((a) => a.type !== 'tool');
  if (pendingTool && !d.reply && !d.handover) d = { ...d, handover: true, reason: 'Permintaan alat melebihi batas putaran', reasonCode: 'tool_failed' };
  // AI berpikir beberapa detik: bila selama itu percakapan diserahkan/diambil alih, jangan membalas (ADR-0049)
  const [now] = await db.select({ aiMode: conversations.aiMode }).from(conversations).where(eq(conversations.id, conv.id));
  if (now?.aiMode !== 'auto') return { outcome: 'skipped', detail: { reason: 'AI dihentikan saat menyiapkan balasan' } };
  if (d.reply && !d.handover) {
    await db.update(conversations).set({ handledBy: 'ai' }).where(eq(conversations.id, conv.id));
    await say(conv, d.reply, 'ai');
  } else if (d.reply && d.handover) {
    await say(conv, d.reply, 'ai');
  }
  const applied: string[] = [];
  for (const a of d.actions) {
    try {
      await applyAction(conv, a);
      applied.push(a.type);
    } catch (err) {
      log.warn({ err: (err as Error).message, action: a.type }, 'aksi Auto-Pilot gagal');
    }
  }
  if (d.handover) await handover(conv, d.reason ?? HANDOVER_REASONS.ai_decision, d.reasonCode ?? 'ai_decision', 'ai');
  else await refreshConv(conv);
  return { outcome: d.handover ? 'handover' : 'replied', detail: { reason: d.reason, actions: applied, servedBy: d.servedBy, grounded: d.grounded, ...(d.agent ? { agent: d.agent.name } : {}), ...(toolLog.length ? { tools: toolLog } : {}) } };
}

// ── Pipa utama per pesan masuk ───────────────────────────────────────────────
export async function handleInbound(conversationId: string, messageId: string) {
  const [conv] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
  const [m] = await db.select().from(messages).where(eq(messages.id, messageId));
  if (!conv || !m || m.direction !== 'in') return;
  // Idempotensi: satu keputusan per pesan masuk
  const [run] = await db
    .insert(automationRuns)
    .values({ workspaceId: conv.workspaceId, conversationId, triggerMessageId: messageId, handler: 'pending', outcome: 'pending' })
    .onConflictDoNothing()
    .returning({ id: automationRuns.id });
  if (!run) return;
  const finish = (handler: string, outcome: string, detail: Record<string, unknown> = {}) =>
    db.update(automationRuns).set({ handler, outcome, detail }).where(eq(automationRuns.id, run.id));

  const msg: Inbound = { id: m.id, text: m.body ?? '', interactiveReplyId: (m.meta as { interactiveReplyId?: string }).interactiveReplyId };
  try {
    if (await handleStop(conv, msg)) return void (await finish('stop', 'replied'));
    if (msg.text && (await handleCsatReply(conv, msg.text))) return void (await finish('csat', 'replied'));
    // Tiket otomatis dari komplain (ADR-0038): hanya internal, tidak menghentikan alur balasan
    await maybeAutoTicket(conv, msg.text).catch((err) => log.warn({ err: (err as Error).message }, 'tiket otomatis gagal'));

    const [session] = await db
      .select()
      .from(flowSessions)
      .where(and(eq(flowSessions.conversationId, conv.id), eq(flowSessions.status, 'active')))
      .orderBy(desc(flowSessions.createdAt))
      .limit(1);
    if (session) {
      if (session.expiresAt > new Date()) {
        await advanceSession(conv, session, msg);
        return void (await finish('flow', 'replied', { flowId: session.flowId }));
      }
      await endSession(session, 'expired');
    }

    const activeFlows = await db.select().from(flows).where(and(eq(flows.workspaceId, conv.workspaceId), eq(flows.active, true)));
    const forChannel = (ids: string[]) => !ids.length || ids.includes(conv.channelId);
    const kwFlow = activeFlows.find((f) => forChannel(f.channelIds) && f.trigger.type === 'keyword' && matchKeyword(f.trigger.match, msg.text));
    let flow = kwFlow;
    if (!flow) {
      const [{ n }] = await db.select({ n: count() }).from(messages).where(and(eq(messages.conversationId, conv.id), eq(messages.direction, 'in')));
      if (Number(n) === 1) flow = activeFlows.find((f) => forChannel(f.channelIds) && f.trigger.type === 'new_conversation');
    }
    if (flow) {
      await startFlow(conv, flow);
      return void (await finish('flow', 'replied', { flowId: flow.id, started: true }));
    }

    const rules = await db
      .select()
      .from(automationRules)
      .where(and(eq(automationRules.workspaceId, conv.workspaceId), eq(automationRules.active, true)))
      .orderBy(asc(automationRules.priority));
    for (const r of rules) {
      if (!forChannel(r.channelIds) || !matchKeyword(r.match, msg.text)) continue;
      if (r.onlyUnassigned && conv.assigneeId) continue;
      const cd = `kw:cd:${r.id}:${conv.id}`;
      if (r.cooldownMinutes > 0 && !(await redis.set(cd, '1', 'EX', r.cooldownMinutes * 60, 'NX'))) continue;
      await sendMessage({ type: 'system' }, conv, { body: r.replyText, attachments: r.replyAttachments }, { reply: true });
      await db.update(automationRules).set({ hits: sql`${automationRules.hits} + 1` }).where(eq(automationRules.id, r.id));
      return void (await finish('keyword', 'replied', { ruleId: r.id }));
    }

    // Jam Kerja AI (ADR-0037): jadwal dapat memindahkan percakapan antara tim dan AI
    const shiftChange = await evaluateAiHours(conv);
    if (shiftChange) {
      await applyShiftChange(conv.id, shiftChange);
      conv.aiMode = shiftChange.aiMode;
      await note(conv, shiftChange.note);
    }
    if (conv.aiMode === 'auto') {
      const res = await runAutopilot(conv);
      return void (await finish('autopilot', res.outcome, res.detail));
    }
    await finish('none', 'skipped');
  } catch (err) {
    await finish('error', 'failed', { error: (err as Error).message });
    throw err;
  }
}

/** Sesi alur yang kedaluwarsa (dipanggil berkala). */
export async function expireSessions() {
  await db.update(flowSessions).set({ status: 'expired' }).where(and(eq(flowSessions.status, 'active'), gt(sql`now()`, flowSessions.expiresAt)));
}
