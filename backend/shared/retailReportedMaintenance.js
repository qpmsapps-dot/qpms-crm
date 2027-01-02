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

// The state-level client annexure uses the established reporting buckets;
// TN+PY is the TN aggregate, never a grant to view individual PY records.
export function reportedMaintenanceMisStates({profile,access,stores,selectedState,store}){
 if(store||!['MIS_MEPC','CENTRAL_MIS'].includes(profile?.role)||profile.role!==access?.role||
   profile.is_active!==true||String(profile.status||'').toUpperCase()!=='ACTIVE'||
   profile.web_access_enabled===false||access.active!==true||!Array.isArray(access.states)||!Array.isArray(stores))return [];
 const assigned=new Set(access.states.map(s=>String(s).toUpperCase()));
 if(profile.role==='CENTRAL_MIS'&&!['TN','PY','KA','KL','TG','AP-1','AP-2'].every(state=>assigned.has(state)))return [];
 const present=new Set(stores.map(s=>String(s.state).toUpperCase()));
 const selected=selectedState?String(selectedState).toUpperCase():null;
 if(selected==='PY')return []; // A PY-only filter cannot reveal the combined TN/PY figure.
 return MAINTENANCE_REPORT_STATES.filter(state=>{
  const keys=state==='KN'?['KA','KN']:[state];
  return keys.some(k=>assigned.has(k))&&keys.some(k=>present.has(k))&&(!selected||keys.includes(selected));
 });
}

export const STORE_MATCHED_PM_LABEL='Store-code matched PM · vendor unverified · not for billing';
// Separate relation and response property: never replace vendor-confirmed annexures.
export async function readStoreMatchedMaintenance(client,range,states){
 if(!states?.length||!range?.from||!range?.to||range.from.slice(0,7)!==range.to.slice(0,7))return [];
 try{
  const {data,error}=await client.from('retail_maintenance_store_matched_status')
   .select('reporting_state,kind,reported_on,received_on,reported_percentage,completed_tasks,pending_tasks,total_tasks,distinct_stores,source_label')
   .in('reporting_state',states).gte('reported_on',range.from).lte('reported_on',range.to).order('reported_on',{ascending:false}).limit(400);
  if(error)return [];
  return latestReportedMaintenance(data,range,states).filter(r=>r.kind==='PM'&&r.source_label===STORE_MATCHED_PM_LABEL);
 }catch{return [];}
}
