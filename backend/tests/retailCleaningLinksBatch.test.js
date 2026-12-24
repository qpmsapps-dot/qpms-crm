import test from 'node:test';import assert from 'node:assert/strict';import {linkedFoCleaningSources} from '../services/retailCleaningFoLinkService.js';
const schedules=Array.from({length:50},(_,i)=>({id:'plan-'+i,retail_store_id:'store',metadata:{retail_fo_completion:{source_id:'source-'+i}}}));
const values=schedules.map(s=>({id:'fo:'+s.metadata.retail_fo_completion.source_id,schedule_id:s.id,retail_store_id:s.retail_store_id,uploads:[]}));
test('50 linked cleaning schedules: 50 native reads to one, with same source mapping',async()=>{
 let calls=0;const client={rpc:async(name,args)=>{calls++;assert.equal(name,'rpc_retail_cleaning_link_sources_n1_v1');assert.equal(args.p_actor,'actor');assert.equal(args.p_mis,true);assert.deepEqual(args.p_schedules,schedules.map(s=>s.id));return {data:values};}};
 assert.deepEqual(await linkedFoCleaningSources(client,{id:'actor'},schedules,{mis:true}),values);
 assert.equal(calls,1);
});
test('missing function only falls back; denied and mismatched source fail closed',async()=>{
 let fallback=0;
 const options={mis:true,fallback:async s=>{fallback++;return values.find(v=>v.schedule_id===s.id);}};
 const client={rpc:async()=>({error:{code:'PGRST202'}})};
 assert.deepEqual(await linkedFoCleaningSources(client,{id:'actor'},schedules,options),values);assert.equal(fallback,50);
 await assert.rejects(linkedFoCleaningSources({rpc:async()=>({error:{code:'42501'}})},{id:'actor'},schedules,options),{statusCode:403});assert.equal(fallback,50);
 const wrong=[...values];wrong[0]=wrong[1];await assert.rejects(linkedFoCleaningSources({rpc:async()=>({data:wrong})},{id:'actor'},schedules,options),{statusCode:403});
});
