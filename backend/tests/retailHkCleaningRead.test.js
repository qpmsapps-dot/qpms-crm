import test from 'node:test';
import assert from 'node:assert/strict';
import { retailHkCleaningEvidence, retailHkCleaningReport } from '../services/retailHkCleaningReadService.js';

const profile={id:'profile',auth_user_id:'auth'};
const access={role:'MIS_HK',active:true,states:['AP-1']};
const date='2026-11-12';
const input={state:'AP-1',from:'2026-11-01',to:'2026-11-30'};
const store={id:'ap-1',state:'AP-1',store_code:'0012',store_name:'Scoped Store'};
const row={id:'authorized-cleaning',source_kind:'existing_submission',retail_store_id:store.id,store_code:store.store_code,state:store.state,status:'submitted',final_outcome:'Completed',deep_cleaning_date:date,schedule_id:'plan'};
const other={...row,id:'out-of-scope',retail_store_id:'ap-2',state:'AP-2'};
const evidence=[
  {id:'verified-before',submission_id:row.id,upload_type:'before',mime_type:'image/jpeg',original_filename:'before.jpg'},
  {id:'verified-after',submission_id:row.id,upload_type:'after',mime_type:'image/png',original_filename:'after.png'},
];
function context({stores=[store],denyEvidence=false,nativeBatch=false}={}){
  const calls=[];
  let ids=[];
  const builder={
    select(){return this;},
    in(field,value){assert.equal(field,'submission_id');ids=value;return this;},
    eq(){return this;},
    order(){return this;},
    range(){return Promise.resolve({data:evidence.filter(e=>ids.includes(e.submission_id))});},
  };
  const client={
    from(name){assert.equal(name,'client_deep_cleaning_uploads');calls.push(['table',name]);return builder;},
    async rpc(name,args){
      calls.push([name,args]);
      if(name==='rpc_retail_mis_report')return {data:{complete:true,stores,rows:[row,other,{id:'plan',source_kind:'existing_schedule',retail_store_id:store.id,scheduled_date:date,status:'Planned'}],evidence:[]}};
      if(name==='rpc_retail_mis_cleaning_evidence_batch_v1'){
        if(!nativeBatch)return {error:{code:'PGRST202'}};
        if(denyEvidence)return {error:{code:'42501',message:'scope was revoked'}};
        return {data:args.p_evidence_ids.map(id=>({id,bucket:'client-deep-cleaning-uploads',path:'deep-cleaning/reliance-retail/0012/authorized-cleaning/'+id}))};
      }
      if(name==='rpc_retail_mis_existing_evidence'){
        if(denyEvidence)return {error:{code:'42501',message:'scope was revoked'}};
        return {data:{bucket:'client-deep-cleaning-uploads',path:'deep-cleaning/reliance-retail/0012/authorized-cleaning/'+args.p_evidence}};
      }
      throw new Error('Unexpected RPC '+name);
    },
    storage:{from(bucket){
      return {async createSignedUrls(paths){calls.push(['sign',bucket,paths]);return {data:paths.map(path=>({path,signedUrl:'https://signed.invalid/test'}))};}};
    }},
  };
  return {client,calls};
}

test('scoped report adapts canonical schedules, completed work and before/after metadata',async()=>{
  const {client,calls}=context();
  const report=await retailHkCleaningReport(client,profile,access,input);
  assert.deepEqual(report.stores,[store]);
  assert.equal(report.submissions.length,1);
  assert.equal(report.submissions[0].id,row.id);
  assert.equal(report.submissions[0].before_count,1);
  assert.equal(report.submissions[0].after_count,1);
  assert.deepEqual(report.schedules[0].submission_ids,[row.id]);
  assert.equal(calls[0][1].p_state,'AP-1');
});

test('unassigned states, stores and submissions cannot reach a signer',async()=>{
  const {client,calls}=context();
  await assert.rejects(retailHkCleaningReport(client,profile,access,{...input,state:'AP-2'}),{statusCode:403});
  assert.equal(calls.length,0);
  await assert.rejects(retailHkCleaningReport(client,profile,access,{...input,store:'ap-2'}),{statusCode:403});
  await assert.rejects(retailHkCleaningEvidence(client,profile,access,other.id,input),{statusCode:403});
  assert.equal(calls.filter(([type])=>type==='table'||type==='sign').length,0);
});

test('only record-bound files are signed; revoked SQL permission fails closed',async()=>{
  const {client,calls}=context();
  const files=await retailHkCleaningEvidence(client,profile,access,row.id,input);
  assert.deepEqual(files.map(f=>f.type),['before','after']);
  assert.equal(calls.filter(([type])=>type==='sign').length,1);
  const revoked=context({denyEvidence:true});
  await assert.rejects(retailHkCleaningEvidence(revoked.client,profile,access,row.id,input),{statusCode:403});
  assert.equal(revoked.calls.filter(([type])=>type==='sign').length,0);
});

test('installed native cleaning evidence capability authorizes all selected files in one call and signs once',async()=>{
 const {client,calls}=context({nativeBatch:true});
 const files=await retailHkCleaningEvidence(client,profile,access,row.id,input);
 assert.deepEqual(files.map(f=>f.type),['before','after']);
 assert.equal(calls.filter(([n])=>n==='rpc_retail_mis_cleaning_evidence_batch_v1').length,1);
 assert.equal(calls.filter(([n])=>n==='rpc_retail_mis_existing_evidence').length,0);
 assert.equal(calls.filter(([n])=>n==='sign').length,1);
 const denied=context({nativeBatch:true,denyEvidence:true});
 await assert.rejects(retailHkCleaningEvidence(denied.client,profile,access,row.id,input),{statusCode:403});
 assert.equal(denied.calls.filter(([n])=>n==='sign').length,0);
 assert.equal(denied.calls.filter(([n])=>n==='rpc_retail_mis_existing_evidence').length,0);
});
