import test from 'node:test';
import assert from 'node:assert/strict';
import {retailMisReport} from '../services/retailMisService.js';

const actor={id:'scope',is_active:true};
const access={role:'MIS_MEPC',active:true,states:['AP-1']};
test('coordinator view merges retained changes only for previously authorized latest IFMS rows',async()=>{
 const queries=[];
 const client={
  from(table){queries.push(table);return {select(){return this},eq(col,v){assert.deepEqual([col,v],['source_name','Reliance Retail IFMS']);return this},async in(col,ids){assert.equal(col,'id');assert.deepEqual(ids,['latest','previous']);return {data:[{id:'latest',imported_at:'2026-12-05'},{id:'previous',imported_at:'2026-12-01'}]}}}},
  async rpc(name,args){
   if(name==='rpc_retail_mis_report'){
    assert.equal(args.p_actor,'scope');assert.equal(args.p_module,'fault');
    return {data:{complete:true,stores:[{store_code:'1',state:'AP-1',status:'Active'},{store_code:'2',state:'AP-2',status:'Active'}],rows:[{id:'ap1-new',store_code:'1',is_active:true,import_batch_id:'latest',stage:'old'}, {id:'ap1-historical',store_code:'1',is_active:true,import_batch_id:'previous'},{id:'not-allowed',store_code:'2',is_active:true,import_batch_id:'newer-ap2'}]}};
   }
   assert.equal(name,'rpc_fault_tracker_retained_updates');
   assert.deepEqual(args.p_tickets,['ap1-new']);
   return {data:[{id:'ap1-new',stage:'IOT',updated_at:'new-version',verified_updates:[]}]};
  }
 };
 const r=await retailMisReport(client,actor,access,'fault',{view:'coordinator',import_batch_id:'previous'});
 assert.deepEqual(queries,['fault_tracker_import_batches']);
 assert.deepEqual(r.rows.map(row=>[row.id,row.stage,row.updated_at,row.can_update]),[['ap1-new','IOT','new-version',true]]);
 assert.deepEqual(r.source_snapshots.map(s=>[s.state,s.imported_at]),[['AP-1','2026-12-05']]);
});
test('coordinator view rejects an unassigned role or an incomplete authorized report',async()=>{
 const client={rpc:async()=>({data:{complete:false}})};
 await assert.rejects(()=>retailMisReport(client,actor,{...access,role:'MIS_HK'},'fault',{view:'coordinator'}),{statusCode:403});
 await assert.rejects(()=>retailMisReport(client,actor,access,'fault',{view:'coordinator'}),{statusCode:503});
});
