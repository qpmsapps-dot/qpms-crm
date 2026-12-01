import test from 'node:test';
import assert from 'node:assert/strict';
import { previewApprovedKmAdjustments as preview } from './approvedKmAdjustmentMath.js';

test('fractional-rate deduction rounds half a paisa away from zero like PostgreSQL',()=>{
  for(const [km,expected] of [[0.01,1.01],[-0.01,0.99]]){
    const result=preview({eligibleKm:10,baseAmount:1,adjustments:[{id:'fractional',status:'approved',adjustment_km:km,rate_per_km:0.5}]});
    assert.equal(result.payableAmount,expected);
  }
});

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
test('mixed approved rates affect reimbursement separately from total KM', () => {
  assert.deepEqual(preview({ eligibleKm: 100, baseAmount: 400, adjustments: [
    { id: 'car', status: 'approved', adjustment_km: 10, rate_per_km: 8 },
    { id: 'bike', status: 'approved', adjustment_km: -5, rate_per_km: 4 }
  ] }), { eligibleKm: 100, approvedAdjustmentKm: 5, payableKm: 105, payableAmount: 460 });
});
test('rejects negative reimbursement even if payable KM stays positive', () => {
  assert.throws(() => preview({ eligibleKm: 100, baseAmount: 20, adjustments: [
    { id: 'deduction', status: 'approved', adjustment_km: -10, rate_per_km: 8 }
  ] }), RangeError);
});
test('rejects invalid amounts and non-finite approved KM', () => {
  assert.throws(() => preview({ eligibleKm: -1, baseAmount: 0 }), TypeError);
  assert.throws(() => preview({ eligibleKm: 1, baseAmount: Number.NaN }), TypeError);
  assert.throws(() => preview({ eligibleKm: 1, baseAmount: 4, adjustments: [
    { id: 'bad', status: 'approved', adjustment_km: Infinity, rate_per_km: 4 }
  ] }), TypeError);
});
