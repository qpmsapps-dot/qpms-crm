import test from 'node:test';
import assert from 'node:assert/strict';
import {reportedMaintenanceScope,readReportedMaintenance,withReportedMaintenance,formatReportedMaintenance} from '../src/utils/retailReportedMaintenanceView.js';
test('only admin December TN or all-state scope may show external reference',()=>{
 const scope={maintenance:true,mepcMis:false,admin:true,month:'2026-12',state:'',store:''};
 assert.equal(reportedMaintenanceScope(scope),true);
 assert.equal(reportedMaintenanceScope({...scope,state:'TN'}),true);
 for(const bad of [{admin:false},{mepcMis:true},{maintenance:false},{month:'2026-11'},{state:'KL'},{store:'store1'}])assert.equal(reportedMaintenanceScope({...scope,...bad}),false);
});
test('external PM 99.04% stays separate from recorded 39/154 and total',()=>{
 const range={from:'2026-12-01',to:'2026-12-31'},reference={reporting_state:'TN',kind:'PM',reported_on:'2026-12-30',reported_percentage:'99.04'};
 const rows=readReportedMaintenance({...range,reported_maintenance:[reference,{...reference,reporting_state:'KL'}]},range);
 assert.deepEqual(rows,[reference]);
 assert.deepEqual(readReportedMaintenance({...range,to:'2026-12-29',reported_maintenance:[reference]},range),[]);
 const summary={rows:[{state:'TN',completed:39,scheduled:154,percentage:25.3},{state:'KL',completed:0}],total:{completed:41,scheduled:998,percentage:4.1}};
 const result=withReportedMaintenance(summary,reference);
 assert.equal(result.rows[0].reportedPercentage,'99.04');
 assert.equal(result.rows[0].percentage,25.3);
 assert.equal(result.rows[0].completed,39);
 assert.equal(result.rows[1].reportedPercentage,undefined);
 assert.equal(result.total,summary.total);
 assert.equal(summary.rows[0].reportedPercentage,undefined);
 assert.equal(formatReportedMaintenance('99.04'),'99.04%');
 assert.equal(formatReportedMaintenance('99.00'),'99%');
});
