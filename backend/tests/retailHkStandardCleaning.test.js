import test from 'node:test';
import assert from 'node:assert/strict';
import {retailHkStandardCleaningReport,retailHkStandardCleaningEvidence} from '../services/retailHkStandardCleaningService.js';
import {loadCleaningExport,collectCleaningExport} from '../../src/utils/deepCleaningExport.js';

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const profile={role:'MIS_HK',id:id(1),is_active:true,status:'Active'};
const access={role:'MIS_HK',active:true,states:['KL']};
const range={from:'2026-11-01',to:'2026-11-30',state:'KL'};
const store={id:id(2),store_code:'KL1',store_name:'Kerala',state:'KL',status:'Active'};
const other={id:id(3),store_code:'TG1',store_name:'Telangana',state:'TG',status:'Active'};
const row={id:id(4),retail_store_id:store.id,store_code:store.store_code,state:'KL',source_kind:'existing_submission',status:'submitted',final_outcome:'Completed',deep_cleaning_date:'2026-11-13',raw_private_details:'never return'};
const plan={id:id(5),retail_store_id:store.id,store_code:store.store_code,state:'KL',source_kind:'existing_schedule',status:'Planned',scheduled_date:'2026-11-13'};
const outside={...row,id:id(6),retail_store_id:other.id,store_code:other.store_code,state:'TG'};
const uploads=[{id:id(7),submission_id:row.id,upload_type:'before',mime_type:'image/png',original_filename:'before.png',file_size:16}];
const path='deep-cleaning/reliance-retail/KL1/'+row.id+'/before/'+uploads[0].id+'.png';
const basePath='/api/reliance-retail/mis/hk-standard/cleaning';
function fixture({evidencePath=path}={}){
 const calls=[];
 const client={
  rpc:async(name,args)=>{calls.push({name,args});
   if(name==='rpc_retail_mis_report')return {data:{module:'cleaning',complete:true,from:args.p_from,to:args.p_to,stores:[store,other],rows:[row,plan,outside,{...row,id:id(8),store_code:'TG1'},{...row,id:id(9),deep_cleaning_date:'2026-12-01'}]}};
   if(name==='rpc_retail_mis_existing_evidence')return {data:{bucket:'client-deep-cleaning-uploads',path:evidencePath}};
   throw Error('Unexpected RPC '+name);
  },
  from(name){assert.equal(name,'client_deep_cleaning_uploads');let ids=[];
   return {select(){return this},in(field,values){assert.equal(field,'submission_id');ids=values;return this},eq(){return this},order(){return this},range(){return Promise.resolve({data:uploads.filter(u=>ids.includes(u.submission_id))})}};
  },
  storage:{from(bucket){assert.equal(bucket,'client-deep-cleaning-uploads');return {
   list:async(dir,{search})=>{assert.equal(dir,path.slice(0,path.lastIndexOf('/')));return {data:[{name:search,size:16}]}},
   createSignedUrl:async(value,life)=>{calls.push({sign:value,life});return {data:{signedUrl:'https://example.invalid/signed'}}}
  }}}
 };
 return {client,calls};
}
test('HK cleaning report uses only authorized canonical stores, dates, schedules and rows',async()=>{
 const {client,calls}=fixture();
 const report=await retailHkStandardCleaningReport(client,profile,access,range);
 assert.deepEqual(report.stores.map(s=>s.id),[store.id]);
 assert.deepEqual(report.submissions.map(s=>s.id),[row.id]);
 assert.deepEqual(report.schedules.map(s=>s.id),[plan.id]);
 assert.equal(report.submissions[0].before_count,1);
 assert.equal(report.submissions[0].raw_private_details,undefined);
 assert.equal(report.totals.completed,1);
 assert.deepEqual(calls[0],{name:'rpc_retail_mis_report',args:{p_actor:profile.id,p_module:'cleaning',p_from:range.from,p_to:range.to,p_state:'KL'}});
});
test('unauthorized roles, states, store and evidence never sign a URL',async()=>{
 const {client,calls}=fixture();
 await assert.rejects(retailHkStandardCleaningReport(client,{...profile,role:'MIS_MEPC'},access,range),{statusCode:403});
 await assert.rejects(retailHkStandardCleaningReport(client,profile,{...access,active:false},range),{statusCode:403});
 await assert.rejects(retailHkStandardCleaningReport(client,profile,access,{...range,state:'TG'}),{statusCode:403});
 assert.equal(calls.length,0);
 await assert.rejects(retailHkStandardCleaningReport(client,profile,access,{...range,store:other.id}),{statusCode:403});
 await assert.rejects(retailHkStandardCleaningEvidence(client,profile,access,outside.id,range),{statusCode:403});
 assert.ok(calls.every(c=>c.name==='rpc_retail_mis_report'));
});
test('signed URL requires exact authorized record/path and is not exposed in report data',async()=>{
 const {client,calls}=fixture();
 const got=await retailHkStandardCleaningEvidence(client,profile,access,row.id,range);
 assert.deepEqual(got,[{id:uploads[0].id,type:'before',name:'before.png',mime_type:'image/png',url:'https://example.invalid/signed',uploaded_at:undefined}]);
 assert.deepEqual(calls.at(-1),{sign:path,life:120});
 const bad=fixture({evidencePath:path.replace('/KL1/','/TG1/')});
 await assert.rejects(retailHkStandardCleaningEvidence(bad.client,profile,access,row.id,range),{statusCode:403});
 assert.ok(bad.calls.every(c=>!c.sign));
});
test('shared PPT/Excel preparation stays on HK MIS date, state and evidence route',async()=>{
 const {client}=fixture(),requests=[];
 const request=async config=>{requests.push(config);
  if(config.url===basePath)return {data:{report:await retailHkStandardCleaningReport(client,profile,access,config.params)}};
  assert.equal(config.url,basePath+'/'+row.id+'/evidence');
  return {data:{uploads:await retailHkStandardCleaningEvidence(client,profile,access,row.id,config.params)}};
 };
 const loaded=await loadCleaningExport({request,from:range.from,to:range.to,filter:{state:'KL'},reportPath:basePath});
 for(const photos of [false,true]){
  const data=await collectCleaningExport({...loaded,request,photos,readPhoto:async()=>({data:'a',width:1,height:1,bytes:16})});
  assert.equal(data.records.length,1);
  assert.equal(Boolean(data.records[0].evidence[0].image),photos);
 }
 assert.equal(requests.length,3);
 assert.ok(requests.every(c=>c.params.state==='KL'&&c.params.from===range.from&&c.params.to===range.to));
});
