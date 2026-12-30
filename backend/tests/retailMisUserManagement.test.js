import test from 'node:test';import assert from 'node:assert/strict';
import {prepareRetailMisUser,saveRetailMisUser} from '../services/retailMisUserManagement.js';
import {canonicalProfileRoleForWrite} from '../userManagementService.js';
import {RETAIL_MIS_ROLES,RETAIL_MIS_ASSIGNABLE_ROLES,RETAIL_OOS_STATES} from '../shared/retailMisAccess.js';
const profile={id:'d40c2b3f-87f1-4c34-8798-cf9b0d9ca784',auth_user_id:'79cd196c-c6f3-404a-b22a-d4683afefa3f',employee_code:'QPMSADMIN',role:'Admin',is_active:true,status:'Active',web_access_enabled:true};
const request={profile,authUser:{id:profile.auth_user_id}};
test('three official MIS labels preserve canonical profile identifiers and six assignable states',()=>{
 assert.deepEqual(RETAIL_MIS_ASSIGNABLE_ROLES.map(r=>RETAIL_MIS_ROLES[r]),['HK-MIS','MEPC-MIS','OOS-MIS']);assert.deepEqual(RETAIL_OOS_STATES,['TN','KA','KL','TG','AP-1','AP-2']);
 for(const role of RETAIL_MIS_ASSIGNABLE_ROLES){assert.equal(canonicalProfileRoleForWrite(role),role);assert.equal(canonicalProfileRoleForWrite(RETAIL_MIS_ROLES[role]),role);}
});
test('MIS user provisioning requires exact server-verified Super Admin, revision, audit reason and explicit scope',async()=>{
 const calls=[],client={rpc:async(name,args)=>{calls.push({name,args});return {data:{version:1}};}};
 const body={role:'MIS_OOS',retail_mis_states:['TN','KA'],retail_mis_revision:0,retail_mis_reason:'Approved isolated test assignment'};
 for(const role of RETAIL_MIS_ASSIGNABLE_ROLES){const plan=await prepareRetailMisUser(client,request,{...body,role});assert.equal(plan.role,role);assert.deepEqual(plan.states,['KA','TN']);}
 await assert.rejects(prepareRetailMisUser(client,{...request,authUser:{id:'forged'}},body),/Super Admin/);
 await assert.rejects(prepareRetailMisUser(client,{profile},body),/Super Admin/);
 await assert.rejects(prepareRetailMisUser(client,{...request,authUser:{id:'forged'}},{...body,role:'OOS-MIS'}),/Super Admin/);
 await assert.rejects(prepareRetailMisUser(client,request,{...body,retail_mis_states:['PY']}),/separate PY/);
 const hkScope=await prepareRetailMisUser(client,request,{...body,role:'MIS_HK',retail_mis_states:['TN','PY']});assert.deepEqual(hkScope.states,['PY','TN']);
 await assert.rejects(prepareRetailMisUser(client,request,{...body,retail_mis_states:['AP']}),/ambiguous/);
 await assert.rejects(prepareRetailMisUser(client,request,{...body,retail_mis_reason:''}),/audit/);
 await assert.rejects(prepareRetailMisUser(client,request,{...body,hospital_access:{enabled:true}}),/unrelated/);
 await assert.rejects(prepareRetailMisUser(client,request,{...body,role:'Admin'},{role:'MIS_OOS'}),/revocation/);
 assert.equal(await prepareRetailMisUser(client,{}, {role:'FO'}),null);
 const plan=await prepareRetailMisUser(client,request,body);await saveRetailMisUser(client,request,{id:'target',auth_user_id:'target-auth',employee_code:'LOCAL'},plan,{full_name:'Edited'});
 const saved=calls.at(-1);assert.equal(saved.name,'rpc_retail_mis_user_save_channels_v1');assert.equal(saved.args.p_actor,profile.id);assert.equal(saved.args.p_auth,'target-auth');assert.deepEqual(saved.args.p_patch,{full_name:'Edited'});
});
test('email-only HK MIS edit retains the existing role and requires the authorized actor and exact revision',async()=>{
 const calls=[];
 const client={rpc:async(name,args)=>{calls.push({name,args});return {data:{version:1}};}};
 const original={id:'target',auth_user_id:'target-auth',employee_code:'FIXTURE-KL',role:'MIS_HK'};
 const body={email:'correct@example.invalid',retail_mis_states:['KL'],retail_mis_revision:3,retail_mis_reason:'Correct sign-in email'};
 await assert.rejects(prepareRetailMisUser(client,{...request,authUser:{id:'not-the-admin'}},body,original),/Super Admin/);
 await assert.rejects(prepareRetailMisUser(client,request,{...body,retail_mis_revision:undefined},original),/revision/);
 const plan=await prepareRetailMisUser(client,request,body,original);
 await saveRetailMisUser(client,request,original,plan,{email:body.email});
 assert.deepEqual(calls.at(-1),{name:'rpc_retail_mis_user_save_channels_v1',args:{
  p_actor:profile.id,p_target:original.id,p_auth:original.auth_user_id,p_employee:original.employee_code,
  p_role:'MIS_HK',p_states:['KL'],p_reason:body.retail_mis_reason,p_expected:3,p_patch:{email:body.email},p_mobile_change:null,
 }});
});

test('explicit channel intent is admin-controlled; new invite starts off and enables atomically after assignment',async()=>{
 const calls=[], client={rpc:async(name,args)=>{calls.push({name,args});return {data:{version:1,retail_mis_mobile_access_ready:true}};}};
 const existing={id:'target',auth_user_id:'target-auth',employee_code:'FIXTURE-KL',role:'MIS_HK'};
 const body={role:'MIS_HK',retail_mis_states:['KL'],retail_mis_revision:3,retail_mis_reason:'Explicit approved mobile access'};
 const add={...body,retail_mis_revision:0,mobile_access_enabled:true,web_access_enabled:false,retail_mis_mobile_access_change:true};
 let plan=await prepareRetailMisUser(client,request,add);
 assert.equal(plan.mobileChange,true);assert.equal(add.mobile_access_enabled,false);assert.equal(add.web_access_enabled,false);
 await saveRetailMisUser(client,request,existing,plan);
 assert.equal(calls.at(-1).args.p_mobile_change,true);
 assert.deepEqual(calls.at(-1).args.p_patch,{});
 plan=await prepareRetailMisUser(client,request,{...body,web_access_enabled:false},existing);
 await saveRetailMisUser(client,request,existing,plan,{web_access_enabled:false});
 assert.equal(calls.at(-1).args.p_mobile_change,null);
 assert.deepEqual(calls.at(-1).args.p_patch,{web_access_enabled:false});
 plan=await prepareRetailMisUser(client,request,{...body,mobile_access_enabled:false,retail_mis_mobile_access_change:false},existing);
 await saveRetailMisUser(client,request,existing,plan,{mobile_access_enabled:false});
 assert.equal(calls.at(-1).args.p_mobile_change,false);
 await assert.rejects(prepareRetailMisUser(client,request,{...body,mobile_access_enabled:false,retail_mis_mobile_access_change:true},existing),/matching boolean/);
 await assert.rejects(prepareRetailMisUser(client,request,{...body,retail_mis_mobile_access_change:'true'},existing),/matching boolean/);
 const offClient={rpc:async()=>({data:{retail_mis_mobile_access_ready:false}})};
 const blocked={...body,mobile_access_enabled:true,retail_mis_mobile_access_change:true};
 await assert.rejects(prepareRetailMisUser(offClient,request,blocked),/not yet available/);
 assert.equal(blocked.mobile_access_enabled,true); // No invite/profile mutation even attempted.
});
