import test from 'node:test';
import assert from 'node:assert/strict';
import { projectManualKmReportRows, attachManualKmRange, loadManualKmReportRows } from '../services/approvedKmAdjustmentReporting.js';
import { summarizeOperationsRows, buildConsolidatedTravelClaimReportDataset } from '../services/operationsSummaryService.js';
import { overlayRecoveryRows, loadApprovedOctoberRecoveries } from '../services/foOctoberRecoveryReportingService.js';
import { buildEmployeeRangeExcelRows } from '../../src/utils/employeeRangeReport.js';
import { renderConsolidatedTravelClaimExcel } from '../services/consolidatedTravelClaimExcelService.js';
import { buildConsolidatedTravelClaimPdf } from '../services/consolidatedTravelClaimPdfService.js';
import { PDFParse } from 'pdf-parse';
import * as XLSX from 'xlsx';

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

test('attendance-status subsets cannot silently omit or misallocate monthly manual adjustments',()=>{
  const options={actor,profiles,hierarchyRows:[],liveRows:[],attendances:[...base,...projectManualKmReportRows(ledger)],claims:[],settlements:[],filters:{...filters,status:'Active'}};
  for(const build of [summarizeOperationsRows,buildConsolidatedTravelClaimReportDataset]){
    assert.throws(()=>build(options),error=>error.statusCode===409&&/All Status/.test(error.message));
  }
});

test('employee detail totals include signed ledger without changing original attendance rows', () => {
  const original = structuredClone(base);
  const dataset = { attendance: base, daily_summary: [], period_summary: { canonical_payable_km: 200, canonical_petrol_amount: 1600, kilometer: 200, distance_amount: 1600, total_amount: 1650, eligible_claim_amount: 50, other_transport_amount: 30, parking_amount: 20 } };
  attachManualKmRange(dataset, projectManualKmReportRows([ledger[1]]));
  assert.equal(dataset.period_summary.final_payable_km, 80);
  assert.equal(dataset.period_summary.final_reimbursement, 690);
  assert.equal(dataset.daily_summary[0].claim_amount, 0);
  assert.equal(dataset.period_summary.eligible_claim_amount,50);
  assert.equal(dataset.period_summary.other_transport_amount,30);
  assert.equal(dataset.period_summary.parking_amount,20);
  assert.deepEqual(base, original);
  const exported=buildEmployeeRangeExcelRows(dataset).periodSummary[0];
  assert.equal(exported['Final Payable KM'],80);
  assert.equal(exported['Distance Reimbursement'],640);
});

function clientFor(tables) {
  return { from(table) {
    const q={select:()=>q,eq:()=>q,in:()=>q,gte:()=>q,lte:()=>q,order:()=>q,
      range:async(a,b)=>({data:(tables[table]||[]).slice(a,b+1),error:null})};return q;
  } };
}
test('recovery and manual projections count applied credits once and reconcile Excel totals', async()=>{
  const recoveries=[
    {id:'applied',employee_code:'TN1',attendance_date:'2026-12-15',applied_to_attendance:true,added_km:100,amount:800,evidence:{}},
    {id:'unapplied',employee_code:'TN1',attendance_date:'2026-12-15',applied_to_attendance:false,added_km:20,amount:160,evidence:{}},
  ];
  const loaded=await loadApprovedOctoberRecoveries(clientFor({fo_km_incremental_credits:recoveries}),['TN1'],'2026-12-01','2026-12-31',{KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED:'true'});
  const attendances=[...overlayRecoveryRows(base,loaded),...projectManualKmReportRows(ledger)];
  const dataset=buildConsolidatedTravelClaimReportDataset({actor,profiles,hierarchyRows:[],liveRows:[],attendances,claims:[],settlements:[],filters});
  assert.equal(dataset.totals.total_km_travelled,800);
  assert.equal(dataset.totals.final_payable,4400);
  const workbook=XLSX.read(renderConsolidatedTravelClaimExcel(dataset),{type:'buffer'});
  const read=name=>XLSX.utils.sheet_to_json(workbook.Sheets[name]);
  assert.equal(read('Consolidated').find(r=>r['Employee Code']==='TN1')['Final Payable KM'],720);
  assert.equal(read('Grand Total')[0]['Final Reimbursement'],4400);
  assert.equal(read('State Totals').reduce((n,r)=>n+r['Final Reimbursement'],0),4400);
  assert.equal(JSON.stringify(read('Consolidated')).includes('approval_reference'),false);
});
test('standard PDF uses the same signed financial totals and excludes restricted provenance',async()=>{
  const prior=process.env.KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED;
  process.env.KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED='true';
  try {
    const client=clientFor({profiles,fo_attendance:base,fo_approved_km_adjustments:ledger.map(r=>({...r,approval_reference:'RESTRICTED-TEST-REF',reason:'PRIVATE-AUDIT-REASON'}))});
    const result=await buildConsolidatedTravelClaimPdf(client,actor,filters,'2026-12-31');
    assert.equal(result.dataset.totals.final_payable,4240);
    const parser=new PDFParse({data:result.buffer});
    try {
      const {text}=await parser.getText();
      assert.match(text,/4,240\.00/);
      assert.equal(text.includes('RESTRICTED-TEST-REF'),false);
      assert.equal(text.includes('PRIVATE-AUDIT-REASON'),false);
    } finally {await parser.destroy();}
  } finally {
    if(prior===undefined)delete process.env.KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED;
    else process.env.KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED=prior;
  }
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
