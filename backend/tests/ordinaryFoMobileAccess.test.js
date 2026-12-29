import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mobileAccessMeHandler } from '../routes/mobileAccessMe.js';
import { ordinaryFoIdentityHash, ordinaryFoCohort, resolveOrdinaryFoMobileAccess } from '../routes/ordinaryFoMobileAccess.js';

const auth = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
const profile = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', auth_user_id: auth.id,
  employee_code: 'SYNTHETIC-FO', role: 'FO', business: 'Reliance Retail',
  state: 'TN', status: 'Active', is_active: true,
  mobile_access_enabled: true, web_access_enabled: false,
};
const hash = ordinaryFoIdentityHash(auth.id, profile.id);
const now = 1798500000000;
const fixture = (updates={}) => ({
  kind: 'ordinary_fo', auth_user_id: auth.id, profile_id: profile.id,
  employee_code: profile.employee_code, state: profile.state, hk_training: true, ...updates,
});
const client = (data=fixture(),error=null) => ({
  rpc: async(name,args) => {
    assert.equal(name,'rpc_mobile_ordinary_fo_scope_v1');
    assert.deepEqual(args,{p_auth_user_id:auth.id,p_profile_id:profile.id});
    return {data,error};
  },
});
test('ordinary FO self-only; HK from database; no MEPC, admin or other role grants', async()=>{
  const r=await resolveOrdinaryFoMobileAccess(client(),auth,profile,hash,now);
  assert.deepEqual(r.permissions.sort(),[
    'attendance.end_day','attendance.start_day','deep_cleaning.create','mobile.activity.create',
    'mobile.login','mobile.tasks.view','site_visit.create','training.hk.create','travel.claim.create',
    'travel.gps_tracking','travel.km_tracking',
  ].sort());
  assert.deepEqual(r.assignments[0].scopes,[{scope_type:'employee_self',scope_id:profile.id}]);
  assert.equal(r.assignments[0].configuration.training_contract,'fo_visit');
  assert.equal(r.account.web_access_enabled,false);
  assert.equal(Date.parse(r.expires_at)-Date.parse(r.issued_at),60000);
  assert.equal(r.identity.auth_user_id,auth.id);
  assert.match(r.revision,/^[a-f0-9]{64}$/);
});
test('HK category disabled leaves normal duty and site access only',async()=>{
  const r=await resolveOrdinaryFoMobileAccess(client(fixture({hk_training:false})),auth,profile,hash,now);
  assert.ok(!r.permissions.includes('training.hk.create')); assert.ok(r.permissions.includes('attendance.start_day'));
});
test('empty, missing or malformed controlled cohort changes no existing access',async()=>{
  const never={rpc(){throw Error('must not query');}};
  for(const value of [undefined,'','bad',hash+',bad','f'.repeat(64)]){
    assert.equal(await resolveOrdinaryFoMobileAccess(never,auth,profile,value),null);
  }
  assert.equal(ordinaryFoCohort(hash+','+hash).size,1);
  assert.equal(ordinaryFoCohort(Array(501).fill(hash).join(',')).size,0);
});
for(const [label,update] of Object.entries({
  'disabled mobile':{mobile_access_enabled:false},inactive:{is_active:false},'inactive status':{status:'Inactive'},
  'not FO':{role:'Operations Manager'},'other business':{business:'Gurukulam'},
  'ambiguous AP':{state:'AP'},'no state':{state:null},'wrong Auth':{auth_user_id:profile.id},
  'missing employee':{employee_code:' '},'read-only demo':{metadata:{read_only:true}},
})){
 test(label+' denied before SQL',async()=>{
  await assert.rejects(resolveOrdinaryFoMobileAccess({rpc(){throw Error('not allowed');}},auth,{...profile,...update},hash),{status:403});
 });
}
test('anonymous identity and trusted app_metadata demo denied',async()=>{
 for(const u of [{...auth,is_anonymous:true},{...auth,app_metadata:{is_demo:true}}]){
  await assert.rejects(resolveOrdinaryFoMobileAccess(client(),u,profile,hash),{status:403});
 }
});
test('pilot row leaves existing pilot resolver authoritative, including expired admission',async()=>{
  assert.equal(await resolveOrdinaryFoMobileAccess(client({kind:'pilot'}),auth,profile,hash),null);
});
test('errors fail closed and cannot invoke legacy lane',async()=>{
  for(const error of [{code:'42501'},{code:'PGRST202'},{code:'network'}]){
    await assert.rejects(resolveOrdinaryFoMobileAccess(client(null,error),auth,profile,hash),{status:error.code==='42501'?403:503});
  }
});
for(const update of [{auth_user_id:profile.id},{profile_id:auth.id},{employee_code:'OTHER'},{state:'KL'},{hk_training:'true'}]){
 test('malformed DB scope '+Object.keys(update)[0]+' denied',async()=>{
   await assert.rejects(resolveOrdinaryFoMobileAccess(client(fixture(update)),auth,profile,hash),{status:503});
 });
}
async function request({cohort=hash, db=client(), user=auth, p=profile, query={}}={}){
 let legacy=0;let status=200;let body;let cache;
 const handler=mobileAccessMeHandler({
  getClient:()=>db,ordinaryFoCohortHashes:cohort,
  resolveAccess:async()=>{legacy++; return {existing:'pilot'};},
 });
 await handler({authUser:user,profile:p,query},{set(k,v){cache=v;},status(v){status=v;return this;},json(v){body=v;return this;}});
 assert.equal(cache,'private, no-store');return {status,body,legacy};
}
test('mounted handler returns ordinary contract only to configured verified account',async()=>{
 const r=await request();assert.equal(r.status,200);assert.equal(r.legacy,0);assert.ok(r.body.access.permissions.includes('mobile.login'));
});
test('ordinary lane cannot override denied RPC or invalid identity',async()=>{
 const r=await request({db:client(null,{code:'42501'})});
 assert.equal(r.status,403);assert.equal(r.legacy,0);assert.equal(r.body.access,undefined);
 const q=await request({query:{auth_user_id:profile.id}});assert.equal(q.status,400);assert.equal(q.legacy,0);
});
test('unconfigured and pilot users stay on original route',async()=>{
 for(const options of [{cohort:''},{db:client({kind:'pilot'})}]){
   const r=await request(options);assert.equal(r.status,200);assert.equal(r.legacy,1);assert.deepEqual(r.body.access,{existing:'pilot'});
 }
});

test('HTTP entry point preserves no-store, rejects identity override, and rechecks revoked profile', async t=>{
 const { default: express } = await import('express');
 const app=express();let active={...profile};let rpcCalls=0;
 // Synthetic JWT middleware substitutes only authenticated identity for this test;
 // production uses unchanged requireSupabaseJwt before the route.
 app.get('/api/mobile-access/me',(req,res,next)=>{req.authUser=auth;req.profile=active;next();},
  mobileAccessMeHandler({ordinaryFoCohortHashes:hash,getClient:()=>({
   rpc:async(...args)=>{rpcCalls++;return client().rpc(...args);}
  })}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 t.after(()=>new Promise(r=>server.close(r)));
 const url='http://127.0.0.1:'+server.address().port+'/api/mobile-access/me';
 let response=await fetch(url);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.ok((await response.json()).access.permissions.includes('training.hk.create'));
 response=await fetch(url+'?profile_id=other');assert.equal(response.status,400);assert.equal(rpcCalls,1);
 active={...profile,mobile_access_enabled:false};
 response=await fetch(url);assert.equal(response.status,403);assert.equal(rpcCalls,1);
 assert.equal((await response.json()).access,undefined);
});
