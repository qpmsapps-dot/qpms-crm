import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {decemberGoodsReceivingPlan} from '../scripts/reconcileDecemberGoodsReceiving.js';
import {validateAttendanceRows} from '../services/retailAttendanceService.js';
import {authorizedAttendanceSummary} from '../shared/retailAttendanceReporting.js';
import {attendanceExportRows} from '../../src/utils/retailAttendanceExport.js';
import {encodeAttendanceSource} from '../services/retailAttendancePreviewAudit.js';

const actor='00000000-0000-4000-8000-000000000001', sid='00000000-0000-4000-8000-000000000002';
const store={id:sid,store_code:'S1',store_name:'Synthetic',state:'TN',status:'Active'};
const goods={employee_code:'E1',employee_name:'Synthetic',store_code:'S1',attendance_date:'2026-12-12',class:' Goods   Receiving ',original_status:'HD',source_row:2};

test('imports Goods Receiving under HK, without changing MEPC or daily credit rules',()=>{
 const out=validateAttendanceRows([goods,{...goods,employee_code:'E2',class:'MEPC',source_row:3}], [store]);
 assert.equal(out.valid[0].class,'HK');assert.equal(out.valid[0].attendance_subclass,'GOODS_RECEIVING');assert.equal(out.valid[0].credit,.5);
 assert.equal(validateAttendanceRows([{...goods,attendance_date:'2026-11-21'}],[store]).excluded.length,1);
 assert.equal(out.valid[1].class,'MEPC');assert.equal(out.valid[1].attendance_subclass,undefined);
 assert.equal(validateAttendanceRows([goods,{...goods,source_row:3,class:'House Keeping'}],[store]).rejected.length,2);
});

test('December recovery reads retained sources, never October/November, refuses overlaps',async()=>{
 const archived=[goods,{...goods,employee_code:'E2',attendance_date:'2026-11-20',source_row:3},{...goods,employee_code:'E3',attendance_date:'2026-10-20',source_row:4}];
 const raw=await encodeAttendanceSource({headers:['Class'],rows:archived,
  excluded:archived.map(r=>({...r,original_class:r.class}))});
 const batch={id:'B1',checksum:'original',kind:'attendance',status:'committed',raw_source:raw};
 const result=await decemberGoodsReceivingPlan([batch],[store]);
 assert.equal(result.valid.length,1);assert.equal(result.valid[0].attendance_date,goods.attendance_date);
 assert.equal(result.evidence[0].original_row,2);assert.equal(result.evidence[0].original_batch,'B1');
 await assert.rejects(()=>decemberGoodsReceivingPlan([batch,{...batch,id:'B2'}],[store]),/Duplicate/);
});

test('isolated PostgreSQL stores subclass and counts it once under HK; MEPC cannot carry it',async()=>{
 const db=new PGlite();
 const file = f=>readFileSync(new URL('../../'+f,import.meta.url),'utf8');
 try{
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
   create table public.profiles(id uuid primary key,role text,designation text,department text,is_active boolean);
   create table public.reliance_retail_store_master(id uuid primary key,store_code text,store_name text,state text,status text);
   insert into profiles values('${actor}','ADMIN',null,null,true);
   insert into reliance_retail_store_master values('${sid}','S1','Synthetic','TN','Active');`);
  await db.exec(file('supabase/migrations_2_0/232_reliance_retail_uploaded_attendance.sql'));
  await db.exec('alter table public.retail_attendance_aop_versions add column aop_class text');
  await db.exec(`create function public.retail_mis_allowed(uuid,text,text,boolean default false)
   returns boolean language sql as $$ select $2='attendance-hk' and ($3 is null or $3='TN') $$;
   create function public.retail_mis_unique_store(uuid) returns boolean language sql as $$ select true $$;`);

  await db.exec(file('supabase/proposals/retail_attendance_goods_receiving_20261215.sql'));
  const {valid}=validateAttendanceRows([goods,{...goods,class:'House Keeping',employee_code:'E2',source_row:3},{...goods,class:'MEPC',employee_code:'E3',source_row:4}], [store]);
  const batch='00000000-0000-4000-8000-000000000003';
  await db.query(`insert into retail_attendance_uploads(id,kind,filename,checksum,uploaded_by,total_rows,valid_rows,rejected_rows,validation_summary,payload,expected_ids,raw_source)
   values($1,'attendance','synthetic.xlsx','fixture',$2,3,3,0,'{"preview_key":"review"}',$3,'[]','{}')`,[batch,actor,JSON.stringify(valid)]);
  await db.query('select rpc_commit_retail_attendance_upload($1,$2,false,null,$3)',[batch,actor,'review']);
  const {rows:[{r}]}=await db.query('select rpc_retail_attendance_report_source(array[$1::uuid],$2,$2) r',[sid,goods.attendance_date]);
  const summary=authorizedAttendanceSummary({stores:[store],attendance:r.attendance,aop:[],cutoff:goods.attendance_date,view:'daily'});
  assert.equal(summary.total.goods_receiving_actual,.5);
  assert.equal(summary.total.hk_actual,1);assert.equal(summary.total.mepc_actual,.5);assert.equal(summary.total.total_actual,1.5);
  assert.equal(summary.states[0].goods_receiving_actual,.5);assert.equal(summary.stores[0].goods_receiving_actual,.5);
  const [header,row]=attendanceExportRows(summary,'consolidated');
  assert.equal(row[header.indexOf('Goods Receiving (included in HK)')],.5);
  await assert.rejects(()=>db.query("update retail_employee_daily_attendance set attendance_subclass='GOODS_RECEIVING' where class='MEPC'"));
  await db.query('select rpc_commit_retail_attendance_upload($1,$2,false,null,$3)',[batch,actor,'review']);
  assert.equal((await db.query('select count(*)::int n from retail_employee_daily_attendance')).rows[0].n,3);
  const misBatch='00000000-0000-4000-8000-000000000004';
  await db.query(`insert into retail_attendance_uploads(id,kind,filename,checksum,uploaded_by,total_rows,valid_rows,rejected_rows,validation_summary,payload,expected_ids,raw_source)
   values($1,'attendance','mis-synthetic.xlsx','mis-fixture',$2,1,1,0,'{"preview_key":"review"}',$3,'[]','{}')`,[misBatch,actor,JSON.stringify([{...valid[0],employee_code:'E4'}])]);
  await db.query('select rpc_retail_mis_attendance_commit($1,$2,false,null,$3)',[misBatch,actor,'review']);
  const report=(await db.query("select rpc_retail_mis_report($1,'attendance-hk',$2,$2,'TN') r",[actor,goods.attendance_date])).rows[0].r;
  assert.equal(report.rows[0].class,'HK');
  assert.equal(report.rows[0].credit,1.5);assert.equal(report.rows[0].goods_receiving_actual,1);
  await assert.rejects(()=>db.query("select rpc_retail_mis_report($1,'attendance-hk',$2,$2,'AP-2')",[actor,goods.attendance_date]),/Outside module/);
  assert.equal((await db.query("select has_function_privilege('authenticated','rpc_retail_mis_attendance_commit(uuid,uuid,boolean,text,text)','execute') allowed")).rows[0].allowed,false);

 } finally { await db.close(); }
});
