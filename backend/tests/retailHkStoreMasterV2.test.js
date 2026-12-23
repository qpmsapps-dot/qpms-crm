import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import express from 'express';
import {once} from 'node:events';
import {isolatedKmPostgres} from './helpers/isolatedKmPostgres.js';
import {validateStoreMasterSave} from '../services/retailHkStoreMasterService.js';
import {createRetailHkStoreMasterRouter} from '../routes/retailHkStoreMasterRoutes.js';
import {monthlyAttendanceAop,authorizedAttendanceSummary} from '../shared/retailAttendanceReporting.js';
import {retailMisScopeStates} from '../shared/retailMisAccess.js';
const file=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
const migration='supabase/migrations/20261203120129_retail_hk_store_master_v2.sql';
const saveBase={mode:'create',request_id:randomUUID(),reason:'Synthetic verified business instruction'};
test('AOP API validation distinguishes omitted, null, zero, four decimals and rejects unsupported values',()=>{
 for(const value of [null,'',0,'0','0.05','0.25','1.75','2.05','2.125','2.1234','10.75','9999999999.9999'])assert.doesNotThrow(()=>validateStoreMasterSave({...saveBase,hk_aop:value}));
 for(const value of [-1,'-0.05','2.12345',Infinity,NaN,'abc','1e3','10000000000',{},true,' '])assert.throws(()=>validateStoreMasterSave({...saveBase,hk_aop:value}));
 assert.equal(validateStoreMasterSave({...saveBase,hk_aop:''}).hk_aop,null);assert.equal(validateStoreMasterSave({...saveBase,hk_aop:0}).hk_aop,0);assert.equal(Object.hasOwn(validateStoreMasterSave(saveBase),'mepc_aop'),false);
 assert.deepEqual(retailMisScopeStates(['TN','PY'],{role:'MIS_HK'}),['PY','TN']);assert.deepEqual(retailMisScopeStates(['TN','PY']),['TN']);
});
test('controlled store-code edit accepts a normalized code and rejects mixed or forged edits',()=>{
 const edit={...saveBase,mode:'edit'};
 assert.equal(validateStoreMasterSave({...edit,preferred_store_code:' new-01 '}).preferred_store_code,'NEW-01');
 for(const value of ['',null,'bad code','!bad',true])assert.throws(()=>validateStoreMasterSave({...edit,preferred_store_code:value}));
 for(const changes of [{mode:'create'},{hk_aop:1},{mepc_aop:1},{state:'AP-2'},{store_code:'OTHER'}])assert.throws(()=>validateStoreMasterSave({...edit,preferred_store_code:'NEW-01',...changes}));
});
test('monthly NULL revision prevents resurrection or November fallback',()=>{
 const rows=[{retail_store_id:'s',hk_count:2,mepc_count:1,aop_class:null,effective_from:'2026-07-01'},{retail_store_id:'s',hk_count:null,mepc_count:null,aop_class:'HK',effective_from:'2026-12-02'}];
 const resolved=monthlyAttendanceAop(rows,'2026-12-03');assert.equal(resolved[0].hk_count,null);assert.equal(resolved[0].mepc_count,1);
 const summary=authorizedAttendanceSummary({stores:[{id:'s',state:'AP-1',store_code:'S'}],catalogStores:[{id:'s',state:'AP-1',store_code:'S'}],authorizedStates:['AP-1'],attendance:[],aop:rows,cutoff:'2026-12-03',classes:['HK']});assert.ok(summary.total.missing_aop.length);assert.equal(summary.total.hk_pct,null);
});
test('HTTP binds verified actor/auth, denies forged identities and fails closed when paused',async()=>{
 const calls=[],client={rpc:async(name,args)=>{calls.push(args);return {data:{rows:[]}};}};
 const app=express();app.use((r,s,n)=>{r.profile={id:'actor',role:'MIS_HK',auth_user_id:'auth'};r.authUser={id:'auth'};n();});app.use('/stores',createRetailHkStoreMasterRouter({getClient:()=>client,environment:{}}));const server=app.listen(0,'127.0.0.1');await once(server,'listening');
 try{const base='http://127.0.0.1:'+server.address().port;assert.equal((await fetch(base+'/stores?actor=forged')).status,200);assert.equal(calls[0].p_actor,'actor');assert.equal(calls[0].p_auth,'auth');assert.equal((await fetch(base+'/stores/save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(saveBase)})).status,503);assert.equal(calls.length,1);}finally{await new Promise(r=>server.close(r));}
});
test('native isolated PostgreSQL: combined revisions, audited lifecycle, ACLs and concurrency',{skip:process.env.RUN_HK_STORE_POSTGRES!=='true',timeout:180000},async t=>{
 const pg=isolatedKmPostgres();await pg.ready();
 try{
 pg.sql(file('backend/tests/fixtures/retailHkStoreMasterV2.sql'));pg.sql(file('supabase/proposals/retail_identity_only/ownership_constraint.sql'));
 const preActor=randomUUID(),preStore=randomUUID(),preBatch=randomUUID();
 pg.sql(`insert into profiles(id,auth_user_id,employee_code,full_name,role,state,business) values('${preActor}','${preActor}','SYNTHETIC-PRE-MIGRATION','Synthetic existing owner','Admin','KL','Reliance Retail');insert into reliance_retail_store_master(id,store_code,store_name,state,source_name,metadata) values('${preStore}','MIGRATION-SHAPE','Existing synthetic migration store','KL','Synthetic migration source',jsonb_build_object('operational_model','IDENTITY_ONLY','approval_id',gen_random_uuid(),'source_sha256',repeat('c',64)));insert into retail_attendance_uploads(id,kind,uploaded_by) values('${preBatch}','aop','${preActor}');insert into retail_attendance_aop_versions(retail_store_id,hk_count,mepc_count,effective_from,source_version,batch_id,created_by) values('${preStore}',1.75,0.5,date '2026-07-01','Synthetic production-shaped combined baseline','${preBatch}','${preActor}')`);
 const digest=()=>pg.json("select to_jsonb(md5(jsonb_build_array((select jsonb_agg(to_jsonb(s) order by id) from reliance_retail_store_master s),(select jsonb_agg(to_jsonb(a) order by id) from retail_attendance_aop_versions a))::text))"),beforeMigration=digest();
 const superDefinition=pg.json("select to_jsonb(pg_get_functiondef('public.retail_mis_super(uuid)'::regprocedure))");
 pg.sql(file(migration));
 assert.equal(pg.json("select to_jsonb(pg_get_functiondef('public.retail_mis_super(uuid)'::regprocedure))"),superDefinition,'Global delegated authority must remain unchanged');
 assert.equal(digest(),beforeMigration,'Migration must not rewrite existing combined AOP or Store Master records');
 const hk=randomUUID(),auth=randomUUID(),other=randomUUID(),admin='d40c2b3f-87f1-4c34-8798-cf9b0d9ca784',adminAuth='79cd196c-c6f3-404a-b22a-d4683afefa3f',delegated=randomUUID(),today=pg.json("select to_jsonb((now() at time zone 'Asia/Kolkata')::date)");
 const approvedDelegates=[['2a1d8895-ce8d-4bf0-9d70-dbc6af60414b','7e84cddf-821a-4513-b7ce-25895d660393','QPMSAP25191'],['e2457d7a-018b-477e-9ba6-bd1021ed16aa','377ca7a2-95cc-4891-8840-338f2cb20bb9','QPMSTNC17010'],['a2edb589-ff09-4df8-8cd3-543dae919f79','f9238141-8f44-4073-86aa-2749b8a3dccf','QPMSTN4887']];
 for(const [id,uid,code,role]of [[hk,auth,'SYNTHETIC-HK','MIS_HK'],[other,other,'SYNTHETIC-OTHER','MIS_HK'],[admin,adminAuth,'QPMSADMIN','Admin'],[delegated,delegated,'DELEGATED','Admin'],...approvedDelegates.map(d=>[...d,'Admin'])])pg.sql(`insert into profiles(id,auth_user_id,employee_code,full_name,role,state,business) values('${id}','${uid}','${code}','${code}','${role}','TN','Reliance Retail')`);
 pg.sql(`insert into retail_mis_assignments(profile_id,auth_user_id,employee_code,role,states,active) values('${hk}','${auth}','SYNTHETIC-HK','MIS_HK',array['AP-1','AP-2','TN','PY','KL','KA','TG'],true),('${other}','${other}','SYNTHETIC-OTHER','MIS_HK',array['KL'],true)`);
 const call=(action,data={},actor=hk,uid=auth)=>pg.json(`select public.rpc_retail_hk_store_master_v2('${actor}','${uid}',${pg.q(action)},${pg.q(JSON.stringify(data))}::jsonb)`,true);
 const edit=(row,changes={})=>({mode:'edit',id:row.id,baseline:row.baseline,request_id:randomUUID(),reason:'Synthetic authorized correction',...changes});
 const current=id=>call('details',{id});
 let saved=call('save',{...saveBase,request_id:randomUUID(),store_code:'0012',store_name:'Synthetic AP-1',state:'AP-1'}),id=saved.store_id;
 const otherStore=call('save',{...saveBase,request_id:randomUUID(),store_code:'0013',store_name:'Synthetic AP-2',state:'AP-2'}).store_id;
 await t.test('scope, direct RPC denial, normalized duplicates and atomic create rollback',()=>{
  assert.throws(()=>call('details',{id},other,other),/authorized scope/);assert.throws(()=>call('list',{},hk,randomUUID()),/identity required/);
  assert.equal(pg.json(`select to_jsonb(retail_mis_allowed('${hk}','stores',null,false))`),true);assert.equal(pg.json(`select to_jsonb(retail_mis_allowed('${hk}','stores',null,true))`),false);
  for(const module of ['dashboard','attendance-mepc','maintenance','thermography','pest'])assert.equal(pg.json(`select to_jsonb(retail_mis_allowed('${hk}','${module}',null,false))`),false);
  assert.throws(()=>pg.sql(`set role authenticated;select public.rpc_retail_hk_store_master_v2('${hk}','${auth}','list','{}')`),/permission denied/);
  for(const code of ['0012',' 0012 '])assert.throws(()=>call('save',{...saveBase,request_id:randomUUID(),store_code:code,store_name:'Duplicate',state:'AP-1'}),/duplicate key/);
  assert.throws(()=>call('save',{...saveBase,request_id:randomUUID(),store_code:'ROLLBACK',store_name:'Atomic test',state:'AP-1',hk_aop:-1}),/Invalid AOP/);assert.equal(pg.json("select count(*)::int from reliance_retail_store_master where store_code='ROLLBACK'"),0);
  assert.throws(()=>call('save',{...saveBase,request_id:randomUUID(),store_code:'AP',store_name:'Bad region',state:'AP'}),/authorized canonical/);
 });
 const upload=randomUUID();pg.sql(`insert into retail_attendance_uploads(id,kind,uploaded_by) values('${upload}','aop','${admin}');insert into retail_attendance_aop_versions(retail_store_id,hk_count,mepc_count,effective_from,source_version,batch_id,created_by,approval_ref,mepc_cycle_anchor) values('${id}',1.75,0.5,(date_trunc('month',date '${today}')-interval '1 month')::date,'Synthetic production-shaped combined','${upload}','${admin}','SYNTHETIC-ORIGINAL',date '2026-07-03');`);
 await t.test('first independent revisions split combined values, clear both, restore numeric and preserve history',()=>{
  const old=pg.json(`select to_jsonb(a) from retail_attendance_aop_versions a where retail_store_id='${id}' and aop_class is null`);
  call('save',edit(current(id),{hk_aop:2.1234,effective_from:today}));assert.equal(current(id).hk_aop,2.1234);assert.equal(current(id).mepc_aop,0.5);
  call('save',edit(current(id),{mepc_aop:1.25}));assert.equal(current(id).hk_aop,2.1234);assert.equal(current(id).mepc_aop,1.25);
  assert.equal(pg.json(`select to_jsonb(mepc_cycle_anchor) from retail_attendance_aop_versions where retail_store_id='${id}' and aop_class='MEPC' and superseded_at is null and effective_from=date '${today}'`),'2026-07-03');
  call('save',edit(current(id),{hk_aop:null}));assert.equal(current(id).hk_aop,null);assert.equal(current(id).mepc_aop,1.25);
  call('save',edit(current(id),{mepc_aop:null}));assert.equal(current(id).hk_aop,null);assert.equal(current(id).mepc_aop,null);
  let a=pg.json(`select coalesce(jsonb_agg(to_jsonb(a)),'[]') from retail_attendance_aop_versions a where retail_store_id='${id}' and superseded_at is null`);assert.equal(monthlyAttendanceAop(a,today)[0].hk_count,null);assert.equal(monthlyAttendanceAop(a,today)[0].mepc_count,null);
  call('save',edit(current(id),{hk_aop:0,mepc_aop:2.05}));assert.equal(current(id).hk_aop,0);assert.equal(current(id).mepc_aop,2.05);
  const historical=pg.json(`select to_jsonb(a) from retail_attendance_aop_versions a where id='${old.id}'`);assert.equal(historical.hk_count,1.75);assert.equal(historical.mepc_count,0.5);assert.ok(historical.superseded_at);
  assert.equal(current(otherStore).hk_aop,null);assert.equal(call('list',{state:'AP-2'}).rows.length,1);assert.equal(call('export',{state:'AP'}).rows.length,2);
 });
 await t.test('idempotent receipts, stale baselines, preserved metadata and lifecycle identity',()=>{
  pg.sql(`update reliance_retail_store_master set metadata=metadata||'{"supervisor_name":"Retain","source_hk_vendor":"Retain vendor"}' where id='${id}'`);
  const row=current(id),change=edit(row,{city:'Kochi'}),receipt=call('save',change);assert.deepEqual(call('save',change),receipt);assert.throws(()=>call('save',{...change,city:'Different'}),/different request/);assert.throws(()=>call('save',edit(row,{city:'Stale'})),/Refresh before retrying/);
  pg.sql(`update retail_mis_assignments set states=array['KL'] where profile_id='${hk}'`);assert.throws(()=>call('save',change),/outside current assigned/);pg.sql(`update retail_mis_assignments set states=array['AP-1','AP-2','TN','PY','KL','KA','TG'] where profile_id='${hk}'`);
  assert.equal(current(id).supervisor,'Retain');assert.equal(current(id).vendor,'Retain vendor');
  call('save',{...edit(current(id)),mode:'deactivate'});assert.equal(current(id).status,'Inactive');assert.ok(call('list',{status:'Inactive'}).rows.some(r=>r.id===id));
  call('save',{...edit(current(id)),mode:'reactivate'});assert.equal(current(id).id,id);assert.equal(current(id).status,'Active');assert.ok(current(id).history.length>=8);
  assert.throws(()=>pg.sql(`update reliance_retail_management_audit set action='forged'`),/Immutable audit/);
  assert.throws(()=>call('save',edit(current(id),{state:'AP-2'})),/immutable/);
 });
 await t.test('month policy and native concurrent submissions',async()=>{
  const earlier=pg.json(`select to_jsonb((date_trunc('month',date '${today}')-interval '1 day')::date)`),future=pg.json(`select to_jsonb((date_trunc('month',date '${today}')+interval '1 month')::date)`);
  for(const date of [earlier,future])assert.throws(()=>call('save',edit(current(id),{hk_aop:7,effective_from:date})),/current Kolkata month/);
  const row=current(id),a=edit(row,{city:'Concurrent A'}),b=edit(row,{city:'Concurrent B'});
  const concurrent=data=>new Promise(resolve=>{const p=spawn('docker',['exec','-i',pg.container,'psql','-X','-qAt','-U','postgres','-d','test','-v','ON_ERROR_STOP=1'],{windowsHide:true});let error='';p.stderr.on('data',x=>error+=x);p.on('close',code=>resolve({code,error}));p.stdin.end(`select public.rpc_retail_hk_store_master_v2('${hk}','${auth}','save',${pg.q(JSON.stringify(data))}::jsonb)`);});
  const outcomes=await Promise.all([concurrent(a),concurrent(b)]);assert.equal(outcomes.filter(x=>x.code===0).length,1);assert.ok(outcomes.find(x=>x.code!==0).error.includes('Refresh before retrying'));
 });
 await t.test('previous-month request requires exact QPMSADMIN despite production-shaped delegated Super Admins',()=>{
  const from=pg.json(`select to_jsonb((date_trunc('month',date '${today}')-interval '1 month')::date)`),monthStart=today.slice(0,7)+'-01';
  const request={id,baseline:current(id).baseline,request_id:randomUUID(),kind:'HK',total:3.25,effective_from:from,reason:'Synthetic historical correction request',reference:'SYNTHETIC-HISTORICAL-REFERENCE',calculation_ref:'Synthetic actual fixture calculation'};
  const proposed=call('history-proposal',request);assert.deepEqual(call('history-proposal',request),{proposal_id:proposed.proposal_id,status:'PENDING'});assert.equal(current(id).hk_aop,0);
  assert.throws(()=>pg.sql(`select rpc_retail_unified_apply('${admin}','${proposed.proposal_id}')`),/Independent approved/);
  assert.throws(()=>pg.sql(`select rpc_retail_unified_decide('${delegated}','${proposed.proposal_id}',true,'Synthetic delegated decision')`),/QPMSADMIN review/);
  for(const [actor]of approvedDelegates){
   assert.equal(pg.json(`select to_jsonb(retail_mis_super('${actor}'))`),true,'Existing operational Super Admin capability must remain');
   assert.throws(()=>pg.sql(`select rpc_retail_unified_decide('${actor}','${proposed.proposal_id}',true,'Synthetic delegated decision')`),/QPMSADMIN review/);
   assert.throws(()=>pg.sql(`select rpc_retail_unified_decide('${actor}','${proposed.proposal_id}',false,'Synthetic delegated rejection')`),/QPMSADMIN review/);
  }
  assert.equal(pg.json(`select to_jsonb(status) from retail_provisional_proposals where id='${proposed.proposal_id}'`),'PENDING');
  pg.sql(`select rpc_retail_unified_decide('${admin}','${proposed.proposal_id}',true,'Synthetic Super Admin approval REF-HISTORY-1')`);
  assert.deepEqual(call('history-proposal',request),{proposal_id:proposed.proposal_id,status:'APPROVED'});
  for(const [actor]of approvedDelegates)assert.throws(()=>pg.sql(`select rpc_retail_unified_apply('${actor}','${proposed.proposal_id}')`),/QPMSADMIN acceptance/);
  assert.throws(()=>pg.sql(`select rpc_retail_unified_apply('${hk}','${proposed.proposal_id}')`),/Admin required/);
  pg.sql(`update profiles set auth_user_id='${randomUUID()}' where id='${admin}'`);assert.throws(()=>pg.sql(`select rpc_retail_unified_apply('${admin}','${proposed.proposal_id}')`),/QPMSADMIN acceptance/);pg.sql(`update profiles set auth_user_id='${adminAuth}' where id='${admin}'`);
  const receipt=pg.json(`select rpc_retail_unified_apply('${admin}','${proposed.proposal_id}')`);assert.equal(receipt.applied_auth_user_id,adminAuth);assert.equal(receipt.approved_by,admin);assert.ok(receipt.approved_at);
  assert.deepEqual(call('history-proposal',request),{proposal_id:proposed.proposal_id,status:'APPROVED'},'An identical retry returns the stored status even after AOP changes');
  assert.throws(()=>call('history-proposal',{...request,total:4}),/different request/);
  assert.deepEqual(pg.json(`select rpc_retail_unified_apply('${admin}','${proposed.proposal_id}')`),receipt,'Authorized replay returns the immutable receipt');
  for(const [actor]of approvedDelegates)assert.throws(()=>pg.sql(`select rpc_retail_unified_apply('${actor}','${proposed.proposal_id}')`),/QPMSADMIN acceptance/,'Unauthorized receipt replay must also be denied');
  const review=pg.json(`select after_state from reliance_retail_management_audit where entity_id='${proposed.proposal_id}' and action='UNIFIED_REVIEW'`);assert.equal(review.approver_auth_user_id,adminAuth);assert.equal(review.approver_employee_code,'QPMSADMIN');
  assert.equal(current(id).hk_aop,0);assert.equal(current(id).mepc_aop,2.05);
  const versions=pg.json(`select jsonb_agg(to_jsonb(a)) from retail_attendance_aop_versions a where retail_store_id='${id}' and superseded_at is null`);
  assert.equal(monthlyAttendanceAop(versions,monthStart)[0].hk_count,0);
  assert.equal(pg.json(`select hk_count from retail_attendance_aop_versions where retail_store_id='${id}' and superseded_at is null and aop_class='HK' and effective_from<=date '${from}' and coalesce(effective_to,'infinity'::date)>=date '${from}'`),3.25);
 });
 await t.test('ordinary Unified proposals retain numeric totals; only the historical Store Master maker can clear AOP',()=>{
  const store=call('save',{...saveBase,request_id:randomUUID(),store_code:'SYNTHETIC-NULL-SCOPE',store_name:'Synthetic AOP scope fixture',state:'TN'}).store_id;
  const from=pg.json(`select to_jsonb((date_trunc('month',date '${today}')-interval '1 month')::date)`);
  const ordinary=(total,extra={})=>{
   const baseline=pg.json(`select jsonb_build_object('store',(select to_jsonb(s) from reliance_retail_store_master s where id='${store}'),'aop',(select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]') from retail_attendance_aop_versions a where a.retail_store_id='${store}' and a.superseded_at is null))`);
   const proposal=randomUUID(),changes={total,components:{},effective_from:from,approval_ref:'TEST-REF',calculation_ref:'TEST-CALC',...extra};
   pg.sql(`insert into retail_provisional_proposals(id,kind,target_store,state,changes,baseline,reason,proposed_by,status,decided_by,decided_at,decision_reason) values('${proposal}','HK','${store}','TN',${pg.q(JSON.stringify(changes))}::jsonb,${pg.q(JSON.stringify(baseline))}::jsonb,'Synthetic ordinary proposal','${hk}','APPROVED','${admin}',now(),'Synthetic review')`);
   return proposal;
  };
  assert.throws(()=>pg.sql(`select rpc_retail_unified_apply('${admin}','${ordinary(null)}')`),/Explicit total/);
  const numeric=ordinary(2.5);
  assert.equal(pg.json(`select rpc_retail_unified_apply('${admin}','${numeric}')->'changes'->'total'`),2.5);
  const prior=pg.json(`select to_jsonb(id) from retail_attendance_aop_versions where retail_store_id='${store}' and proposal_id='${numeric}'`);
  const noReplacement=ordinary(2.75);
  assert.throws(()=>pg.sql(`select rpc_retail_unified_apply('${admin}','${noReplacement}')`),/Overlapping approved AOP periods/);
  const replacement=ordinary(2.75,{supersede_version_id:prior});
  assert.equal(pg.json(`select rpc_retail_unified_apply('${admin}','${replacement}')->'changes'->'total'`),2.75);
  const request={id:store,baseline:current(store).baseline,request_id:randomUUID(),kind:'HK',total:null,effective_from:from,reason:'Synthetic historical clear',reference:'TEST-HISTORY',calculation_ref:'TEST-HISTORY-CALC'};
  const rejected=call('history-proposal',{...request,request_id:randomUUID()});
  pg.sql(`select rpc_retail_unified_decide('${admin}','${rejected.proposal_id}',false,'Synthetic rejected correction')`);
  assert.equal(pg.json(`select to_jsonb(status) from retail_provisional_proposals where id='${rejected.proposal_id}'`),'REJECTED');
  const historical=call('history-proposal',request);
  pg.sql(`select rpc_retail_unified_decide('${admin}','${historical.proposal_id}',true,'Synthetic approval for historical clear')`);
  const applied=pg.json(`select rpc_retail_unified_apply('${admin}','${historical.proposal_id}')`);
  assert.equal(applied.changes.total,null);
  assert.equal(pg.json(`select count(*)::int from retail_attendance_aop_versions where retail_store_id='${store}' and aop_class='HK' and hk_count is null and effective_from=date '${from}' and superseded_at is null`),1);
 });
 await t.test('recognized delegates retain ordinary review/apply; old delegated historical approvals cannot be applied',()=>{
  const store=call('save',{...saveBase,request_id:randomUUID(),store_code:'DELEGATE-REGRESSION',store_name:'Synthetic unrelated workflow',state:'TN'}).store_id;
  const baseline=pg.json(`select jsonb_build_object('store',to_jsonb(s)) from reliance_retail_store_master s where id='${store}'`),proposal=randomUUID(),actor=approvedDelegates[0][0];
  pg.sql(`insert into retail_provisional_proposals(id,kind,target_store,state,changes,baseline,reason,proposed_by) values('${proposal}','identity','${store}','TN','{"city":"Unrelated delegated workflow"}',${pg.q(JSON.stringify(baseline))}::jsonb,'Synthetic ordinary workflow','${hk}')`);
  pg.sql(`select rpc_retail_unified_decide('${actor}','${proposal}',true,'Synthetic existing delegated review');select rpc_retail_unified_apply('${actor}','${proposal}')`);
  assert.equal(current(store).city,'Unrelated delegated workflow');
  const legacy=randomUUID();pg.sql(`insert into retail_provisional_proposals(id,kind,target_store,state,changes,baseline,reason,proposed_by,status,decided_by,decided_at,decision_reason) values('${legacy}','HK','${store}','TN','{"authorization_policy":"HK_MIS_HISTORY_V2"}',${pg.q(JSON.stringify({store:{}}))}::jsonb,'Synthetic old approval','${hk}','APPROVED','${actor}',now(),'Synthetic legacy decision')`);
  // Current baseline so the specific final-authority check is exercised.
  pg.sql(`update retail_provisional_proposals set baseline=jsonb_build_object('store',(select to_jsonb(s) from reliance_retail_store_master s where id='${store}')) where id='${legacy}'`);
  assert.throws(()=>pg.sql(`select rpc_retail_unified_apply('${admin}','${legacy}')`),/QPMSADMIN acceptance/);
  assert.equal(pg.json("select to_jsonb(has_function_privilege('service_role','public.retail_hk_history_qpmsadmin_v2(uuid)','EXECUTE'))"),false);
 });
 await t.test('invalid combined clear is rejected; future versions and protected source metadata survive',()=>{
  assert.throws(()=>pg.sql(`insert into retail_attendance_aop_versions(retail_store_id,hk_count,mepc_count,effective_from,source_version,batch_id,created_by) values('${otherStore}',null,null,date '${today}','invalid','${upload}','${admin}')`),/retail_aop_class_values/);
  const next=pg.json(`select to_jsonb((date_trunc('month',date '${today}')+interval '1 month')::date)`);
  pg.sql(`insert into retail_attendance_aop_versions(retail_store_id,hk_count,mepc_count,aop_class,effective_from,source_version,batch_id,created_by,approval_ref) values('${otherStore}',4.5,null,'HK',date '${next}','Synthetic future approval','${upload}','${admin}','SYNTHETIC-FUTURE')`);
  call('save',edit(current(otherStore),{hk_aop:1.25}));assert.equal(current(otherStore).hk_aop,1.25);
  assert.equal(pg.json(`select hk_count from retail_attendance_aop_versions where retail_store_id='${otherStore}' and aop_class='HK' and superseded_at is null and effective_from=date '${next}'`),4.5);
  const count=pg.json('select count(*)::int from reliance_retail_management_audit');assert.throws(()=>call('save',edit(current(id),{hk_aop:1.12345})),/Invalid AOP/);assert.equal(pg.json('select count(*)::int from reliance_retail_management_audit'),count);
 });
 await t.test('audit failure rolls back store, AOP and upload; helper privileges remain private',()=>{
  const counts=()=>pg.json("select jsonb_build_array((select count(*) from reliance_retail_store_master),(select count(*) from retail_attendance_aop_versions),(select count(*) from retail_attendance_uploads),(select count(*) from reliance_retail_management_audit))"),before=counts();
  pg.sql("create function test_reject_audit_insert() returns trigger language plpgsql as $$begin raise exception 'Synthetic audit storage failure';end $$;create trigger reject_insert before insert on reliance_retail_management_audit for each row execute function test_reject_audit_insert()");
  assert.throws(()=>call('save',{...saveBase,request_id:randomUUID(),store_code:'AUDIT-ROLLBACK',store_name:'No orphan',state:'AP-1',hk_aop:2.05}),/Synthetic audit storage failure/);assert.deepEqual(counts(),before);pg.sql('drop trigger reject_insert on reliance_retail_management_audit');
  assert.equal(pg.json("select to_jsonb(has_function_privilege('authenticated','public.rpc_retail_hk_store_master_v2(uuid,uuid,text,jsonb)','EXECUTE'))"),false);assert.equal(pg.json("select to_jsonb(has_function_privilege('service_role','public.retail_hk_store_states_v2(uuid,uuid)','EXECUTE'))"),false);
 });
 await t.test('existing administrator may explicitly extend TN to PY with fresh revision; no self or delegated assignment bypass',()=>{
  const tn=randomUUID();pg.sql(`insert into auth.users values('${tn}');insert into profiles(id,auth_user_id,employee_code,full_name,role,state,business) values('${tn}','${tn}','SYNTHETIC-TN-ASSIGNMENT','Synthetic TN assignment','MIS_HK','TN','Reliance Retail');insert into retail_mis_assignments(profile_id,auth_user_id,employee_code,role,states,active,revision) values('${tn}','${tn}','SYNTHETIC-TN-ASSIGNMENT','MIS_HK',array['TN'],true,5)`);
  const command=(who,role,revision)=>`select public.rpc_retail_mis_assign('${who}','${tn}','${tn}','SYNTHETIC-TN-ASSIGNMENT','${role}',array['TN','PY'],'Synthetic owner-approved TN/PY scope',${revision})`;
  assert.throws(()=>pg.sql(command(delegated,'MIS_HK',5)),/Super Admin required/);pg.sql(command(admin,'MIS_HK',5));
  assert.deepEqual(pg.json(`select to_jsonb(states) from retail_mis_assignments where profile_id='${tn}'`),['PY','TN']);assert.equal(pg.json(`select revision from retail_mis_assignments where profile_id='${tn}'`),6);
  assert.throws(()=>pg.sql(command(admin,'MIS_HK',5)),/Assignment changed/);assert.throws(()=>pg.sql(command(admin,'MIS_OOS',6)),/Explicit geographic states/);
  assert.deepEqual(pg.json(`select to_jsonb(states) from retail_mis_assignments where profile_id='${other}'`),['KL']);
 });
 await t.test('server pagination and export share every filter and never leak unassigned regions',()=>{
  pg.sql(`insert into reliance_retail_store_master(store_code,store_name,state,status,source_name,store_format,metadata) select 'LOAD-'||lpad(n::text,4,'0'),'Synthetic load '||n,case when n<=120 then 'AP-1' else 'KL' end,'Active','Synthetic isolated load fixture','Load format',jsonb_build_object('operational_model','IDENTITY_ONLY','approval_id',gen_random_uuid(),'source_sha256',repeat('a',64),'private_internal_source','must not appear in browser') from generate_series(1,140) n`);
  const started=performance.now(),page=call('list',{state:'AP-1',q:'Synthetic load',format:'Load format'}),elapsed=performance.now()-started;
  assert.equal(page.rows.length,50);assert.equal(page.total,120);assert.equal(call('list',{state:'AP-1',q:'Synthetic load',format:'Load format',page:3}).rows.length,20);
  const exported=call('export',{state:'AP-1',q:'Synthetic load',format:'Load format'});assert.equal(exported.rows.length,120);assert.equal(exported.summary.total,page.summary.total);assert.ok(exported.rows.every(r=>r.state==='AP-1'));assert.ok(!JSON.stringify(exported).includes('private_internal_source'));
  assert.equal(call('list',{},other,other).total,21);assert.throws(()=>call('export',{state:'AP'},other,other),/outside your explicit/);
  console.log('Isolated 140-store fixture: paginated RPC '+elapsed.toFixed(1)+' ms including Docker/psql process overhead; '+Buffer.byteLength(JSON.stringify(page))+' response bytes. Not hosted latency.');
 });
 await t.test('controlled corrected store code is linked without rewriting the registered store, AOP or scope',()=>{
  pg.sql(file('supabase/proposals/retail_store_alternate_codes.sql').split('-- Preserve deployed security')[0]+'commit;');
  pg.sql(file('supabase/proposals/retail_mis_store_code_correction.sql'));
  const row=current(id),before=pg.json(`select jsonb_agg(to_jsonb(a) order by a.id) from retail_attendance_aop_versions a where retail_store_id='${id}'`);
  const input=edit(row,{preferred_store_code:'new-code-01'});
  const saved=call('save',input);
  assert.equal(saved.store_id,id);assert.equal(saved.store.store_code,'0012');assert.equal(saved.store.preferred_store_code,'NEW-CODE-01');
  assert.deepEqual(saved.store.alternate_store_codes,['NEW-CODE-01']);assert.deepEqual(call('save',input),saved);
  assert.deepEqual(pg.json(`select jsonb_agg(to_jsonb(a) order by a.id) from retail_attendance_aop_versions a where retail_store_id='${id}'`),before);
  assert.equal(call('list',{q:'NEW-CODE-01'}).total,1);assert.equal(call('list',{q:'0012'}).rows.some(r=>r.id===id),true);
  assert.throws(()=>call('save',edit(current(id),{preferred_store_code:'0013'})),/already belongs|23505/);
  assert.throws(()=>call('save',edit(current(id),{preferred_store_code:'BAD-EDIT',hk_aop:1})),/separately/);
  assert.throws(()=>call('save',edit(current(id),{preferred_store_code:'STATE-FAIL'}),other,other),/authorized scope/);
  assert.throws(()=>call('save',edit(row,{preferred_store_code:'STALE'})),/changed/);
  const audit=pg.json(`select before_state from reliance_retail_management_audit where id='${input.request_id}'`);
  assert.equal(audit.preferred_store_code,'0012');
  const restored=call('save',edit(current(id),{preferred_store_code:'0012'})).store;
  assert.equal(restored.preferred_store_code,'0012');assert.deepEqual(restored.alternate_store_codes,['NEW-CODE-01']);
  assert.throws(()=>call('save',{...saveBase,request_id:randomUUID(),store_code:'NEW-CODE-01',store_name:'Duplicate alias',state:'AP-1'}),/already belongs|23505/);
 });
 assert.equal(pg.json("select count(*)::int from (select a.id from retail_attendance_aop_versions a join retail_attendance_aop_versions b on a.retail_store_id=b.retail_store_id and a.id<b.id and a.superseded_at is null and b.superseded_at is null and (a.aop_class is null or b.aop_class is null or a.aop_class=b.aop_class) and daterange(a.effective_from,a.effective_to,'[]')&&daterange(b.effective_from,b.effective_to,'[]')) x"),0);
 }finally{pg.close();}
});
