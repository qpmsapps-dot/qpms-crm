import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {retailMisOwnEndDayStatus} from '../services/retailMisFieldQueries.js';
import {createRetailMisFieldRouter} from '../routes/retailMisFieldRoutes.js';
import {retailMisApiAllowed} from '../shared/retailMisAccess.js';
import {ownedEndDayKmStatus} from '../services/foOwnedEndDayKmService.js';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const auth={id:id(101)},p={id:id(1),auth_user_id:auth.id,employee_code:'MIS1',role:'CENTRAL_MIS',business:'Reliance Retail',status:'Active',is_active:true,mobile_access_enabled:true};
const grant={identity:{profile_id:p.id,role:p.role,employee_code:p.employee_code},permissions:['attendance.end_day'],assignments:[{module:'retail_mis_field',role:p.role,configuration:{workspace:'retail_mis_field',states:['TN']}}]};
const receipt=id(201),digest='a'.repeat(64),base={id:id(401),fo_user_id:'MIS1',employee_code:'MIS1',attendance_date:'2026-12-28',logout_time:'2026-12-28T04:45:00Z',status:'Completed',updated_at:'2026-12-28T04:48:00Z',route_sync_status:'canonical_v2_incremental_persisted',metadata:{shared_km_last_receipt:receipt},total_approved_km:20,eligible_km:20,petrol_amount:80};
const credit={id:receipt,attendance_id:base.id,applied_to_attendance:true,created_at:'2026-12-28T04:48:00Z',input_digest:digest};
function fixture(records=[base,base],credits=[credit],active=true){
 let idx=0;const calls=[];
 return {calls,from(table){
  assert.equal(table,'fo_attendance');const filters=[];const q={select(){return q},eq(k,v){filters.push([k,v]);return q},maybeSingle:async()=>{calls.push({table,filters});const d=records[Math.min(idx++,records.length-1)];return {data:d, error:null}}};return q;
 },rpc:async(name,args)=>{
  calls.push({name,args});
  if(name==='rpc_retail_mis_field_access')return {data:active?{active:true,profile_id:p.id,role:p.role,states:['AP-1','AP-2','KA','KL','TG','TN','PY'],revision:1}:{}};
  assert.equal(name,'rpc_fo_km_reconciliation_state_v1');assert.equal(args.p_attendance_id,base.id);
  return {data:{credits}};
 }};
}
const payload={attendance_id:base.id,fo_user_id:p.employee_code,date:base.attendance_date};
test('exact actor on BOTH reads; same receipt-backed persisted response, never writes or queues',async()=>{
 const db=fixture(),result=await retailMisOwnEndDayStatus(db,grant,p,payload,{});
 assert.equal(result.status,'persisted');assert.equal(result.total_approved_km,20);assert.equal(result.petrol_amount,80);
 for(const c of db.calls.filter(c=>c.table))assert.deepEqual(c.filters,[['id',base.id],['fo_user_id','MIS1'],['employee_code','MIS1']]);
 assert.deepEqual(db.calls.filter(c=>c.name).map(c=>c.name),['rpc_fo_km_reconciliation_state_v1']);
 const original=fixture();assert.equal((await ownedEndDayKmStatus(original,p,{attendance_id:base.id},{})).status,'persisted');
 assert.deepEqual(original.calls.filter(c=>c.table)[0].filters,[['id',base.id]]);
});
test('foreign, missing, manual and mismatched date rejected; no fallthrough',async()=>{
 for(const b of [{...payload,manual_refresh:true},{...payload,dry_run:true},{...payload,approval_reason:'x'},{...payload,fo_user_id:'OTHER'}]){
  const db=fixture();await assert.rejects(retailMisOwnEndDayStatus(db,grant,p,b,{}));assert.equal(db.calls.length,0);
 }
 const foreign=fixture([{...base,employee_code:'OTHER'},base]);
 await assert.rejects(retailMisOwnEndDayStatus(foreign,grant,p,payload,{}),e=>e.status===404);
 assert.equal(foreign.calls.filter(c=>c.name).length,0);
 await assert.rejects(retailMisOwnEndDayStatus(fixture(),grant,p,{...payload,date:'2026-12-27'},{}),e=>e.status===404);
});
test('unposted or changed receipt stays pending; active/reopened cannot receive final result',async()=>{
 assert.equal((await retailMisOwnEndDayStatus(fixture([base,base],[]),grant,p,payload,{})).status,'pending');
 const changed={...base,updated_at:'2026-12-28T05:00:00Z'};
 assert.equal((await retailMisOwnEndDayStatus(fixture([base,changed]),grant,p,payload,{})).status,'pending');
 await assert.rejects(retailMisOwnEndDayStatus(fixture([base,{...base,logout_time:null,status:'Active'}]),grant,p,payload,{}),e=>e.statusCode===409);
});
test('actual mounted status route uses fresh entitlement and protects original broad route',async t=>{
 assert.equal(retailMisApiAllowed(p,'/api/mobile-access/travel/end-day-status'),true);
 assert.equal(retailMisApiAllowed(p,'/api/fo/km/recalculate'),false);
 let active=true;const app=express();app.use(express.json());
 app.use('/api/mobile-access',createRetailMisFieldRouter({requireAuth:(req,res,next)=>{if(req.get('authorization')!=='Bearer fixture')return res.sendStatus(401);req.profile=p;req.authUser=auth;next()},getClient:()=>fixture([base,base],[credit],active)}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const run=(body=payload,token=true)=>fetch('http://127.0.0.1:'+server.address().port+'/api/mobile-access/travel/end-day-status',{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer fixture'}:{})},body:JSON.stringify(body)});
 let r=await run();assert.equal(r.status,200);assert.equal((await r.json()).financial_posted,true);
 assert.equal((await run({...payload,manual_refresh:true})).status,400);
 assert.equal((await run(payload,false)).status,401);
 active=false;assert.equal((await run()).status,403);
});
import {mobileAccessMeHandler} from '../routes/mobileAccessMe.js';
test('unconfigured legacy MIS preserves original admission; configured/revoked and ambiguous probe fail closed',async()=>{
 let configured=false,probeError=false,legacyCalls=0;
 const db={rpc:async(name)=>name==='rpc_retail_mis_field_access'?{data:{}}:name==='rpc_retail_mis_field_configured'?{data:configured,error:probeError?{code:'unavailable'}:null}:null};
 const handler=mobileAccessMeHandler({getClient:()=>db,resolveAccess:async()=>{legacyCalls++;return {legacy:true}}});
 const actor={...p,role:'MIS_HK'};
 async function call(){const res={code:200,set(){},status(v){this.code=v;return this},json(v){this.body=v;return this}};await handler({profile:actor,authUser:auth,query:{}},res);return res}
 assert.equal((await call()).body.access.legacy,true);assert.equal(legacyCalls,1);
 configured=true;assert.equal((await call()).code,403);assert.equal(legacyCalls,1);
 probeError=true;assert.equal((await call()).code,503);assert.equal(legacyCalls,1);
});
