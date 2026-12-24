import test from 'node:test';
import assert from 'node:assert/strict';
import {loadHkMisTraining,scopedTrainingDetail,authorizeHkTrainingEvidence,hkTrainingEvidenceReference} from '../src/utils/retailHkMisTraining.js';
import {collectTrainingExport} from '../src/utils/trainingExport.js';
import {filterTrainingRows} from '../src/utils/trainingView.js';

const range={from:'2026-11-01',to:'2026-11-30'};
const store={id:'store-id',store_code:'S1',store_name:'Store',state:'PY'};
const fixture=()=>({category:'hk',read_only:true,...range,stores:[store],counts:{completed_sessions:1},
 rows:[{id:'session-id',source_kind:'existing_fo_training',training_class:'HK',status:'submitted',training_date:'2026-11-12',retail_store_id:store.id,store_code:store.store_code,state:store.state,topic_names:['Safe cleaning'],trainer_name_snapshot:'Trainer',attendees:[{private_name:'not part of scoped contract'}]}],
 evidence:[{id:'image-id',record_id:'session-id',status:'uploaded',existing:true,mime_type:'image/jpeg',topic_name:'Safe cleaning',storage_path:'do not expose'}]});
test('HK adapter requests only scoped HK report, keeps original geography, and does not invent attendee or evidence details',async()=>{
 const result=await loadHkMisTraining(async args=>{
  assert.deepEqual(args,{url:'/api/reliance-retail/mis/report/training-hk',params:range});
  return {data:{result:fixture()}};
 },range);
 const row=result.rows[0],detail=scopedTrainingDetail(result,row.id);
 assert.equal(filterTrainingRows(result.rows,{state:'TN',store:store.id},'trainer').length,1);
 assert.equal(filterTrainingRows(result.rows,{state:'AP-1'}).length,0);
 assert.equal(row.training_class,'HK');
 assert.equal(row.state,'PY');
 assert.equal(row.attendee_count,null);
 assert.equal(detail.attendees,undefined);
 assert.equal(detail.topics[0].is_covered,undefined);
 assert.deepEqual(detail.evidence,[{id:'image-id',mime_type:'image/jpeg',evidence_type:'photo',label:'Safe cleaning'}]);
});
test('HK adapter refuses MEPC, draft, mismatched range/store and unrelated or unverified evidence',async()=>{
 const mutate=[r=>{r.category='technical_mep'},r=>{r.rows[0].training_class='MEPC'},r=>{r.rows[0].status='draft'},r=>{r.from='2026-10-01'},r=>{r.rows[0].state='TN'},r=>{r.evidence[0].record_id='different'},r=>{r.evidence[0].existing=false},r=>{r.counts.completed_sessions=2}];
 for(const change of mutate){
  const result=fixture();change(result);
  await assert.rejects(loadHkMisTraining(async()=>({data:{result}}),range));
 }
});
test('scoped exports use only the existing HK MIS signer and never store signed links',async()=>{
 const calls=[],request=async({url})=>{
  calls.push(url);
  if(url.endsWith('/report/training-hk'))return {data:{result:fixture()}};
  assert.equal(url,hkTrainingEvidenceReference('session-id','image-id'));
  return {data:{result:{url:'https://private.example/signed?token=fixture'}}};
 };
 const scoped=await loadHkMisTraining(request,range);
 const data=await collectTrainingExport({rows:scoped.rows,snapshot:scoped.snapshot,request,photos:true,
  getDetail:id=>scopedTrainingDetail(scoped,id),evidenceReference:hkTrainingEvidenceReference,
  authorizeEvidence:(id,evidence)=>authorizeHkTrainingEvidence(request,id,evidence),
  readPhoto:async url=>{assert.match(url,/^https:/);return {width:2,height:2,bytes:3,data:'data:image/jpeg;base64,eA=='};}
 });
 assert.equal(calls.length,2);
 assert.equal(data.sessions[0].trainingClass,'HK');
 assert.ok(data.sessions[0].evidence[0].image);
 assert.match(data.sessions[0].evidence[0].reference,/\/mis\/existing-evidence\/training-hk\//);
 assert.doesNotMatch(JSON.stringify(data),/token=fixture|storage_path/);
 assert.throws(()=>scopedTrainingDetail(scoped,'other'));
 await assert.rejects(authorizeHkTrainingEvidence(async()=>({data:{result:{url:'http://wrong.invalid'}}}),'session-id','image-id'));
});

import {fetchHkTrainingDetails} from '../src/utils/retailHkMisTraining.js';
test('scoped multi-session detail fetch verifies every identity and never accepts a reordered result',async()=>{
 const scoped=await loadHkMisTraining(async()=>({data:{result:fixture()}}),range);
 const id=scoped.rows[0].id;
 const d={...scopedTrainingDetail(scoped,id),attendees:[],evidence:[]};
 let reads=0;
 const result=await fetchHkTrainingDetails(async args=>{reads++;assert.equal(args.url,'/api/reliance-retail/mis/hk-training/sessions/batch');assert.equal(args.params.ids,id);return {data:{result:[d]}};},scoped,[id]);
 assert.deepEqual(result,[d]);assert.equal(reads,1);
 await assert.rejects(fetchHkTrainingDetails(async()=>({data:{result:[{...d,session:{...d.session,id:'other'}}]}}),scoped,[id]),/matches/);
});
