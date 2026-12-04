import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import express from 'express';
import {createRetailUnifiedRouter} from '../routes/retailUnifiedRoutes.js';
import {INITIAL_RETAIL_ADMIN} from '../services/retailInitialAdminAccess.js';

test('historical approval API binds authenticated QPMSADMIN on direct and saved-review paths only',async()=>{
 const historical='00000000-0000-4000-8000-000000000001',ordinary='00000000-0000-4000-8000-000000000002';
 const admin={id:INITIAL_RETAIL_ADMIN.profileId,auth_user_id:INITIAL_RETAIL_ADMIN.authUserId,employee_code:'QPMSADMIN',role:'Admin',is_active:true,status:'Active'};
 const delegates=[['2a1d8895-ce8d-4bf0-9d70-dbc6af60414b','7e84cddf-821a-4513-b7ce-25895d660393','QPMSAP25191'],['e2457d7a-018b-477e-9ba6-bd1021ed16aa','377ca7a2-95cc-4891-8840-338f2cb20bb9','QPMSTNC17010'],['a2edb589-ff09-4df8-8cd3-543dae919f79','f9238141-8f44-4073-86aa-2749b8a3dccf','QPMSTN4887']].map(([id,auth_user_id,employee_code])=>({id,auth_user_id,employee_code,role:'Admin',is_active:true,status:'Active'}));
 const calls=[];let lookupFails=false, omitProposal=null;
 const client={from:()=>({select:()=>({in:async(k,ids)=>lookupFails?{error:{message:'unavailable'}}:{data:ids.filter(id=>id!==omitProposal).map(id=>({id,changes:id===historical?{authorization_policy:'HK_MIS_HISTORY_V2'}:{}}))}})}),rpc:async(name,args)=>{calls.push({name,args});return{data:{ok:true}};}};
 // Synthetic authentication only; hosted Supabase JWT acceptance is separate.
 const app=express();app.use(express.json());app.use((req,res,next)=>{
  const token=req.get('authorization'),profile=token==='Bearer admin'?admin:token==='Bearer forged-admin'?admin:delegates.find(d=>token==='Bearer '+d.employee_code);
  if(profile){req.profile=profile;req.authUser={id:token==='Bearer forged-admin'?'forged-auth':profile.auth_user_id};}next();
 });app.use(createRetailUnifiedRouter({getClient:()=>client,environment:{RETAIL_STORE_IMPORT_WRITES_ENABLED:'true'}}));
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');
 const post=(path,body,token)=>fetch('http://127.0.0.1:'+server.address().port+path,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
 try{
  for(const actor of delegates)for(const path of ['/decide','/apply','/saved-review/decide','/saved-review/aop-apply']){
   const body=path.includes('saved-review')?{proposal_ids:[ordinary,historical]}:{proposal_id:historical};
   const response=await post(path,{...body,actor:admin.id,changes:{authorization_policy:'ordinary'},approve:true,reason:'Synthetic forged payload'},actor.employee_code);assert.equal(response.status,403,actor.employee_code+' '+path);
  }
  assert.equal(calls.length,0,'Denied calls cannot reach mutation RPCs');
  assert.equal((await post('/decide',{proposal_id:historical,approve:true,reason:'Synthetic approval'},'forged-admin')).status,403);
  assert.equal((await post('/decide',{proposal_id:historical})).status,401);
  for(const path of ['/decide','/apply'])assert.equal((await post(path,{proposal_id:historical,approve:true,reason:'Synthetic approval'},'admin')).status,200);
  assert.ok(calls.every(c=>c.args.p_actor===admin.id));
  for(const path of ['/decide','/apply'])assert.equal((await post(path,{proposal_id:ordinary,approve:true,reason:'Synthetic existing permission'},delegates[0].employee_code)).status,200);
  const before=calls.length;
  omitProposal=historical;
  for(const path of ['/saved-review/decide','/saved-review/aop-apply']){
   assert.equal((await post(path,{proposal_ids:[ordinary,historical],approve:true,reason:'Synthetic approval'},'admin')).status,503);
  }
  assert.equal(calls.length,before,'An incomplete lookup must not reach a mutation');
  omitProposal=null;
  lookupFails=true;assert.equal((await post('/decide',{proposal_id:historical},'admin')).status,503);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
