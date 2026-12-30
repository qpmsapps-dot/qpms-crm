import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRetailMisMobileContract, resolveRetailMisFieldAccess, assertRetailMisFieldStore, assertRetailMisFieldTraining } from '../services/retailMisMobileAccessService.js';
const auth = { id: '11111111-1111-4111-8111-111111111111' };
const profile = (role='MIS_MEPC') => ({ id:'22222222-2222-4222-8222-222222222222', auth_user_id:auth.id, employee_code:'SYNTHETICMIS', role, business:'Reliance Retail', is_active:true, mobile_access_enabled:true, web_access_enabled:true, status:'Active' });
const a = (p,states=['AP-1']) => ({ profile_id:p.id, role:p.role, active:true, states, revision:1 });
const now=Date.parse('2026-12-28T00:00:00Z');
const all=['AP-1','AP-2','KA','KL','TG','TN','PY'];
for (const role of ['MIS_HK','MIS_MEPC','MIS_OOS','CENTRAL_MIS']) test(role+' grants exact self and training scope',()=> {
  const p=profile(role), grant=a(p,role==='CENTRAL_MIS'?all:['AP-1']);
  const c=buildRetailMisMobileContract(auth,p,grant,now);
  assert.equal(c.identity.role,role);
  assert.equal(c.assignments[0].configuration.training_contract,'fo_visit');
  assert.equal(c.assignments[0].configuration.travel_contract,'verified_fo_payable');
  assert.equal(Date.parse(c.expires_at)-Date.parse(c.issued_at),60000);
  for(const permission of ['attendance.start_day','attendance.end_day','site_visit.create','travel.gps_tracking','travel.km_tracking','travel.claim.view_own']) assert.ok(c.permissions.includes(permission),permission);
  assert.equal(c.permissions.includes('training.hk.create'),['MIS_HK','CENTRAL_MIS'].includes(role));
  assert.equal(c.permissions.includes('training.mepc.create'),role!=='MIS_HK');
  assert.equal(c.permissions.includes('deep_cleaning.create'),['MIS_HK','CENTRAL_MIS'].includes(role));
  for(const permission of ['mobile.admin_modules.view','hospital_ticket.view','mobile.bd.view','training.pest_control.create']) assert.ok(!c.permissions.includes(permission),permission);
  assert.ok(c.assignments[0].scopes.some(s=>s.scope_type==='employee_self'&&s.scope_id===p.id));
});
test('scope rejects AP-2 for AP-1, inactive or unknown stores',()=>{
 const p=profile(),x=a(p);assertRetailMisFieldStore(x,{status:'Active',state:'AP-1'});
 for(const s of [{status:'Active',state:'AP-2'},{status:'Inactive',state:'AP-1'},{status:'Active',state:'AP'},{status:'Active',state:'TN'}]) assert.throws(()=>assertRetailMisFieldStore(x,s),/outside_scope/);
});
test('training denies wrong category for each MIS',()=>{
 for(const role of ['MIS_MEPC','MIS_OOS']){const x=a(profile(role));assertRetailMisFieldTraining(x,'technical_mep');assert.throws(()=>assertRetailMisFieldTraining(x,'hk'));}
 const hk=a(profile('MIS_HK'));assertRetailMisFieldTraining(hk,'hk');assert.throws(()=>assertRetailMisFieldTraining(hk,'technical_mep'));
 assert.throws(()=>assertRetailMisFieldTraining(a(profile('CENTRAL_MIS'),all),'pest_control'));
});
test('inactive, disabled, role aliases, role spoof, other business, mismatched identity, demo blocked',()=>{
 for(const patch of [{mobile_access_enabled:false},{is_active:false},{status:'Disabled'},{role:'MIS'},{role:'FO'},{business:'Gurukulam'},{auth_user_id:'wrong'},{metadata:{read_only:true}}]) {
   const p={...profile(),...patch};assert.throws(()=>buildRetailMisMobileContract(auth,p,a(p),now));
 }
 assert.throws(()=>buildRetailMisMobileContract({...auth,is_anonymous:true},profile(),a(profile()),now));
});
test('invalid assignment, operator fallback, partial Central scope fail closed',()=>{
 const p=profile();
 for(const patch of [{active:false},{profile_id:'wrong'},{role:'MIS_HK'},{states:[]},{states:['AP']},{states:['TN','TN']},{states:['KN']},{revision:0},{operator:true}]) assert.throws(()=>buildRetailMisMobileContract(auth,p,{...a(p),...patch},now));
 const central=profile('CENTRAL_MIS');assert.throws(()=>buildRetailMisMobileContract(auth,central,a(central,['TN']),now));
});
test('resolver uses only exact DB activation and auth/profile scope',async()=>{
 const p=profile();let calls=0;
 const client={rpc:async(name,args)=>{calls++;assert.equal(name,'rpc_retail_mis_field_access');assert.deepEqual(args,{p_actor:p.id,p_auth:auth.id});return {data:a(p)};}};
 await assert.rejects(resolveRetailMisFieldAccess({rpc:async()=>({data:{}})},auth,p,now));
 await assert.rejects(resolveRetailMisFieldAccess(client,auth,{...p,mobile_access_enabled:false},now));assert.equal(calls,0);
 const c=await resolveRetailMisFieldAccess(client,auth,p,now);assert.equal(calls,1);assert.equal(c.identity.role,p.role);
 await assert.rejects(resolveRetailMisFieldAccess({rpc:async()=>({error:{code:'42501'}})},auth,p,now));
});
