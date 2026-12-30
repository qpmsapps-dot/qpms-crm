import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {bindFieldCleaningProfile,fieldCleaningScope,fieldCleaningPath} from '../services/retailMisFieldCleaningScope.js';
import {retailMisApiAllowed} from '../shared/retailMisAccess.js';
import * as service from '../services/clientDeepCleaningService.js';
import {createClientDeepCleaningRouter} from '../routes/clientDeepCleaningRoutes.js';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const auth={id:id(101)},profile={id:id(1),auth_user_id:auth.id,employee_code:'HK1',role:'MIS_HK',business:'Reliance Retail',is_active:true,mobile_access_enabled:true,status:'Active',state:'TN'};
const contract='cleaning-independent.phase1b.v1';
const stores=[{id:id(201),store_code:'SAME',store_name:'TN Store',state:'TN',status:'Active'}, {id:id(202),store_code:'SAME',store_name:'AP Store',state:'AP-1',status:'Active'}];
const own={id:id(301),request_id:id(401),submitted_by_user_id:auth.id,submitted_by_employee_code:'HK1',business:'Reliance Retail',retail_store_id:stores[0].id,store_code:'SAME',state:'TN',status:'draft',schedule_id:null,metadata:{contract_version:contract,evidence_format:'paired_v1'}};
const other={...own,id:id(302),submitted_by_user_id:id(102),submitted_by_employee_code:'OTHER'};
const scheduled={...own,id:id(303),schedule_id:id(500),metadata:{source:'retail-cleaning.v1'}};
function fixture(p=profile,enabled=true,opts={}){
 const calls=[];const data={reliance_retail_store_master:stores,client_deep_cleaning_submissions:[own,other,scheduled],client_deep_cleaning_uploads:[],...opts.data};
 return {calls,from(table){
  const filters=[],conds=[],record=()=>{calls.push({table,filters});const rows=(data[table]||[]).filter(r=>conds.every(c=>c(r)));return {data:rows,count:rows.length}};
  const q={select(){return q},eq(k,v){filters.push(['eq',k,v]);conds.push(r=>(k==='metadata->>contract_version'?r.metadata?.contract_version:r[k])===v);return q},in(k,v){filters.push(['in',k,v]);conds.push(r=>v.includes(r[k]));return q},is(k,v){conds.push(r=>r[k]===v);return q},order(){return q},range(){return q},limit(){return q},gte(){return q},lte(){return q},or(){return q},ilike(){return q},maybeSingle:async()=>{const r=record();return {data:r.data[0]||null}},then(resolve){resolve(record())}};
  // There must be no direct write for the new independent field lane.
  return q;
 },rpc:async(name,args)=>{
  calls.push({name,args});
  if(name==='rpc_retail_mis_field_access')return {data:enabled?{active:true,profile_id:p.id,role:p.role,states:p.role==='CENTRAL_MIS'?['AP-1','AP-2','KA','KL','TG','TN','PY']:['TN'],revision:1}:{}};
  assert.equal(name,'rpc_client_cleaning_phase1b_v1');
  const b=args.p_data;
  if(args.p_action==='begin')return {data:{contract_version:contract,record:{...own,request_id:b.request_id,retail_store_id:b.retail_store_id}}};
  if(args.p_action==='intent')return {data:{contract_version:contract,record:{id:id(611),submission_id:b.submission_id,uploaded_by_user_id:auth.id,storage_bucket:'client-deep-cleaning-uploads',storage_path:b.storage_path,mime_type:b.mime_type,file_size:b.file_size,upload_type:b.upload_type,metadata:{request_id:b.request_id}}}};
  throw Error('unexpected native action');
 },storage:{from(bucket){assert.equal(bucket,'client-deep-cleaning-uploads');return {createSignedUploadUrl:async(path,o)=>{calls.push({signed:path,options:o});return {data:{signedUrl:'fixture://signed'}}},createSignedUrl:async()=>{throw Error('bad sign')}}}}};
}
test('exact field path and role, no scheduled or broader access',()=>{
 for(const suffix of ['/stores','/submissions','/submissions/'+own.id,'/submissions/'+own.id+'/upload-url','/submissions/'+own.id+'/uploads/complete','/submissions/'+own.id+'/uploads/'+id(611)+'/view-url','/submissions/'+own.id+'/submit']){
 const path='/api/mobile-access/deep-cleaning'+suffix;assert.equal(fieldCleaningPath(path),true,path);assert.equal(retailMisApiAllowed(profile,path),true,path);assert.equal(retailMisApiAllowed({...profile,role:'MIS_MEPC'},path),false);}
 for(const suffix of ['/schedules','/schedules/'+id(500),'/submissions/'+own.id+'/arbitrary','/admin'])assert.equal(fieldCleaningPath('/api/mobile-access/deep-cleaning'+suffix),false);
 assert.equal(retailMisApiAllowed({...profile,role:'FO'},'/api/client-deep-cleaning/submissions'),true);
});
test('fresh HK/Central only, canonical exact store, duplicate code disambiguated',async()=>{
 const client=fixture(),bound=await bindFieldCleaningProfile(client,auth,profile);
 assert.deepEqual((await service.searchRelianceRetailStores(client,bound)).rows.map(x=>x.id),[stores[0].id]);
 await assert.rejects(service.loadRelianceRetailStore(client,bound,'SAME',stores[1].id),e=>e.statusCode===403);
 await assert.rejects(service.loadRelianceRetailStore(client,bound,'SAME'),e=>e.statusCode===400);
 assert.equal(fieldCleaningScope({...bound}),null);
 assert.throws(()=>service.assertRelianceRetailFo({...profile,deep_cleaning:true}),e=>e.statusCode===403);
 const c={...profile,role:'CENTRAL_MIS'},dc=fixture(c),cp=await bindFieldCleaningProfile(dc,auth,c);
 assert.equal((await service.loadRelianceRetailStore(dc,cp,'SAME',stores[1].id)).id,stores[1].id);
 for(const role of ['MIS_MEPC','MIS_OOS']){const m={...profile,role};await assert.rejects(bindFieldCleaningProfile(fixture(m),auth,m),e=>e.statusCode===403)}
 await assert.rejects(bindFieldCleaningProfile(fixture(profile,false),auth,profile),e=>e.statusCode===403);
});
test('own independent record list, foreign owner, scheduled records and store scope denied',async()=>{
 const db=fixture(),p=await bindFieldCleaningProfile(db,auth,profile);
 assert.deepEqual((await service.listClientDeepCleaningSubmissions(db,p)).rows.map(r=>r.id),[own.id]);
 assert.equal((await service.loadOwnedSubmission(db,p,own.id)).id,own.id);
 await assert.rejects(service.loadOwnedSubmission(db,p,other.id),e=>e.statusCode===404);
 await assert.rejects(service.loadOwnedSubmission(db,p,scheduled.id),e=>e.statusCode===409);
 const changed=fixture(profile,true,{data:{reliance_retail_store_master:[{...stores[0],state:'AP-1'}]}});
 const cp=await bindFieldCleaningProfile(changed,auth,profile);
 await assert.rejects(service.loadOwnedSubmission(changed,cp,own.id),e=>e.statusCode===403);
});
test('create uses exact UUID and native independent command, never an assigned FO schedule',async()=>{
 const db=fixture(),p=await bindFieldCleaningProfile(db,auth,profile);
 const body={request_id:id(505),store_code:'SAME',retail_store_id:stores[0].id,deep_cleaning_date:'2026-12-27',evidence_format:'paired_v1'};
 const saved=await service.createClientDeepCleaningSubmission(db,p,body);
 assert.equal(saved.retail_store_id,stores[0].id);
 const op=db.calls.find(c=>c.name==='rpc_client_cleaning_phase1b_v1');assert.equal(op.args.p_action,'begin');assert.equal(op.args.p_data.retail_store_id,stores[0].id);
 await assert.rejects(service.createClientDeepCleaningSubmission(db,p,{...body,retail_store_id:stores[1].id}),e=>e.statusCode===403);
 await assert.rejects(service.createClientDeepCleaningSubmission(db,p,{schedule_id:id(500)}),e=>e.statusCode===403);
});
test('native intent before signing; foreign evidence never signed',async()=>{
 const db=fixture(),p=await bindFieldCleaningProfile(db,auth,profile);
 const input={request_id:id(612),upload_type:'before',mime_type:'image/jpeg',file_size:4,original_filename:'photo.jpg',pair_id:id(701),pair_order:1};
 const intent=await service.createClientDeepCleaningUploadUrl(db,p,own.id,input);
 assert.equal(intent.signed_url,'fixture://signed');
 assert.equal(db.calls.find(c=>c.name==='rpc_client_cleaning_phase1b_v1').args.p_action,'intent');
 assert.ok(db.calls.find(c=>c.signed).signed.startsWith('deep-cleaning/reliance-retail/SAME/'+own.id+'/'));
 await assert.rejects(service.createClientDeepCleaningUploadUrl(db,p,other.id,input),e=>e.statusCode===404);
 const foreign={id:id(900),submission_id:own.id,uploaded_by_user_id:id(102),storage_bucket:'client-deep-cleaning-uploads',storage_path:'deep-cleaning/reliance-retail/SAME/'+own.id+'/before/x.jpg',upload_status:'uploaded',file_size:4};
 const bad=fixture(profile,true,{data:{client_deep_cleaning_uploads:[foreign]}}),bp=await bindFieldCleaningProfile(bad,auth,profile);
 await assert.rejects(service.createClientDeepCleaningUploadViewUrl(bad,bp,own.id,foreign.id),e=>e.statusCode===403);
 await assert.rejects(service.loadOwnedSubmission(bad,bp,own.id,{includeUploads:true}),e=>e.statusCode===403);
});
test('actual mounted independent router rejects revoked grants and non-field paths',async t=>{
 let active=true;const db=fixture(),off=fixture(profile,false);
 const app=express();app.use(express.json());app.use('/api/mobile-access/deep-cleaning',createClientDeepCleaningRouter({requireAuth:(req,res,next)=>{if(req.get('authorization')!=='Bearer fixture')return res.sendStatus(401);req.profile=profile;req.authUser=auth;next()},getClient:()=>active?db:off,fieldOnly:true}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const get=(path,token=true)=>fetch('http://127.0.0.1:'+server.address().port+'/api/mobile-access/deep-cleaning'+path,{headers:token?{authorization:'Bearer fixture'}:{}});
 let r=await get('/stores');assert.equal(r.status,200);assert.equal((await r.json()).rows[0].state,'TN');
 r=await get('/submissions');assert.equal(r.status,200);assert.equal((await r.json()).rows.length,1);
 assert.equal((await get('/schedules')).status,403);
 assert.equal((await get('/submissions',false)).status,401);
 active=false;assert.equal((await get('/submissions')).status,403);
});
