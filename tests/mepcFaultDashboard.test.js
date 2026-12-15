import test from 'node:test';
import assert from 'node:assert/strict';
import {mepcFaultDashboardRows} from '../src/utils/mepcFaultDashboard.js';
const access={active:true,role:'MIS_MEPC',states:['AP-1']};
const stores=[{state:'AP-1',store_code:'001',status:'Active'},{state:'AP-2',store_code:'002',status:'Active'},
 {state:'AP-1',store_code:'003',status:'Inactive'},{state:'AP-1',store_code:'004',status:'Active'},
 {state:'AP-2',store_code:'004',status:'Active'}];
const ticket={id:'id',updated_at:'version',is_active:true,can_update:true};
const report={complete:true,stores,rows:stores.map((s,i)=>({...ticket,id:String(i),store_code:s.store_code,state_code:'AP2',raw_row:{hidden:'not exported'}}))};
test('canonical stores separate AP-1 from AP-2 and exclude ambiguous or inactive stores',()=>{
 const result=mepcFaultDashboardRows(report,access);
 assert.deepEqual(result.states,['AP1']);
 assert.deepEqual(result.rows.map(r=>[r.id,r.canonical_store_code,r.operational_state_code,r.raw_row]),[['0','001','AP1',undefined]]);
 assert.equal(result.rows[0].can_update,true);
});
test('read-only and unverified rows never receive update controls',()=>{
 assert.equal(mepcFaultDashboardRows({...report,read_only:true},access).rows[0].can_update,false);
 assert.equal(mepcFaultDashboardRows({...report,rows:[{...report.rows[0],can_update:false}]},access).rows[0].can_update,false);
 assert.throws(()=>mepcFaultDashboardRows(report,{...access,active:false}));
 assert.throws(()=>mepcFaultDashboardRows({...report,complete:false},access));
});
