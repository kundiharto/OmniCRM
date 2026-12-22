import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allocate, convert, dec, margin, markup, priceFromMargin, priceFromMarkup, roundToStep, toStr } from '../src/index.ts';

test('margin ≠ markup dan round-trip', () => {
  assert.equal(toStr(margin(125, 100)!), '0.2');
  assert.equal(toStr(markup(125, 100)!), '0.25');
  assert.equal(toStr(priceFromMargin(100, '0.2')), '125');
  assert.equal(toStr(priceFromMarkup(100, '0.25')), '125');
  for (let i = 0; i < 500; i++) {
    const cost = (Math.random() * 1e6 + 1).toFixed(2);
    const m = (Math.random() * 0.9).toFixed(4);
    const p = priceFromMargin(cost, m);
    assert.ok(margin(p, cost)!.minus(m).abs().lt('1e-30'));
  }
});

test('kasus tepi', () => {
  assert.equal(margin(0, 10), null);
  assert.equal(markup(10, 0), null);
  assert.throws(() => priceFromMargin(10, 1));
  assert.throws(() => roundToStep(10, 0));
});

test('desimal tidak memakai float', () => {
  assert.equal(toStr(dec('0.1').plus('0.2')), '0.3');
  assert.equal(toStr(convert('15750.5', '0.000063'), 6), '0.992282');
});

test('pembulatan kelipatan', () => {
  assert.equal(toStr(roundToStep(12340, 500)), '12500');
  assert.equal(toStr(roundToStep(12340, 500, 'down')), '12000');
  assert.equal(toStr(roundToStep(12001, 500, 'up')), '12500');
  assert.equal(toStr(roundToStep('10.005', '0.01')), '10.01');
});

test('alokasi menjumlah tepat ke total', () => {
  for (let i = 0; i < 300; i++) {
    const n = 1 + Math.floor(Math.random() * 7);
    const w = Array.from({ length: n }, () => String(Math.floor(Math.random() * 100)));
    const total = (Math.random() * 10000).toFixed(2);
    const out = allocate(total, w, 2);
    assert.equal(toStr(out.reduce((a, b) => a.plus(b), dec(0)), 2), toStr(total, 2));
  }
  assert.deepEqual(allocate('100', ['1', '1', '1']).map((x) => toStr(x, 2)), ['33.34', '33.33', '33.33']);
  assert.deepEqual(allocate('10', ['0', '0']).map((x) => toStr(x, 2)), ['5.00', '5.00']);
});
