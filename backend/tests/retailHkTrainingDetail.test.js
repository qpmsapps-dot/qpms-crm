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
