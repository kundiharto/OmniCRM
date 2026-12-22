/** Fase 29 (ADR-0037): logika murni — Jam Kerja AI, tahapan customer, parser CSAT, paket industri, registry. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { waCloudAdapter } from '../../../packages/channels/src/adapters/wa-cloud.ts';
import { INDUSTRY_PACKS, SETTINGS_REGISTRY, SETTING_GROUPS, aiHoursShift, deriveStage, isTeamOnShift, parseCsatReply } from '@omni/shared';
import { RECIPES } from '../src/services/auto-recipes.ts';

const cfg = { mode: 'outside', startHour: 8, endHour: 17, days: 'weekdays' } as const;
const at = (iso: string) => new Date(iso); // 2026-12-14 = Senin; WIB = UTC+7

describe('Jam Kerja AI', () => {
  test('mati → tidak mengatur', () => assert.equal(aiHoursShift({ ...cfg, mode: 'off' }, 'Asia/Jakarta', at('2026-12-14T20:00:00Z')), null));
  test('jam kerja hari Senin → tim; malam → AI; akhir pekan → AI', () => {
    assert.equal(aiHoursShift(cfg, 'Asia/Jakarta', at('2026-12-14T03:00:00Z')), 'team'); // 10.00 WIB
    assert.equal(aiHoursShift(cfg, 'Asia/Jakarta', at('2026-12-14T16:00:00Z')), 'ai'); // 23.00 WIB
    assert.equal(aiHoursShift(cfg, 'Asia/Jakarta', at('2026-12-13T03:00:00Z')), 'ai'); // Minggu
    assert.equal(aiHoursShift(cfg, 'Asia/Jakarta', at('2026-12-14T10:00:00Z')), 'ai'); // 17.00 tepat = selesai
  });
  test('zona waktu ikut workspace; mon_sat & every_day; jendela melewati tengah malam', () => {
    assert.equal(isTeamOnShift(cfg, 'Asia/Makassar', at('2026-12-14T00:30:00Z')), true); // 08.30 WITA
    assert.equal(isTeamOnShift({ ...cfg, days: 'mon_sat' }, 'Asia/Jakarta', at('2026-12-12T03:00:00Z')), true); // Sabtu
    assert.equal(isTeamOnShift({ ...cfg, days: 'every_day' }, 'Asia/Jakarta', at('2026-12-13T03:00:00Z')), true);
    assert.equal(isTeamOnShift({ startHour: 20, endHour: 4, days: 'every_day' }, 'Asia/Jakarta', at('2026-12-14T18:00:00Z')), true); // 01.00 WIB
    assert.equal(isTeamOnShift({ startHour: 9, endHour: 9, days: 'every_day' }, 'Asia/Jakarta', at('2026-12-14T18:00:00Z')), true); // sama = 24 jam
  });
});

describe('Tahapan customer', () => {
  const now = at('2026-12-13T00:00:00Z');
  const f = { hasInbound: false, paidOrders: 0, isCustomerStatus: false, lastActivityAt: null as Date | null };
  test('visitor → lead → buyer', () => {
    assert.equal(deriveStage(f, now).stage, 'visitor');
    assert.equal(deriveStage({ ...f, hasInbound: true }, now).stage, 'lead');
    assert.equal(deriveStage({ ...f, hasInbound: true, paidOrders: 1 }, now).stage, 'buyer');
    assert.equal(deriveStage({ ...f, isCustomerStatus: true }, now).stage, 'buyer');
  });
  test('dormant & saran langkah berikut', () => {
    const lead = deriveStage({ ...f, hasInbound: true, lastActivityAt: at('2026-12-01T00:00:00Z') }, now);
    assert.equal(lead.dormant, true);
    assert.equal(lead.next.key, 'revive-lead');
    assert.equal(deriveStage({ ...f, hasInbound: true, lastActivityAt: at('2026-12-12T00:00:00Z') }, now).next.key, 'offer');
    assert.equal(deriveStage({ ...f, hasInbound: true, paidOrders: 1, lastActivityAt: at('2026-12-12T00:00:00Z') }, now).next.key, 'review');
    assert.equal(deriveStage({ ...f, hasInbound: true, unpaidOrderNumber: 'ORD-1' }, now).next.key, 'collect-payment');
  });
});

describe('Parser jawaban CSAT', () => {
  test('menerima skor sah', () => {
    assert.deepEqual(parseCsatReply('5'), { score: 5, comment: null });
    assert.deepEqual(parseCsatReply(' 4 '), { score: 4, comment: null });
    assert.deepEqual(parseCsatReply('3/5'), { score: 3, comment: null });
    assert.deepEqual(parseCsatReply('5 - mantap pelayanannya'), { score: 5, comment: 'mantap pelayanannya' });
    assert.deepEqual(parseCsatReply('2, agak lama balasnya'), { score: 2, comment: 'agak lama balasnya' });
  });
  test('menolak yang bukan jawaban', () => {
    for (const t of ['5 botol', '0', '6', '10', 'bagus', '', '12345', '1 kg gula']) assert.equal(parseCsatReply(t), null, t);
  });
});

describe('Paket industri & registry', () => {
  test('10 paket lengkap, id unik, resep ada di registry resep', () => {
    assert.equal(INDUSTRY_PACKS.length, 10);
    assert.equal(new Set(INDUSTRY_PACKS.map((p) => p.id)).size, 10);
    const keys = new Set(RECIPES.map((r) => r.key));
    for (const p of INDUSTRY_PACKS) {
      assert.ok(p.persona && p.instructions && p.kb.length >= 2 && p.quickReplies.length >= 1 && p.tags.length >= 1, p.id);
      for (const r of p.recipes) assert.ok(keys.has(r), `${p.id}: resep ${r}`);
      for (const q of p.quickReplies) assert.match(q.shortcode, /^[a-z0-9_-]{2,20}$/, p.id);
    }
  });
  test('parameter baru terdaftar, grup ada, bawaan valid', () => {
    const groups = new Set(SETTING_GROUPS.map((g) => g.id));
    const keys = ['ai.temperaturePreset', 'ai.maxAutoReplies', 'ai.replyLanguage', 'ai.memoryCurrentTopic', 'jamai.mode', 'jamai.startHour', 'jamai.endHour', 'jamai.days', 'csat.enabled', 'csat.expireHours', 'csat.promptText', 'csat.thanksText'];
    for (const k of keys) { const d = SETTINGS_REGISTRY.find((x) => x.key === k); assert.ok(d, k); assert.ok(groups.has(d!.group), k); }
    // Pengiriman ke pelanggan nyata & mode AI otomatis harus mati secara bawaan
    assert.equal(SETTINGS_REGISTRY.find((x) => x.key === 'csat.enabled')!.default, false);
    assert.equal(SETTINGS_REGISTRY.find((x) => x.key === 'jamai.mode')!.default, 'off');
  });
});

describe('Referral Click-to-WhatsApp (webhook Cloud API)', () => {
  const rt = { config: { phoneNumberId: '111', accessToken: 'x', appSecret: 'y', verifyToken: 'z' } } as any;
  const hook = (m: Record<string, unknown>) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '111' }, contacts: [{ wa_id: '62811', profile: { name: 'A' } }], messages: [{ id: 'w1', from: '62811', timestamp: '1', type: 'text', text: { body: 'Halo' }, ...m }] } }] }] });
  test('referral iklan dibawa ke meta pesan', () => {
    const r = waCloudAdapter.parseWebhook(hook({ referral: { source_type: 'ad', source_id: '999', source_url: 'https://fb.me/x', headline: 'Promo Desember', ctwa_clid: 'abc' } }), rt);
    assert.deepEqual(r.inbound[0]!.meta, { referral: { sourceType: 'ad', sourceId: '999', sourceUrl: 'https://fb.me/x', headline: 'Promo Desember', ctwaClid: 'abc' } });
  });
  test('tanpa referral → tanpa meta', () => assert.equal(waCloudAdapter.parseWebhook(hook({}), rt).inbound[0]!.meta, undefined));
});
