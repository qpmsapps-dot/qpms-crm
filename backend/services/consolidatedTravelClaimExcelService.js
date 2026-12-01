import * as XLSX from 'xlsx';
import { buildConsolidatedTravelClaimReport } from './operationsSummaryService.js';

// Explicit public columns: financial totals only, no approval/source provenance.
function row(record, name = record.employee_name) {
  return { 'Employee Code': record.employee_code || '', 'Employee Name': name || '',
    State: record.state_name || '', 'Final Payable KM': record.final_payable_km ?? record.total_km_travelled ?? 0,
    'Distance Reimbursement': record.distance_reimbursement || 0,
    'Other Transport': record.other_transport_mode_amount || 0, Parking: record.parking_amount || 0,
    'Calculated Claim': record.calculated_claim ?? record.total_claim ?? 0,
    'Finance Adjustment': record.finance_adjustment || 0, 'Final Reimbursement': record.final_payable || 0 };
}
export function renderConsolidatedTravelClaimExcel(dataset) {
  const workbook = XLSX.utils.book_new();
  const append = (name, rows) => XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), name);
  append('Consolidated', dataset.rows.map(record => row(record)));
  append('State Totals', dataset.state_sections.map(section => row({ ...section.totals, state_name: section.state_name }, 'State total')));
  for (const section of dataset.state_sections) {
    append(section.state_code.replace(/[\\/?*\[\]:]/g, '_').slice(0, 31), section.rows.map(record => row(record)));
  }
  append('Grand Total', [row(dataset.totals, 'All states')]);
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}
export async function buildConsolidatedTravelClaimExcel(client, actor, query, today) {
  const dataset = await buildConsolidatedTravelClaimReport(client, actor, query, today);
  return { buffer: renderConsolidatedTravelClaimExcel(dataset),
    filename: `QPMS_Travel_Claims_${dataset.applied_filters.date_from}_${dataset.applied_filters.date_to}.xlsx` };
}
