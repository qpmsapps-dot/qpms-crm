import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveStandaloneFoMobileAccess,standaloneFoIdentityHash} from '../routes/klStandaloneFoMobileAccess.js';
import {mobileAccessMeHandler} from '../routes/mobileAccessMe.js';
const auth={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'};
const base={id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',auth_user_id:auth.id,employee_code:'SYNTHETIC',role:'FO',state:'KL',business:'Standalone',status:'Active',is_active:true,mobile_access_enabled:true};
const hash=p=>standaloneFoIdentityHash(auth.id,p.id,p.role,p.state);
const scope=(p=base,updates={})=>({kind:'kl_standalone_fo',auth_user_id:auth.id,profile_id:p.id,employee_code:p.employee_code,role:'FO',state:p.state,...updates});
const db=(p=base,data=scope(p),error=null)=>({rpc:async(name,args)=>{
 assert.equal(name,'rpc_mobile_kl_standalone_fo_scope_v1');
 assert.deepEqual(args,{p_auth_user_id:auth.id,p_profile_id:p.id});
 return {data,error};
}});
test('standalone self operational access only: legacy activity, not Retail training/DC/admin',async()=>{
 const r=await resolveStandaloneFoMobileAccess(db(),auth,base,hash(base));
 assert.deepEqual(r.permissions.sort(),['mobile.login','attendance.start_day','attendance.end_day','travel.gps_tracking','travel.km_tracking','travel.claim.create','site_visit.create','mobile.tasks.view','mobile.activity.create'].sort());
 assert.deepEqual(r.assignments[0].scopes,[{scope_type:'employee_self',scope_id:base.id}]);assert.equal(r.assignments[0].module,'standalone_fo');
 assert.equal(Date.parse(r.expires_at)-Date.parse(r.issued_at),60000);
});
for(const change of [{state:'TN'},{state:'TG'},{business:'Reliance Retail'},{business:'Gurukulam'},{role:'Branch Head'},{role:'MIS_HK'},{role:'KAM'},{is_active:false},{mobile_access_enabled:false},{status:'Inactive'},{auth_user_id:base.id},{metadata:{read_only:true}}]){
 test('standalone deny '+JSON.stringify(change),async()=>{const p={...base,...change};await assert.rejects(resolveStandaloneFoMobileAccess({rpc(){throw Error('unexpected');}},auth,p,hash(p)),{status:403});});
}
test('default-off, malformed config, different identity cannot gain access',async()=>{
 for(const value of [undefined,'',hash(base)+',bad',hash({...base,id:auth.id})])assert.equal(await resolveStandaloneFoMobileAccess({rpc(){throw Error('unexpected');}},auth,base,value),null);
});
test('pilot remains on old resolver, RPC denies fail closed',async()=>{
 assert.equal(await resolveStandaloneFoMobileAccess(db(base,{kind:'pilot'}),auth,base,hash(base)),null);
 await assert.rejects(resolveStandaloneFoMobileAccess(db(base,null,{code:'42501'}),auth,base,hash(base)),{status:403});
});
for(const change of [{state:'TN'},{role:'KAM'},{employee_code:'OTHER'},{profile_id:auth.id}]){
 test('malformed scope '+JSON.stringify(change),async()=>await assert.rejects(resolveStandaloneFoMobileAccess(db(base,scope(base,change)),auth,base,hash(base)),{status:503}));
}
test('mounted HTTP: ticket capability remains existing authority, no fallback on revoked access',async t=>{
 const {default:express}=await import('express');let profile={...base};let legacy=0,calls=0;const app=express();
 app.get('/api/mobile-access/me',(req,res,next)=>{req.authUser=auth;req.profile=profile;next()},
 mobileAccessMeHandler({klStandaloneFoCohortHashes:hash(base),getClient:()=>db(),resolveAccess:async()=>{legacy++;return{}},ticketCapability:async()=>{calls++;return {can_view:false,can_update:false}}}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>server.close(r)));
 const url='http://127.0.0.1:'+server.address().port+'/api/mobile-access/me';
 let r=await fetch(url);assert.equal(r.status,200);assert.deepEqual((await r.json()).access.standalone_tickets,{can_view:false,can_update:false});
 r=await fetch(url+'?profile_id=other');assert.equal(r.status,400);
 profile={...base,is_active:false};r=await fetch(url);assert.equal(r.status,403);assert.equal(legacy,0);assert.equal(calls,1);
});
