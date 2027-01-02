import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
// In-memory transaction fixture only. Never contacts a deployed database.
test('atomic client report, duplicate suppression, stale preview, same-day revision and private audit',async()=>{
 const db=new PGlite();
 try{
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE TABLE public.profiles(id uuid PRIMARY KEY,employee_code text,is_active boolean,status text,role text); INSERT INTO public.profiles VALUES('00000000-0000-0000-0000-000000000001','QPMSADMIN',true,'ACTIVE','ADMIN'),('00000000-0000-0000-0000-000000000002','FO',true,'ACTIVE','FO');");
  await db.exec(readFileSync(new URL('../../supabase/proposals/retail_maintenance_reported_status_review.sql',import.meta.url),'utf8'));
  await db.exec(readFileSync(new URL('../../supabase/proposals/retail_client_maintenance_daily_import_review.sql',import.meta.url),'utf8'));
  const date=new Date(Date.now()+330*60000).toISOString().slice(0,10),month=date.slice(0,7)+'-01';
  const row={reporting_state:'KL',kind:'CM',completed_tasks:9,pending_tasks:1,total_tasks:10,distinct_stores:3,reported_percentage:90};
  const identity='00000000-0000-0000-0000-000000000001',bad='00000000-0000-0000-0000-000000000002';
  const run=(id,sha,r,previous)=>db.query('select public.rpc_import_retail_client_maintenance($1,$2,$3,$4,$5,$6,$7,$8) result',[id,month,date,sha,'a.xlsb',JSON.stringify([r]),JSON.stringify([{reporting_state:r.reporting_state,kind:r.kind,previous}]),'{}']);
  assert.equal((await run(identity,'a'.repeat(64),row,null)).rows[0].result.duplicate,false);
  assert.equal((await run(identity,'a'.repeat(64),row,null)).rows[0].result.duplicate,true);
  await assert.rejects(run(identity,'b'.repeat(64),row,null),e=>e.code==='40001');
  const prev={reported_on:date,source_sha256:'a'.repeat(64)},next={...row,completed_tasks:10,pending_tasks:0,reported_percentage:100};
  assert.equal((await run(identity,'b'.repeat(64),next,prev)).rows[0].result.duplicate,false);
  await assert.rejects(run(bad,'c'.repeat(64),next,prev),e=>e.code==='42501');
  await assert.rejects(run(identity,'d'.repeat(64),{...next,reported_percentage:50},{...prev,source_sha256:'b'.repeat(64)}),e=>e.code==='22023');
  const {rows:[check]}=await db.query("select (select count(*) from public.retail_client_maintenance_imports)::int audit,(select completed_tasks from public.retail_maintenance_reported_status where reporting_state='KL') done,(select count(*) from public.retail_maintenance_reported_status where reporting_state='TN')::int old_count,has_function_privilege('authenticated','public.rpc_import_retail_client_maintenance(uuid,date,date,text,text,jsonb,jsonb,jsonb)','EXECUTE') auth_rpc,has_table_privilege('authenticated','public.retail_client_maintenance_imports','SELECT') auth_audit");
  assert.deepEqual(check,{audit:2,done:10,old_count:2,auth_rpc:false,auth_audit:false});
 }finally{await db.close();}
});

test('store-matched PM is read-only for service and inaccessible to browser roles',async()=>{
 const db=new PGlite();
 try{
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
  await db.exec(readFileSync(new URL('../../supabase/proposals/retail_maintenance_store_matched_review.sql',import.meta.url),'utf8'));
  const insert="insert into public.retail_maintenance_store_matched_status(reporting_state,reported_on,received_on,completed_tasks,pending_tasks,total_tasks,distinct_stores,reported_percentage,source_sha256,source_filename,evidence) values ('TG','2026-12-31','2027-01-02',1776,0,1776,70,100,repeat('a',64),'source.xlsb','{}')";
  await db.exec(insert);
  await assert.rejects(db.exec(insert.replace('1776,0,1776','1776,1,1776')),e=>e.code==='23514');
  const result=await db.query("select has_table_privilege('anon','public.retail_maintenance_store_matched_status','SELECT') anon,has_table_privilege('authenticated','public.retail_maintenance_store_matched_status','SELECT') auth,has_table_privilege('service_role','public.retail_maintenance_store_matched_status','SELECT') svc,has_table_privilege('service_role','public.retail_maintenance_store_matched_status','INSERT') write,(select relrowsecurity from pg_class where oid='public.retail_maintenance_store_matched_status'::regclass) rls");
  assert.deepEqual(result.rows[0],{anon:false,auth:false,svc:true,write:false,rls:true});
 }finally{await db.close();}
});
