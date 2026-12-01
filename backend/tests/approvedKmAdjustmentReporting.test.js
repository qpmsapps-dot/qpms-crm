import test from 'node:test';
import assert from 'node:assert/strict';
import { projectManualKmReportRows, attachManualKmRange, loadManualKmReportRows } from '../services/approvedKmAdjustmentReporting.js';
import { summarizeOperationsRows, buildConsolidatedTravelClaimReportDataset } from '../services/operationsSummaryService.js';

const ledger = [
  { id: 'credit', employee_code: 'TN1', payment_month: '2026-12-01', status: 'approved', adjustment_km: 500, financial_impact: 2000 },
  { id: 'debit', employee_code: 'KL1', payment_month: '2026-12-01', status: 'approved', adjustment_km: -120, financial_impact: -960 },
];
const profiles = ['TN', 'KL'].map(state => ({ id: state, employee_code: state + '1', full_name: state + ' Employee', state, role: 'FO', is_active: true, status: 'active' }));
const actor = { employee_code: 'ADMIN', role: 'Admin', is_active: true, status: 'active' };
const filters = { date_from: '2026-12-01', date_to: '2026-12-31', state: null, business: null, status: null };
const base = profiles.map(p => ({ id: p.id, employee_code: p.employee_code, attendance_date: '2026-12-15', status: 'Completed',
  total_approved_km: 200, petrol_amount: 1600, travel_mode: 'car', payable_km_allowed: true, rate_per_km: 8 }));

test('signed adjustments flow into state and consolidated totals without attendance inflation', () => {
  const attendances = [...base, ...projectManualKmReportRows(ledger)];
  const options = { actor, profiles, hierarchyRows: [], liveRows: [], attendances, claims: [], settlements: [], filters };
  const all = summarizeOperationsRows(options);
  assert.equal(all.payable_km, 780); assert.equal(all.petrol_amount, 4240); assert.equal(all.matching_attendance_count, 2);
  const state = summarizeOperationsRows({ ...options, filters: { ...filters, state: 'KL' } });
  assert.equal(state.payable_km, 80); assert.equal(state.petrol_amount, 640); assert.equal(state.matching_attendance_count, 1);
  const report = buildConsolidatedTravelClaimReportDataset(options);
  assert.equal(report.rows.find(r => r.employee_code === 'TN1').final_payable_km, 700);
  assert.equal(report.rows.find(r => r.employee_code === 'KL1').final_payable, 640);
  assert.equal(report.state_sections.reduce((n, s) => n + s.totals.final_payable, 0), 4240);
  assert.equal(report.totals.final_payable, 4240);
  assert.equal(JSON.stringify(report).includes('approval_reference'), false);
});

test('employee detail totals include signed ledger without changing original attendance rows', () => {
  const original = structuredClone(base);
  const dataset = { attendance: base, daily_summary: [], period_summary: { canonical_payable_km: 200, canonical_petrol_amount: 1600, kilometer: 200, distance_amount: 1600, total_amount: 1600, eligible_claim_amount: 1600 } };
  attachManualKmRange(dataset, projectManualKmReportRows([ledger[1]]));
  assert.equal(dataset.period_summary.final_payable_km, 80);
  assert.equal(dataset.period_summary.final_reimbursement, 640);
  assert.equal(dataset.daily_summary[0].claim_amount, -960);
  assert.deepEqual(base, original);
});

test('duplicate and incomplete financial receipts are rejected', () => {
  assert.throws(() => projectManualKmReportRows([ledger[0], ledger[0]]), /Duplicate/);
  assert.throws(() => projectManualKmReportRows([{ ...ledger[0], financial_impact: null }]), /Incomplete/);
});

test('report loading is gated and errors never silently erase approved credits', async () => {
  const calls = [];
  const client = { from(table) {
    calls.push(table);
    const query = { select: () => query, in: () => query, eq: () => query, gte: () => query, lte: () => query,
      order: () => query, range: async () => ({ data: ledger }) };
    return query;
  } };
  assert.deepEqual(await loadManualKmReportRows(client, ['TN1'], filters.date_from, filters.date_to, {}), []);
  assert.equal(calls.length, 0);
  const environment = { KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED: 'true' };
  assert.equal((await loadManualKmReportRows(client, ['TN1', 'KL1'], filters.date_from, filters.date_to, environment)).length, 2);
  await assert.rejects(loadManualKmReportRows(client, ['TN1'], '2026-12-02', filters.date_to, environment), /complete payment months/);
  await assert.rejects(loadManualKmReportRows({ from() { throw new Error('ledger unavailable'); } }, ['TN1'], filters.date_from, filters.date_to, environment), /ledger unavailable/);
});
