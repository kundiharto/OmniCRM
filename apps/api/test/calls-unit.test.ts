/** Panggilan WhatsApp (ADR-0047): keputusan murni, transisi hasil, dan penerjemahan event Baileys (mock, tanpa koneksi). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { callThreadText, decideCall, nextCallOutcome, normalizePhone, parseCallAllowList, type CallPolicyInput } from '@omni/shared';
import { callPayload, endedElsewhere } from '../../wa-gateway/src/calls.ts';

const base: CallPolicyInput = { action: 'always', reply: 'all', teamOnShift: true, allowed: false, isGroup: false, ageSec: 1, optedOut: false, cooldownActive: false };
const decide = (o: Partial<CallPolicyInput>) => { const { reject, reply } = decideCall({ ...base, ...o }); return [reject, reply]; };

describe('decideCall', () => {
  test('bawaan: tidak menolak, tidak membalas', () => assert.deepEqual(decide({ action: 'none', reply: 'off' }), [false, false]));
  test('di luar jam kerja', () => {
    assert.deepEqual(decide({ action: 'outside_hours', reply: 'rejected', teamOnShift: true }), [false, false]);
    assert.deepEqual(decide({ action: 'outside_hours', reply: 'rejected', teamOnShift: false }), [true, true]);
  });
  test('grup, karantina, dan pengecualian hanya dicatat', () => {
    for (const o of [{ isGroup: true }, { quarantined: true }, { allowed: true }]) assert.deepEqual(decide(o), [false, false]);
  });
  test('STOP & jeda menahan balasan, bukan penolakan', () => {
    assert.deepEqual(decide({ optedOut: true }), [true, false]);
    assert.deepEqual(decide({ cooldownActive: true }), [true, false]);
  });
  test('panggilan lama: tidak ditolak; sangat lama: tidak dibalas', () => {
    assert.deepEqual(decide({ ageSec: 60 }), [false, true]);
    assert.deepEqual(decide({ ageSec: 60, reply: 'rejected' }), [false, false]);
    assert.deepEqual(decide({ ageSec: 3600 }), [false, false]);
  });
});

test('transisi hasil: final tidak ditimpa event susulan', () => {
  assert.equal(nextCallOutcome('ringing', 'timeout'), 'missed');
  assert.equal(nextCallOutcome('ringing', 'terminate'), 'cancelled');
  assert.equal(nextCallOutcome('ringing', 'accept'), 'answered');
  assert.equal(nextCallOutcome('answered', 'terminate'), 'answered');
  assert.equal(nextCallOutcome('answered', 'timeout'), 'answered');
  assert.equal(nextCallOutcome('declined', 'terminate'), 'declined');
  for (const s of ['accept', 'reject', 'timeout', 'terminate', 'offer'] as const) assert.equal(nextCallOutcome('rejected_auto', s), 'rejected_auto');
});

test('daftar pengecualian menormalkan nomor Indonesia', () => {
  assert.deepEqual([...parseCallAllowList('0812 3456 7890\n+62 813-1111-2222, abc;', normalizePhone)], ['6281234567890', '6281311112222']);
  assert.equal(parseCallAllowList('', normalizePhone).size, 0);
});

test('teks thread', () => assert.equal(callThreadText({ isVideo: true, outcome: 'missed' }), '📞 Panggilan video tak terjawab'));

describe('event Baileys → payload', () => {
  const ev = { chatId: '1@lid', from: '123456@lid', callerPn: '6281234567890@s.whatsapp.net', id: 'C1', date: new Date(1000), status: 'offer' as const, offline: false, isVideo: true };
  test('LID dengan nomor: identitas = nomor, penolakan memakai JID asli', () => {
    const p = callPayload('ch', ev)!;
    assert.equal(p.identifier, '6281234567890');
    assert.equal(p.from, '123456@lid');
    assert.equal(p.replyAddress, '123456@lid');
    assert.equal(p.isVideo, true);
  });
  test('LID tanpa nomor: identitas = LID', () => {
    const p = callPayload('ch', { ...ev, callerPn: undefined })!;
    assert.equal(p.phone, undefined);
    assert.equal(p.identifier, '123456@lid');
  });
  test('sinyal teknis & panggilan dari diri sendiri diabaikan', () => {
    for (const status of ['ringing', 'preaccept', 'transport', 'relaylatency'] as const) assert.equal(callPayload('ch', { ...ev, status }), undefined);
    assert.equal(callPayload('ch', ev, '6281234567890:12@s.whatsapp.net'), undefined);
  });
  test('terminate karena ditangani di HP dikenali', () => {
    const node = (reason?: string) => ({ tag: 'call', attrs: {}, content: [{ tag: 'terminate', attrs: { 'call-id': 'C1', ...(reason ? { reason } : {}) } }] });
    assert.deepEqual(endedElsewhere(node('accepted_elsewhere')), { callId: 'C1', status: 'accept' });
    assert.deepEqual(endedElsewhere(node('rejected_elsewhere')), { callId: 'C1', status: 'reject' });
    assert.equal(endedElsewhere(node()), undefined);
  });
});
