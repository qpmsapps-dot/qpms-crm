import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {composeFaultSnapshotPlan,composeFaultSnapshotRows} from '../backend/services/faultTrackerStoreScope.js';
import {retailMepcStandardAttendance} from '../backend/services/retailHkMisStandardService.js';
import {attendanceExportRows} from '../src/utils/retailAttendanceExport.js';
import {loadHkMisTraining,hkTrainingEvidenceReference} from '../src/utils/retailHkMisTraining.js';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const actor=id(1),otherActor=id(2),hkActor=id(3),firstStore=id(4),secondStore=id(5),admin=id(6),topic=id(7),category=id(8),wrongTopic=id(9),hkCategory=id(10);
test('MEPC only: attendance summary, state filter and Excel projection',async()=>{
 const access={role:'MIS_MEPC',active:true,states:['AP-1']},profile={id:actor,auth_user_id:actor,role:'MIS_MEPC',is_active:true};
 const stores=[{id:firstStore,state:'AP-1',status:'Active',store_code:'TEST-1',store_name:'Synthetic store'}];
 const db={rpc:async(_name,args)=>({data:{stores,aop:[],rows:[{retail_store_id:firstStore,attendance_date:'2026-11-01',class:'HK',credit:99},{retail_store_id:firstStore,attendance_date:'2026-11-01',class:'MEPC',credit:2}],complete:true}})};
 const report=await retailMepcStandardAttendance(db,profile,access,{cutoff:'2026-11-30'});
 assert.equal(report.scope,'mepc-mis');assert.equal(report.total.mepc_actual,2);assert.equal(report.total.hk_actual,0);assert.equal(report.can_upload,true);
 assert.deepEqual(attendanceExportRows(report)[0],['State','MEPC AOP','MEPC actual','MEPC target','MEPC %']);
 await assert.rejects(retailMepcStandardAttendance(db,profile,access,{cutoff:'2026-11-30',state:'AP-2'}),{statusCode:403});
 await assert.rejects(retailMepcStandardAttendance(db,{...profile,role:'MIS_HK'},access,{cutoff:'2026-11-30'}),{statusCode:403});
});
test('MEPC-only Training adapter and evidence path reject injected HK record',async()=>{
 const range={from:'2026-11-01',to:'2026-11-30'},store={id:'store-id',store_code:'S1',store_name:'Store',state:'AP-1'};
 const fixture={category:'technical_mep',read_only:true,...range,stores:[store],counts:{completed_sessions:1},rows:[{id:'s',source_kind:'existing_fo_training',training_class:'MEPC',status:'submitted',training_date:'2026-11-02',retail_store_id:store.id,store_code:store.store_code,state:store.state}],evidence:[]};
 const result=await loadHkMisTraining(async args=>{assert.match(args.url,/training-mepc$/);return {data:{result:fixture}}},range,true);
 assert.equal(result.rows[0].training_class,'MEPC');assert.match(hkTrainingEvidenceReference('s','e',true),/training-mepc/);
 await assert.rejects(loadHkMisTraining(async()=>({data:{result:{...fixture,rows:[{...fixture.rows[0],training_class:'HK'}]}}}),range,true));
});
test('new AP-1 state dump preserves AP-2 and TN in last global full snapshot; new full dump resets scope overlays',()=>{
 const base={id:'full',source_name:'Reliance Retail IFMS',uploaded_by_role:'Admin'},ap1={id:'one',source_name:'Reliance Retail IFMS',uploaded_by_role:'MIS_MEPC',metadata:{mepc_scoped_states:['AP-1']}},ap2={id:'two',source_name:'Reliance Retail IFMS',uploaded_by_role:'MIS_MEPC',metadata:{mepc_scoped_states:['AP-2']}};
 const master=['AP-1','AP-2','TN'].map((state,i)=>({store_code:'S'+i,state}));
 const sources=new Map([['full',[{store_code:'S0',ticket_no:'old1'},{store_code:'S1',ticket_no:'old2'},{store_code:'S2',ticket_no:'old3'}]],['one',[{store_code:'S0',ticket_no:'new1'}]],['two',[{store_code:'S1',ticket_no:'new2'}]]]);
 assert.deepEqual(composeFaultSnapshotRows(composeFaultSnapshotPlan([ap1,base]),master,sources).map(r=>r.ticket_no).sort(),['new1','old2','old3']);
 assert.deepEqual(composeFaultSnapshotRows(composeFaultSnapshotPlan([ap2,ap1,base]),master,sources).map(r=>r.ticket_no).sort(),['new1','new2','old3']);
 assert.equal(composeFaultSnapshotPlan([base,ap1]).byState.size,0);
});
test('real SQL: state scope, own draft, immutable submitted evidence, scoped fault import and ACL',async t=>{
 const db=new PGlite();await db.waitReady; t.after(()=>db.close());
 const q=(sql,params=[])=>db.query(sql,params),one=async(sql,params=[])=>(await q(sql,params)).rows[0];
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create schema storage;
 create table storage.objects(bucket_id text,name text,metadata jsonb);
 create table profiles(id uuid primary key,auth_user_id uuid,employee_code text,role text,business text,status text,is_active boolean,web_access_enabled boolean,full_name text,display_name text,email text);
 create table reliance_retail_store_master(id uuid primary key,store_code text,store_name text,state text,status text);
 create table retail_service_orders(id uuid primary key);
 create table training_categories(id uuid primary key,code text);
 create table training_topics(id uuid primary key,category_id uuid,module_name text);
 create function retail_mis_super(uuid) returns boolean language sql as $$select $1='${admin}'::uuid$$;
 create function retail_oos_operator_allowed(uuid,text) returns boolean language sql as $$select false$$;
 create function retail_oos_state(text) returns text language sql as $$select $1$$;
 create function retail_mis_unique_store(uuid) returns boolean language sql as $$select exists(select 1 from reliance_retail_store_master where id=$1)$$;`);
 const migration=read('supabase/migrations/20261102071258_retail_mis_four_roles.sql');
 for(const name of ['retail_mis_assignments','retail_mis_audit','retail_mis_records','retail_mis_evidence']){
  const ddl=migration.match(new RegExp('create table public\\.'+name+'\\([\\s\\S]*?\\n\\);'))?.[0];assert.ok(ddl);await db.exec(ddl);
 }
 const baseline=read('supabase/migrations_2_0/018_fault_tracker_persistence.sql');
 for(const name of ['fault_tracker_import_batches','fault_tracker_tickets']){
  const ddl=baseline.match(new RegExp('create table if not exists public\\.'+name+' \\([\\s\\S]*?\\n\\);'))?.[0];assert.ok(ddl);await db.exec(ddl);
 }
 await db.exec(read('backend/tests/fixtures/mepcTrainingPriorFunctions.sql'));
 await db.exec('revoke all on function rpc_retail_mis_command(uuid,text,text,jsonb),rpc_retail_mis_evidence_prepare(uuid,text,uuid,text,bigint),rpc_retail_mis_evidence_object(uuid,uuid,boolean),rpc_retail_mis_evidence_retire(uuid,uuid,text) from public,anon,authenticated,service_role;grant execute on function rpc_retail_mis_command(uuid,text,text,jsonb) to service_role;');
 for(const [a,role,state] of [[actor,'MIS_MEPC','AP-1'],[otherActor,'MIS_MEPC','AP-1'],[hkActor,'MIS_HK','AP-1']]){
  await q('insert into profiles(id,auth_user_id,employee_code,role,business,status,is_active,web_access_enabled) values($1,$1,$2,$3,\'Reliance Retail\',\'Active\',true,true)',[a,'SYNTHETIC-'+role+a.slice(-1),role]);
  await q('insert into retail_mis_assignments(profile_id,auth_user_id,employee_code,role,states,previous_profile,changed_by) select id,auth_user_id,employee_code,role,array[$2],\'{}\',id from profiles where id=$1',[a,state]);
 }
 await q("insert into profiles(id,auth_user_id,employee_code,role,business,status,is_active,web_access_enabled) values($1,$1,'SYNTHETIC-ADMIN','Admin','All Businesses','Active',true,true)",[admin]);
 await q("insert into reliance_retail_store_master values($1,'S1','Synthetic 1','AP-1','Active'),($2,'S2','Synthetic 2','AP-2','Active')",[firstStore,secondStore]);
 await q("insert into training_categories values($1,'technical_mep'),($2,'hk')",[category,hkCategory]);
 await q("insert into training_topics values($1,$2,'Electrical Safety'),($3,$4,'HK only')",[topic,category,wrongTopic,hkCategory]);
 await db.exec(read('supabase/proposals/retail_mepc_mis_training_write.sql'));
 await db.exec(read('supabase/proposals/retail_mepc_fault_state_import.sql'));
 const allowed=async(a,m,s)=> (await one('select retail_mis_allowed($1,$2,$3,true) yes',[a,m,s])).yes;
 assert.equal(await allowed(actor,'training-mepc','AP-1'),true);assert.equal(await allowed(actor,'training-mepc','AP-2'),false);assert.equal(await allowed(actor,'training-hk','AP-1'),false);assert.equal(await allowed(hkActor,'training-mepc','AP-1'),false);
 const cmd=async(a,action,data)=>(await one("select rpc_retail_mis_command($1,'training-mepc',$2,$3::jsonb) v",[a,action,JSON.stringify({topic_id:topic,trainer_name:'Synthetic trainer',attendee_count:6,...data})])).v;
 const draft=await cmd(actor,'CREATE',{store_code:'S1',activity_date:'2026-11-01',remarks:'Electrical safety and equipment',reason:'Synthetic test'});
 assert.equal(draft.created_by,actor);assert.equal(draft.details.topic_name,'Electrical Safety');assert.equal(draft.details.attendee_count,6);await assert.rejects(cmd(actor,'CREATE',{store_code:'S1',activity_date:'2026-11-01',remarks:'Training',topic_id:wrongTopic}),/MEPC training topic/);assert.equal(draft.status,'draft');
 await assert.rejects(cmd(actor,'CREATE',{store_code:'S2',activity_date:'2026-11-01',remarks:'Training'}),/assigned state/);
 await assert.rejects(cmd(otherActor,'UPDATE',{id:draft.id,revision:1,remarks:'Wrong actor'}),/author/);
 await assert.rejects(q("select rpc_retail_mis_evidence_prepare($1,'training-mepc',$2,'image/jpeg',5)",[otherActor,draft.id]),/Scoped draft/);
 const abandoned=(await one("select rpc_retail_mis_evidence_prepare($1,'training-mepc',$2,'image/jpeg',5) e",[actor,draft.id])).e;
 await assert.rejects(q("select rpc_retail_mis_evidence_retire($1,$2,'Cancel image')",[otherActor,abandoned.id]),/outside scope|immutable/);
 await q("select rpc_retail_mis_evidence_retire($1,$2,'Cancel unfinished image')",[actor,abandoned.id]);
 assert.equal((await one('select status from retail_mis_evidence where id=$1',[abandoned.id])).status,'retired');
 const ev=(await one("select rpc_retail_mis_evidence_prepare($1,'training-mepc',$2,'image/jpeg',5) e",[actor,draft.id])).e;
 await q("insert into storage.objects values($1,$2,$3::jsonb)",[ev.bucket,ev.path,JSON.stringify({size:5,mimetype:'image/jpeg'})]);
 await q('select rpc_retail_mis_evidence_finalize($1,$2)',[actor,ev.id]);
 const submitted=await cmd(actor,'SUBMIT',{id:draft.id,revision:1,reason:'Evidence reviewed'});assert.equal(submitted.status,'submitted');
 const review=await one("select rpc_retail_mepc_training_review($1,$1,'2026-11-01','2026-11-30') rows",[admin]);assert.equal(review.rows.length,1);assert.equal(review.rows[0].id,draft.id);assert.equal(review.rows[0].evidence[0].id,ev.id);
 await assert.rejects(q("select rpc_retail_mepc_training_review($1,$1,'2026-11-01','2026-11-30')",[actor]),/administrator/);
 await assert.rejects(cmd(actor,'UPDATE',{id:draft.id,revision:2,remarks:'Cannot change'}),/immutable/);
 await assert.rejects(q("select rpc_retail_mis_evidence_retire($1,$2,'Attempt delete')",[actor,ev.id]),/immutable/);
 const fault=async(rows)=>(await one("select rpc_retail_mepc_fault_import($1,$2::jsonb,'fixture.xlsx','Pending Tickets','{}') b",[actor,JSON.stringify(rows)])).b;
 await assert.rejects(fault([{store_code:'S1',ticket_no:'T1'},{store_code:'S2',ticket_no:'T2'}]),/out-of-state/);
 assert.equal((await one('select count(*)::int n from fault_tracker_import_batches')).n,0);
 const batch=await fault([{store_code:'S1',ticket_no:'T1'}]);assert.deepEqual(batch.metadata.mepc_scoped_states,['AP-1']);
 assert.equal((await one("select has_function_privilege('authenticated','rpc_retail_mepc_fault_import(uuid,jsonb,text,text,jsonb)','EXECUTE') allowed")).allowed,false);
 assert.equal((await one("select has_function_privilege('authenticated','rpc_retail_mis_command(uuid,text,text,jsonb)','EXECUTE') allowed")).allowed,false);
});
