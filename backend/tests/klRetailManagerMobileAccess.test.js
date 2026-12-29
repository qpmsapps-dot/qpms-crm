import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveKlRetailManagerMobileAccess,klManagerIdentityHash} from '../routes/klRetailManagerMobileAccess.js';
import {mobileAccessMeHandler} from '../routes/mobileAccessMe.js';
const auth={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'};
const base={id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',auth_user_id:auth.id,employee_code:'SYNTHETIC',role:'Operations Manager',state:'KL',business:'Reliance Retail',status:'Active',is_active:true,mobile_access_enabled:true};
const hash=p=>klManagerIdentityHash(auth.id,p.id,p.role,p.state);
const scope=(p,updates={})=>({kind:'kl_retail_manager',auth_user_id:auth.id,profile_id:p.id,employee_code:p.employee_code,role:p.role.replace(/ /g,'').toUpperCase(),state:p.state,mepc_training:true,...updates});
const db=(p=base,data=scope(p),error=null)=>({rpc:async(name,args)=>{
 assert.equal(name,'rpc_mobile_kl_retail_manager_scope_v1');
 assert.deepEqual(args,{p_auth_user_id:auth.id,p_profile_id:p.id});
 return {data,error};
}});
for(const role of ['Operations Manager','KAM']){
 test(role+' retains self operational duties and MEPC only',async()=>{
  const p={...base,role};const r=await resolveKlRetailManagerMobileAccess(db(p),auth,p,hash(p));
  assert.deepEqual(r.permissions.sort(),[
    'attendance.end_day','attendance.start_day','mobile.activity.create','mobile.login','mobile.tasks.view',
    'site_visit.create','training.mepc.create','travel.claim.create','travel.gps_tracking','travel.km_tracking'
  ].sort());
  assert.deepEqual(r.assignments[0].scopes,[{scope_type:'employee_self',scope_id:p.id}]);
  assert.equal(r.assignments[0].configuration.training_contract,'retail_management');
  assert.equal(Date.parse(r.expires_at)-Date.parse(r.issued_at),60000);
  assert.ok(!r.permissions.some(x=>x.includes('hk')||x.includes('deep_cleaning')||x.includes('admin')||x.includes('approve')));
 });
}
test('disabled MEPC policy does not expose the training workflow',async()=>{
 const r=await resolveKlRetailManagerMobileAccess(db(base,scope(base,{mepc_training:false})),auth,base,hash(base));
 assert.ok(!r.permissions.includes('training.mepc.create'));assert.ok(r.permissions.includes('attendance.start_day'));
});
for(const changes of [{state:'TN'},{state:'AP'},{role:'FO'},{role:'MIS_HK'},{role:'MIS_MEPC'},{role:'CENTRAL_MIS'},{role:'South Head'},{business:'Standalone'},{is_active:false},{mobile_access_enabled:false},{status:'Inactive'},{auth_user_id:base.id},{metadata:{read_only:true}}]){
 test('deny '+JSON.stringify(changes),async()=>{
  const p={...base,...changes};await assert.rejects(resolveKlRetailManagerMobileAccess({rpc(){throw Error('not authorized');}},auth,p,hash(p)),{status:403});
 });
}
test('role/state reassignment invalidates original hash',async()=>{
 for(const p of [{...base,role:'KAM'},{...base,state:'TN'}]){
  assert.equal(await resolveKlRetailManagerMobileAccess({rpc(){throw Error('unexpected');}},auth,p,hash(base)),null);
 }
});
test('missing/malformed cohort leaves existing lanes unchanged',async()=>{
 for(const value of ['',undefined,hash(base)+',bad'])assert.equal(await resolveKlRetailManagerMobileAccess({rpc(){throw Error('unexpected');}},auth,base,value),null);
});
test('legacy pilot remains separate',async()=>{
 assert.equal(await resolveKlRetailManagerMobileAccess(db(base,{kind:'pilot'}),auth,base,hash(base)),null);
});
for(const change of [{role:'FO'},{state:'TN'},{mepc_training:'yes'},{employee_code:'OTHER'},{profile_id:auth.id}]){
 test('bad DB identity/contract '+Object.keys(change)[0],async()=>await assert.rejects(
 resolveKlRetailManagerMobileAccess(db(base,scope(base,change)),auth,base,hash(base)),{status:503}));
}
test('existing handler grants KL cohort and no fallback on rejected current entitlement',async()=>{
 let legacy=0,status=200,body;
 const handler=mobileAccessMeHandler({klRetailManagerCohortHashes:hash(base),getClient:()=>db(base,null,{code:'42501'}),resolveAccess:async()=>{legacy++;return{}}});
 await handler({authUser:auth,profile:base,query:{}},{set(){},status(s){status=s;return this},json(v){body=v}});
 assert.equal(status,403);assert.equal(legacy,0);assert.equal(body.access,undefined);
});
test('HTTP mounted KL route checks current profile and query override',async t=>{
 const {default:express}=await import('express');let profile={...base};let calls=0;const app=express();
 app.get('/api/mobile-access/me',(req,res,next)=>{req.authUser=auth;req.profile=profile;next()},
  mobileAccessMeHandler({klRetailManagerCohortHashes:hash(base),getClient:()=>({rpc:async(...args)=>{calls++;return db(base).rpc(...args)}})}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>server.close(r)));
 const url='http://127.0.0.1:'+server.address().port+'/api/mobile-access/me';
 let r=await fetch(url);assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store');assert.ok((await r.json()).access.permissions.includes('training.mepc.create'));
 r=await fetch(url+'?profile_id=other');assert.equal(r.status,400);assert.equal(calls,1);
 profile={...base,is_active:false};r=await fetch(url);assert.equal(r.status,403);assert.equal(calls,1);
});

const bh={...base,role:'Branch Head',business:'All Businesses'};
const bhDb=(p=bh,data=scope(p),error=null)=>({rpc:async(name,args)=>{
 assert.equal(name,'rpc_mobile_kl_branch_head_scope_v1');
 assert.deepEqual(args,{p_auth_user_id:auth.id,p_profile_id:p.id});
 return {data,error};
}});
test('branch head requires independent opt-in; manager cohort never unlocks BH',async()=>{
 assert.equal(await resolveKlRetailManagerMobileAccess({rpc(){throw Error('unexpected');}},auth,bh,hash(bh)),null);
 const r=await resolveKlRetailManagerMobileAccess(bhDb(),auth,bh,hash(base),Date.now(),hash(bh));
 assert.equal(r.identity.role,'Branch Head');
 assert.deepEqual(r.assignments[0].scopes,[{scope_type:'employee_self',scope_id:bh.id}]);
 assert.ok(r.permissions.includes('training.mepc.create'));
 assert.ok(!r.permissions.some(x=>x.includes('hk')||x.includes('deep_cleaning')||x.includes('admin')||x.includes('approve')));
});
for(const change of [{state:'TN'},{business:'Reliance Retail'},{business:'Standalone'},{is_active:false},{mobile_access_enabled:false},{status:'Inactive'},{auth_user_id:bh.id},{metadata:{read_only:true}}]){
 test('branch head rejects '+JSON.stringify(change),async()=>{
   const p={...bh,...change};
   await assert.rejects(resolveKlRetailManagerMobileAccess({rpc(){throw Error('unexpected');}},auth,p,'',Date.now(),hash(p)),{status:403});
 });
}
test('FO and MIS cannot use branch head enrollment, even with their identity hash',async()=>{
 for(const role of ['FO','MIS_HK','MIS_MEPC','KAM','South Head']){
  const p={...bh,role};
  assert.equal(await resolveKlRetailManagerMobileAccess({rpc(){throw Error('unexpected');}},auth,p,'',Date.now(),hash(p)),null);
 }
});
test('branch head native training denied and pilot respected',async()=>{
 const r=await resolveKlRetailManagerMobileAccess(bhDb(bh,scope(bh,{mepc_training:false})),auth,bh,'',Date.now(),hash(bh));
 assert.ok(!r.permissions.includes('training.mepc.create'));
 assert.equal(await resolveKlRetailManagerMobileAccess(bhDb(bh,{kind:'pilot'}),auth,bh,'',Date.now(),hash(bh)),null);
});
test('mounted HTTP branch head grant uses independent cohort and denies revoked account',async t=>{
 const {default:express}=await import('express');let profile={...bh};const app=express();
 app.get('/api/mobile-access/me',(req,res,next)=>{req.authUser=auth;req.profile=profile;next()},
 mobileAccessMeHandler({klBranchHeadCohortHashes:hash(bh),getClient:()=>bhDb()}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>server.close(r)));
 const url='http://127.0.0.1:'+server.address().port+'/api/mobile-access/me';
 let r=await fetch(url);assert.equal(r.status,200);assert.ok((await r.json()).access.permissions.includes('attendance.start_day'));
 profile={...bh,mobile_access_enabled:false};r=await fetch(url);assert.equal(r.status,403);
});
