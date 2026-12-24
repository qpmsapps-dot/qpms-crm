import test from 'node:test';import assert from 'node:assert/strict';import express from 'express';
import {normalizedFaultStoreCode,scopeFaultTickets,filterScopedFaultTickets,scopedFaultTrackerReport} from '../services/faultTrackerStoreScope.js';
import {reportingState} from '../shared/retailAttendance.js';
import {RETAIL_FAULT_STAGES,RETAIL_FAULT_VENDOR_STAGES,summarizeDisappearedFaultTickets} from '../shared/retailFaultWorkflow.js';
import {scopedFaultExportRows} from '../../src/utils/faultTrackerExport.js';
const stateCode=v=>reportingState(v).replace(/^AP-/,'AP');
const master=[{id:'a',store_code:'SL81',state:'TN',status:'Active'},{id:'b',store_code:'K001',state:'KA',status:'Active'},{id:'c',store_code:'IN0',state:'TN',status:'Inactive'},{id:'d',store_code:'P001',state:'PY',status:'Active'}];
const source=[['t1',' sl81 ','KN'],['t2','SL81','TN'],['t3','K001','KN'],['t4','IN0','TN'],['t5','UNKNOWN','TN'],['t6','','TN'],['t7','SL81','TN'],['t8','P001','PY']].map(([id,store_code,state_code],i)=>({id,store_code,state_code,store_name:'Same imported name',ticket_no:id==='t5'?'EXCLUDED-TICKET':id,is_active:id!=='t7',stage:i%2?'Completed':'Pending',ageing_days:i+1,supervisor_name:i%2?'Second':'First',created_at_source:`2026-10-${String(i+1).padStart(2,'0')}T00:00:00Z`,import_batch_id:'batch'}));
const admin={id:'admin',role:'Admin',state:'TN',is_active:true,status:'Active'};
const authorization={readAll:true,isAdmin:true,stateCode};
test('inactive Store Master history is explicit, state-scoped and read only',async()=>{
 const rows=scopeFaultTickets(source,master,{...authorization,includeInactiveStores:true,allowedStates:['TN']}).tickets;
 assert.ok(rows.some(r=>r.id==='t4'));assert.ok(!rows.some(r=>r.id==='t3'));
 const report=await scopedFaultTrackerReport(fixture(),admin,{include_inactive_stores:'true'},authorization);
 assert.equal(report.tickets.find(r=>r.id==='t4').can_update,false);
 assert.equal(scopeFaultTickets(source,master,authorization).tickets.some(r=>r.id==='t4'),false);
});
function fixture(stores=master,tickets=source,batches=null,reads=[]){const tables={reliance_retail_store_master:stores,fault_tracker_tickets:tickets,fault_tracker_import_batches:batches||[{id:'batch',original_file_name:'Source.xlsx',imported_at:'2026-10-31',ticket_count:tickets.length,metadata:{excluded_private_detail:'must not leak'}}],access_modules:[]};return {rpc:async(name,args)=>({data:tickets.filter(t=>args.p_tickets.includes(t.id)).map(t=>({id:t.id,stage:t.stage,remarks:t.remarks,updated_at:t.updated_at,verified_updates:[]}))}),from(table){let values=[...(tables[table]||[])],start=0,end=Infinity;const q={select(){return q;},eq(k,v){values=values.filter(r=>r[k]===v);return q;},in(k,vs){values=values.filter(r=>vs.includes(r[k]));return q;},order(){return q;},limit(n){end=n-1;return q;},range(a,b){start=a;end=b;return q;},maybeSingle(){return Promise.resolve({data:values[0]||null});},then(resolve,reject){reads.push(table);return Promise.resolve({data:values.slice(start,end+1)}).then(resolve,reject);}};return q;}};}
test('strict normalized Store Code eligibility ignores names and imported states and preserves every source row',()=>{
 const before=JSON.stringify(source),result=scopeFaultTickets(source,master,authorization);
 assert.equal(normalizedFaultStoreCode(' sl81 '),'SL81');assert.notEqual(normalizedFaultStoreCode('0012'),normalizedFaultStoreCode('12'));
 assert.deepEqual(result.tickets.map(t=>t.id),['t1','t2','t3','t8']);
 assert.equal(result.tickets[0].operational_state_code,'TN','Canonical state determines reporting; source state does not determine eligibility');
 assert.deepEqual(result.reconciliation,{imported_tickets:8,matched_in_scope_tickets:4,excluded_tickets:4,unmatched_store_codes:['UNKNOWN','[MISSING STORE CODE]']});
 assert.equal(JSON.stringify(source),before);
 assert.equal(scopeFaultTickets(source,[...master,{...master[0],id:'duplicate',store_code:' sl81 '}],authorization).tickets.some(t=>t.canonical_store_code==='SL81'),false);
});
test('state and explicit store scopes intersect without broadening TN into source PY or mixing grants',()=>{
 const result=scopeFaultTickets(source,master,{readAll:false,profileState:'TN',stateCode});
 assert.deepEqual(result.tickets.map(t=>t.id),['t1','t2']);assert.equal(Object.hasOwn(result,'reconciliation'),false);
 assert.deepEqual(scopeFaultTickets(source,master,{...authorization,grants:[{states:['TN'],stores:['b'],all:false}]}).tickets,[]);
 assert.deepEqual(scopeFaultTickets(source,master,{...authorization,grants:[{states:['KA'],stores:['b'],all:false}]}).tickets.map(t=>t.id),['t3']);
 assert.throws(()=>scopeFaultTickets(source,master,{readAll:false,profileState:'',stateCode}),e=>e.statusCode===403);
});
test('Retail Branch Head scope overrides all-state Fault Tracker defaults and protects direct record lookup',()=>{
 const tn=scopeFaultTickets(source,master,{...authorization,allowedStates:['TN','PY']});
 assert.deepEqual(tn.tickets.map(t=>t.id),['t1','t2','t8']);
 assert.equal(tn.tickets.some(t=>t.canonical_store_code==='K001'),false);
 const ka=scopeFaultTickets(source,master,{...authorization,allowedStates:['KA']});
 assert.deepEqual(ka.tickets.map(t=>t.id),['t3']);
 const apMaster=[...master,{id:'ap1',store_code:'AP100',state:'AP-1',status:'Active'},
  {id:'ap2',store_code:'AP200',state:'AP-2',status:'Active'}];
 const apSource=[...source,{...source[0],id:'ap-one',store_code:'AP100'},
  {...source[0],id:'ap-two',store_code:'AP200'}];
 assert.deepEqual(scopeFaultTickets(apSource,apMaster,{...authorization,
  allowedStates:['AP-1','AP-2']}).tickets.map(t=>t.id),['ap-one','ap-two']);
 assert.throws(()=>scopeFaultTickets(source,master,{...authorization,allowedStates:[]}),
  e=>e.statusCode===403);
});
test('search, state, store, supervisor, date, detail and pagination never recover excluded tickets',async()=>{
 const client=fixture(),mis={...admin,role:'MIS'};
 const read=input=>scopedFaultTrackerReport(client,mis,input,{readAll:false,isAdmin:false,stateCode});
 for(const input of [{ticket_id:'t5'},{id:'t3'},{ticket_no:'EXCLUDED-TICKET'}])await assert.rejects(()=>read(input),e=>e.statusCode===404);
 for(const input of [{search:'EXCLUDED-TICKET'},{store_code:'UNKNOWN'},{state:'KN'}])assert.deepEqual((await read(input)).tickets,[]);
 const page=await read({page:'2',limit:'1',isAdmin:'true'});assert.equal(page.total,2);assert.equal(page.tickets.length,1);assert.equal(Object.hasOwn(page,'reconciliation'),false);assert.equal(Object.hasOwn(page.import_batch,'metadata'),false);assert.equal(page.import_batch.ticket_count,2);
 assert.deepEqual((await read({supervisor:'Second',date_from:'2026-10-02',date_to:'2026-10-02'})).tickets.map(t=>t.id),['t2']);
 const eligible=scopeFaultTickets(source,master,authorization).tickets;
 assert.equal(filterScopedFaultTickets(eligible,{store_code:'sl81'},stateCode).length,2);
 const exportRows=scopedFaultExportRows(eligible.map(t=>({ticketNumber:t.ticket_no,storeId:t.canonical_store_code,storeName:t.store_name,groupedState:t.operational_state_code,ifmsStage:t.stage,ageingDays:t.ageing_days})));
 assert.equal(exportRows.length,5);assert.equal(JSON.stringify(exportRows).includes('EXCLUDED-TICKET'),false);
});
test('Master pagination includes eligible stores beyond 500 and 1000 rows without oversized ID URLs',async()=>{
 const stores=Array.from({length:1201},(_,i)=>({id:`store-${i}`,store_code:`CODE${i}`,state:'TN',status:'Active'}));
 const client=fixture(stores,[{...source[0],id:'last',store_code:'code1200'}]);
 const result=await scopedFaultTrackerReport(client,admin,{},authorization);assert.equal(result.tickets.length,1);assert.equal(result.tickets[0].canonical_store_id,'store-1200');
});
test('HTTP boundary requires an authenticated profile and excluded direct URLs/details disclose no rows',async()=>{
 const app=express();app.get('/tickets',async(req,res)=>{if(req.get('authorization')!=='Bearer local-fixture')return res.status(401).json({});try{res.json(await scopedFaultTrackerReport(fixture(),{...admin,role:'MIS'},req.query,{readAll:false,isAdmin:false,stateCode}));}catch(e){res.status(e.statusCode||500).json({message:e.message});}});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{const base=`http://127.0.0.1:${server.address().port}`;assert.equal((await fetch(base+'/tickets')).status,401);assert.equal((await fetch(base+'/tickets?ticket_id=t5',{headers:{authorization:'Bearer local-fixture'}})).status,404);assert.equal((await fetch(base+'/tickets/t5',{headers:{authorization:'Bearer local-fixture'}})).status,404);const r=await(await fetch(base+'/tickets?search=EXCLUDED-TICKET',{headers:{authorization:'Bearer local-fixture'}})).json();assert.equal(r.total,0);assert.equal(Object.hasOwn(r,'reconciliation'),false);}
 finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});

test('latest pending dump calculates closed count and call categories without leaking another state',async()=>{
 const old={id:'previous',source_name:'Reliance Retail IFMS',original_file_name:'Corrective Pending Ticket Report 28 October 2026.xlsx',imported_at:'2026-10-28T12:00:00Z',ticket_count:3};
 const current={id:'latest',source_name:'Reliance Retail IFMS',original_file_name:'Corrective Pending Ticket Report 02 November 2026.xlsx',imported_at:'2026-11-02T12:00:00Z',ticket_count:2};
 const ticket=(batch,store,number,category)=>({
  id:batch+number,store_code:store,ticket_no:number,category,
  import_batch_id:batch,is_active:true,stage:'Pending'
 });
 const db=fixture(master,[
  ticket('previous','SL81','T-1','HVAC'),
  ticket('previous','SL81','T-2','Housekeeping'),
  ticket('previous','K001','T-3','Pest Control'),
  ticket('latest','SL81','T-2','Housekeeping'),
  ticket('latest','K001','T-4','Lighting'),
 ],[current,old]);
 const all=await scopedFaultTrackerReport(db,admin,{},authorization);
 assert.equal(all.closed_since_previous.count,2);
 assert.deepEqual(all.closed_since_previous.by_state,[{state:'KN',count:1},{state:'TN',count:1}]);
 assert.equal(all.closed_since_previous.basis,'inferred_missing_from_latest_pending_snapshot');
 assert.deepEqual(all.closed_since_previous.by_category,[{category:'HVAC',count:1},{category:'Pest Control',count:1}]);
 assert.equal(all.closed_since_previous.previous_file,old.original_file_name);
 const tn=await scopedFaultTrackerReport(db,{...admin,role:'MIS'},{},{readAll:false,isAdmin:false,stateCode});
 assert.equal(tn.closed_since_previous.count,1);
 assert.deepEqual(tn.closed_since_previous.by_state,[{state:'TN',count:1}]);
 assert.deepEqual(tn.closed_since_previous.by_category,[{category:'HVAC',count:1}]);
 assert.deepEqual(tn.tickets.map(row=>row.ticket_no),['T-2']);
});
test('cannot infer closures across different IFMS dump families',async()=>{
 const current={id:'latest',source_name:'Reliance Retail IFMS',original_file_name:'Corrective Pending Ticket Report.xlsx',imported_at:'2026-11-02T12:00:00Z',ticket_count:1};
 const other={id:'prior',source_name:'Reliance Retail IFMS',original_file_name:'Overall Pending Ticket Report.xlsx',imported_at:'2026-10-28T12:00:00Z',ticket_count:2};
 const db=fixture(master,[
  {...source[0],id:'before',ticket_no:'T1',import_batch_id:'prior'},
  {...source[1],id:'after',ticket_no:'T2',import_batch_id:'latest'}
 ],[current,other]);
 const report=await scopedFaultTrackerReport(db,admin,{},authorization);
 assert.equal(report.closed_since_previous,null);
});

test('four vendor statuses append without changing the established ten or implying completion',()=>{
 assert.deepEqual(RETAIL_FAULT_VENDOR_STAGES,['CAMC','OEM','MEPC','IOT']);
 assert.equal(RETAIL_FAULT_STAGES.length,17);
 assert.deepEqual(RETAIL_FAULT_STAGES.slice(10,14),RETAIL_FAULT_VENDOR_STAGES);
 assert.equal(RETAIL_FAULT_STAGES[9],'Set Off Pending');
 assert.deepEqual(RETAIL_FAULT_STAGES.slice(14),['Pest Control','HK','Work Completed - Call Yet to Close']);
});
test('disappeared-ticket comparison groups by canonical scoped state, deduplicates keys and never mutates sources',()=>{
 const previous=[
  {store_code:' SL81 ',ticket_no:' A-1 ',operational_state_code:'TN',category:'HVAC'},
  {store_code:'sl81',ticket_no:'a-1',operational_state_code:'TN',category:'HVAC'},
  {store_code:'K001',ticket_no:'B-2',operational_state_code:'KN',category:'Mechanical'},
  {store_code:'P001',ticket_no:'C-3',operational_state_code:'TN',category:'Electrical'},
  {store_code:'UNKNOWN',ticket_no:'X-4',operational_state_code:'TN'},
 ];
 const current=[{store_code:'P001',ticket_no:'C-3'}];
 const allowed=scopeFaultTickets(previous,master,authorization).tickets;
 const result=summarizeDisappearedFaultTickets(allowed,scopeFaultTickets(current,master,authorization).tickets);
 assert.equal(result.count,2);
 assert.deepEqual(result.by_state,[{state:'KN',count:1},{state:'TN',count:1}]);
 assert.deepEqual(result.by_category,[{category:'HVAC',count:1},{category:'Mechanical',count:1}]);
 assert.equal(previous.length,5);
});


test('latest state snapshots fetch remaining batches once, retaining canonical scope and ticket order',async()=>{
 const mk=(id,states,at)=>({id,source_name:'Reliance Retail IFMS',uploaded_by_role:'MIS_MEPC',metadata:{mepc_scoped_states:states},imported_at:at});
 const batches=[mk('latest',['TN'],'2026-12-23'),mk('ka',['KA'],'2026-12-22'),mk('py',['PY'],'2026-12-21'),{id:'base',source_name:'Reliance Retail IFMS',imported_at:'2026-12-20'}];
 const ticket=(id,store,batch)=>({...source[0],id,ticket_no:id,store_code:store,import_batch_id:batch});
 const tickets=[ticket('old-tn','SL81','base'),ticket('old-ka','K001','base'),ticket('new-tn','SL81','latest'),ticket('out-of-scope','K001','latest'),ticket('new-ka','K001','ka'),ticket('new-py','P001','py')];
 const reads=[];
 const report=await scopedFaultTrackerReport(fixture(master,tickets,batches,reads),admin,{},authorization);
 assert.deepEqual(report.tickets.map(t=>t.id),['new-tn','new-ka','new-py']);
 assert.equal(reads.filter(t=>t==='fault_tracker_tickets').length,2); // latest + one IN for 3 distinct snapshots; formerly 4
 assert.equal(report.import_batch.original_file_name,'Latest state-scoped snapshots');
 const tn=await scopedFaultTrackerReport(fixture(master,tickets,batches),{...admin,role:'MIS'},{},{readAll:false,isAdmin:false,stateCode});
 assert.deepEqual(tn.tickets.map(t=>t.id),['new-tn']);
});
