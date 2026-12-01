import { previewApprovedKmAdjustments } from './approvedKmAdjustmentMath.js';

// Backend-only orchestration. Callers must supply trusted authorization and rate
// resolution; no browser-supplied rate or approval identity is accepted.
const month = value => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])-01$/.test(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const finite = value => typeof value === 'number' && Number.isFinite(value);

export function validateKmAdjustmentRequest(input) {
  if (!input || !nonempty(input.employeeCode) || !month(input.claimMonth) ||
      !month(input.paymentMonth) || !nonempty(input.reason) ||
      !nonempty(input.approvalReference) || !finite(input.adjustmentKm) ||
      input.adjustmentKm === 0 || Math.abs(input.adjustmentKm) > 9999999999 ||
      Math.abs(Math.round(input.adjustmentKm * 100) - input.adjustmentKm * 100) > 0.00001) {
    throw new TypeError('Invalid KM adjustment request');
  }
  return {
    employee_code: input.employeeCode.trim(),
    claim_month: input.claimMonth,
    payment_month: input.paymentMonth,
    adjustment_km: input.adjustmentKm,
    reason: input.reason.trim(),
    approval_reference: input.approvalReference.trim(),
  };
}

/**
 * Prepare a pending ledger entry, never an approved reimbursement.
 * All injected dependencies must be trusted server-side implementations.
 */
export async function prepareApprovedKmAdjustment(input, {
  authorize, resolveEmployeeRate, getFinancialBaseline, listApprovedAdjustments,
}) {
  const row = validateKmAdjustmentRequest(input);
  if (![authorize, resolveEmployeeRate, getFinancialBaseline, listApprovedAdjustments]
    .every(fn => typeof fn === 'function')) {
    throw new TypeError('Trusted backend dependencies are required');
  }
  const actor = await authorize({ employeeCode: row.employee_code, paymentMonth: row.payment_month });
  if (!actor?.id || actor.canAdjustKm !== true) throw new Error('KM adjustment permission denied');
  const rate = await resolveEmployeeRate({ employeeCode: row.employee_code, paymentMonth: row.payment_month });
  if (!finite(rate) || rate < 0) throw new TypeError('Trusted employee rate unavailable');
  const baseline = await getFinancialBaseline({ employeeCode: row.employee_code, paymentMonth: row.payment_month });
  if (!baseline || !finite(baseline.eligibleKm) || !finite(baseline.baseAmount)) {
    throw new TypeError('Trusted financial baseline unavailable');
  }
  const approved = await listApprovedAdjustments({ employeeCode: row.employee_code, paymentMonth: row.payment_month });
  if (!Array.isArray(approved)) throw new TypeError('Approved adjustment ledger unavailable');
  const preview = previewApprovedKmAdjustments({
    eligibleKm: baseline.eligibleKm,
    baseAmount: baseline.baseAmount,
    adjustments: [...approved, {
      id: '__proposed__', status: 'approved',
      adjustment_km: row.adjustment_km, rate_per_km: rate,
    }],
  });
  return {
    pendingRow: { ...row, rate_per_km: rate, created_by: actor.id, status: 'pending' },
    preview,
  };
}
