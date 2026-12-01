import test from 'node:test';
import assert from 'node:assert/strict';
import { previewApprovedKmAdjustments as preview } from './approvedKmAdjustmentMath.js';

test('approved prior-period 500 KM correction increases payable, not GPS KM', () => {
  assert.deepEqual(preview({ eligibleKm: 940.08, baseAmount: 3760.32, adjustments: [
    { id: 'oct-claim', status: 'approved', adjustment_km: 500, rate_per_km: 4 }
  ] }), { eligibleKm: 940.08, approvedAdjustmentKm: 500, payableKm: 1440.08, payableAmount: 5760.32 });
});
test('pending and reversed entries do not affect totals', () => {
  assert.equal(preview({ eligibleKm: 20, baseAmount: 80, adjustments: [
    { id: 'a', status: 'pending', adjustment_km: 100, rate_per_km: 4 },
    { id: 'b', status: 'reversed', adjustment_km: -5, rate_per_km: 4 }
  ] }).payableKm, 20);
});
test('negative approved adjustment reduces payable', () => {
  assert.equal(preview({ eligibleKm: 100, baseAmount: 400, adjustments: [
    { id: 'a', status: 'approved', adjustment_km: -25, rate_per_km: 4 }
  ] }).payableAmount, 300);
});
test('rejects over-deduction and duplicate credits', () => {
  assert.throws(() => preview({ eligibleKm: 10, baseAmount: 40, adjustments: [
    { id: 'a', status: 'approved', adjustment_km: -11, rate_per_km: 4 }
  ] }), RangeError);
  assert.throws(() => preview({ eligibleKm: 10, baseAmount: 40, adjustments: [
    { id: 'a', status: 'approved', adjustment_km: 1, rate_per_km: 4 },
    { id: 'a', status: 'approved', adjustment_km: 1, rate_per_km: 4 }
  ] }), TypeError);
});
