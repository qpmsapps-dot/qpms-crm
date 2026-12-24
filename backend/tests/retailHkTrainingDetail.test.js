import test from 'node:test';
import assert from 'node:assert/strict';
import {retailHkTrainingDetail} from '../services/retailHkTrainingDetail.js';

const id='00000000-0000-4000-8000-000000000100';
const training_date='2026-11-12';
const profile={id:'actor',auth_user_id:'user',is_active:true,status:'Active'};
const access={role:'MIS_HK',active:true,states:['AP-1']};
const store={id:'store-id',store_code:'1010',store_name:'Scoped store',state:'AP-1'};
function fixture({category='hk',state='AP-1',training_class='HK',status='submitted'}={}){
 const calls=[];
 const response={
  training_sessions:[{id,training_date}],
  training_session_topics:[{id:'topic',is_covered:true,topic:{category_id:'category',module_name:'HK topic'}},{id:'mepc-topic',topic:{category_id:'other'}}],
  training_session_attendees:[{id:'attendee',employee_name:'Fixture'}],
  training_evidence:[{id:'allowed',file_name:'a.jpg'},{id:'denied',file_name:'b.jpg'}],
 };
 const client={
  async rpc(name,args){
   calls.push({name,args});
   return {data:{category,rows:[{id,state,status,training_class,training_date,category_id:'category',retail_store_id:store.id}],stores:[store],evidence:[{id:'allowed',record_id:id,status:'uploaded',existing:true},{id:'denied',record_id:'other',status:'uploaded',existing:true}]}};
  },
  from(name){
   const call={name};calls.push(call);
   const chain={
    select(value){call.select=value;return chain;},
    eq(key,value){call[key]=value;return chain;},
    in(key,value){call[key]=value;return chain;},
    limit(){return chain;},
    order(){return chain;},
    then(resolve){return Promise.resolve({data:response[name]}).then(resolve);},
   };
   return chain;
  },
 };
 return {calls,client};
}
test('HK details bind canonical region, allowlisted evidence and category without returning storage paths',async()=>{
 const {calls,client}=fixture();
 const result=await retailHkTrainingDetail(client,profile,access,id);
 assert.equal(result.category.code,'hk');
 assert.deepEqual(result.evidence.map(row=>row.id),['allowed']);
 assert.deepEqual(result.topics.map(row=>row.id),['topic']);
 assert.equal(result.counts.attendees,1);
 assert.ok(calls.every(c=>!c.select?.includes('storage_path')));
 assert.deepEqual(calls[1],{name:'rpc_retail_mis_training_v4',args:{p_actor:'actor',p_auth:'user',p_category:'hk',p_from:training_date,p_to:training_date,p_state:null}});
});
test('outside region, draft and MEPC sessions never read personal detail or evidence',async()=>{
 for(const selection of [{state:'AP-2'},{category:'technical_mep'},{training_class:'MEPC'},{status:'draft'}]){
  const {calls,client}=fixture(selection);
  await assert.rejects(retailHkTrainingDetail(client,profile,access,id),{statusCode:404});
  assert.deepEqual(calls.map(c=>c.name),['training_sessions','rpc_retail_mis_training_v4']);
 }
 const {calls,client}=fixture();
 await assert.rejects(retailHkTrainingDetail(client,profile,{...access,role:'MIS_MEPC'},id),{statusCode:403});
 assert.deepEqual(calls,[]);
});

import {retailHkTrainingDetails} from '../services/retailHkTrainingDetail.js';
function batchFixture(count=25,{mepc=false,forbiddenIndex=-1,wrongEvidenceIndex=-1}={}){
 const ids=Array.from({length:count},(_,i)=>'10000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const dates=ids.map((_,i)=>'2026-11-'+String(1+i).padStart(2,'0'));
 const category=mepc?'technical_mep':'hk',klass=mepc?'MEPC':'HK';
 const sessions=ids.map((id,i)=>({id,training_date:dates[i],training_class:klass,status:'submitted',state:i===forbiddenIndex?'KL':'AP-1',retail_store_id:store.id,category_id:'category'}));
 const topics=ids.map((id,i)=>({id:'topic-'+i,training_session_id:id,topic_id:'t'+i,is_covered:true,topic:{id:'t'+i,category_id:'category',module_name:'Synthetic'},created_at:dates[i]}));
 const attendees=ids.map((id,i)=>({id:'attendee-'+i,training_session_id:id,employee_name:'Synthetic',employee_code:'TEST'+i,created_at:dates[i]}));
 const evidence=ids.map((id,i)=>({id:'file-'+i,training_session_id:i===wrongEvidenceIndex?ids[0]:id,training_session_topic_id:'topic-'+i,evidence_type:'topic_photo',file_name:'test.jpg',mime_type:'image/jpeg',file_size:3,created_at:dates[i],storage_path:'PRIVATE_DO_NOT_RETURN'}));
 const grant=ids.map((id,i)=>({id:'file-'+i,record_id:id,status:'uploaded',existing:true}));
 const tables={training_sessions:sessions,training_session_topics:topics,training_session_attendees:attendees,training_evidence:evidence};
 const calls=[];
 const client={rpc:async(name,args)=>{calls.push(name);const matched=sessions.filter(s=>s.training_date>=args.p_from&&s.training_date<=args.p_to);return {data:{category,rows:matched,stores:[store],evidence:grant.filter(e=>matched.some(s=>s.id===e.record_id))}};},from(name){
   let values=tables[name],fields=[],start=0,end=Infinity;
   const q={select(s){fields=s.replace(/topic:training_topics\([^)]*\)/,'topic').split(',');return q;},eq(k,v){values=values.filter(r=>r[k]===v);return q;},in(k,vs){values=values.filter(r=>vs.includes(r[k]));return q;},order(){return q;},limit(n){end=n;return q;},range(a,b){start=a;end=b+1;return q;},then(resolve,reject){calls.push(name);return Promise.resolve({data:values.slice(start,end).map(r=>Object.fromEntries(fields.filter(k=>Object.hasOwn(r,k)).map(k=>[k,r[k]])))}).then(resolve,reject);}};
   return q;
 }};
 return {client,calls,ids};
}
test('25 HK or MEPC sessions: exact single-detail shape in five calls instead of 125',async()=>{
 for(const mepc of [false,true]){
  const f=batchFixture(25,{mepc}),actor={...profile,role:mepc?'MIS_MEPC':'MIS_HK'},grant={...access,role:actor.role};
  const baseline=[];
  for(const id of f.ids)baseline.push(await retailHkTrainingDetail(f.client,actor,grant,id,{mepc}));
  assert.equal(f.calls.length,125);
  f.calls.length=0;
  const actual=await retailHkTrainingDetails(f.client,actor,grant,f.ids,{mepc});
  assert.deepEqual(actual,baseline);
  assert.equal(f.calls.length,5);
  assert.doesNotMatch(JSON.stringify(actual),/PRIVATE_DO_NOT_RETURN|storage_path|training_session_id/);
 }
});
test('batch denies outside-state session before any personal detail or evidence reads',async()=>{
 const f=batchFixture(3,{forbiddenIndex:1});
 await assert.rejects(retailHkTrainingDetails(f.client,profile,access,f.ids),{statusCode:404});
 assert.deepEqual(f.calls,['training_sessions','rpc_retail_mis_training_v4']);
});
test('batch rejects evidence crossing the session identity and malformed/duplicate IDs',async()=>{
 const f=batchFixture(3,{wrongEvidenceIndex:1});
 await assert.rejects(retailHkTrainingDetails(f.client,profile,access,f.ids),{statusCode:503});
 f.calls.length=0;
 for(const ids of [[f.ids[0],f.ids[0]],['invalid'],[]])await assert.rejects(retailHkTrainingDetails(f.client,profile,access,ids),{statusCode:400});
 assert.deepEqual(f.calls,[]);
});
