import {assertRetailMis,RETAIL_MIS_STATES,retailMisState} from '../shared/retailMisAccess.js';
import {indiaToday,reportingState,STATE_OPTIONS} from '../shared/retailAttendance.js';
import {retailAttendanceReport} from './retailAttendanceService.js';
import {retailHkCleaningReport} from './retailHkCleaningReadService.js';
import {retailMisReport,centralManpowerReport} from './retailMisService.js';
import {mepcMaintenanceReport} from './retailOperationsService.js';
import {moduleReportRange} from './retailModuleReportService.js';
import {submittedCleaningReport} from '../shared/retailModuleReports.js';
import {thermographyReport} from '../shared/retailOperations.js';
const fail=(statusCode,message)=>Object.assign(Error(message),{statusCode});
export function centralStandardProfile(profile,access,module='dashboard'){
 if(profile?.role!=='CENTRAL_MIS'||access?.role!=='CENTRAL_MIS'||profile.is_active!==true||!profile.auth_user_id||access.active!==true||
 !Array.isArray(access.states)||RETAIL_MIS_STATES.some(state=>!access.states.includes(state))||access.states.some(state=>!RETAIL_MIS_STATES.includes(state)))throw fail(403,'Active verified all-state Central MIS assignment required.');
 assertRetailMis(access,module);
 return {...profile,_retailMis:access,_retailMisModule:'imports'};
}
export async function centralAttendance(client,profile,access,input={}){
 const p=centralStandardProfile(profile,access,'attendance-hk');assertRetailMis(access,'attendance-mepc');assertRetailMis(access,'imports');
 const report=await retailAttendanceReport(client,p,input);
 return {...report,can_upload:access.read_only!==true};
}
export async function centralDashboard(client,profile,access,input={}){
 centralStandardProfile(profile,access);
 const range=moduleReportRange(input);
 if(range.from!==range.to.slice(0,7)+'-01'||range.to>indiaToday())throw fail(400,'Select a reporting period within one month.');
 const inventory=await retailMisReport(client,profile,access,'stores',range);
 if(inventory.complete!==true||!Array.isArray(inventory.stores)||inventory.stores.some(s=>!s.id||!access.states.includes(retailMisState(s.state))))throw fail(503,'Authorized store inventory unavailable.');
 const stores=inventory.stores,ids=new Set(stores.map(s=>s.id));
 const unavailable=()=>({status:'unavailable',reason:'Authorized data unavailable. Refresh to retry.'});
 const read=async work=>{try{return await work();}catch{return unavailable();}};
 const [attendance,cleaning,soft,technical,maintenance,thermography]=await Promise.all([
  read(async()=>{const r=await centralAttendance(client,profile,access,{cutoff:range.to,view:'mtd'});return {status:'ready',rows:r.states,total:r.total,attendance_cutoff:r.attendance_cutoff,requested_cutoff:r.requested_cutoff,aop_scope_note:r.aop_scope_note};}),
  read(async()=>{const r=await retailHkCleaningReport(client,profile,access,range);if(r.complete!==true)throw fail(503,'Cleaning incomplete.');return {status:'ready',rows:r.summary.rows,stores:r.summary.stores,schedule_available:r.summary.schedule_available,identity_exceptions:r.exceptions.length,submitted_reports:submittedCleaningReport({stores:r.stores,deep_cleaning:r.submissions},range)};}),
  ...['training-hk','training-mepc'].map(module=>read(async()=>{const r=await retailMisReport(client,profile,access,module,range);if(!Array.isArray(r.rows)||r.counts?.completed_sessions!==r.rows.length||r.rows.some(row=>!ids.has(row.retail_store_id)||!access.states.includes(retailMisState(row.state))))throw fail(503,'Training scope mismatch.');return {status:'ready',rows:STATE_OPTIONS.map(state=>({state,completed:r.rows.filter(s=>reportingState(s.state)===state).length})),identity_exceptions:0};})),
  read(async()=>await mepcMaintenanceReport(client,profile,access,{month:range.from.slice(0,7),to:range.to})),
  read(async()=>{const r=await retailMisReport(client,profile,access,'thermography',range);if(r.complete!==true||!Array.isArray(r.rows)||r.rows.some(row=>!ids.has(row.retail_store_id)))throw fail(503,'Thermography scope mismatch.');return {status:'ready',rows:thermographyReport({stores,thermography:r.rows,events:[],today:indiaToday()},range.from.slice(0,7)).states};}),
 ]);
 return {...range,updated_at:new Date().toISOString(),stores:stores.map(({id,store_code,store_name,state})=>({id,store_code,store_name,state})),modules:{attendance,cleaning,soft,technical,cm:maintenance.modules?.cm||unavailable(),pm:maintenance.modules?.pm||unavailable(),thermography},historical_ifms:null,reported_maintenance:Array.isArray(maintenance.reported_maintenance)?maintenance.reported_maintenance:[],...(Array.isArray(maintenance.store_matched_maintenance)&&maintenance.store_matched_maintenance.length?{store_matched_maintenance:maintenance.store_matched_maintenance}:{})};
}
export async function centralManpowerHistory(client,profile,access,input={}){
 centralStandardProfile(profile,access);
 if(!['manpower_vacancy','shortage'].includes(input.module))throw fail(403,'Only Retail manpower history is authorized.');
 const page=Math.max(1,Math.trunc(Number(input.page)||1)),limit=Math.max(1,Math.min(500,Math.trunc(Number(input.limit)||25)));
 const month=input.month||'2026-10';
 const report=month==='2026-10'?await centralManpowerReport(client,access,{state:input.state}):{rows:[]};
 const search=String(input.q||'').trim().toUpperCase();
 const rows=report.rows.filter(r=>r.record_type===input.module&&(!search||String(r.store_code||'').toUpperCase().includes(search))).map(r=>({id:r.id,module:r.record_type,reporting_state:r.state,store_code:r.store_code,record_date:r.record_date,status:r.status,data:{vacant_count:r.vacant_count,total_shortage:r.total_shortage},source_class:'EXCEL_REPORTED_HISTORICAL_UNVERIFIED'}));
 return {module:input.module,month,rows:rows.slice((page-1)*limit,page*limit),total:rows.length,page,limit,source:'EXCEL_REPORTED_HISTORICAL_UNVERIFIED'};
}
