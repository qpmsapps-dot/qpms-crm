import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareApprovedKmAdjustment, validateKmAdjustmentRequest } from './approvedKmAdjustmentService.js';

const input = {
  employeeCode: 'QPMSTN10035', claimMonth: '2026-10-01',
  paymentMonth: '2026-11-01', adjustmentKm: 500,
  reason: 'Approved prior-period correction', approvalReference: 'TEST-REF-1',
};
const deps = {
  authorize: async () => ({ id: 'admin-1', canAdjustKm: true }),
  resolveEmployeeRate: async () => 4,
  getFinancialBaseline: async () => ({ eligibleKm: 940.08, baseAmount: 3760.32 }),
  listApprovedAdjustments: async () => [],
};

test('prepares a pending correction without approving or writing', async () => {
  const result = await prepareApprovedKmAdjustment(input, deps);
  assert.equal(result.pendingRow.status, 'pending');
  assert.equal(result.pendingRow.created_by, 'admin-1');
  assert.equal(result.pendingRow.rate_per_km, 4);
  assert.equal(result.preview.payableKm, 1440.08);
  assert.equal(result.preview.payableAmount, 5760.32);
});

test('negative KM reduces payable and reimbursement', async () => {
  const result = await prepareApprovedKmAdjustment({ ...input, adjustmentKm: -120 }, deps);
  assert.equal(result.preview.payableKm, 820.08);
  assert.equal(result.preview.payableAmount, 3280.32);
});

test('rejects unauthorized actor and excessive deduction', async () => {
  await assert.rejects(prepareApprovedKmAdjustment(input, {
    ...deps, authorize: async () => ({ id: 'viewer', canAdjustKm: false }),
  }), /permission denied/);
  await assert.rejects(prepareApprovedKmAdjustment({ ...input, adjustmentKm: -1000 }, deps), /exceeds/);
});

test('rejects malformed month, precision, and missing audit reference', () => {
  assert.throws(() => validateKmAdjustmentRequest({ ...input, paymentMonth: '2026-11-10' }));
  assert.throws(() => validateKmAdjustmentRequest({ ...input, adjustmentKm: 1.234 }));
  assert.throws(() => validateKmAdjustmentRequest({ ...input, approvalReference: '' }));
});
