import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {retailMisApiAllowed} from '../shared/retailMisAccess.js';
import {mobileAccessMeHandler} from '../routes/mobileAccessMe.js';
import {createRetailMisFieldRouter} from '../routes/retailMisFieldRoutes.js';
const auth={id:'11111111-1111-4111-8111-111111111111'};
const p={id:'22222222-2222-4222-8222-222222222222',auth_user_id:auth.id,employee_code:'MIS1',role:'MIS_MEPC',business:'Reliance Retail',status:'Active',is_active:true,mobile_access_enabled:true,web_access_enabled:true};
test('exact mounted paths admitted; unrelated routes remain denied',()=>{
 for(const path of ['/api/mobile-access/me','/api/mobile-access/retail-stores','/api/mobile-access/travel/own'])assert.equal(retailMisApiAllowed(p,path),true);
 for(const path of ['/api/fo/activities','/api/mobile-access/travel/other','/api/mobile-access/retail-stores/foreign','/api/training/sessions','/api/admin/users','/api/fo/km/recalculate'])assert.equal(retailMisApiAllowed(p,path),false);
 assert.equal(retailMisApiAllowed({...p,role:'FO'},'/api/fo/activities'),true);
 for(const role of ['MIS_HK','MIS_MEPC','MIS_OOS','CENTRAL_MIS']){
  const mobileOnly={...p,role,web_access_enabled:false};
  for(const path of ['/api/reliance-retail/mis/access','/api/reliance-retail/mis/report/oos','/api/reliance-retail/access','/api/fault-tracker/import'])assert.equal(retailMisApiAllowed(mobileOnly,path),false);
  for(const path of ['/api/mobile-access/me','/api/mobile-access/retail-stores','/api/mobile-access/travel/own','/api/mobile-access/retail-checkin','/api/mobile-access/training/categories','/api/profile/me'])assert.equal(retailMisApiAllowed(mobileOnly,path),true);
  assert.equal(retailMisApiAllowed(mobileOnly,'/api/mobile-access/deep-cleaning/stores'),['MIS_HK','CENTRAL_MIS'].includes(role));
 }
});
test('mounted routes require fresh DB grant, preserve other access resolver, no arbitrary employee input',async t=>{
 let active=true,normalCalls=0,storesCalls=0,travelCalls=0;
 const fakeClient={rpc:async(name,args)=>{
  assert.deepEqual(args,{p_actor:p.id,p_auth:auth.id});
  if(name==='rpc_retail_mis_field_configured')return {data:true};
  assert.equal(name,'rpc_retail_mis_field_access');
  return {data:active?{profile_id:p.id,role:p.role,states:['AP-1'],revision:1,active:true}:{}};
 }};
 const authMiddleware=(req,res,next)=>{
  if(req.get('authorization')!=='Bearer fixture')return res.status(401).json({ok:false});
  req.authUser=auth;req.profile=req.get('x-role')==='FO'?{...p,role:'FO'}:{...p,...(req.get('x-web-off')==='true'?{web_access_enabled:false}:{})};
  if(!retailMisApiAllowed(req.profile,(req.baseUrl||'')+req.path))return res.status(403).json({ok:false});
  next();
 };
 const app=express();
 app.use('/api/mobile-access',createRetailMisFieldRouter({requireAuth:authMiddleware,getClient:()=>fakeClient,
 stores:async(_c,access,input)=>{storesCalls++;assert.equal(access.identity.employee_code,'MIS1');assert.equal(input.q,'abc');return {stores:[]};},
 travel:async(_c,access,input)=>{travelCalls++;assert.equal(access.identity.employee_code,'MIS1');assert.equal(input.from,'2026-12-01');return {rows:[]};}}));
 app.get('/api/mobile-access/me',authMiddleware,mobileAccessMeHandler({getClient:()=>fakeClient,resolveAccess:async()=>{normalCalls++;return {legacy:true};}}));
 app.get('/api/mobile-access/travel/other',authMiddleware,(_q,s)=>s.json({ok:true}));
 const listener=app.listen(0,'127.0.0.1');await new Promise(resolve=>listener.once('listening',resolve));t.after(()=>listener.close());
 const root='http://127.0.0.1:'+listener.address().port;
 const call=(path,headers={authorization:'Bearer fixture'})=>fetch(root+path,{headers});
 let res=await call('/api/mobile-access/me');assert.equal(res.status,200);assert.equal((await res.json()).access.identity.role,'MIS_MEPC');assert.equal(normalCalls,0);
 res=await call('/api/mobile-access/retail-stores?q=abc');assert.equal(res.status,200);assert.deepEqual((await res.json()).result.stores,[]);assert.equal(storesCalls,1);
 res=await call('/api/mobile-access/travel/own?from=2026-12-01&to=2026-12-31',{authorization:'Bearer fixture','x-web-off':'true'});assert.equal(res.status,200,'mobile-only user still has own approved travel');assert.equal(travelCalls,1);
 assert.equal((await call('/api/mobile-access/travel/other')).status,403);
 assert.equal((await call('/api/mobile-access/retail-stores?q=abc',{})).status,401);
 active=false;
 assert.equal((await call('/api/mobile-access/retail-stores?q=abc')).status,403);
 assert.equal((await call('/api/mobile-access/travel/own?from=2026-12-01&to=2026-12-31')).status,403);
 assert.equal((await call('/api/mobile-access/me')).status,403);
 assert.equal(storesCalls,1);assert.equal(travelCalls,1);
 res=await call('/api/mobile-access/me',{authorization:'Bearer fixture','x-role':'FO'});assert.equal(res.status,200);assert.equal((await res.json()).access.legacy,true);assert.equal(normalCalls,1);
});
