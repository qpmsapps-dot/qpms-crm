import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
const db = new PGlite();
const id = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const lit = n => "'"+id(n)+"'";
const sql = async q => db.query(q);
await db.exec(await readFile(new URL('./scope_fixture.sql',import.meta.url),'utf8'));
await db.exec(await readFile(new URL('./retail_mis_field_scope_review.sql',import.meta.url),'utf8'));
for(const [n,role,code,states,mobile,active] of [
 [1,'MIS_MEPC','MEPC',["AP-1"],true,true],
 [2,'MIS_HK','HK',["TN","PY"],true,true],
 [3,'MIS_OOS','OOS',["KL"],true,true],
 [4,'CENTRAL_MIS','CENTRAL',[],true,true],
 [5,'FO','NORMALFO',[],true,true],
 [6,'MIS_MEPC','DISABLED',["AP-1"],false,true],
 [7,'MIS_MEPC','INVALID',["AP"],true,true],
 [8,'MIS_MEPC','INACTIVE',["AP-1"],true,false],
]){
 await db.query('insert into public.profiles values($1,$2,$3,$4,true,$5,\'Active\',\'Reliance Retail\')',[id(n),id(n+100),role,code,mobile]);
 if(role!=='FO') await db.query('insert into public.retail_mis_assignments values($1,$2,$3,$4,$5,$6,1)',[id(n),id(n+100),code,role,states,active]);
}
await db.exec(`insert into public.reliance_retail_store_master values
(${lit(201)},'AP1','AP-1','Active'),(${lit(202)},'AP2','AP-2','Active'),(${lit(203)},'TN','TN','Active'),(${lit(204)},'PY','PY','Active'),(${lit(205)},'KL','KL','Active'),(${lit(206)},'AP1-INACTIVE','AP-1','Inactive');
insert into public.store_master values(${lit(301)},'AP1','AP-1','Reliance Retail','Active'),(${lit(302)},'AP2','AP-2','Reliance Retail','Active'),(${lit(303)},'OTHER','AP-1','Standalone','Active');
insert into public.fo_attendance values(${lit(401)},'MEPC','MEPC','active',null),(${lit(402)},'NORMALFO','NORMALFO','active',null),(${lit(403)},'HK','HK','active',null);
insert into public.fo_site_visits values(${lit(501)},'MEPC','MEPC',${lit(401)},${lit(201)},'AP1','AP-1','Reliance Retail',${lit(301)},now(),null,null),(${lit(502)},'HK','HK',${lit(403)},${lit(203)},'TN','TN','Reliance Retail',null,now(),null,null);
`);
async function as(n,fn){await db.exec('RESET ROLE; SET ROLE authenticated');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id(n+100)]);try{return await fn()}finally{await db.exec('RESET ROLE');}}
async function asService(fn){await db.exec('RESET ROLE; SET ROLE service_role');try{return await fn()}finally{await db.exec('RESET ROLE');}}
const deny=q=>assert.rejects(sql(q),/row-level security|permission denied|retail_mis_field_not_enabled/i);
test('default OFF: unconfigured MIS and ordinary FO retain existing permissions; configured accounts fail closed',async()=>{
 await as(1,async()=>{assert.equal((await sql('select retail_mis_field.is_mis() guarded')).rows[0].guarded,false);assert.equal((await sql('select count(*)::int n from public.fo_attendance')).rows[0].n,3);await sql(`insert into public.fo_attendance values(${lit(410)},'MEPC','MEPC','active',null)`);});
 await db.exec(`delete from public.fo_attendance where id=${lit(410)}`);
 await as(5,async()=>{assert.equal((await sql('select count(*)::int n from public.fo_attendance')).rows[0].n,3);});
 await asService(async()=>{assert.deepEqual((await sql(`select public.rpc_retail_mis_field_access(${lit(1)},${lit(101)}) a`)).rows[0].a,{});});
 await db.exec(`insert into qpms_mis_travel.days values(${lit(3)},null)`);
 await db.exec("insert into retail_mis_field.entitlements(profile_id,auth_user_id,employee_code,role,assignment_revision,enabled,approval_reference) select profile_id,auth_user_id,employee_code,role,revision,true,'fixture-only' from public.retail_mis_assignments");
 await as(1,async()=>{assert.equal((await sql('select retail_mis_field.is_mis() guarded')).rows[0].guarded,true);assert.equal((await sql('select count(*)::int n from public.fo_attendance')).rows[0].n,0);await deny(`insert into public.fo_attendance values(${lit(410)},'MEPC','MEPC','active',null)`);});
 await db.exec('update retail_mis_field.control set enabled=true');
});
test('official scope grants, disabled/inactive/invalid roles fail and OOS admin fallback absent',async()=>{
 await asService(async()=>{
 for(const n of [1,2,3,4]){const a=(await sql(`select public.rpc_retail_mis_field_access(${lit(n)},${lit(n+100)}) a`)).rows[0].a;assert.equal(a.active,true);assert.equal(a.profile_id,id(n));}
 for(const n of [5,6,7,8]) assert.deepEqual((await sql(`select public.rpc_retail_mis_field_access(${lit(n)},${lit(n+100)}) a`)).rows[0].a,{});
 assert.deepEqual((await sql(`select public.rpc_retail_mis_field_access(${lit(1)},${lit(102)}) a`)).rows[0].a,{});
 assert.equal((await sql(`select public.rpc_retail_mis_field_access(${lit(4)},${lit(104)}) a`)).rows[0].a.states.length,7);
 });
 await as(1,async()=>{await deny(`select public.rpc_retail_mis_field_access(${lit(2)},${lit(102)})`);await deny('select * from retail_mis_field.control');await deny('select * from retail_mis_field.scope_for('+lit(2)+','+lit(102)+')');});
});
test('MEPC direct own ledger only; AP-1 vs AP-2; inactive and mixed-client store rejected',async()=>{
 await as(1,async()=>{
 assert.equal((await sql('select count(*)::int n from public.fo_attendance')).rows[0].n,1);
 assert.equal((await sql('select count(*)::int n from public.store_master')).rows[0].n,1);
 for(const [n,s,code,state,business,legacy] of [[510,202,'AP2','AP-2','Reliance Retail',302],[511,201,'AP2','AP-1','Reliance Retail',301],[512,206,'AP1-INACTIVE','AP-1','Reliance Retail',null],[513,201,'AP1','AP-1','Standalone',301],[514,201,'AP1','AP-1','Reliance Retail',303]]){
 await deny(`insert into public.fo_site_visits values(${lit(n)},'MEPC','MEPC',${lit(401)},${lit(s)},'${code}','${state}','${business}',${legacy?lit(legacy):'null'},now(),null,null)`);
 }
 await deny(`insert into public.fo_site_visits values(${lit(515)},'MEPC','MEPC',${lit(402)},${lit(201)},'AP1','AP-1','Reliance Retail',${lit(301)},now(),null,null)`);
 await deny(`insert into public.fo_attendance values(${lit(411)},'MEPC','NORMALFO','active',null)`);
 await deny(`insert into public.store_master values(${lit(310)},'FAKE','AP-1','Reliance Retail','Active')`);
 await sql(`insert into public.fo_site_visits values(${lit(516)},'MEPC','MEPC',${lit(401)},${lit(201)},'AP1','AP-1','Reliance Retail',${lit(301)},now(),null,null)`);
 await assert.rejects(sql(`update public.fo_site_visits set store_code='FORGED' where id=${lit(516)}`),/retail_mis_field_context_immutable/);
 });
});
test('GPS / legs / claims / live status require correct owner/parents',async()=>{
 await as(1,async()=>{
 await sql(`insert into public.fo_location_logs values(${lit(601)},'MEPC','MEPC',${lit(401)},${lit(501)})`);
 await deny(`insert into public.fo_location_logs values(${lit(602)},'MEPC','MEPC',${lit(402)},null)`);
 await deny(`insert into public.fo_location_logs values(${lit(603)},'MEPC','MEPC',null,null)`);
 await deny(`insert into public.fo_location_logs values(${lit(604)},'MEPC','MEPC',${lit(401)},${lit(502)})`);
 await sql(`insert into public.fo_travel_legs values(${lit(701)},'MEPC','MEPC',${lit(401)})`);
 await deny(`insert into public.fo_travel_legs values(${lit(702)},'MEPC','MEPC',${lit(402)})`);
 await sql(`insert into public.fo_travel_expense_claims values(${lit(801)},'MEPC','MEPC',${lit(401)},${lit(501)},'submitted')`);
 await deny(`update public.fo_travel_expense_claims set status='approved' where id=${lit(801)}`);
 await deny(`insert into public.fo_travel_expense_claims values(${lit(802)},'MEPC','MEPC',${lit(401)},${lit(502)},'submitted')`);
 await deny(`insert into public.fo_live_status values(${lit(901)},'MEPC',${lit(401)},${lit(502)})`);
 await sql(`insert into public.fo_live_status values(${lit(902)},'MEPC',${lit(401)},${lit(501)})`);
 });
});
test('legacy training blocked, category-specific cleaning and visit-bound activity',async()=>{
 await as(1,async()=>{
 await deny(`insert into public.fo_activity_submissions values(${lit(1001)},'MEPC','MEPC',${lit(401)},${lit(501)},${lit(201)},'training')`);
 await deny(`insert into public.fo_activity_submissions values(${lit(1002)},'MEPC','MEPC',${lit(401)},${lit(501)},${lit(201)},'deep_cleaning')`);
 await deny(`insert into public.fo_activity_submissions values(${lit(1003)},'MEPC','MEPC',${lit(401)},${lit(502)},${lit(201)},'inspection')`);
 await sql(`insert into public.fo_activity_submissions values(${lit(1004)},'MEPC','MEPC',${lit(401)},${lit(501)},${lit(201)},'inspection')`);
 await sql(`insert into public.fo_activity_uploads values(${lit(1101)},'MEPC','MEPC',${lit(401)},${lit(501)},${lit(1004)},'inspection')`);
 await deny(`insert into public.fo_activity_uploads values(${lit(1102)},'MEPC','MEPC',${lit(401)},${lit(501)},${lit(1004)},'training')`);
 });
 await as(2,async()=>{await sql(`insert into public.fo_activity_submissions values(${lit(1005)},'HK','HK',${lit(403)},${lit(502)},${lit(203)},'deep_cleaning')`);});
});
test('open old My Travel prevents new payable day, revocation fails closed, service-role unaffected',async()=>{
 await assert.rejects(sql(`insert into qpms_mis_travel.days values(${lit(3)},null)`),/legacy_travel_start_disabled/);
 await as(3,async()=>await assert.rejects(sql(`insert into public.fo_attendance values(${lit(420)},'OOS','OOS','active',null)`),/close_legacy_travel_day_first/));
 await db.exec(`update qpms_mis_travel.days set ended_at=now()`);
 await db.exec(`update public.retail_mis_assignments set active=false where profile_id=${lit(1)}`);
 await as(1,async()=>{assert.equal((await sql('select count(*)::int n from public.fo_attendance')).rows[0].n,0);await deny(`insert into public.fo_attendance values(${lit(421)},'MEPC','MEPC','active',null)`);});
 await asService(async()=>{assert.equal((await sql('select count(*)::int n from public.fo_attendance')).rows[0].n,3);});
});
test('disabled entitlement and changed auth remain guarded; unconfigured legacy path preserved',async()=>{
 await db.exec(`update retail_mis_field.entitlements set enabled=false where profile_id=${lit(2)}`);
 await as(2,async()=>{assert.equal((await sql('select retail_mis_field.is_mis() guarded')).rows[0].guarded,true);assert.equal((await sql('select count(*)::int n from public.fo_attendance')).rows[0].n,0);});
 await db.exec(`update public.profiles set auth_user_id=${lit(109)} where id=${lit(2)}`);
 await as(9,async()=>{assert.equal((await sql('select retail_mis_field.is_mis() guarded')).rows[0].guarded,true);await deny(`insert into public.fo_attendance values(${lit(422)},'HK','HK','active',null)`);});
 await as(2,async()=>assert.equal((await sql('select retail_mis_field.is_mis() guarded')).rows[0].guarded,true));
 await db.exec(`insert into public.profiles values(${lit(10)},${lit(110)},'MIS_HK','UNCONFIGURED',true,true,'Active','Reliance Retail');insert into qpms_mis_travel.days values(${lit(10)},null);`);
 await as(10,async()=>{assert.equal((await sql('select retail_mis_field.is_mis() guarded')).rows[0].guarded,false);assert.equal((await sql('select count(*)::int n from public.fo_attendance')).rows[0].n,3);});
 await as(5,async()=>assert.equal((await sql('select count(*)::int n from public.fo_attendance')).rows[0].n,3));
});
test.after(async()=>db.close());
