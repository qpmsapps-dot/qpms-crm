import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEndDayReportAudit } from '../services/foEndDayReportAudit.js';
import { endDayKmEvidenceRows, endDayKmExcelRows } from '../../src/utils/endDayKmEvidence.js';

const a={id:'a',employee_code:'TEST',fo_user_id:'test-user',login_time:'2026-12-01T02:57:00.000Z',logout_time:'2026-12-01T14:41:24.000Z',total_approved_km:54.66,actual_travel_km:46.28,petrol_amount:218.64};
const point=(id,ts,lat,lng,accuracy=15,other={})=>({id,attendance_id:'a',fo_user_id:'test-user',employee_code:'TEST',source:'mobile',captured_at:ts,logged_at:ts,latitude:lat,longitude:lng,accuracy,is_mocked:false,...other});
const rows=[
 point('1','2026-12-01T12:12:58.000Z',15.1001000,73.1001000,50),
 point('2','2026-12-01T12:13:09.000Z',15.1002646,73.1001501,42.72),
 point('3','2026-12-01T14:41:19.000Z',15.2132679,73.0854802,56.10),
 point('4','2026-12-01T14:41:31.000Z',15.2132680,73.0854791,10),
 point('5','2026-12-01T14:41:21.000Z',12,77,10,{attendance_id:'wrong'}),
 point('6','2026-12-01T14:41:22.000Z',12,77,10,{is_mocked:true}),
];
const original={attendance:a,visits:[{check_in_time:'2026-12-01T10:29:00Z',check_out_time:'2026-12-01T12:12:57Z'}],rows};
const credit=(added, type='start_to_first_checkin', snap=54.66) => ({applied_to_attendance:true,added_km:added,amount:added*4,evidence:{type,accepted_gps_km:49.09,reconstructed_gap_km:5.57,payable_km:snap,flags:['ROUTE_DETOUR'],review_flags:['ROUTE_DETOUR']}});
test('last observed fix beyond accuracy limit is shown separately, never a payable endpoint',()=>{
 const before=JSON.stringify(original);
 const out=buildEndDayReportAudit(original,[credit(54.66)]);
 assert.equal(out.last_recognized_gps.latitude,15.2132679);
 assert.equal(out.last_recognized_gps.accuracy_m,56.1);
 assert.equal(out.last_qualified_gps.latitude,15.1002646);
 assert.equal(out.last_qualified_gps.accuracy_m,42.72);
 assert.equal(out.final_receipt_count,0);
 assert.equal(out.final_receipt_added_km,null);
 assert.equal(out.all_receipt_added_km,54.66);
 assert.ok(out.observed_gps_km!==null && out.observed_gps_km<0.1);
 assert.equal(JSON.stringify(original),before);
});
test('late receipt sums only credit increments, not repeated full snapshots',()=>{
 const snap={attendance:a,visits:[],rows};
 const out=buildEndDayReportAudit(snap,[credit(134.75,'full_day_no_site',134.75),credit(5.51,'full_day_no_site',140.26),{...credit(999),applied_to_attendance:false}]);
 assert.equal(out.all_receipt_added_km,140.26);
 assert.equal(out.final_receipt_added_km,140.26);
 assert.equal(out.final_receipt_snapshot_km,140.26);
 assert.equal(out.receipt_count,2);
 assert.equal(out.journey_type,'full_day_no_site');
});
test('sparse, missing and cross-attendance data cannot generate a final distance',()=>{
 const out=buildEndDayReportAudit({...original,rows:[rows[2],rows[3],rows[4],rows[5]]});
 assert.equal(out.observed_gps_km,null);
 assert.equal(out.last_qualified_gps,null);
 assert.equal(out.final_receipt_added_km,null);
 const active=buildEndDayReportAudit({...original,attendance:{...a,logout_time:null}});
 assert.equal(active,null);
});
test('plausible large gaps are not counted as observed GPS segments',()=>{
 const out=buildEndDayReportAudit({...original,rows:[point('g1','2026-12-01T12:15:00Z',15.1,73.1),point('g2','2026-12-01T13:15:00Z',15.22,73.09)]});
 assert.equal(out.observed_gps_km,null);
 assert.equal(out.unresolved_gaps,1);
});
test('web and Excel show unknown final leg and distinguish actual credit sums',()=>{
 const audit=buildEndDayReportAudit(original,[credit(54.66)]);
 const row={row_type:'end_day',attendance_id:'a',attendance_date:'2026-12-01',day_recorded_payable_km:54.66,day_gps_audit_km:46.28,day_recorded_petrol_amount:218.64,end_day_report_audit:audit,end_day_final_leg:{status:'skipped',km:null,reason:'missing_leg_coordinates'}};
 const dataset={site_visit_summary:[{row_type:'start_day'},row]};
 const [view]=endDayKmEvidenceRows(dataset);
 assert.equal(view.finalCalculatedKm,'Not verified');
 assert.equal(view.finalPostedKm,'No final credit receipt');
 assert.equal(view.deltaKm,'8.38');
 assert.equal(view.receiptResidualKm,'0.00');
 assert.match(view.quality,/Low\/unknown accuracy/);
 assert.equal(endDayKmExcelRows(dataset)[0]['Final calculated KM'],'Not verified');
});

test('missing end-day report audit is not converted into a zero',()=>{
 const [row]=endDayKmEvidenceRows({site_visit_summary:[{row_type:'end_day',attendance_id:'a',day_recorded_payable_km:100,day_gps_audit_km:60}]});
 assert.equal(row.observedKm,'Not verified');
 assert.equal(row.finalCalculatedKm,'Not verified');
 assert.equal(row.receiptPostedKm,'Not verified');
 assert.equal(row.deltaKm,'40.00');
});

test('new evidence does not change attendance or reimbursement totals', async () => {
 const { buildEmployeeRangeDataset, kolkataPeriodBounds } = await import('../services/employeeRangeReportService.js');
 const attendance={...a,attendance_date:'2026-12-01',status:'Completed',travel_mode:'bike',rate_per_km:4,payable_km_allowed:true};
 const inputs={employee:{employee_code:'TEST'},period:kolkataPeriodBounds('2026-12-01','2026-12-01'),visits:[],travelLegs:[],expenseClaims:[]};
 const plain=buildEmployeeRangeDataset({...inputs,attendances:[attendance]});
 const enriched=buildEmployeeRangeDataset({...inputs,attendances:[{...attendance,metadata:{end_day_report_audit:buildEndDayReportAudit(original,[credit(54.66)])}}]});
 assert.deepEqual(enriched.period_summary,plain.period_summary);
 assert.deepEqual(enriched.daily_summary,plain.daily_summary);
 assert.equal(enriched.site_visit_summary.find(r=>r.row_type==='end_day').end_day_report_audit.all_receipt_added_km,54.66);
});

test('stored audit metadata is stripped when report evidence is disabled', async () => {
 const { attachEffectiveEndEvidence } = await import('../services/foKmReportEvidenceService.js');
 const attendance={...a,metadata:{end_day_report_audit:{last_recognized_gps:{latitude:15}},preserved:'yes'}};
 await attachEffectiveEndEvidence({from(){throw new Error('no reads expected')}},[attendance],{KM_INCREMENTAL_REPORTING_ENABLED:'false'},{includeEndDayAudit:false});
 assert.deepEqual(attendance.metadata,{preserved:'yes'});
});

test('employee/state authorization precedes new role-restricted evidence selection', async () => {
 const { readFile } = await import('node:fs/promises');
 const source=await readFile(new URL('../services/employeeRangeReportService.js',import.meta.url),'utf8');
 assert.ok(source.indexOf('await resolveAuthorizedEmployee(client, actor, employeeIdentifier)')<source.indexOf('const includeEndDayAudit'));
 assert.match(source,/const includeEndDayAudit = \['admin','developer','qpms admin','qpmsadmin','it admin','management it admin','md'\]\.includes\(technicalRole\)/);
});


test('full-duty measured GPS and receipt-source totals distinguish recorded and estimated travel',()=>{
 const first={...credit(20),evidence:{source:'GPS_BASED',type:'start_to_first_checkin',accepted_gps_km:15,reconstructed_gap_km:5}};
 const second={...credit(3),evidence:{source:'GOOGLE_ROUTE_FALLBACK',type:'last_checkout_to_end_day'}};
 const third={...credit(2),evidence:{source:'GPS_ROUTE_SUPPORTED'}};
 const manual={...credit(1),evidence:{type:'checkout_exception_approval'}};
 const audit=buildEndDayReportAudit(original,[first,second,third,manual,{...credit(999),applied_to_attendance:false}]);
 assert.ok(audit.full_day_observed_gps_km!==null);
 assert.deepEqual(audit.credit_source_totals,{gps_based:20,route_supported:2,google_fallback:3,manual_other:1});
 assert.equal(audit.all_receipt_added_km,26);
 const data={site_visit_summary:[{row_type:'end_day',attendance_id:'a',attendance_date:'2026-12-01',end_day_report_audit:audit,day_recorded_payable_km:26}]};
 const view=endDayKmEvidenceRows(data)[0];
 assert.equal(view.googleFallbackCreditKm,'3.00');
 assert.equal(view.gpsBasedCreditKm,'20.00');
 assert.equal(endDayKmExcelRows(data)[0]['Google fallback credit KM'],'3.00');
});
