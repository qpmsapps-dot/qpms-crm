import test from 'node:test';
import assert from 'node:assert/strict';
import {reportedMaintenanceScope,readReportedMaintenance,withReportedMaintenance,formatReportedMaintenance} from '../src/utils/retailReportedMaintenanceView.js';
test('only admin state scope may show client reference in any month',()=>{
 const scope={maintenance:true,mepcMis:false,admin:true,month:'2026-12',state:'',store:''};
 assert.equal(reportedMaintenanceScope(scope),true);
 assert.equal(reportedMaintenanceScope({...scope,state:'TN'}),true);
 assert.equal(reportedMaintenanceScope({...scope,month:'2027-01',state:'KL'}),true);
 for(const bad of [{admin:false},{mepcMis:true},{maintenance:false},{month:'bad'},{state:'XX'},{store:'store1'}])assert.equal(reportedMaintenanceScope({...scope,...bad}),false);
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
