import {reportingState} from './retailAttendance.js';
export const MAINTENANCE_REPORT_STATES=['TN','KN','KL','AP-1','AP-2','TG'];
// Reference-only client task counts. Never feed into canonical store counts.
export function reportedMaintenanceStates({isAdmin,profile,stores}){
 if(!isAdmin||profile?.is_active!==true||String(profile.status||'').toUpperCase()!=='ACTIVE'||!Array.isArray(stores))return [];
 const geography=new Set(stores.map(s=>String(s.state).toUpperCase()));
 const grants=Array.isArray(profile._retailRoleStates)?new Set(profile._retailRoleStates):null;
 const covered=state=>state==='TN'?geography.has('TN')&&geography.has('PY')&&(!grants||grants.has('TN')&&grants.has('PY')):
  [...geography].some(s=>reportingState(s)===state)&&(!grants||[...grants].some(s=>reportingState(s)===state));
 return MAINTENANCE_REPORT_STATES.filter(covered);
}
export const mayReadReportedMaintenance=scope=>reportedMaintenanceStates(scope).length>0;
export function latestReportedMaintenance(rows,range,states=MAINTENANCE_REPORT_STATES){
 const seen=new Set();
 return (Array.isArray(rows)?rows:[]).filter(row=>{
  if(!states.includes(row.reporting_state)||!['CM','PM'].includes(row.kind)||row.reported_on<range.from||row.reported_on>range.to)return false;
  const key=row.reporting_state+':'+row.kind;
  if(seen.has(key))return false;
  seen.add(key);return true;
 });
}
