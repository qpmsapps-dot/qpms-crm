import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mayReadReportedMaintenance,latestReportedMaintenance,reportedMaintenanceStates} from '../shared/retailReportedMaintenance.js';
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
