import test from 'node:test';
import assert from 'node:assert/strict';
import {reportedMaintenanceScope,readReportedMaintenance,withReportedMaintenance,formatReportedMaintenance,clientMaintenanceTaskTotals,readStoreMatchedPM,selectMaintenanceBasis} from '../src/utils/retailReportedMaintenanceView.js';
test('authorized Admin or MEPC/Central MIS state scope can show client reference',()=>{
 const scope={maintenance:true,mepcMis:false,admin:true,month:'2026-12',state:'',store:''};
 assert.equal(reportedMaintenanceScope(scope),true);
 assert.equal(reportedMaintenanceScope({...scope,state:'TN'}),true);
 assert.equal(reportedMaintenanceScope({...scope,month:'2027-01',state:'KL'}),true);
 assert.equal(reportedMaintenanceScope({...scope,admin:false,mepcMis:true,role:'MIS_MEPC',state:'KA'}),true);
 assert.equal(reportedMaintenanceScope({...scope,admin:false,mepcMis:true,role:'MIS_MEPC',state:'PY'}),false);
 assert.equal(reportedMaintenanceScope({...scope,admin:false,mepcMis:true,role:'CENTRAL_MIS',state:'KL'}),true);
 for(const bad of [{admin:false},{maintenance:false},{month:'bad'},{state:'XX'},{store:'store1'}])assert.equal(reportedMaintenanceScope({...scope,...bad}),false);
});
test('external PM 99.04% stays separate from recorded 39/154 and total',()=>{
 const range={from:'2026-12-01',to:'2026-12-31'},reference={reporting_state:'TN',kind:'PM',reported_on:'2026-12-30',reported_percentage:'99.04',completed_tasks:2579,pending_tasks:25,total_tasks:2604};
 const rows=readReportedMaintenance({...range,reported_maintenance:[reference,{...reference,reporting_state:'KL'}]},range);
 assert.deepEqual(rows,[reference,{...reference,reporting_state:'KL'}]);
 assert.deepEqual(readReportedMaintenance({...range,to:'2026-12-29',reported_maintenance:[reference]},range),[]);
 const summary={rows:[{state:'TN',completed:39,scheduled:154,percentage:25.3},{state:'KL',completed:0}],total:{completed:41,scheduled:998,percentage:4.1}};
 const result=withReportedMaintenance(summary,[reference]);
 assert.equal(result.rows[0].percentage,99.04);
 assert.equal(result.rows[0].completed,2579);
 assert.equal(result.rows[0].scheduled,2604);
 assert.equal(result.rows[0].pending,25);
 assert.equal(result.rows[0].basis,'Client-reported tasks');
 assert.equal(result.rows[1],summary.rows[1]);
 assert.equal(result.total.completed,41);
 assert.equal(result.total.scheduled,998);
 assert.equal(result.total.label,'Recorded calls total');
 assert.equal(summary.rows[0].completed,39);
 const cm=withReportedMaintenance(summary,[{reporting_state:'TN',kind:'CM',reported_percentage:'99.00',completed_tasks:null,pending_tasks:null,total_tasks:null}]);
 assert.equal(cm.rows[0].percentage,99);
 assert.equal(cm.rows[0].completed,null);
 assert.equal(cm.rows[0].scheduled,null);
 assert.equal(cm.rows[0].pending,null);
 assert.equal(formatReportedMaintenance('99.04'),'99.04%');
 assert.equal(formatReportedMaintenance('99.00'),'99%');
});

test('all imported task rows total on same basis, partial remains recorded calls',()=>{const summary={rows:[{state:'TN'},{state:'KL'}],total:{scheduled:9,completed:2}};const rows=[{reporting_state:'TN',total_tasks:10,completed_tasks:9,pending_tasks:1,reported_percentage:90},{reporting_state:'KL',total_tasks:5,completed_tasks:3,pending_tasks:2,reported_percentage:60}];const full=withReportedMaintenance(summary,rows);assert.equal(full.total.scheduled,15);assert.equal(full.total.completed,12);assert.equal(full.total.percentage,80);assert.equal(withReportedMaintenance(summary,rows.slice(0,1)).total.scheduled,9);});

test('dashboard aggregates counted imports only, never recorded store counts',()=>{
 const rows=[
  {reporting_state:'TN',kind:'CM',reported_on:'2026-12-31',completed_tasks:1468,pending_tasks:6,total_tasks:1474},
  {reporting_state:'KL',kind:'CM',reported_on:'2026-12-16',completed_tasks:1084,pending_tasks:114,total_tasks:1198},
  {reporting_state:'TN',kind:'PM',reported_on:'2026-12-30',completed_tasks:2579,pending_tasks:25,total_tasks:2604},
  {reporting_state:'KL',kind:'PM',reported_on:'2026-12-31',completed_tasks:1945,pending_tasks:25,total_tasks:1970},
  {reporting_state:'TG',kind:'CM',reported_on:'2026-12-31',reported_percentage:99,completed_tasks:null,pending_tasks:null,total_tasks:null},
 ];
 const cm=clientMaintenanceTaskTotals(rows,'CM'),pm=clientMaintenanceTaskTotals(rows,'PM');
 assert.deepEqual(cm.counted,['TN','KL']);assert.equal(cm.total,2672);assert.equal(cm.completed,2552);assert.equal(cm.pending,120);assert.equal(cm.percentage,95.51);
 assert.deepEqual(pm.counted,['TN','KL']);assert.equal(pm.total,4574);assert.equal(pm.completed,4524);assert.equal(pm.pending,50);assert.equal(pm.percentage,98.91);
 assert.equal(cm.states.TN.percentage,99.59);assert.equal(pm.states.KL.percentage,98.73);
 const tn=clientMaintenanceTaskTotals(rows.filter(r=>r.reporting_state==='TN'),'PM');
 assert.equal(tn.percentage,99.04);assert.equal(tn.completed,2579);
 assert.equal(clientMaintenanceTaskTotals(rows.filter(r=>r.reporting_state==='TG'),'CM'),null);
 assert.equal(clientMaintenanceTaskTotals([], 'PM'),null);
});
test('dashboard never sums duplicate, invalid or fraction-only client reports',()=>{
 const newest={reporting_state:'TN',kind:'CM',reported_on:'2026-12-31',completed_tasks:9,pending_tasks:1,total_tasks:10};
 const older={...newest,reported_on:'2026-12-01',completed_tasks:1,pending_tasks:9};
 assert.equal(clientMaintenanceTaskTotals([newest,older],'CM').total,10);
 assert.equal(clientMaintenanceTaskTotals([older,newest],'CM').completed,9);
 for(const bad of [{...newest,total_tasks:0},{...newest,pending_tasks:2},{...newest,completed_tasks:null},{...newest,completed_tasks:''},{...newest,completed_tasks:9.5},{...newest,reporting_state:'UNKNOWN'}])
  assert.equal(clientMaintenanceTaskTotals([bad],'CM'),null);
});

test('national store match is isolated from verified QPMS PM counts and CM remains intact',()=>{
 const range={from:'2026-12-01',to:'2026-12-31'},label='Store-code matched PM · vendor unverified · not for billing';
 const matched=[['TN',1774,19],['KN',4877,152],['KL',1700,24],['AP-1',1248,29],['AP-2',2739,77],['TG',1776,0]].map(([reporting_state,completed_tasks,pending_tasks])=>({reporting_state,kind:'PM',reported_on:range.to,completed_tasks,pending_tasks,total_tasks:completed_tasks+pending_tasks,reported_percentage:Math.round(completed_tasks*10000/(completed_tasks+pending_tasks))/100,source_label:label}));
 const verified=[{reporting_state:'TN',kind:'PM',reported_on:range.to,completed_tasks:2579,pending_tasks:25,total_tasks:2604},{reporting_state:'TN',kind:'CM',reported_on:range.to,completed_tasks:1468,pending_tasks:6,total_tasks:1474}];
 const valid=readStoreMatchedPM({...range,store_matched_maintenance:[...matched,{...matched[0],kind:'CM'},{...matched[0],source_label:'Verified'}]},range);
 assert.equal(valid.length,6);
 const chosen=selectMaintenanceBasis(verified,valid,true);
 const pm=clientMaintenanceTaskTotals(chosen,'PM');
 assert.deepEqual([pm.completed,pm.pending,pm.total,pm.percentage,pm.counted.length],[14114,301,14415,97.91,6]);
 assert.equal(clientMaintenanceTaskTotals(chosen,'CM').completed,1468);
 assert.equal(clientMaintenanceTaskTotals(selectMaintenanceBasis(verified,valid,false),'PM').completed,2579);
 assert.deepEqual(selectMaintenanceBasis(verified,[],true),verified);
 const summary={rows:matched.map(r=>({state:r.reporting_state})),total:{}};
 assert.equal(withReportedMaintenance(summary,valid).total.label,'Store-matched total (vendor unverified)');
 assert.equal(readStoreMatchedPM({...range,store_matched_maintenance:[{...matched[0],pending_tasks:999}]},range).length,0);
 assert.equal(readStoreMatchedPM({...range,to:'2026-12-30',store_matched_maintenance:matched},{...range,to:'2026-12-30'}).length,0);
});
