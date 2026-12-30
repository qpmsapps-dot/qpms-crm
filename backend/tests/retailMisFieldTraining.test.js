import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {fieldTrainingPath,bindFieldTrainingProfile,fieldTrainingScope} from '../services/retailMisFieldTrainingScope.js';
import {retailMisApiAllowed} from '../shared/retailMisAccess.js';
import {assertTrainingCategory,loadAuthorizedTrainingSession} from '../services/trainingAccessService.js';
import * as service from '../services/trainingService.js';
import {createTrainingEvidenceViewUrl} from '../services/trainingEvidenceService.js';
import {createTrainingRouter} from '../routes/trainingRoutes.js';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const auth={id:id(100)};
const baseProfile={id:id(1),auth_user_id:auth.id,employee_code:'MIS1',role:'MIS_MEPC',business:'Reliance Retail',is_active:true,status:'Active',mobile_access_enabled:true,state:'TN'};
const category=[{id:id(11),code:'hk',is_active:true},{id:id(12),code:'technical_mep',is_active:true},{id:id(13),code:'pest_control',is_active:true}];
const duty={id:id(401),fo_user_id:'MIS1',employee_code:'MIS1',status:'Active',logout_time:null};
const visit={id:id(501),fo_user_id:'MIS1',employee_code:'MIS1',attendance_id:duty.id,retail_store_id:id(201),state:'TN',business:'Reliance Retail',check_in_time:'2026-12-28T05:00:00Z',check_out_time:null,checkout_time:null,metadata:{retail_mis_checkin_receipt_id:id(801)}};
const store={id:id(201),state:'TN',status:'Active',store_code:'S1',store_name:'Store 1'};
const ownSession={id:id(601),category_id:id(12),attendance_id:duty.id,site_visit_id:visit.id,retail_store_id:store.id,state_snapshot:'TN',access_client_id:'369d2d5f-396f-49f9-a47d-bfbc8f7cb922',access_client_code:'reliance_retail',status:'draft',training_type_id:id(14)};
const env={id:ownSession.id,employee_code:'MIS1',fo_user_id:'MIS1',attendance_id:duty.id,site_visit_id:visit.id,retail_store_id:store.id,activity_type:'training'};
const other={...ownSession,id:id(602)},wrongCat={...ownSession,id:id(603),category_id:id(11)},wrongStore={...ownSession,id:id(604),retail_store_id:id(202)};
const dbRows={training_categories:category,training_types:[{id:id(14),is_active:true}],training_topics:[{id:id(110),category_id:id(11),is_active:true},{id:id(120),category_id:id(12),is_active:true}],fo_attendance:[duty],fo_site_visits:[visit],reliance_retail_store_master:[store,{...store,id:id(202),store_code:'S2'}],training_sessions:[ownSession,other,wrongCat,wrongStore],fo_activity_submissions:[env,{...env,id:other.id,employee_code:'OTHER',fo_user_id:'OTHER'},{...env,id:wrongCat.id},{...env,id:wrongStore.id,retail_store_id:id(202)}]};
function fixture(profile=baseProfile,overrides={},active=true){
 const calls=[];const data={...dbRows,...overrides};const db={calls,
 rpc:async(name,args)=>{calls.push({name,args});if(name==='rpc_retail_mis_field_access')return {data:active?{active:true,profile_id:profile.id,role:profile.role,states:profile.role==='CENTRAL_MIS'?['AP-1','AP-2','KA','KL','TG','TN','PY']:['TN'],revision:1}:{}};if(name==='rpc_create_reliance_training_session_v4')return {data:ownSession.id};throw Error('Unexpected RPC '+name);},
 from(table){const conditions=[],filters=[],query={
 select(){return query},eq(key,value){conditions.push(r=>r[key]===value);filters.push(['eq',key,value]);return query;},in(key,values){conditions.push(r=>values.includes(r[key]));filters.push(['in',key,values]);return query;},is(key,value){conditions.push(r=>r[key]===value);return query;},order(){return query},limit(){return query},gte(){return query},lte(){return query},or(){return query},
 maybeSingle:async()=>{calls.push({table,filters});const found=(data[table]||[]).filter(r=>conditions.every(f=>f(r)));return {data:found[0]||null}},
 then(resolve){calls.push({table,filters});resolve({data:(data[table]||[]).filter(r=>conditions.every(f=>f(r)))});}
 };return query;},storage:{from(){throw Error('Unauthorized storage call')}}};return db;
}
test('field Training path whitelist exact; legacy MIS/web, FO unaffected',()=>{
 for(const suffix of ['/categories','/topics','/stores','/sessions','/sessions/'+id(601),'/sessions/'+id(601)+'/evidence/'+id(701)+'/content','/sessions/'+id(601)+'/topics/'+id(110)]){
  const path='/api/mobile-access/training'+suffix;assert.equal(fieldTrainingPath(path),true);assert.equal(retailMisApiAllowed(baseProfile,path),true,path);
 }
 for(const suffix of ['/mobile-management/setup','/mobile-management/sessions','/sessions/batch','/site-staff','/sessions/'+id(601)+'/attendees','/sessions/'+id(601)+'/arbitrary']){
  const path='/api/mobile-access/training'+suffix;assert.equal(fieldTrainingPath(path),false);assert.equal(retailMisApiAllowed(baseProfile,path),false,path);
 }
 assert.equal(retailMisApiAllowed(baseProfile,'/api/training/sessions'),false);
 assert.equal(retailMisApiAllowed(baseProfile,'/api/reliance-retail/mis/training'),true);
 assert.equal(retailMisApiAllowed({...baseProfile,role:'FO'},'/api/training/sessions'),true);
});
test('fresh category matrix; role metadata alone cannot authorize field work',async()=>{
 for(const [role,codes] of [['MIS_HK',['hk']],['MIS_MEPC',['technical_mep']],['MIS_OOS',['technical_mep']],['CENTRAL_MIS',['hk','technical_mep']]]){
  const p={...baseProfile,role},db=fixture(p),v=await bindFieldTrainingProfile(db,auth,p);
  assert.deepEqual((await service.listTrainingCategories(db,v)).map(c=>c.code),codes);
  assert.equal(fieldTrainingScope(p),null);assert.equal(fieldTrainingScope({...v}),null);
  for(const code of ['hk','technical_mep','pest_control'])if(codes.includes(code))assert.doesNotThrow(()=>assertTrainingCategory(v,code));else assert.throws(()=>assertTrainingCategory(v,code),/outside/);
  assert.throws(()=>assertTrainingCategory({...p,trainingFieldVerified:true},codes[0]),/cannot change/);
 }
 assert.doesNotThrow(()=>assertTrainingCategory({...baseProfile,role:'FO'},'hk'));
 await assert.rejects(bindFieldTrainingProfile(fixture(baseProfile,{},false),auth,baseProfile),e=>e.statusCode===403);
});
test('topic and store picker limited to current visited canonical store',async()=>{
 const db=fixture(),p=await bindFieldTrainingProfile(db,auth,baseProfile);
 assert.equal((await service.listTrainingTopics(db,p,{category_id:id(12)})).length,1);
 await assert.rejects(service.listTrainingTopics(db,p,{category_id:id(11)}),e=>e.statusCode===403);
 assert.deepEqual((await service.searchTrainingRetailStores(db,p,{category_code:'technical_mep'})).stores.map(s=>s.id),[store.id]);
 await assert.rejects(service.loadTrainingRetailStore(db,p,id(202),'technical_mep'),e=>e.statusCode===403);
 const closed=fixture(baseProfile,{fo_site_visits:[{...visit,checkout_time:'2026-12-28T05:30:00Z'}]});
 const cp=await bindFieldTrainingProfile(closed,auth,baseProfile);
 await assert.rejects(service.searchTrainingRetailStores(closed,cp,{category_code:'technical_mep'}),e=>e.statusCode===409);
});
test('history/detail/evidence require exact owner and category/visit/store; old closed own history readable',async()=>{
 const db=fixture(),p=await bindFieldTrainingProfile(db,auth,baseProfile);
 const history=await service.listTrainingSessions(db,p,{mine:true});
 assert.deepEqual(history.map(x=>x.id),[ownSession.id]);
 assert.equal((await loadAuthorizedTrainingSession(db,p,ownSession.id,{editable:true})).session.id,ownSession.id);
 for(const s of [other,wrongCat,wrongStore])await assert.rejects(loadAuthorizedTrainingSession(db,p,s.id),e=>e.statusCode===403);
 await assert.rejects(createTrainingEvidenceViewUrl(db,p,other.id,id(701)),e=>e.statusCode===403);
 const closed=fixture(baseProfile,{fo_site_visits:[{...visit,checkout_time:'2026-12-28T05:30:00Z'}]});
 const cp=await bindFieldTrainingProfile(closed,auth,baseProfile);
 assert.equal((await loadAuthorizedTrainingSession(closed,cp,ownSession.id)).session.id,ownSession.id);
 await assert.rejects(loadAuthorizedTrainingSession(closed,cp,ownSession.id,{editable:true}),e=>e.statusCode===409);
 await assert.rejects(service.searchTrainingSiteStaff(db,p,{store_id:store.id}),e=>e.statusCode===403);
});
test('create rejects a mismatched checked-in store before native RPC',async()=>{
 const db=fixture(),p=await bindFieldTrainingProfile(db,auth,baseProfile);
 await assert.rejects(service.createTrainingSession(db,p,{attendance_id:duty.id,site_visit_id:visit.id,retail_store_id:id(202),category_id:id(12),training_type_id:id(14),trainer_name:'Test',creation_key:'fixture'}),e=>e.statusCode===403);
 assert.equal(db.calls.some(c=>c.name==='rpc_create_reliance_training_session_v4'),false);
});
test('actual mounted Training router: fresh scoped role, own list, wrong category, no management/staff path',async t=>{
 let active=true;const db=fixture(),revoked=fixture(baseProfile,{},false);
 const app=express();app.use(express.json());
 app.use('/api/mobile-access/training',createTrainingRouter({requireAuth:(req,res,next)=>{if(req.get('authorization')!=='Bearer fixture')return res.sendStatus(401);req.profile=baseProfile;req.authUser=auth;next()},getClient:()=>active?db:revoked,fieldOnly:true}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const request=(p,token=true)=>fetch('http://127.0.0.1:'+server.address().port+'/api/mobile-access/training'+p,{headers:token?{authorization:'Bearer fixture'}:{}});
 let res=await request('/categories');assert.equal(res.status,200);assert.deepEqual((await res.json()).categories.map(c=>c.code),['technical_mep']);
 res=await request('/sessions?mine=true');assert.equal(res.status,200);assert.deepEqual((await res.json()).sessions.map(s=>s.id),[ownSession.id]);
 assert.equal((await request('/topics?category_id='+id(11))).status,403);
 assert.equal((await request('/mobile-management/setup')).status,403);
 assert.equal((await request('/site-staff')).status,403);
 assert.equal((await request('/categories',false)).status,401);
 active=false;assert.equal((await request('/sessions')).status,403);
});
test('field upload URL stays inside scoped mobile router, and authorization refreshes',async t=>{
 let enabled=true,calls=0;const db=fixture(),off=fixture(baseProfile,{},false);
 const app=express();app.use(express.json());
 app.use('/api/mobile-access/training',createTrainingRouter({requireAuth:(req,res,next)=>{req.profile=baseProfile;req.authUser=auth;next()},getClient:()=>enabled?db:off,fieldOnly:true,
 evidenceService:{createTrainingEvidenceUploadUrl:async(_client,p,session)=>{
  assert.equal(fieldTrainingScope(p).employee,'MIS1');calls++;
  return {signed_upload_url:'/api/training/sessions/'+session+'/evidence/'+id(701)+'/content'};
 }}}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const run=()=>fetch('http://127.0.0.1:'+server.address().port+'/api/mobile-access/training/sessions/'+ownSession.id+'/evidence/upload-url',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
 let r=await run();assert.equal(r.status,200);assert.equal((await r.json()).upload.signed_upload_url,'/api/mobile-access/training/sessions/'+ownSession.id+'/evidence/'+id(701)+'/content');
 enabled=false;assert.equal((await run()).status,403);assert.equal(calls,1);
});

test('session reads never call evidence URL grants; explicit upload alone rewrites field path, FO unchanged',async t=>{
 const db=fixture(),off=fixture(baseProfile,{},false);
 let enabled=true,uploadCalls=0,viewCalls=0,listCalls=0,batchCalls=0,detailCalls=0;
 const sid=ownSession.id,eid=id(701),oldPath='/api/training/sessions/'+sid+'/evidence/'+eid+'/content';
 const readServices={
  listTrainingSessions:async()=>{listCalls++;return [{id:sid}]},
  getTrainingSessionsForExport:async()=>{batchCalls++;return [{id:sid}]},
  getTrainingSession:async()=>{detailCalls++;return {session:{id:sid}}},
 };
 const evidence={
  createTrainingEvidenceUploadUrl:async(_client,p,session)=>{
   uploadCalls++;assert.equal(session,sid);
   if(p.role==='MIS_MEPC')assert.equal(fieldTrainingScope(p).employee,'MIS1');
   else assert.equal(fieldTrainingScope(p),null);
   return {signed_upload_url:oldPath,evidence_id:eid,token:null};
  },
  createTrainingEvidenceViewUrl:async()=>{viewCalls++;return {url:'https://fixture.invalid/private'}},
  createTrainingEvidenceViewUrls:async()=>{viewCalls++;return []},
 };
 const app=express();app.use(express.json());
 const authFor=profile=>(req,res,next)=>{if(req.get('authorization')!=='Bearer fixture')return res.sendStatus(401);req.profile=profile;req.authUser=auth;next()};
 app.use('/api/mobile-access/training',createTrainingRouter({requireAuth:authFor(baseProfile),getClient:()=>enabled?db:off,fieldOnly:true,service:readServices,evidenceService:evidence}));
 app.use('/api/training',createTrainingRouter({requireAuth:authFor({...baseProfile,role:'FO'}),getClient:()=>db,service:readServices,evidenceService:evidence}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const request=(prefix,path,method='GET',authenticated=true)=>fetch('http://127.0.0.1:'+server.address().port+prefix+path,{method,headers:{...(authenticated?{authorization:'Bearer fixture'}:{}),'content-type':'application/json'},...(method==='POST'?{body:'{}'}:{})});
 const field='/api/mobile-access/training',normal='/api/training';
 for(const prefix of [field,normal])for(const path of ['/sessions','/sessions/'+sid]){
  const r=await request(prefix,path);assert.equal(r.status,200);const body=await r.json();assert.doesNotMatch(JSON.stringify(body),/signed_upload_url|signedUrl|https:\/\//);
 }
 const batch=await request(normal,'/sessions/batch?ids='+sid);assert.equal(batch.status,200);assert.doesNotMatch(JSON.stringify(await batch.json()),/signed_upload_url|signedUrl|https:\/\//);
 assert.equal((await request(field,'/sessions/batch?ids='+sid)).status,403);
 assert.deepEqual({listCalls,batchCalls,detailCalls,uploadCalls,viewCalls},{listCalls:2,batchCalls:1,detailCalls:2,uploadCalls:0,viewCalls:0});
 const route='/sessions/'+sid+'/evidence/upload-url';
 assert.equal((await request(field,route,'POST',false)).status,401);
 const a=await request(field,route,'POST');assert.equal(a.status,200);assert.deepEqual((await a.json()).upload,{signed_upload_url:oldPath.replace('/api/training/','/api/mobile-access/training/'),evidence_id:eid,token:null});
 const b=await request(normal,route,'POST');assert.equal(b.status,200);assert.deepEqual((await b.json()).upload,{signed_upload_url:oldPath,evidence_id:eid,token:null});
 enabled=false;assert.equal((await request(field,route,'POST')).status,403);
 assert.equal(uploadCalls,2);assert.equal(viewCalls,0);
});
