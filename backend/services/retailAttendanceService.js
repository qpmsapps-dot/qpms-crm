import { createHash, randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import XLSX from 'xlsx';
import { attendanceTimeSource, summarizeAttendanceExceptions } from '../shared/retailAttendanceExceptions.js';
import { hydrateAttendanceExceptionTimes } from './retailAttendanceExceptionSource.js';
import { acquireAttendancePreviewSlot, parseAttendanceWorkbookStreaming } from './retailAttendanceXlsx.js';
import {compactPreviewSummary,encodeAttendanceSource,decodeAttendanceSource,previewDatabase} from './retailAttendancePreviewAudit.js';
import { retailAccess, assertRetailAccess } from './relianceRetailManagementService.js';
import { ATTENDANCE_MAX_FILE_BYTES, attendanceClass, attendanceCredit, validDate, stateLabel, reportingState, STATE_OPTIONS, storeKey, summarizeAttendance, indiaToday } from '../shared/retailAttendance.js';
import {retailAttendanceTrend} from '../shared/retailAttendanceTrend.js';
import {novemberStateAttendanceSummary} from '../shared/retailAttendanceNov2026.js';
import {retailMisRole,assertRetailMis} from '../shared/retailMisAccess.js';
import {isRetailLeadership} from '../shared/retailSouthHeadAccess.js';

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

export function validateAttendanceRows(rows, stores) {
  const masters = new Map();
  for (const store of stores) { const code = storeKey(store.store_code); if (masters.has(code)) throw attendanceError(409, 'Duplicate normalized Retail Store Master code.'); masters.set(code, store); }
  const keys = new Map(); const duplicates = new Set();
  for (const r of rows) { try { attendanceClass(r.class); } catch { continue; } const key = `${storeKey(r.employee_code)}:${storeKey(r.store_code)}:${r.attendance_date}`; if (keys.has(key)) duplicates.add(key); keys.set(key, true); }
  const valid = []; const rejected = []; const excluded = [];
  for (const row of rows) {
    const errors = [];
    if (String(row.class ?? '').trim()) {
      try { attendanceClass(row.class); } catch {
        excluded.push({source_row: row.source_row, employee_code: storeKey(row.employee_code), store_code: storeKey(row.store_code), attendance_date: String(row.attendance_date ?? ''), original_class: String(row.class), reasons: ['Excluded class; retained as source evidence, not an HK/MEPC attendance credit.']});
        continue;
      }
    }
    const store = masters.get(storeKey(row.store_code));
    if (!store) errors.push('Unknown Reliance Retail Store Code');
    if (!storeKey(row.employee_code)) errors.push('Missing Employee Code');
    if (!String(row.employee_name ?? '').trim()) errors.push('Missing Employee Name');
    let kind; let credit;
    try { kind = attendanceClass(row.class); } catch (e) { errors.push(e.message); }
    try { credit = attendanceCredit(row.original_status); } catch (e) { errors.push(e.message); }
    try { validDate(row.attendance_date); } catch (e) { errors.push(e.message); }
    if (typeof row.attendance_date === 'string' && row.attendance_date > indiaToday()) errors.push('Future Attendance Date');
    if (duplicates.has(`${storeKey(row.employee_code)}:${storeKey(row.store_code)}:${row.attendance_date}`)) errors.push('Duplicate Employee / Site / Attendance Date');
    if (errors.length) rejected.push({ source_row: row.source_row, employee_code: storeKey(row.employee_code), store_code: storeKey(row.store_code), attendance_date: String(row.attendance_date ?? ''), original_class: String(row.class ?? ''), original_status: String(row.original_status ?? ''), reasons: errors });
    else valid.push({ source_row: row.source_row, employee_code: storeKey(row.employee_code), employee_name: String(row.employee_name).trim(), retail_store_id: store.id, store_code: store.store_code,
      class: kind, original_status: String(row.original_status), credit, attendance_date: row.attendance_date,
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
async function scopedStores(client, profile, state = '', read = data) {
  const scope = attendanceAccess(profile);
  if (state && scope.state && reportingState(state) !== reportingState(scope.state)) throw attendanceError(403, 'State is outside your authorized Retail scope.');
  // Only the authoritative state grants supplied by the Retail middleware.
  const allowedStates=scope.states ? new Set(scope.states) : null;
  const stores = await pages(() => client.from('reliance_retail_store_master').select('id,store_code,store_name,state,status').order('id'), read);
  if(scope.mis&&stores.some(s=>(scope.mis.role==='CENTRAL_MIS'||scope.mis.states.includes(s.state))&&stores.filter(d=>storeKey(d.store_code)===storeKey(s.store_code)).length!==1))throw attendanceError(409,'Ambiguous canonical Store Code; reconcile Store Master before attendance operations.');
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
    if(parsed.rows.some(r=>{try{return !kinds.includes(attendanceClass(r.class))||!stores.some(s=>storeKey(s.store_code)===storeKey(r.store_code));}catch{return true;}}))throw attendanceError(403,'Whole upload rejected: every row must belong to the assigned attendance class and canonical state scope.');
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

// Limit MTD calculations to actual uploaded dates in the requested month.
export function uploadedAttendanceCutoff(attendance, requestedCutoff) {
  const from = requestedCutoff.slice(0, 7) + '-01';
  let latest = null;
  for (const row of attendance) {
    const date = row.attendance_date;
    if (!row.superseded_at && ['HK', 'MEPC'].includes(row.class) && typeof date === 'string' &&
        date >= from && date <= requestedCutoff && (!latest || date > latest)) latest = date;
  }
  return latest;
}

export async function retailAttendanceReport(client, profile, input = {}) {
  let cutoff = input.cutoff ? validDate(input.cutoff) : null;
  if (cutoff && cutoff > indiaToday()) throw attendanceError(400, 'Future attendance cutoff is not supported.');
  if (input.view && !['daily', 'mtd'].includes(input.view)) throw attendanceError(400, 'Invalid attendance view.');
  const scope = attendanceAccess(profile);
  const allStores = await scopedStores(client, profile);
  const states = [...new Set(allStores.map(s => reportingState(s.state)))].filter(s => STATE_OPTIONS.includes(s)).sort();
  const requestedState = input.state ? reportingState(input.state) : '';
  if (requestedState && !STATE_OPTIONS.includes(requestedState)) throw attendanceError(400, 'Invalid reporting state.');
  if (requestedState && scope.state && requestedState !== reportingState(scope.state)) throw attendanceError(403, 'State is outside your authorized scope.');
  const selected = allStores.filter(s => !requestedState || reportingState(s.state) === requestedState);
  if (!cutoff) {
    // Keep PostgREST URLs bounded as Store Master grows. Each batch stays inside
    // the actor's selected scope; the newest result across batches is the cutoff.
    for (let from = 0; from < selected.length; from += 100) {
      const latest = await data(client.from('retail_employee_daily_attendance').select('attendance_date').in('retail_store_id', selected.slice(from, from + 100).map(s => s.id)).is('superseded_at', null).order('attendance_date', {ascending:false}).limit(1));
      const date = latest?.[0]?.attendance_date;
      if (date && (!cutoff || date > cutoff)) cutoff = date;
    }
    cutoff ||= indiaToday(new Date(Date.now() - 86400000));
  }
  const from = input.view === 'daily' ? cutoff : `${cutoff.slice(0, 7)}-01`;
  const source = await data(client.rpc('rpc_retail_attendance_report_source', { p_store_ids: selected.map(s => s.id), p_from: from, p_to: cutoff }));
  const requestedCutoff = cutoff;
  const latestUploaded = uploadedAttendanceCutoff(source.attendance, cutoff);
  if (input.view !== 'daily' && latestUploaded) cutoff = latestUploaded;
  const visibleStores=selected.filter(s => s.status === 'Active' || source.attendance.some(r => r.retail_store_id === s.id) || source.aop.some(r => r.retail_store_id === s.id));
  const summary = summarizeAttendance({ stores: visibleStores,
    attendance: source.attendance, aop: source.aop, cutoff, view: input.view || 'mtd' });
  // November-only Central MIS override changes state totals, not store AOP records
  // or attendance imports. Remove this overlay after approved store totals are ready.
  const november = novemberStateAttendanceSummary({
    stores: visibleStores, attendance: source.attendance, cutoff, view: input.view || 'mtd'
  });
  if (november) {
    summary.states = november.states;
    summary.total = november.total;
    summary.state_aop_source = november.state_aop_source;
    summary.mepc_target_policy = 'Temporary November 2026 state AOP: daily HK and MEPC targets stay at full AOP; MEPC MTD eligible days = elapsed days minus floor((elapsed days - 1)/7). Weekly offs reduce only the cumulative required man-days, never uploaded actuals or a specific day\'s AOP.';
  }
  // Daily summary retains its original one-day employee-count scope. A separate
  // authorized month read supplies the trend without changing that daily contract.
  const trendSource=input.view==='daily'
    ? await data(client.rpc('rpc_retail_attendance_report_source', {
      p_store_ids: selected.map(s=>s.id),p_from:`${cutoff.slice(0,7)}-01`,p_to:cutoff
     }))
    : source;
  let trend=retailAttendanceTrend({stores:visibleStores,attendance:trendSource.attendance,aop:trendSource.aop,cutoff});
  if (november) {
    trend = trend.map(point => {
      const stateDay = novemberStateAttendanceSummary({
        stores: visibleStores, attendance: trendSource.attendance, cutoff: point.date, view: 'daily'
      }).total;
      const observed = point.has_attendance_upload;
      return {
        ...point,
        hk_actual: observed ? stateDay.hk_actual : null,
        mepc_actual: observed ? stateDay.mepc_actual : null,
        total_actual: observed ? stateDay.total_actual : null,
        hk_target: stateDay.hk_target,
        mepc_target: stateDay.mepc_target,
        total_target: stateDay.total_target,
        hk_pct: observed ? stateDay.hk_pct : null,
        mepc_pct: observed ? stateDay.mepc_pct : null,
        overall_pct: observed ? stateDay.overall_pct : null,
        complete: observed && stateDay.complete,
      };
    });
  }
  return { ...summary, requested_cutoff: requestedCutoff, attendance_cutoff: latestUploaded, trend,trend_latest_imported_date:trendSource.latest_date,
    employee_counts: source.employee_counts || null, available_states: states, latest_imported_date: source.latest_date, can_upload: scope.admin,
    aop_mapping_blocked: 'Budget workbook has conflicting proposed/current/WO and regional sources. Approved sheet, component totals and effective dates must be confirmed before AOP import.' };
}

export async function retailAttendanceEmployees(client, profile, input) {
  const stores = await scopedStores(client, profile);
  const store = stores.find(s => s.id === input.store_id);
  if (!store) throw attendanceError(403, 'Store is outside your authorized scope.');
  const date = validDate(input.date);
  const page = Math.max(0, Number.parseInt(input.page, 10) || 0);
  const rows = await data(client.from('retail_employee_daily_attendance').select('employee_code,employee_name,store_code_snapshot,class,attendance_date,original_status,credit')
    .eq('retail_store_id', input.store_id).eq('attendance_date', date).is('superseded_at', null).order('employee_code').range(page * 100, page * 100 + 100));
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
  return { ...summarizeAttendanceExceptions(withTimes.map(r => ({ ...r, state: reportingState(byId.get(r.retail_store_id).state),
    source_state: byId.get(r.retail_store_id).state, store_name: byId.get(r.retail_store_id).store_name })), { from, to: cutoff, classes }),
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
