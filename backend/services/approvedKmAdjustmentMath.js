// Pure financial preview helper; does not persist or approve adjustments.
// Match PostgreSQL numeric round: ties round away from zero for deductions too.
const cents = value => Math.sign(value) * Math.round((Math.abs(value) + Number.EPSILON) * 100);
const kmHundredths = value => Math.round((value + Number.EPSILON) * 100);
function finiteNonnegative(value, field) {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) || Number(value) < 0) {
    throw new TypeError(field + ' must be a finite nonnegative number');
  }
  return Number(value);
}
export function previewApprovedKmAdjustments({ eligibleKm, baseAmount, adjustments = [] }) {
  const baseKm = kmHundredths(finiteNonnegative(eligibleKm, 'eligibleKm'));
  const baseCents = cents(finiteNonnegative(baseAmount, 'baseAmount'));
  if (!Array.isArray(adjustments)) throw new TypeError('adjustments must be an array');
  const seen = new Set();
  let signedKm = 0;
  let adjustmentCents = 0;
  for (const row of adjustments) {
    if (row.status !== 'approved') continue;
    if (!row.id || seen.has(row.id)) throw new TypeError('approved adjustments require unique ids');
    seen.add(row.id);
    const km = Number(row.adjustment_km);
    const rate = Number(row.rate_per_km);
    if (!Number.isFinite(km) || km === 0 || !Number.isFinite(rate) || rate < 0) {
      throw new TypeError('invalid approved adjustment or rate');
    }
    signedKm += kmHundredths(km);
    adjustmentCents += cents(km * rate);
  }
  if (baseKm + signedKm < 0) throw new RangeError('approved deduction exceeds eligible payable KM');
  if (baseCents + adjustmentCents < 0) throw new RangeError('approved deduction exceeds payable reimbursement');
  return {
    eligibleKm: baseKm / 100,
    approvedAdjustmentKm: signedKm / 100,
    payableKm: (baseKm + signedKm) / 100,
    payableAmount: (baseCents + adjustmentCents) / 100,
  };
}
