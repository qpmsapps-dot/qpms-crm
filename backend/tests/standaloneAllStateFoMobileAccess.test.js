import {test} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {resolveStandaloneFoMobileAccess,standaloneFoIdentityHash} from '../routes/klStandaloneFoMobileAccess.js';
import {mobileAccessMeHandler} from '../routes/mobileAccessMe.js';

const auth={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'};
const base={id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',auth_user_id:auth.id,employee_code:'SYNTHETIC',role:'FO',state:'TN',business:'Standalone',status:'Active',is_active:true,mobile_access_enabled:true,web_access_enabled:false,auth_provisioning_status:'provisioned'};
const hash=p=>standaloneFoIdentityHash(auth.id,p.id,p.role,p.state);
const scope=(p,updates={})=>({kind:'standalone_fo',auth_user_id:auth.id,profile_id:p.id,employee_code:p.employee_code.trim(),role:'FO',state:p.state,...updates});
const db=(p,data=scope(p),error=null)=>({rpc:async(name,args)=>{
  assert.equal(name,'rpc_mobile_standalone_fo_scope_v2');
  assert.deepEqual(args,{p_auth_user_id:auth.id,p_profile_id:p.id});
  return {data,error};
}});
const call=(client,p,config=hash(p),user=auth)=>resolveStandaloneFoMobileAccess(client,user,p,config,Date.now(),{allStates:true});
const permissions=['mobile.login','attendance.start_day','attendance.end_day','travel.gps_tracking','travel.km_tracking','travel.claim.create','site_visit.create','mobile.tasks.view','mobile.activity.create'];
for(const state of ['TN','TG','TS','KA','KL','AP','AP-1','AP-2','PY','Tamil Nadu','Karnataka','Kerala','Telangana','Andhra Pradesh','Puducherry']){
 test('all-state operational grant '+state,async()=>{
   const profile={...base,state};
   const result=await call(db(profile),profile);
   assert.deepEqual(result.permissions.sort(),[...permissions].sort());
   assert.deepEqual(result.modules,['travel','site_visits','tasks']);
   assert.deepEqual(result.assignments[0].scopes,[{scope_type:'employee_self',scope_id:profile.id}]);
   assert.equal(result.assignments[0].module,'standalone_fo');
   assert.equal(result.account.web_access_enabled,false);
   assert.equal(Date.parse(result.expires_at)-Date.parse(result.issued_at),60000);
 });
}
for(const change of [{state:'All States'},{business:'Reliance Retail'},{business:'Hospitals'},{business:'Gurukulam'},{role:'Branch Head'},{role:'Operations Manager'},{role:'MIS_MEPC'},{mobile_access_enabled:false},{is_active:false},{status:'Inactive'},{auth_user_id:base.id},{auth_provisioning_status:null},{metadata:{read_only:true}}]){
 test('explicitly enrolled identity still denied '+JSON.stringify(change),async()=>{
   const p={...base,...change};
   await assert.rejects(call({rpc(){throw Error('unexpected RPC');}},p),{status:403});
 });
}
test('cohort absent/malformed, mismatched state, or mismatched identity never dispatch',async()=>{
 const noRpc={rpc(){throw Error('unexpected RPC');}};
 for(const config of ['',hash(base)+',bad',hash({...base,id:auth.id}),hash({...base,state:'TG'})]) assert.equal(await call(noRpc,base,config),null);
 await assert.rejects(call(noRpc,base,hash(base),{...auth,is_anonymous:true}),{status:403});
});
test('private pilot remains authoritative and mismatched scope fails closed',async()=>{
 assert.equal(await call(db(base,{kind:'pilot'}),base),null);
 await assert.rejects(call(db(base,null,{code:'42501'}),base),{status:403});
 await assert.rejects(call(db(base,null,{code:'XX000'}),base),{status:503});
 for(const updates of [{state:'TG'},{role:'KAM'},{employee_code:'OTHER'},{profile_id:auth.id},{kind:'kl_standalone_fo'}]) {
   await assert.rejects(call(db(base,scope(base,updates)),base),{status:503});
 }
});

test('mounted /api/mobile-access/me uses existing authorization before all-state grant; no pilot tickets from new lane',async t=>{
 let profile={...base},config=hash(base),legacyStatus=403,legacy=0,rpcCalls=0,ticketCalls=0;
 let legacyAccess={identity:{profile_id:base.id},permissions:['mobile.login'],assignments:[{module:'standalone_tickets'}]};
 const app=express();
 app.get('/api/mobile-access/me',(req,res,next)=>{
   req.authUser=auth;req.profile=profile;next();
 },(req,res)=>mobileAccessMeHandler({
   standaloneAllStateFoCohortHashes:config,
   getClient:()=>({rpc:async(name,args)=>{rpcCalls++;return db(profile).rpc(name,args)}}),
   resolveAccess:async()=>{legacy++;if(legacyStatus!==200)throw Object.assign(new Error('legacy denied'),{status:legacyStatus,code:'mobile_access_denied'});return legacyAccess;},
   ticketCapability:async()=>{ticketCalls++;return {can_view:true,can_update:true};},
 })(req,res));
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve)); t.after(()=>new Promise(resolve=>server.close(resolve)));
 const url='http://127.0.0.1:'+server.address().port+'/api/mobile-access/me';
 async function get(code) {const r=await fetch(url);assert.equal(r.status,code);return r.json();}
 let data=await get(200);
 assert.deepEqual(data.access.permissions.sort(),[...permissions].sort());
 assert.deepEqual(data.access.standalone_tickets,{can_view:false,can_update:false});
 assert.equal(rpcCalls,1);assert.equal(ticketCalls,0);
 profile={...base,mobile_access_enabled:false}; await get(403);assert.equal(rpcCalls,1);
 profile={...base};config='';await get(403);assert.equal(rpcCalls,1);
 config=hash(base);legacyStatus=503;await get(503);assert.equal(rpcCalls,1);
 legacyStatus=200;data=await get(200);assert.equal(data.access.assignments[0].module,'standalone_tickets');assert.equal(ticketCalls,1);assert.equal(rpcCalls,1);
 assert.equal(legacy,5);
});
