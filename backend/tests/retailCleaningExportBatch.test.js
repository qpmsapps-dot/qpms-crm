import test from 'node:test';
import assert from 'node:assert/strict';
import {retailCleaningEvidence,retailCleaningEvidenceBatch} from '../services/retailModuleReportService.js';
import {retailHkCleaningEvidence,retailHkCleaningEvidenceBatch} from '../services/retailHkCleaningReadService.js';
const profile={id:'actor',auth_user_id:'auth',role:'Admin',is_active:true};
const access={role:'MIS_HK',active:true,states:['TN']};
const range={from:'2026-11-01',to:'2026-11-30',state:'TN'};
const store={id:'s',store_code:'T1',state:'TN',store_name:'Synthetic'};
const rows=Array.from({length:25},(_,i)=>({id:'row-'+i,retail_store_id:store.id,store_code:store.store_code,state:store.state,status:'submitted',source_kind:'existing_submission',deep_cleaning_date:'2026-11-03'}));
const files=rows.map(r=>({id:'file-'+r.id,submission_id:r.id,upload_type:'before',storage_bucket:'client-deep-cleaning-uploads',storage_path:'deep-cleaning/reliance-retail/T1/'+r.id+'/before/photo.jpg',mime_type:'image/jpeg',original_filename:'photo.jpg',file_size:3,uploaded_at:'2026-11-03T00:00:00Z',upload_status:'uploaded'}));
function fixture({deny=false}={}){
 const count={db:0,sign:0,verify:0,ids:[]};
 const client={async rpc(name,args){
  count.db++;
  if(name==='rpc_retail_unified_snapshot')return {data:{stores:[store],deep_cleaning:rows,schedules:[],images:[]}};
  if(name==='rpc_retail_mis_report')return {data:{complete:true,stores:[store],rows,evidence:[]}};
  if(name==='rpc_retail_mis_cleaning_evidence_batch_v1'){
   if(deny&&args.p_record==='row-2')return {error:{code:'42501'}};
   return {data:args.p_evidence_ids.map(id=>{const f=files.find(f=>f.id===id&&f.submission_id===args.p_record);assert.ok(f);return {id,bucket:f.storage_bucket,path:f.storage_path};})};
  }
  throw Error(name);
 },from(table){
  assert.equal(table,'client_deep_cleaning_uploads');
  let selected=[...files];const q={select(){return q;},eq(k,v){selected=selected.filter(f=>f[k]===v);if(k==='submission_id')count.ids.push(v);return q;},in(k,vs){count.ids.push(...vs);selected=selected.filter(f=>vs.includes(f[k]));return q;},order(){return q;},range:async(a,b)=>{count.db++;return {data:selected.slice(a,b+1)};},limit:async(n)=>{count.db++;return {data:selected.slice(0,n)};}};
  return q;
 },storage:{from(bucket){assert.equal(bucket,'client-deep-cleaning-uploads');return {async list(){count.verify++;return {data:[{name:'photo.jpg',metadata:{size:3,mimetype:'image/jpeg'}}]};},async createSignedUrls(paths){count.sign++;return {data:paths.map(path=>({path,signedUrl:'https://signed.invalid/'+path}))};}};}}};
 return {client,count};
}
test('standard full export returns identical evidence with one scope and one metadata read',async()=>{
 const a=fixture(),b=fixture(),ids=rows.map(r=>r.id);
 const expected=[];for(const id of ids)expected.push({id,status:200,uploads:await retailCleaningEvidence(a.client,profile,id,range)});
 const actual=await retailCleaningEvidenceBatch(b.client,profile,ids,range);
 assert.deepEqual(actual,expected);assert.equal(a.count.db,50);assert.equal(b.count.db,2);assert.equal(a.count.verify,b.count.verify);assert.equal(a.count.sign,b.count.sign);
});
test('HK scoped export returns identical data and maintains individual native authorization',async()=>{
 const a=fixture(),b=fixture(),ids=rows.map(r=>r.id);
 const expected=[];for(const id of ids)expected.push({id,status:200,uploads:await retailHkCleaningEvidence(a.client,profile,access,id,range)});
 const actual=await retailHkCleaningEvidenceBatch(b.client,profile,access,ids,range);
 assert.deepEqual(actual,expected);assert.equal(a.count.db,75);assert.equal(b.count.db,27);assert.equal(a.count.sign,b.count.sign);
});
test('batch never queries denied submission metadata and preserves per-record denial',async()=>{
 const b=fixture({deny:true}),ids=['row-1','outside','row-2'];
 const result=await retailHkCleaningEvidenceBatch(b.client,profile,access,ids,range);
 assert.equal(result[0].status,200);assert.deepEqual(result.slice(1),[{id:'outside',status:403},{id:'row-2',status:403}]);assert.deepEqual(b.count.ids,['row-1','row-2']);assert.equal(b.count.sign,1);
 const a=fixture();const standard=await retailCleaningEvidenceBatch(a.client,profile,ids,range);
 assert.equal(standard[1].status,403);assert.deepEqual(a.count.ids,['row-1','row-2']);
 assert.equal(a.count.sign,2);
 for(const invalid of [[],['x','x'],Array(26).fill('x'),['a/../../b']])await assert.rejects(retailCleaningEvidenceBatch(a.client,profile,invalid,range),e=>e.statusCode===400);
});
