import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ordinaryFoIdentityHash,resolveOrdinaryFoMobileAccess} from '../routes/ordinaryFoMobileAccess.js';
import {mobileAccessMeHandler} from '../routes/mobileAccessMe.js';
const auth={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'};
const base={id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',auth_user_id:auth.id,employee_code:'SYNTHETIC',role:'FO',state:'TN',business:'Reliance Retail',status:'Active',is_active:true,mobile_access_enabled:true};
const cohort=ordinaryFoIdentityHash(auth.id,base.id);
const fixture=(p=base)=>({kind:'ordinary_fo',auth_user_id:auth.id,profile_id:base.id,employee_code:base.employee_code,state:p.state,hk_training:true});
function db(p=base,{activePilot=false,data=fixture(p),error=null}={}){
 return {rpc:async(name,args)=>{
   assert.equal(name,'rpc_mobile_ordinary_fo_scope_v2');
   assert.deepEqual(args,{p_auth_user_id:auth.id,p_profile_id:base.id,p_transition_active_pilot:activePilot});
   return {data,error};
 }};
}
for(const state of ['TN','KA','KL','TG','AP','Andhra Pradesh','AP-1','AP-2']){
 test('FO v2 '+state+' retains self-only duty and HK/DC',async()=>{
   const p={...base,state};const r=await resolveOrdinaryFoMobileAccess(db(p),auth,p,cohort,Date.now(),{v2:true});
   assert.deepEqual(r.assignments[0].scopes,[{scope_type:'employee_self',scope_id:base.id}]);
   assert.ok(r.permissions.includes('attendance.start_day'));
   assert.ok(r.permissions.includes('travel.gps_tracking'));
   assert.ok(r.permissions.includes('training.hk.create'));
   assert.ok(r.permissions.includes('deep_cleaning.create'));
   assert.ok(!r.permissions.includes('training.mepc.create'));
   assert.equal(r.assignments[0].configuration.retail_state,state);
 });
}
test('AP remains denied in original v1 lane',async()=>{
 await assert.rejects(resolveOrdinaryFoMobileAccess({rpc(){throw Error('should not call');}},auth,{...base,state:'AP'},cohort),{status:403});
});
for(const role of ['MIS_HK','MIS_MEPC','CENTRAL_MIS','Operations Manager','Branch Head','KAM','South Head']){
 test(role+' cannot enter FO-only v2 cohort', async()=>{
  await assert.rejects(resolveOrdinaryFoMobileAccess({rpc(){throw Error('should not call');}},auth,{...base,role},cohort,Date.now(),{v2:true}),{status:403});
 });
}
test('pilot flag requires separate exact identity hash and v2',async()=>{
 const current=await resolveOrdinaryFoMobileAccess(db(base,{activePilot:true}),auth,base,cohort,Date.now(),{v2:true,activePilotIdentityHash:cohort});
 assert.ok(current.permissions.includes('travel.km_tracking'));
 const defaulted=await resolveOrdinaryFoMobileAccess(db(base,{data:{kind:'pilot'}}),auth,base,cohort,Date.now(),{v2:true,activePilotIdentityHash:'f'.repeat(64)});
 assert.equal(defaulted,null);
});
test('existing pilot rejection cannot be bypassed with v2 flag',async()=>{
 await assert.rejects(resolveOrdinaryFoMobileAccess(db(base,{activePilot:true,error:{code:'42501'}}),auth,base,cohort,Date.now(),{v2:true,activePilotIdentityHash:cohort}),{status:403});
});
test('disabled or unlisted account receives no v2 grant',async()=>{
 assert.equal(await resolveOrdinaryFoMobileAccess(null,auth,base,'',Date.now(),{v2:true}),null);
 await assert.rejects(resolveOrdinaryFoMobileAccess(db(),auth,{...base,mobile_access_enabled:false},cohort,Date.now(),{v2:true}),{status:403});
});
test('default-off v2 does not modify prior resolver',async()=>{
 let calls=0;let body;
 await mobileAccessMeHandler({getClient:()=>({rpc(){throw Error('must not call');}}),resolveAccess:async()=>{calls++;return {legacy:true}}})(
  {authUser:auth,profile:base,query:{}},{set(){},status(){return this},json(v){body=v}});
 assert.equal(calls,1);assert.deepEqual(body.access,{legacy:true});
});
test('v2 mounted route calls v2 only for configured account and denies without fallback',async()=>{
 let fallback=0,status=200,body;
 const handler=mobileAccessMeHandler({getClient:()=>db(base,{error:{code:'42501'}}),ordinaryFoV2CohortHashes:cohort,resolveAccess:async()=>{fallback++;return {}}});
 await handler({authUser:auth,profile:base,query:{}},{set(){},status(s){status=s;return this},json(v){body=v}});
 assert.equal(status,403);assert.equal(fallback,0);assert.equal(body.access,undefined);
});
