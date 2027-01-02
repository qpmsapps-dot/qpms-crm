import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mayReadReportedMaintenance,latestReportedMaintenance,reportedMaintenanceStates,reportedMaintenanceMisStates,readStoreMatchedMaintenance,STORE_MATCHED_PM_LABEL} from '../shared/retailReportedMaintenance.js';
const profile={is_active:true,status:'Active'},stores=[{state:'TN'},{state:'PY'}];
test('only active admin with complete region scope',()=>{
 assert.equal(mayReadReportedMaintenance({isAdmin:true,profile,stores}),true);
 for(const bad of [{isAdmin:false},{profile:{...profile,is_active:false}},{profile:{...profile,_retailRoleStates:['TN']}},{stores:[stores[0]]}]){
 assert.equal(mayReadReportedMaintenance({isAdmin:true,profile,stores,...bad}),false);
 }
});
test('latest only, exact reporting date and region',()=>{
 const rows=[{kind:'CM',reporting_state:'TN',reported_on:'2026-12-28'},{kind:'PM',reporting_state:'TN',reported_on:'2026-12-27'},{kind:'PM',reporting_state:'TN',reported_on:'2026-12-26'},{kind:'PM',reporting_state:'KA',reported_on:'2026-12-27'}];
 assert.deepEqual(latestReportedMaintenance(rows,{from:'2026-12-01',to:'2026-12-28'}),rows.slice(0,2));
 assert.deepEqual(latestReportedMaintenance(rows,{from:'2026-12-01',to:'2026-12-27'}),[rows[1]]);
 assert.deepEqual(latestReportedMaintenance(rows,{from:'2026-11-01',to:'2026-11-30'}),[]);
});

test('state references only for authorized geography',()=>{assert.deepEqual(reportedMaintenanceStates({isAdmin:true,profile,stores:[{state:'KA'},{state:'KL'},{state:'TN'}]}),['KN','KL']);assert.deepEqual(reportedMaintenanceStates({isAdmin:true,profile:{...profile,_retailRoleStates:['KL']},stores:[{state:'KA'},{state:'KL'}]}),['KL']);});

test('MIS client report scope follows assigned state and role, never individual store or PY-only filter',()=>{
 const p={role:'MIS_MEPC',status:'Active',is_active:true,web_access_enabled:true};
 const x={profile:p,access:{active:true,role:'MIS_MEPC',states:['KL','KA']},stores:[{state:'KL'},{state:'KA'},{state:'TN'}]};
 assert.deepEqual(reportedMaintenanceMisStates(x),['KN','KL']);
 assert.deepEqual(reportedMaintenanceMisStates({...x,selectedState:'KA'}),['KN']);
 assert.deepEqual(reportedMaintenanceMisStates({...x,selectedState:'TN'}),[]);
 assert.deepEqual(reportedMaintenanceMisStates({...x,store:'s'}),[]);
 assert.deepEqual(reportedMaintenanceMisStates({...x,profile:{...p,web_access_enabled:false}}),[]);
 assert.deepEqual(reportedMaintenanceMisStates({...x,profile:{...p,role:'MIS_HK'},access:{...x.access,role:'MIS_HK'}}),[]);
 assert.deepEqual(reportedMaintenanceMisStates({...x,access:{...x.access,active:false}}),[]);
 assert.deepEqual(reportedMaintenanceMisStates({...x,profile:{...p,role:'CENTRAL_MIS'},access:{...x.access,role:'CENTRAL_MIS'}}),[]);
 const tn={...x,access:{...x.access,states:['TN']},stores:[{state:'TN'}]};
 assert.deepEqual(reportedMaintenanceMisStates(tn),['TN']);
 assert.deepEqual(reportedMaintenanceMisStates({...tn,selectedState:'PY'}),[]);
 assert.deepEqual(reportedMaintenanceMisStates({...tn,access:{...tn.access,states:['PY']},stores:[{state:'PY'}]}),[]);
});
test('MIS CM/PM API reads only authorized source references and rejects cross-state requests',async()=>{
 const {mepcMaintenanceReport}=await import('../services/retailOperationsService.js');
 const profile={id:'kl-profile',role:'MIS_MEPC',is_active:true,status:'Active',web_access_enabled:true};
 const access={role:'MIS_MEPC',active:true,states:['KL']},month='2026-12',date='2026-12-16';
 const stores=[{id:'kl-store',state:'KL',status:'Active',store_code:'X',store_name:'KL'}];
 const row={reporting_state:'KL',kind:'CM',reported_on:date,reported_percentage:90.48,completed_tasks:1084,pending_tasks:114,total_tasks:1198,distinct_stores:74};
 let referenceReads=0;
 const client={rpc:async(name,args)=>{assert.equal(name,'rpc_retail_mis_report');assert.equal(args.p_actor,profile.id);return {data:{complete:true,stores,rows:[]}};},
  from(name){if(name==='retail_december_2026_cm_team_confirmations')return {select(){return this;},limit(){return Promise.resolve({data:[]});}};
   assert.equal(name,'retail_maintenance_reported_status');referenceReads++;const q={select(){return q;},in(k,s){assert.deepEqual(s,['KL']);return q;},gte(k,d){assert.equal(d,month+'-01');return q;},lte(k,d){assert.equal(d,date);return q;},order(){return q;},limit(){return Promise.resolve({data:[row,{...row,reporting_state:'TN'}]});}};return q;}};
 const report=await mepcMaintenanceReport(client,profile,access,{month,client_report_through:date});
 assert.deepEqual(report.reported_maintenance,[row]);assert.equal(report.client_report_through,date);
 assert.equal(report.modules.cm.rows[0].state,'KL');assert.equal(referenceReads,1);
 await mepcMaintenanceReport(client,profile,access,{month,client_report_through:date,store:'kl-store'});assert.equal(referenceReads,1);
 await assert.rejects(mepcMaintenanceReport(client,profile,access,{month,state:'TN',client_report_through:date}),{statusCode:403});
 const central=await mepcMaintenanceReport(client,{...profile,role:'CENTRAL_MIS'},{...access,role:'CENTRAL_MIS'},{month});assert.deepEqual(central.reported_maintenance,[]);assert.equal(referenceReads,1);
 await assert.rejects(mepcMaintenanceReport(client,{...profile,role:'MIS_OOS'},{...access,role:'MIS_OOS'},{month}),{statusCode:403});
});

test('Central MIS all-state grant can see all six client aggregates; state or store filters still apply',()=>{
 const states=['TN','PY','KA','KL','TG','AP-1','AP-2'];
 const profile={role:'CENTRAL_MIS',is_active:true,status:'Active',web_access_enabled:true};
 const access={role:'CENTRAL_MIS',active:true,states},stores=states.map(state=>({state}));
 assert.deepEqual(reportedMaintenanceMisStates({profile,access,stores}),['TN','KN','KL','AP-1','AP-2','TG']);
 assert.deepEqual(reportedMaintenanceMisStates({profile,access,stores,selectedState:'KL'}),['KL']);
 assert.deepEqual(reportedMaintenanceMisStates({profile,access,stores,selectedState:'PY'}),[]);
 assert.deepEqual(reportedMaintenanceMisStates({profile,access,stores,store:'some-store'}),[]);
 assert.deepEqual(reportedMaintenanceMisStates({profile,access:{...access,states:['KL']},stores}),[]);
});

test('store match reader cannot leak out-of-scope, wrong-date or non-PM rows',async()=>{
 const range={from:'2026-12-01',to:'2026-12-31'};
 const valid={kind:'PM',reporting_state:'KL',reported_on:range.to,source_label:STORE_MATCHED_PM_LABEL};
 let reads=0;
 const client={from(name){reads++;assert.equal(name,'retail_maintenance_store_matched_status');const q={select(){return q},in(k,s){assert.deepEqual(s,['KL']);return q},gte(k,v){assert.equal(v,range.from);return q},lte(k,v){assert.equal(v,range.to);return q},order(){return q},limit(){return Promise.resolve({data:[valid,{...valid,reporting_state:'TN'},{...valid,kind:'CM'},{...valid,reporting_state:'KN',source_label:'wrong'}]})}};return q}};
 assert.deepEqual(await readStoreMatchedMaintenance(client,range,['KL']),[valid]);
 assert.deepEqual(await readStoreMatchedMaintenance(client,range,[]),[]);
 assert.equal(reads,1);
 assert.deepEqual(await readStoreMatchedMaintenance({from(){throw Error('unavailable')}},range,['KL']),[]);
});
