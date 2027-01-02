import {isCooRetailViewer} from '../shared/retailCooViewer.js';
import { createHash, randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import XLSX from 'xlsx';
import { attendanceTimeSource, summarizeAttendanceExceptions } from '../shared/retailAttendanceExceptions.js';
import { hydrateAttendanceExceptionTimes } from './retailAttendanceExceptionSource.js';
import { acquireAttendancePreviewSlot, parseAttendanceWorkbookStreaming } from './retailAttendanceXlsx.js';
import {compactPreviewSummary,encodeAttendanceSource,decodeAttendanceSource,previewDatabase} from './retailAttendancePreviewAudit.js';
import { retailAccess, assertRetailAccess } from './relianceRetailManagementService.js';
import { ATTENDANCE_MAX_FILE_BYTES, GOODS_RECEIVING, isGoodsReceiving, attendanceClass, attendanceCredit, validDate, stateLabel, reportingState, STATE_OPTIONS, storeKey, indiaToday } from '../shared/retailAttendance.js';
import {retailMonthlyAopSource} from './retailMonthlyAopSource.js';
import {uploadedAttendanceCutoff,authorizedAttendanceSummary,authorizedAttendanceTrend,usesMonthlyAop} from '../shared/retailAttendanceReporting.js';
export {uploadedAttendanceCutoff} from '../shared/retailAttendanceReporting.js';
import {retailMisRole,assertRetailMis} from '../shared/retailMisAccess.js';
import {isRetailLeadership} from '../shared/retailSouthHeadAccess.js';
import {retailStoreCodeIndex,alternateRetailStoreCodes} from '../shared/retailStoreCodes.js';

export const ATTENDANCE_COLUMNS = Object.freeze({ employee_code: 'EP No', employee_name: 'EP Name', store_code: 'Site Code', attendance_date: 'Att. Date', original_status: 'Att. Status', class: 'Class' });
export function attendanceError(statusCode, message, code = 'retail_attendance_invalid') { return Object.assign(new Error(message), { statusCode, code }); }
export function attendanceAccess(profile, write = false) {
  if(retailMisRole(profile?.role)){
    assertRetailMis(profile._retailMis,profile._retailMisModule);
    if(!['attendance-hk','attendance-mepc','imports'].includes(profile._retailMisModule))throw attendanceError(403,'Attendance class assignment required.');
    return {admin:write,state:null,mis:profile._retailMis};
  }
  assertRetailAccess(profile, 'dashboard');
  if (profile.is_active === false || (profile.status && storeKey(profile.status) !== 'ACTIVE')) throw attendanceError(403, 'Active profile required.');
  if(isCooRetailViewer(profile)) {
    if(write)throw attendanceError(403,'COO Retail reports are read-only.');
    return {admin:false,state:null};
  }
  // Reuse the existing global Retail administrator role mapping, not browser claims.
  const admin = retailAccess({ ...profile, business: '' }).allowed;
  if (write && !admin) throw attendanceError(403, 'Only authorized administrators may upload or correct attendance.');
  const leadership = isRetailLeadership(profile);
  // Multi-state reporting requires the server-injected, effective state grants.
  if (leadership && !Array.isArray(profile._retailRoleStates)) throw attendanceError(403, 'Verified Retail state grants required.');
  const states=leadership ? profile._retailRoleStates : null;
  if (leadership && !states.length) throw attendanceError(403, 'Verified Retail state grants required.');
  const state = admin || leadership ? null : stateLabel(profile.state);
  if (!admin && !leadership && (!state || ['ALL', 'ALL STATES', 'ALLSTATES', 'AP', 'ANDHRA PRADESH'].includes(state))) throw attendanceError(403, 'An unambiguous authorized Retail state is required.');
  return leadership ? { admin, state, states } : { admin, state };
}

// Check declared ZIP expansion before invoking the existing Excel parser.
export function validateExcelContainer(bytes, filename) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > ATTENDANCE_MAX_FILE_BYTES || !/\.xlsx$/i.test(filename) || filename.length > 200) throw attendanceError(400, 'Select a non-empty .xlsx file, maximum 15 MB.');
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (bytes.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw attendanceError(400, 'Invalid Excel ZIP container.');
  const entries = bytes.readUInt16LE(end + 10); let offset = bytes.readUInt32LE(end + 16); let expanded = 0;
  if (entries > 2000 || !entries) throw attendanceError(400, 'Workbook has too many ZIP entries.');
  for (let n = 0; n < entries; n++) {
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) throw attendanceError(400, 'Invalid ZIP directory.');
    const size = bytes.readUInt32LE(offset + 24); expanded += size;
    const length = bytes.readUInt16LE(offset + 28);
    const name = bytes.toString('utf8', offset + 46, offset + 46 + length);
    if (expanded > 60 * 1024 * 1024 || /vbaProject|externalLinks|\.\.\//i.test(name) || bytes.readUInt16LE(offset + 8) & 1) throw attendanceError(400, 'Encrypted, macro, external-link or oversized workbook is not supported.');
    const local = bytes.readUInt32LE(offset + 42); const compressed = bytes.readUInt32LE(offset + 20); const method = bytes.readUInt16LE(offset + 10);
    if (local + 30 > bytes.length || bytes.readUInt32LE(local) !== 0x04034b50 || ![0,8].includes(method) || bytes.readUInt16LE(local + 8) !== method) throw attendanceError(400, 'Unsupported ZIP entry.');
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    if (start + compressed > bytes.length) throw attendanceError(400, 'Truncated ZIP content.');
    try {
      const actual = method === 0 ? bytes.subarray(start,start+compressed) : inflateRawSync(bytes.subarray(start,start+compressed), { maxOutputLength: Math.max(1,size) });
      if (actual.length !== size) throw new Error('ZIP size mismatch');
    } catch { throw attendanceError(400, 'Unsafe or invalid compressed workbook content.'); }
    offset += 46 + length + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
  }
}

export function parseAttendanceWorkbook(bytes, filename) {
  validateExcelContainer(bytes, filename);
  let book;
  try { book = XLSX.read(bytes, { type: 'buffer', cellDates: false, cellFormula: true }); }
  catch { throw attendanceError(400, 'Excel workbook cannot be read.'); }
  const sheets = book.SheetNames.filter(name => {
    const sheet = book.Sheets[name];
    if (!sheet['!ref']) return false;
    const range = XLSX.utils.decode_range(sheet['!ref']);
    if (range.e.r > 50000 || range.e.c > 100) throw attendanceError(400, 'Workbook exceeds 50,000 rows or 101 columns.');
    const headers = XLSX.utils.sheet_to_json(sheet, { header: 1, range: 0, blankrows: false })[0] || [];
    return Object.values(ATTENDANCE_COLUMNS).every(h => headers.filter(v => String(v).trim() === h).length === 1);
  });
  if (sheets.length !== 1) throw attendanceError(400, `Exactly one attendance sheet must have these headers: ${Object.values(ATTENDANCE_COLUMNS).join(', ')}.`);
  const sheet = book.Sheets[sheets[0]];
  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: true });
  const indexes = Object.fromEntries(Object.entries(ATTENDANCE_COLUMNS).map(([key, header]) => [key, grid[0].findIndex(v => String(v).trim() === header)]));
  const rows = [];
  for (let index = 1; index < grid.length; index++) {
    const values = grid[index];
    if (values.every(v => v === '')) continue;
    const row = { source_row: index + 1, raw_cells: values, raw_formulas: {} };
    for (let c = 0; c < values.length; c++) { const cell = sheet[XLSX.utils.encode_cell({r:index,c})]; if (cell?.f) row.raw_formulas[c] = cell.f; }
    for (const [key, column] of Object.entries(indexes)) {
      const cell = sheet[XLSX.utils.encode_cell({ r: index, c: column })];
      if (cell?.f) throw attendanceError(400, `Formula in mandatory attendance field at row ${index + 1}.`);
      row[key] = values[column];
      if (['employee_code','store_code'].includes(key) && cell?.t === 'n') row[key] = XLSX.utils.format_cell(cell);
      if (key === 'attendance_date' && typeof row[key] === 'number') {
        const date = XLSX.SSF.parse_date_code(row[key], { date1904: !!book.Workbook?.WBProps?.date1904 });
        row[key] = date ? `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}` : '';
      }
    }
    const timeSource = attendanceTimeSource(grid[0], values, row.raw_formulas);
    if (timeSource) row.time_source = timeSource;
    rows.push(row);
  }
  return { sheet: sheets[0], headers: grid[0], rows };
}

function uploadAttendanceClass(row) {
  // Keep the agreed historical cutover: pre-December Goods Receiving remains audit-only.
  if(isGoodsReceiving(row.class)&&String(row.attendance_date??'')<'2026-12-01') throw Error('Goods Receiving starts with December 2026 attendance.');
  return attendanceClass(row.class);
}

export function validateAttendanceRows(rows, stores) {
  const masters = retailStoreCodeIndex(stores);
  if ([...masters.values()].some(store=>store===null)) throw attendanceError(409, 'Duplicate normalized Retail Store Master code.');
  const employeeDaySite = row=>`${storeKey(row.employee_code)}:${masters.get(storeKey(row.store_code))?.id ?? storeKey(row.store_code)}:${row.attendance_date}`;
  const keys = new Map(); const duplicates = new Set();
  for (const r of rows) { try { uploadAttendanceClass(r); } catch { continue; } const key = employeeDaySite(r); if (keys.has(key)) duplicates.add(key); keys.set(key, true); }
  const valid = []; const rejected = []; const excluded = [];
  for (const row of rows) {
    const errors = [];
    if (String(row.class ?? '').trim()) {
      try { uploadAttendanceClass(row); } catch {
        excluded.push({source_row: row.source_row, employee_code: storeKey(row.employee_code), store_code: storeKey(row.store_code), attendance_date: String(row.attendance_date ?? ''), original_class: String(row.class), reasons: ['Excluded class; retained as source evidence, not an HK/MEPC attendance credit.']});
        continue;
      }
    }
    const store = masters.get(storeKey(row.store_code));
    if (!store) errors.push('Unknown Reliance Retail Store Code');
    if (!storeKey(row.employee_code)) errors.push('Missing Employee Code');
    if (!String(row.employee_name ?? '').trim()) errors.push('Missing Employee Name');
    let kind; let credit;
    try { kind = uploadAttendanceClass(row); } catch (e) { errors.push(e.message); }
    try { credit = attendanceCredit(row.original_status); } catch (e) { errors.push(e.message); }
    try { validDate(row.attendance_date); } catch (e) { errors.push(e.message); }
    if (typeof row.attendance_date === 'string' && row.attendance_date > indiaToday()) errors.push('Future Attendance Date');
    if (duplicates.has(employeeDaySite(row))) errors.push('Duplicate Employee / Site / Attendance Date');
    if (errors.length) rejected.push({ source_row: row.source_row, employee_code: storeKey(row.employee_code), store_code: storeKey(row.store_code), attendance_date: String(row.attendance_date ?? ''), original_class: String(row.class ?? ''), original_status: String(row.original_status ?? ''), reasons: errors });
    else valid.push({ source_row: row.source_row, employee_code: storeKey(row.employee_code), employee_name: String(row.employee_name).trim(), retail_store_id: store.id, store_code: store.store_code,
      class: kind, ...(isGoodsReceiving(row.class) ? { attendance_subclass: GOODS_RECEIVING } : {}), original_status: String(row.original_status), credit, attendance_date: row.attendance_date,
      ...(row.time_source ? { time_source: row.time_source } : {}) });
  }
  const totals = new Map();
  for (const row of valid) { const key = row.employee_code + ':' + row.attendance_date; totals.set(key, (totals.get(key) || 0) + row.credit); }
  const accepted = valid.filter(row => {
    if (totals.get(row.employee_code + ':' + row.attendance_date) <= 1) return true;
    rejected.push({...row, reasons:['Employee daily credit exceeds 1 across sites; resolve allocation before importing this employee/day.']}); return false;
  });
  return { valid: accepted, rejected, excluded };
}

async function data(query) { const result = await query; if (result.error) throw result.error; return result.data; }
async function pages(makeQuery, read = data) {
  const rows = [];
  for (let from = 0; from < 100000; from += 1000) {
    const page = await read(makeQuery().range(from, from + 999)); rows.push(...(page || []));
    if (page.length < 1000) return rows;
  }
  throw attendanceError(413, 'Result exceeds the reporting limit. Narrow the selected scope.');
}
async function scopedStores(client, profile, state = '', read = data, inventory = null) {
  const scope = attendanceAccess(profile);
  if (state && scope.state && reportingState(state) !== reportingState(scope.state)) throw attendanceError(403, 'State is outside your authorized Retail scope.');
  // Only the authoritative state grants supplied by the Retail middleware.
  const allowedStates=scope.states ? new Set(scope.states) : null;
  const stores = (await pages(() => client.from('reliance_retail_store_master').select('id,store_code,store_name,state,status,alternate_store_codes:metadata->alternate_store_codes').order('id'), read)).map(({metadata,...store})=>({...store,alternate_store_codes:alternateRetailStoreCodes({...store,metadata})}));
  if(inventory)inventory.stores=stores;
  const globalCodes=retailStoreCodeIndex(stores);
  if(scope.mis&&stores.some(s=>(scope.mis.role==='CENTRAL_MIS'||scope.mis.states.includes(s.state))&&[storeKey(s.store_code),...alternateRetailStoreCodes(s)].some(code=>globalCodes.get(code)===null)))throw attendanceError(409,'Ambiguous canonical Store Code; reconcile Store Master before attendance operations.');
  if(scope.mis)return stores.filter(s=>(scope.mis.role==='CENTRAL_MIS'||scope.mis.states.includes(s.state))&&(!state||s.state===state));
  return stores.filter(s => (!scope.state || stateLabel(s.state) === scope.state) && (!allowedStates || allowedStates.has(s.state)) && (!state || reportingState(s.state) === reportingState(state)));
}

export async function previewRetailAttendance(client, profile, bytes, filename, context = {}) {
  attendanceAccess(profile, true);
  const releasePreview = acquireAttendancePreviewSlot();
  const started=performance.now(),timings={},countsLog={};let currentStage='parse',failure=null;
  const step=async(stage,run)=>{currentStage=stage;const t=performance.now();try{return await run()}finally{timings[stage]=Math.round(performance.now()-t)}};
  try {
  const parsed = await step('parse',()=>parseAttendanceWorkbookStreaming(bytes, filename, ATTENDANCE_COLUMNS,{signal:context.signal}));
  const stores = await step('store_master',()=>scopedStores(client, profile,'',query=>previewDatabase(query,'store_master',context.signal)));
  if(retailMisRole(profile?.role)){
    const kinds=profile._retailMisModule==='imports'?['HK','MEPC']:[profile._retailMisModule==='attendance-hk'?'HK':'MEPC'];
    const scopedCodes=retailStoreCodeIndex(stores);
    if(parsed.rows.some(r=>{try{return !kinds.includes(uploadAttendanceClass(r))||!scopedCodes.get(storeKey(r.store_code));}catch{return true;}}))throw attendanceError(403,'Whole upload rejected: every row must belong to the assigned attendance class and canonical state scope.');
  }
  const result = await step('validation',()=>validateAttendanceRows(parsed.rows, stores));
  Object.assign(countsLog,{source_rows:parsed.rows.length,valid_rows:result.valid.length,rejected_rows:result.rejected.length,excluded_rows:result.excluded.length});
  const checksum = createHash('sha256').update(bytes).digest('hex');
  const existing = await step('lookup',()=>previewDatabase(client.from('retail_attendance_uploads').select('id,status,uploaded_by,validation_summary').eq('kind', 'attendance').eq('checksum', checksum).maybeSingle(),'lookup',context.signal));
  if(retailMisRole(profile?.role)&&existing&&existing.uploaded_by!==profile.id)throw attendanceError(409,'This workbook already belongs to another uploader. Its audit and ownership were not changed.');
  if (existing?.status === 'committed') return { ...compactPreviewSummary(existing.validation_summary), id: existing.id, idempotent: true, committed: true };
  const snapshot = await step('conflicts',()=>previewDatabase(client.rpc('rpc_retail_attendance_conflict_snapshot', { p_rows: result.valid }),'conflicts',context.signal));
  if (!snapshot || !Array.isArray(snapshot.records) || !Number.isSafeInteger(snapshot.count) || snapshot.count !== snapshot.records.length
    || snapshot.count > 100000 || snapshot.records.some(r=>!r||typeof r.id!=='string'||!r.id) || new Set(snapshot.records.map(r=>r.id)).size !== snapshot.count) {
    throw attendanceError(413,'A complete attendance conflict snapshot could not be verified. Narrow the upload; no preview was saved.');
  }
  const conflicts = snapshot.records;
  countsLog.conflict_rows = conflicts.length;
  if(retailMisRole(profile?.role)&&conflicts.some(r=>!stores.some(s=>s.id===r.retail_store_id)||(profile._retailMisModule!=='imports'&&r.class!==(profile._retailMisModule==='attendance-hk'?'HK':'MEPC'))))throw attendanceError(403,'Employee/day conflicts extend outside this assigned scope; independent reconciliation required.');
  const dates = [...new Set(result.valid.map(r => r.attendance_date))].sort();
  const countStart=performance.now();const countMaps=Object.fromEntries(['attendance_date','class','original_status'].map(k=>[k,new Map()]));
  for(const row of parsed.rows)for(const [key,map]of Object.entries(countMaps)){const value=String(row[key]??'');map.set(value,(map.get(value)||0)+1)}
  const counts = key => Object.fromEntries([...countMaps[key]].sort(([a],[b])=>a<b?-1:a>b?1:0));
  const summary = compactPreviewSummary({ total_rows: parsed.rows.length, valid_rows: result.valid.length, rejected_rows: result.rejected.length, rejected: result.rejected,
    excluded_rows: result.excluded.length, excluded: result.excluded, date_counts: counts('attendance_date'), class_counts: counts('class'), status_counts: counts('original_status'), affected_records: conflicts, affected_record_count: conflicts.length, conflict_snapshot_complete: true, dates, sheet: parsed.sheet, preview: result.valid.slice(0, 100), can_commit: result.valid.length > 0,
    note: 'Only validated rows are imported. Rejected/conflicting and excluded rows remain in source history and receive no attendance credit.' });
  timings.summary=Math.round(performance.now()-countStart);
  const previewKey = randomUUID();
  const rawSource=await step('audit_encode',()=>encodeAttendanceSource({sheet:parsed.sheet,headers:parsed.headers,rows:parsed.rows,excluded:result.excluded,rejected:result.rejected}));
  Object.assign(countsLog,{source_audit_json_bytes:rawSource.uncompressed_bytes,compressed_source_base64_bytes:rawSource.data.length});
  const batch = { kind: 'attendance', filename, checksum, uploaded_by: profile.id, uploaded_at: new Date().toISOString(), date_from: dates[0] || null, date_to: dates.at(-1) || null,
    total_rows: summary.total_rows, valid_rows: summary.valid_rows, rejected_rows: summary.rejected_rows, validation_summary: { ...summary, preview_key: previewKey },
    raw_source: rawSource, payload: result.valid, expected_ids: conflicts.map(row => row.id).sort() };
  const saved = await step('audit_save',()=>previewDatabase(existing ? client.from('retail_attendance_uploads').update(batch).eq('id', existing.id).eq('status', 'preview').select('id').single()
    : client.from('retail_attendance_uploads').insert(batch).select('id').single(),'audit_save',context.signal));
  return { ...summary, id: saved.id, preview_key: previewKey };
  } catch(error){failure={stage:error.stage||currentStage,code:error.code||'PREVIEW_FAILED',dependency_code:error.dependency_code||null,dependency_status:error.dependency_status||null};throw error;
  } finally {
    releasePreview();
    try{(context.log||console.info)('[RetailAttendancePreview]',JSON.stringify({request_id:context.requestId||null,upload_ms:context.uploadMs??null,timings,...countsLog,total_ms:Math.round(performance.now()-started),rss_bytes:process.memoryUsage().rss,outcome:failure?'failed':'completed',failure}));}catch{/* Diagnostics must not change preview/audit semantics. */}
  }
}

export async function commitRetailAttendance(client, profile, input) {
  attendanceAccess(profile, true);
  if (typeof input.replace !== 'boolean' || typeof input.preview_key !== 'string') throw attendanceError(400, 'Preview and explicit import/correction confirmation required.');
  return data(client.rpc('rpc_commit_retail_attendance_upload', { p_batch: input.id, p_actor: profile.id, p_replace: input.replace,
    p_reason: String(input.reason || '').trim().slice(0, 500), p_preview_key: input.preview_key }));
}

export async function retailAttendanceReport(client, profile, input = {}) {
  const requestedCutoff = input.cutoff ? validDate(input.cutoff) : indiaToday();
  if (requestedCutoff > indiaToday()) throw attendanceError(400, 'Future attendance cutoff is not supported.');
  if (input.view && !['daily', 'mtd'].includes(input.view)) throw attendanceError(400, 'Invalid attendance view.');
  const scope = attendanceAccess(profile),inventory={};
  const allStores = await scopedStores(client, profile,'',data,inventory);
  const states = [...new Set(allStores.map(s => reportingState(s.state)))].filter(s => STATE_OPTIONS.includes(s)).sort();
  const requestedState = input.state ? reportingState(input.state) : '';
  if (requestedState && !STATE_OPTIONS.includes(requestedState)) throw attendanceError(400, 'Invalid reporting state.');
  if(requestedState&&!states.includes(requestedState))throw attendanceError(403,'State is outside your authorized scope.');
  const storeId=input.store_id||input.store;
  if(storeId&&!allStores.some(s=>s.id===storeId&&(!requestedState||reportingState(s.state)===requestedState)))throw attendanceError(403,'Store is outside your authorized scope.');
  const selected = allStores.filter(s => (!requestedState || reportingState(s.state) === requestedState)&&(!storeId||s.id===storeId));
  const from = input.view === 'daily' ? requestedCutoff : requestedCutoff.slice(0,7)+'-01';
  const args={p_store_ids:selected.map(s=>s.id),p_from:from,p_to:requestedCutoff};
  const source = await data(client.rpc('rpc_retail_attendance_report_source',args));
  const trendSource=input.view==='daily'?await data(client.rpc('rpc_retail_attendance_report_source',{...args,p_from:requestedCutoff.slice(0,7)+'-01'})):source;
  const latestUploaded=uploadedAttendanceCutoff(trendSource.attendance,requestedCutoff);
  const cutoff=input.view==='daily'?requestedCutoff:latestUploaded||requestedCutoff;
  const activeSourceIds=new Set([...source.attendance.map(r=>r.retail_store_id),...source.aop.map(r=>r.retail_store_id)]);
  const visibleStores=selected.filter(s=>s.status==='Active'||activeSourceIds.has(s.id));
  const authorizedStates=scope.states||scope.mis?.states||(scope.state?[scope.state]:allStores.map(s=>s.state));
  const aop=await retailMonthlyAopSource(client,visibleStores,requestedCutoff,source.aop);
  const options={stores:visibleStores,allowStateBaseline:!storeId,coverageStores:selected,catalogStores:inventory.stores,authorizedStates,attendance:source.attendance,aop,cutoff,view:input.view||'mtd'};
  const summary=authorizedAttendanceSummary(options);
  const trend=authorizedAttendanceTrend({...options,attendance:trendSource.attendance,aop:usesMonthlyAop(requestedCutoff)?aop:trendSource.aop});
  return {...summary,requested_cutoff:requestedCutoff,attendance_cutoff:latestUploaded,trend,trend_latest_imported_date:latestUploaded,
    employee_counts:source.employee_counts||null,available_states:states,latest_imported_date:latestUploaded,can_upload:scope.admin,
    aop_mapping_blocked:'Budget workbook has conflicting proposed/current/WO and regional sources. Approved sheet, component totals and effective dates must be confirmed before AOP import.'};
}

export async function retailAttendanceEmployees(client, profile, input) {
  const stores = await scopedStores(client, profile);
  const store = stores.find(s => s.id === input.store_id);
  if (!store) throw attendanceError(403, 'Store is outside your authorized scope.');
  const date = validDate(input.date);
  const page = Math.max(0, Number.parseInt(input.page, 10) || 0);
  let query=client.from('retail_employee_daily_attendance').select('employee_code,employee_name,store_code_snapshot,class,attendance_subclass,attendance_date,original_status,credit')
    .eq('retail_store_id', input.store_id).eq('attendance_date', date).is('superseded_at', null);
  const kind=retailMisRole(profile.role)?profile._retailMisModule==='attendance-hk'?'HK':profile._retailMisModule==='attendance-mepc'?'MEPC':null:null;
  if(kind)query=query.eq('class',kind);
  const rows=await data(query.order('employee_code').range(page*100,page*100+100));
  if(kind&&rows.some(row=>row.class!==kind))throw attendanceError(502,'Attendance employee class mismatch.');
  return rows.map(row => ({ ...row, reporting_state: reportingState(store.state), original_geographic_state: store.state }));
}

export async function retailAttendanceExceptions(client, profile, input = {}) {
  attendanceAccess(profile);
  let cutoff;
  try { cutoff = validDate(input.cutoff); } catch (error) { throw attendanceError(400, error.message); }
  if (cutoff > indiaToday() || !['daily', 'mtd'].includes(input.view || 'mtd')) throw attendanceError(400, 'Invalid exception reporting period.');
  const stores = await scopedStores(client, profile);
  const state = input.state ? reportingState(input.state) : '';
  if (state && !STATE_OPTIONS.includes(state)) throw attendanceError(400, 'Invalid reporting state.');
  if (state && !stores.some(s => reportingState(s.state) === state)) throw attendanceError(403, 'State is outside your authorized scope.');
  const selected = stores.filter(s => !state || reportingState(s.state) === state);
  const classes = retailMisRole(profile?.role) && profile._retailMisModule !== 'imports'
    ? [profile._retailMisModule === 'attendance-hk' ? 'HK' : 'MEPC'] : ['HK', 'MEPC'];
  const from = input.view === 'daily' ? cutoff : cutoff.slice(0, 7) + '-01';
  const rows = await data(client.rpc('rpc_retail_attendance_exception_source', {
    p_store_ids: selected.map(s => s.id), p_from: from, p_to: cutoff, p_classes: classes,
  }));
  if (!Array.isArray(rows) || rows.length > 100000) throw attendanceError(413, 'Exception report exceeds the safe reporting limit. Narrow the date or state scope.');
  const byId = new Map(selected.map(s => [s.id, s]));
  // Defense in depth: never return a foreign row even if an RPC contract drifts.
  if (rows.some(r => !byId.has(r.retail_store_id) || !classes.includes(r.class) || r.attendance_date < from || r.attendance_date > cutoff || r.superseded_at)) throw attendanceError(502, 'Exception source scope mismatch.');
  const withTimes = await hydrateAttendanceExceptionTimes(client, rows);
  const includeDetails = input.summary_only !== '1';
  return { ...summarizeAttendanceExceptions(withTimes.map(r => ({ ...r, state: reportingState(byId.get(r.retail_store_id).state),
    source_state: byId.get(r.retail_store_id).state, store_name: byId.get(r.retail_store_id).store_name })), { from, to: cutoff, classes, includeDetails }),
    ...(!includeDetails ? { details_loaded: false } : {}),
    view: input.view || 'mtd', state, note: 'Counts use uploaded current employee/site/date records, not attendance credits. N/A means missing dates, legacy time fields or invalid times. Known exceptions remain reviewable. Punch/Man Hours disagreements are flagged; recorded valid Man Hours determines Below 9 Hours.' };
}

// Raw employee source history is administrative only; state readers keep the existing scoped report APIs.
export async function retailAttendanceHistory(client, profile, input = {}) {
  attendanceAccess(profile, true);
  if (input.id) {
    const batch=await data(client.from('retail_attendance_uploads').select('id,filename,checksum,status,uploaded_at,committed_at,correction_reason,raw_source,validation_summary').eq('id', input.id).single());
    return {...batch,raw_source:await decodeAttendanceSource(batch.raw_source)};
  }
  const page = Math.max(0, Number.parseInt(input.page,10) || 0);
  return data(client.from('retail_attendance_uploads').select('id,filename,checksum,status,uploaded_at,committed_at,date_from,date_to,total_rows,valid_rows,rejected_rows,correction_reason').eq('kind','attendance').order('uploaded_at',{ascending:false}).range(page*20,page*20+20));
}
