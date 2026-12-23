export const attendanceColumns = [
  ['state', 'State'], ['hk_aop', 'HK AOP'], ['mepc_aop', 'MEPC AOP'], ['total_aop', 'Total AOP'],
  ['hk_actual', 'HK actual'], ['mepc_actual', 'MEPC actual'], ['total_actual', 'Total actual'],
  ['hk_target', 'HK target'], ['mepc_target', 'MEPC target'], ['total_target', 'Total target'],
  ['hk_pct', 'HK %'], ['mepc_pct', 'MEPC %'], ['overall_pct', 'Overall %'],
];
export const attendanceColumnsFor = report=>{
  const columns=report?.scope==='hk-mis'?attendanceColumns.filter(([key])=>key==='state'||key.startsWith('hk_')):report?.scope==='mepc-mis'?attendanceColumns.filter(([key])=>key==='state'||key.startsWith('mepc_')):attendanceColumns;
  return report?.total?.goods_receiving_actual==null?columns:columns.flatMap(column=>column[0]==='hk_actual'
    ?[column,['goods_receiving_actual','Goods Receiving (included in HK)']]:[column]);
};
export function attendanceAopCoverage(report, state) {
  if (report?.state_aop_source === 'nov_2026_central_mis_temporary') {
    const states = (report.states || []).filter(row => !state || row.state === state);
    const rounded = value => Math.round((value + Number.EPSILON) * 1e8) / 1e8;
    const hk_aop = rounded(states.reduce((sum, row) => sum + row.hk_aop, 0));
    const mepc_aop = rounded(states.reduce((sum, row) => sum + row.mepc_aop, 0));
    // The counts here are reporting states, never approved store-level AOP coverage.
    return { stores: states.length, configured: states.length, missing: 0,
      hk_aop, mepc_aop, total_aop: rounded(hk_aop + mepc_aop) };
  }
  const stores = (report?.stores || []).filter(store => !state || store.state === state);
  const configured = stores.filter(store => !store.missing_aop.includes(report.cutoff));
  // Match the report's eight-decimal presentation precision after summing; avoid
  // exposing binary floating-point noise in Excel without changing AOP inputs.
  const rounded = value => Math.round((value + Number.EPSILON) * 1e8) / 1e8;
  const hk_aop = rounded(configured.reduce((total, store) => total + store.hk_aop, 0));
  const mepc_aop = rounded(configured.reduce((total, store) => total + store.mepc_aop, 0));
  return { stores: stores.length, configured: configured.length, missing: stores.length - configured.length, hk_aop, mepc_aop, total_aop: rounded(hk_aop + mepc_aop) };
}
export function attendanceAopValue(report, row, key) {
  if (row.store_code) return row.missing_aop.includes(report.cutoff) ? null : row[key];
  if (report?.state_aop_source === 'nov_2026_central_mis_temporary') return row[key] ?? null;
  if (report?.state_aop_source === 'nov_2026_central_mis_carry_forward') return row.missing_aop.length ? null : row[key];
  const state = row.state === report.total.state ? undefined : row.state.replace(/ Total$/, '');
  const coverage = attendanceAopCoverage(report, state);
  return coverage.configured ? coverage[key] : null;
}
export function attendanceExportRows(report, scope = 'states') {
  const store = scope === 'stores';
  const permitted=attendanceColumnsFor(report);
  const columns = store ? [['store_code', 'Store Code'], ['store_name', 'Store Name'], ['source_state', 'Original Geographic State'], ...permitted] : permitted;
  const rows = scope === 'consolidated' ? [report.total] : scope === 'stores' ? report.stores : [...report.states, report.total];
  return [columns.map(([, label]) => label), ...rows.map(row => columns.map(([key]) =>
    key.includes('aop') ? attendanceAopValue(report, row, key) ?? 'N/A' :
      (row.missing_aop.length && key.includes('target')) || (key.endsWith('_pct') && row[key] == null) ? 'N/A' : row[key] ?? ''))];
}
export function attendancePeriodRows(report) {
  return [['Selected reporting date',report.requested_cutoff || report.cutoff],['Attendance updated through',report.attendance_cutoff || 'No uploads for the selected month'],['Calculation cutoff',report.cutoff],['AOP scope',report.aop_scope_note || 'Approved AOP in authorized scope']];
}
export async function exportRetailAttendance(report, scope) {
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Attendance');
  sheet.addRow(['Reliance Retail Attendance', report.view, report.cutoff]);
  sheet.addRows(attendancePeriodRows(report));
  sheet.addRow(['Missing attendance dates', report.total.missing_dates.join(', ')]);
  sheet.addRow(['Missing AOP dates', report.total.missing_aop.join(', ')]);
  const coverage = attendanceAopCoverage(report);
  sheet.addRow(['AOP coverage at cutoff', report.state_aop_source === 'nov_2026_central_mis_temporary'
    ? `Temporary Central MIS November 2026: ${coverage.configured} reporting states; no store-level AOP allocation. Incomplete attendance dates remain N/A.`
    : report.state_aop_source === 'nov_2026_central_mis_carry_forward'
    ? 'State totals may use carried-forward November AOP; store rows use approved store AOP only.'
    : `${coverage.configured} of ${coverage.stores} stores; ${coverage.missing} missing. Aggregate AOP is the configured subtotal; incomplete targets and percentages remain N/A.`]);
  if(report.scope!=='hk-mis')sheet.addRow(['MEPC target policy', report.mepc_target_policy || 'Aggregate 7-day planning cycle; not employee weekly-off allocation']);
  sheet.addRow(['Unique employees with positive attendance', report.employee_counts?.unique_employees ?? 'N/A']);
  sheet.addRow(['Attended employee-days', report.employee_counts?.employee_days ?? 'N/A']);
  if(report.scope!=='mepc-mis')sheet.addRow(['HK replacement attendance', report.replacement_mapping_status || 'Unavailable / pending source mapping']);
  sheet.addRows(attendanceExportRows(report, scope));
  sheet.columns.forEach(column => { column.width = 22; });
  const bytes = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = `retail-attendance-${report.view}-${report.cutoff}-${scope}.xlsx`; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportRetailAttendanceSource(batch) {
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  const source = batch.raw_source || {};
  const sheet = workbook.addWorksheet('Source rows');
  sheet.addRow(['File',batch.filename,'SHA-256',batch.checksum]);
  sheet.addRow(['Source row',...(source.headers || [])]);
  for(const row of source.rows || []) sheet.addRow([row.source_row,...row.raw_cells]);
  const exceptions=workbook.addWorksheet('Exceptions');
  exceptions.addRow(['Source row','Disposition','Employee','Site','Date','Reasons']);
  for(const disposition of ['rejected','excluded']) for(const row of source[disposition] || []) exceptions.addRow([row.source_row,disposition,row.employee_code,row.store_code,row.attendance_date,row.reasons.join('; ')]);
  const audit=workbook.addWorksheet('Import audit');
  for(const key of ['id','filename','checksum','status','uploaded_at','committed_at','correction_reason']) audit.addRow([key,batch[key] || '']);
  const bytes=await workbook.xlsx.writeBuffer();
  const url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  const anchor=document.createElement('a');anchor.href=url;anchor.download='retail-attendance-source-'+batch.id+'.xlsx';anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
