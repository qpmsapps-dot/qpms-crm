// Financial reporting projection. Never persists or mutates attendance/GPS rows.
const round = value => Number(Number(value).toFixed(2));
export async function loadManualKmReportRows(client, employeeCodes, from, to, environment = process.env) {
  if (environment.KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED !== 'true') return [];
  const codes = [...new Set(employeeCodes.map(code => String(code).trim().toUpperCase()).filter(Boolean))];
  const rows = [];
  for (let i = 0; i < codes.length; i += 100) {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await client.from('fo_approved_km_adjustments')
        .select('id,employee_code,payment_month,adjustment_km,financial_impact,status')
        .in('employee_code', codes.slice(i, i + 100)).eq('status', 'approved')
        .gte('payment_month', from.slice(0, 7) + '-01').lte('payment_month', to)
        .order('id').range(offset, offset + 999);
      if (error) throw error; // Never silently omit approved financial inputs.
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
  }
  if (rows.length) {
    const monthEnd = new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)), 0)).toISOString().slice(0, 10);
    if (!from.endsWith('-01') || to !== monthEnd) {
      const error = new Error('Select complete payment months to include approved manual KM adjustments.');
      error.statusCode = 409;
      throw error;
    }
  }
  return projectManualKmReportRows(rows);
}
export function projectManualKmReportRows(rows) {
  const months = new Map();
  const ids = new Set();
  for (const row of rows) {
    if (row.status !== 'approved') continue;
    if (!row.id || ids.has(row.id)) throw new Error('Duplicate manual KM ledger row');
    ids.add(row.id);
    if (row.financial_impact == null || !Number.isFinite(Number(row.financial_impact)) || !Number.isFinite(Number(row.adjustment_km))) {
      throw new Error('Incomplete manual KM financial receipt');
    }
    const key = `${row.employee_code}:${row.payment_month}`;
    const result = months.get(key) || { id: null, employee_code: row.employee_code,
      attendance_date: row.payment_month, status: 'Approved financial adjustment',
      manual_financial_only: true, recovery_only: true, manual_km: 0, manual_amount: 0 };
    result.manual_km = round(result.manual_km + Number(row.adjustment_km));
    result.manual_amount = round(result.manual_amount + Number(row.financial_impact));
    months.set(key, result);
  }
  return [...months.values()];
}
export function attachManualKmRange(dataset, rows) {
  for (const row of rows) {
    dataset.daily_summary.push({ attendance_id: null, attendance_ids: [], attendance_date: row.attendance_date,
      status: 'Approved financial adjustment', manual_financial_only: true,
      payable_km: row.manual_km, kilometer: row.manual_km, petrol_amount: row.manual_amount,
      distance_amount: row.manual_amount, total_amount: row.manual_amount, amount: row.manual_amount,
      claim_amount: row.manual_amount });
  }
  const km = round(rows.reduce((sum, row) => sum + row.manual_km, 0));
  const amount = round(rows.reduce((sum, row) => sum + row.manual_amount, 0));
  for (const field of ['canonical_payable_km', 'kilometer']) dataset.period_summary[field] = round(Number(dataset.period_summary[field] || 0) + km);
  for (const field of ['canonical_petrol_amount', 'distance_amount', 'total_amount', 'eligible_claim_amount']) dataset.period_summary[field] = round(Number(dataset.period_summary[field] || 0) + amount);
  dataset.period_summary.final_payable_km = dataset.period_summary.canonical_payable_km;
  dataset.period_summary.final_reimbursement = dataset.period_summary.canonical_petrol_amount;
  // Only aggregate financial rows leave this layer; internal audit data has its own restricted API.
  return dataset;
}
