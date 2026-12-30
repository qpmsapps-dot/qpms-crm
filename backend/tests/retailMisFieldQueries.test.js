import test from 'node:test';
import assert from 'node:assert/strict';
import {listRetailMisFieldStores,listRetailMisOwnTravel} from '../services/retailMisFieldQueries.js';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const contract={identity:{employee_code:'MIS1',role:'MIS_MEPC'},permissions:['site_visit.create','travel.claim.view_own'],assignments:[{role:'MIS_MEPC',module:'retail_mis_field',configuration:{workspace:'retail_mis_field',states:['AP-1']}}]};
function client(dataset,observe=[]){
 return {from(table){
   const calls=[],chain={then(resolve){observe.push({table,calls});resolve({data:dataset[table]||[],error:null});}};
   for(const method of ['select','eq','in','gte','lte','order','limit','range','or'])chain[method]=(...args)=>{calls.push([method,...args]);return chain;};
   return chain;
 }};
}
const row={id:id(1),store_code:'A1',store_name:'Store A',state:'AP-1',status:'Active',latitude:13,longitude:80,gps_accuracy:8,location_status:'READY'};
test('canonical store query always assigned state, active, server-shaped, capped',async()=>{
 const obs=[],r=await listRetailMisFieldStores(client({reliance_retail_store_master:[row]},obs),contract,{q:' A1 ',limit:'10',offset:'0'});
 assert.deepEqual(obs[0].calls.find(x=>x[0]==='in'),['in','state',['AP-1']]);
 assert.deepEqual(obs[0].calls.find(x=>x[0]==='eq'),['eq','status','Active']);
 assert.equal(r.stores[0].store_source,'RELIANCE_RETAIL');assert.equal(r.stores[0].business,'Reliance Retail');
 assert.equal(r.has_more,false);assert.equal(r.stores.length,1);
});
test('no caller-supplied state, noninteger/range misuse, foreign or inactive result rejected',async()=>{
 await assert.rejects(listRetailMisFieldStores(client({}),contract,{state:'AP-2'}),/unsupported_query/);
 await assert.rejects(listRetailMisFieldStores(client({}),contract,{limit:'1000'}),/invalid_pagination/);
 for(const patch of [{state:'AP-2'},{status:'Inactive'},{id:'bad'}])await assert.rejects(listRetailMisFieldStores(client({reliance_retail_store_master:[{...row,...patch}]}),contract),/scope_unverified/);
});
test('no activation/permission, no access',async()=>{
 await assert.rejects(listRetailMisFieldStores(client({}),{...contract,permissions:[]}),/mobile_access_denied/);
 await assert.rejects(listRetailMisOwnTravel(client({}),{...contract,assignments:[]},{from:'2026-12-01',to:'2026-12-31'}),/mobile_access_denied/);
});
const duty={id:id(2),employee_code:'MIS1',fo_user_id:'MIS1',attendance_date:'2026-12-28',status:'Completed',travel_mode:'bike',total_approved_km:'12.40',total_route_km:null,petrol_amount:'49.60'};
const claim={id:id(3),attendance_id:id(2),employee_code:'MIS1',fo_user_id:'MIS1',travel_mode:'bus',fare_amount:'30.00',status:'submitted'};
test('own payable history uses only existing amounts, parent scoped and unknown distinct from zero',async()=>{
 const obs=[],r=await listRetailMisOwnTravel(client({fo_attendance:[duty],fo_travel_expense_claims:[claim]},obs),contract,{from:'2026-12-01',to:'2026-12-31'});
 assert.deepEqual(obs[0].calls.filter(x=>x[0]==='eq'),[['eq','fo_user_id','MIS1'],['eq','employee_code','MIS1']]);
 assert.deepEqual(obs[1].calls.find(x=>x[0]==='in'),['in','attendance_id',[id(2)]]);
 assert.equal(r.rows[0].total_approved_km,12.4);assert.equal(r.monthly_summary[0].petrol_amount,49.6);assert.equal(r.rows[0].total_route_km,null);
 assert.equal(r.monthly_summary[0].unknown_route_km,1);assert.equal(r.claims[0].status,'submitted');assert.equal(r.monthly_summary[0].fare_amount,30);
});
test('claims of foreign owner/wrong parent, invalid range and forged employee input denied',async()=>{
 for(const patch of [{employee_code:'OTHER'},{attendance_id:id(4)}])await assert.rejects(listRetailMisOwnTravel(client({fo_attendance:[duty],fo_travel_expense_claims:[{...claim,...patch}]}),contract,{from:'2026-12-01',to:'2026-12-31'}),/travel_scope_unverified/);
 await assert.rejects(listRetailMisOwnTravel(client({}),contract,{from:'2026-12-01',to:'2027-01-02'}),/invalid_date_range/);
 await assert.rejects(listRetailMisOwnTravel(client({}),contract,{from:'2026-12-01',to:'2026-12-31',employee_code:'OTHER'}),/unsupported_query/);
});
