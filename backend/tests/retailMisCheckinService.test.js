import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {validateRetailMisCheckin} from '../services/retailMisCheckinService.js';
import {createRetailMisFieldRouter} from '../routes/retailMisFieldRoutes.js';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const access={identity:{profile_id:id(1),auth_user_id:id(101),employee_code:'MIS1',role:'MIS_MEPC'},permissions:['site_visit.create'],assignments:[{module:'retail_mis_field',role:'MIS_MEPC',configuration:{states:['TN']}}]};
const duty={id:id(401),employee_code:'MIS1',fo_user_id:'MIS1',status:'Active',logout_time:null};
const store={id:id(201),state:'TN',status:'Active',latitude:13.01,longitude:80.01};
const body={attendance_id:duty.id,store_id:store.id,store_source:'RELIANCE_RETAIL',local_id:'site-visit-123',latitude:13.01,longitude:80.01,accuracy:10,gps_timestamp:'2026-12-28T05:00:00Z'};
const now={now:new Date(body.gps_timestamp)};
function client(d=duty,s=store,log=[],rpcResult={data:id(500)}){
 return {from(table){const calls=[],q={maybeSingle:async()=>{log.push({table,calls});return {data:table==='fo_attendance'?d:s}}};for(const m of ['select','eq','is','in'])q[m]=(...args)=>{calls.push([m,...args]);return q};return q},rpc:async(name,args)=>{log.push({name,args});return rpcResult}};
}
test('uses same FO geofence and issues receipt only with fresh verified actor/duty/store',async()=>{
 const log=[],r=await validateRetailMisCheckin(client(duty,store,log),access,body,now);
 assert.equal(r.radius_outcome,'normal');assert.equal(r.retail_mis_checkin_receipt,id(500));
 assert.deepEqual(log[0].calls.filter(a=>a[0]==='eq'),[['eq','id',duty.id],['eq','fo_user_id','MIS1'],['eq','employee_code','MIS1']]);
 assert.deepEqual(log[1].calls.find(a=>a[0]==='in'),['in','state',['TN']]);
 assert.equal(log[2].name,'rpc_retail_mis_issue_checkin');assert.equal(log[2].args.p_local,body.local_id);assert.equal(log[2].args.p_actor,id(1));
});
test('foreign or closed duty / wrong state / forged fields / poor GPS fail before receipt',async()=>{
 for(const [d,s,b] of [[{...duty,employee_code:'OTHER'},store,body],[{...duty,logout_time:'2026-12-28'},store,body],[duty,{...store,state:'KL'},body],[duty,{...store,status:'Inactive'},body],[duty,store,{...body,employee_code:'OTHER'}],[duty,store,{...body,accuracy:51}],[duty,store,{...body,gps_timestamp:'2020-01-01T00:00:00Z'}],[duty,store,{...body,store_source:'STORE_MASTER'}]]){
  const log=[];await assert.rejects(validateRetailMisCheckin(client(d,s,log),access,b,now));assert.equal(log.some(x=>x.name),false);
 }
});
test('native issuance denial is never replaced by client-generated receipt',async()=>{
 await assert.rejects(validateRetailMisCheckin(client(duty,store,[],{error:{code:'42501'}}),access,body,now),e=>e.status===403);
 await assert.rejects(validateRetailMisCheckin(client(duty,store,[],{error:{code:'22023'}}),access,body,now),e=>e.status===409);
});
test('mounted POST uses fresh entitlement; missing / revoked login denied',async t=>{
 let active=true,calls=0;
 const app=express();app.use(express.json());
 app.use('/api/mobile-access',createRetailMisFieldRouter({requireAuth:(req,res,next)=>req.get('authorization')==='Bearer fixture'?next():res.sendStatus(401),getClient:()=>client(duty,store),resolveAccess:async()=>{if(!active)throw Object.assign(new Error(),{status:403});return access},checkin:async(c,a,b)=>{calls++;return validateRetailMisCheckin(c,a,b,now)}}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const call=(headers)=>fetch('http://127.0.0.1:'+server.address().port+'/api/mobile-access/retail-checkin',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 let res=await call({authorization:'Bearer fixture'});assert.equal(res.status,200);assert.equal((await res.json()).evidence.retail_mis_checkin_receipt,id(500));assert.equal(res.headers.get('cache-control'),'private, no-store');
 assert.equal((await call({})).status,401);active=false;assert.equal((await call({authorization:'Bearer fixture'})).status,403);assert.equal(calls,1);
});
