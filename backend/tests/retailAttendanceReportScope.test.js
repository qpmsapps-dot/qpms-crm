import test from 'node:test';
import assert from 'node:assert/strict';
import {retailAttendanceReport,uploadedAttendanceCutoff} from '../services/retailAttendanceService.js';
import {indiaToday} from '../shared/retailAttendance.js';

const admin={id:'admin',role:'Admin',status:'Active',is_active:true};
const stores=Array.from({length:851},(_,i)=>({id:`store-${i}`,store_code:`CODE${i}`,store_name:`Store ${i}`,state:i===850?'KA':'TN',status:'Active'}));
function fixture({empty=false}={}) {
  const batches=[],rpcCalls=[],aopReads=[];
  const client={
    from(table) {
      if(table==='reliance_retail_store_master')return {
        select(){return this;},order(){return this;},
        async range(from,to){return {data:stores.slice(from,to+1)};},
      };
      if(table==='retail_attendance_aop_versions')return {
        select(){return this;},order(){return this;},is(){return this;},lte(){return this;},
        in(_column,ids){aopReads.push(ids);return this;},
        async range(){return {data:[]};},
      };
      assert.equal(table,'retail_employee_daily_attendance');
      let ids;
      return {
        select(){return this;},
        in(column,values){assert.equal(column,'retail_store_id');assert.ok(values.length>0&&values.length<=100);ids=values;batches.push(values);return this;},
        is(column,value){assert.equal(column,'superseded_at');assert.equal(value,null);return this;},
        order(column,options){assert.equal(column,'attendance_date');assert.equal(options.ascending,false);return this;},
        async limit(n){assert.equal(n,1);return {data:empty?[]:[{attendance_date:ids.includes('store-850')?'2026-10-30':'2026-10-29'}]};},
      };
    },
    async rpc(name,args){assert.equal(name,'rpc_retail_attendance_report_source');rpcCalls.push(args);return {data:{attendance:[],aop:[],latest_date:null}};},
  };
  return {client,batches,rpcCalls,aopReads};
}
test('default period stays in the current month and retains all 851 authorized stores',async()=>{
 const f=fixture(),report=await retailAttendanceReport(f.client,admin);
 assert.equal(report.requested_cutoff,indiaToday());assert.equal(report.cutoff,indiaToday());
 assert.equal(f.batches.length,0);assert.equal(f.rpcCalls[0].p_store_ids.length,851);
 assert.equal(f.rpcCalls[0].p_from,indiaToday().slice(0,7)+'-01');
 if(indiaToday()>='2026-12-01')assert.deepEqual(f.aopReads.flat(),f.rpcCalls[0].p_store_ids);
});
test('default period excludes stores outside the selected state',async()=>{
 const f=fixture();await retailAttendanceReport(f.client,admin,{state:'TN'});
 assert.equal(f.rpcCalls[0].p_store_ids.length,850);assert.equal(f.rpcCalls[0].p_store_ids.includes('store-850'),false);
 if(indiaToday()>='2026-12-01')assert.deepEqual(f.aopReads.flat(),f.rpcCalls[0].p_store_ids);
});
test('explicit dates and an empty month never fall back to a prior month',async()=>{
 const f=fixture({empty:true});const report=await retailAttendanceReport(f.client,admin,{cutoff:'2026-11-30'});
 assert.equal(report.cutoff,'2026-11-30');assert.equal(report.attendance_cutoff,null);assert.equal(f.batches.length,0);
});

test('uploaded cutoff ignores future, previous-month and superseded records and counts zero-credit uploads',()=>{
  const row=(attendance_date,extra={})=>({attendance_date,class:'HK',credit:0,...extra});
  assert.equal(uploadedAttendanceCutoff([row('2026-11-29'),row('2026-11-30',{superseded_at:'2026-11-30T00:00:00Z'}),row('2026-12-01')],'2026-11-30'),'2026-11-29');
  assert.equal(uploadedAttendanceCutoff([row('2026-11-30')],'2026-12-01',['HK','MEPC'],'2026-12-02'),null);
  assert.equal(uploadedAttendanceCutoff([row('2026-12-01')],'2026-12-02',['HK','MEPC'],'2026-12-02'),'2026-12-01');
});
test('MTD reporting clips targets to the uploaded date but daily selection is preserved',async()=>{
  const f=fixture();
  f.client.rpc=async()=>({data:{attendance:[{retail_store_id:'store-0',attendance_date:'2026-10-29',class:'HK',credit:0}],aop:[],latest_date:'2026-10-29'}});
  const report=await retailAttendanceReport(f.client,admin,{cutoff:'2026-10-30'});
  assert.equal(report.cutoff,'2026-10-29');
  assert.equal(report.requested_cutoff,'2026-10-30');
  const daily=await retailAttendanceReport(f.client,admin,{cutoff:'2026-10-30',view:'daily'});
  assert.equal(daily.cutoff,'2026-10-30');
});
