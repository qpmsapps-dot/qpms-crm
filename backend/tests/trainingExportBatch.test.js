import test from 'node:test';import assert from 'node:assert/strict';
import {getTrainingSession,getTrainingSessionsForExport} from '../services/trainingService.js';
import {RELIANCE_TRAINING_CLIENT_ID} from '../services/trainingAccessService.js';

function fixture(n=25,{forbidden=-1,badState=-1,draft=-1}={}){
 const ids=Array.from({length:n},(_,i)=>'30000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const profile={id:'actor',auth_user_id:'auth-actor',employee_code:'SYNFO',role:'FO',business:'Reliance Retail',state:'TN',is_active:true};
 const sessions=ids.map((id,i)=>({id,access_client_id:i===forbidden?'outside':RELIANCE_TRAINING_CLIENT_ID,access_client_code:'reliance_retail',retail_store_id:'store',category_id:'cat',training_type_id:'type',state_snapshot:i===badState?'KL':'TN',training_date:'2026-12-10',status:i===draft?'draft':'submitted'}));
 const child=(kind,extra={})=>ids.map((training_session_id,i)=>({id:kind+i,training_session_id,created_at:'2026-12-10T00:00:00Z',...extra}));
 const tables={training_sessions:sessions,fo_activity_submissions:ids.map(id=>({id,activity_type:'training',employee_code:profile.employee_code})),reliance_retail_store_master:[{id:'store',store_code:'T001',store_name:'Synthetic',state:'TN'}],training_categories:[{id:'cat',code:'hk'}],training_types:[{id:'type',code:'class'}],
  training_session_attendees:child('a',{employee_name:'Synthetic'}),training_session_topics:child('t',{topic_id:'topic',is_covered:true}),training_evidence:child('e',{file_name:'synthetic.jpg',evidence_type:'topic_photo',metadata:{upload_status:'uploaded'},storage_path:'do not disclose'}),training_events:child('event',{event_type:'submitted'}),training_topics:[{id:'topic',module_name:'Synthetic'}],profiles:[profile],employee_hierarchy:[]};
 const calls=[];
 const client={from(table){let items=[...(tables[table]||[])],fields='*',start=0,end=Infinity;
  function result(single=false){calls.push(table);const data=items.slice(start,end).map(row=>fields==='*'?{...row}:Object.fromEntries(fields.split(',').filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]])));return {data:single?data[0]||null:data};}
  const q={select(s){fields=s;return q;},eq(k,v){items=items.filter(r=>r[k]===v);return q;},in(k,vs){items=items.filter(r=>vs.includes(r[k]));return q;},order(){return q;},limit(n){end=n;return q;},range(a,b){start=a;end=b+1;return q;},maybeSingle:async()=>result(true),then(resolve,reject){return Promise.resolve(result()).then(resolve,reject);}};return q;
 }};
 return {ids,profile,calls,client,tables};
}
test('25 completed sessions: 250 single-detail calls versus 10 batch calls, same object shape',async()=>{
 const f=fixture(),baseline=[];
 for(const id of f.ids)baseline.push(await getTrainingSession(f.client,f.profile,id));
 assert.equal(f.calls.length,250);f.calls.length=0;
 const batch=await getTrainingSessionsForExport(f.client,f.profile,f.ids);
 assert.deepEqual(batch,baseline);assert.equal(f.calls.length,10);
 assert.doesNotMatch(JSON.stringify(batch),/do not disclose|storage_path/);
});
test('cross-business, state and draft sessions deny before attendee or evidence read',async()=>{
 for(const [fixtureOptions,code] of [[{forbidden:1},'cross_business_forbidden'],[{badState:1},'cross_state_forbidden'],[{draft:1},'session_immutable']]){
  const f=fixture(2,fixtureOptions);
  await assert.rejects(getTrainingSessionsForExport(f.client,f.profile,f.ids),{code});
  assert.deepEqual(f.calls,['training_sessions']);
 }
});
test('foreign creator scope fails before subordinate record details',async()=>{
 const f=fixture(2);f.tables.fo_activity_submissions[1].employee_code='OTHER';
 await assert.rejects(getTrainingSessionsForExport(f.client,f.profile,f.ids),{code:'session_read_forbidden'});
 assert.ok(!f.calls.includes('training_evidence')&&!f.calls.includes('training_session_attendees'));
});

import {createTrainingEvidenceViewUrl,createTrainingEvidenceViewUrls} from '../services/trainingEvidenceService.js';
test('25 evidence objects in one session: 100 DB reads to four, 25 signatures to one, object checks retained',async()=>{
 const f=fixture(1),sessionId=f.ids[0];
 const ids=Array.from({length:25},(_,i)=>'40000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 f.tables.training_evidence=ids.map(id=>({id,training_session_id:sessionId,metadata:{upload_status:'uploaded'},storage_bucket:'training-evidence',storage_path:`training/${sessionId}/${id}/photo.jpg`,file_size:3,mime_type:'image/jpeg'}));
 let lists=0,signs=0;
 f.client.storage={from(bucket){assert.equal(bucket,'training-evidence');return {
  async list(folder,{search}){lists++;assert.equal(search,'photo.jpg');assert.ok(folder.startsWith('training/'+sessionId+'/'));return {data:[{name:'photo.jpg',metadata:{size:3,mimetype:'image/jpeg'}}]};},
  async createSignedUrl(path){signs++;return {data:{signedUrl:'https://example.test/'+path}};},
  async createSignedUrls(paths){signs++;return {data:paths.map(path=>({path,signedUrl:'https://example.test/'+path}))};}
 };}};
 const baseline=[];for(const id of ids)baseline.push((await createTrainingEvidenceViewUrl(f.client,f.profile,sessionId,id)).url);
 assert.equal(f.calls.length,100);assert.equal(lists,25);assert.equal(signs,25);
 f.calls.length=0;lists=0;signs=0;
 const result=await createTrainingEvidenceViewUrls(f.client,f.profile,sessionId,ids);
 assert.deepEqual(result.map(r=>r.url),baseline);assert.equal(f.calls.length,4);assert.equal(lists,25);assert.equal(signs,1);
 // One wrong source is held, all other authorized evidence still signs.
 f.tables.training_evidence[0].metadata.upload_status='pending';
 f.tables.training_evidence[1].storage_path='unrelated/private.jpg';
 const restricted=await createTrainingEvidenceViewUrls(f.client,f.profile,sessionId,ids);
 assert.equal(restricted[0].url,null);assert.equal(restricted[1].url,null);assert.equal(restricted.filter(r=>r.status===200).length,23);
});
