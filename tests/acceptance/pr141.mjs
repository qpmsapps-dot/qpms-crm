// Run explicitly against PR #141 + the CI overlay, never against production.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import XLSX from 'xlsx';
import {attendanceCredit} from '../../backend/shared/retailAttendance.js';
import {ATTENDANCE_COLUMNS,parseAttendanceWorkbook,validateAttendanceRows} from '../../backend/services/retailAttendanceService.js';
import {parseAttendanceWorkbookStreaming} from '../../backend/services/retailAttendanceXlsx.js';
import {correctionFixture} from '../../backend/tests/helpers/retailAttendanceCorrectionFixture.js';
const store={id:'synthetic-store',store_code:'001',state:'AP-1',status:'Active'};
test('WO and WO-P are zero employee-days for HK/MEPC in both parsers; duplicates and daily cap remain enforced',async()=>{
 for(const status of ['WO','WO-P'])assert.equal(attendanceCredit(status),0);
 for(const kind of ['House Keeping','MEPC'])for(const status of ['WO','WO-P']){
  const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
   ['EP No','EP Name','Site Code','Att. Date','Att. Status','Class'],['SYN1','Synthetic','001','2026-11-01',status,kind]]),'Attendance');
  const bytes=XLSX.write(book,{type:'buffer',bookType:'xlsx'});
  const a=parseAttendanceWorkbook(bytes,'synthetic.xlsx'),b=await parseAttendanceWorkbookStreaming(bytes,'synthetic.xlsx',ATTENDANCE_COLUMNS);
  for(const parsed of [a,b]){
   const r=validateAttendanceRows(parsed.rows,[store]);assert.equal(r.valid.length,1);assert.equal(r.valid[0].credit,0);assert.equal(r.valid[0].original_status,status);
   assert.equal(validateAttendanceRows([...parsed.rows,...parsed.rows],[store]).valid.length,0);
   const other={...store,id:'other',store_code:'002'};
   assert.equal(validateAttendanceRows([...parsed.rows,{...parsed.rows[0],store_code:'002'}],[store,other]).valid.length,2);
   const paid={...parsed.rows[0],original_status:'P'};
   assert.equal(validateAttendanceRows([paid,{...paid,store_code:'002'}],[store,other]).valid.length,0);
  }
 }
 assert.equal(attendanceCredit('HD'),0.5);assert.equal(attendanceCredit('A'),0);assert.throws(()=>attendanceCredit('unapproved'));
});
test('PostgreSQL17 WO correction retains superseded history, idempotency and concurrent duplicate protection',{timeout:180000},async()=>{
 const f=await correctionFixture();
 try{
  // Reproduce the read-only observed production check ONLY in this disposable fixture.
  const check=fs.readFileSync(new URL('../../.github/fixtures/attendance-status-check.sql',import.meta.url),'utf8').trim();
  await f.db.exec('alter table retail_employee_daily_attendance drop constraint retail_employee_daily_attendance_check; alter table retail_employee_daily_attendance add constraint retail_employee_daily_attendance_check '+check);
  await f.db.exec(f.read('supabase/proposals/retail_attendance_correction_commit_20261124.sql'));
  const rows=f.payload(2).map((r,i)=>({...r,original_status:i?'WO-P':'WO',credit:0}));
  await f.seed(rows.map(r=>({...r,original_status:'HD',credit:0.5})));
  const prior=await f.conflicts(rows),ids=prior.map(r=>r.id),a=await f.batch(rows,ids),b=await f.batch(rows,ids);
  const other=await f.connect(true),outcomes=await Promise.allSettled([f.commit(a),f.commit(b,other)]);
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
  const winner=outcomes[0].status==='fulfilled'?a:b;
  await f.commit(winner); // Same committed request is an idempotent replay.
  const result=(await f.db.query('select count(*) filter(where superseded_at is null)::int live,count(*) filter(where superseded_at is not null)::int historical,sum(credit) filter(where superseded_at is null) credit from retail_employee_daily_attendance')).rows[0];
  assert.equal(result.live,2);assert.equal(result.historical,2);assert.equal(Number(result.credit),0);
  assert.equal((await f.db.query('select count(*)::int n from retail_employee_daily_attendance where superseded_at is null and original_status in (\'WO\',\'WO-P\')')).rows[0].n,2);
 }finally{await f.close();}
});
