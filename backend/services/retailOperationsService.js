import {isRetailSouthHead} from '../shared/retailSouthHeadAccess.js';
import {assertRetailMis,retailMisState} from '../shared/retailMisAccess.js';
import {retailMisReport,misRpc} from './retailMisService.js';
import {assertRetailAccess,retailAccess} from './relianceRetailManagementService.js';
import {reportedMaintenanceStates,reportedMaintenanceMisStates,latestReportedMaintenance,readStoreMatchedMaintenance} from '../shared/retailReportedMaintenance.js';
import {indiaToday,validDate,reportingState} from '../shared/retailAttendance.js';
import {operationMonth,maintenanceReport,thermographyReport} from '../shared/retailOperations.js';

const fail=(statusCode,message)=>Object.assign(Error(message),{statusCode});
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function access(profile,kind) {
  assertRetailAccess(profile,kind==='maintenance'?'cmpm':'thermography');
  if(profile.is_active!==true||String(profile.status||'Active').toUpperCase()!=='ACTIVE')throw fail(403,'Active authorized Retail profile required.');
}
async function rpc(client,name,args) {
  const {data,error}=await client.rpc(name,args);
  if(error){
    if(['PGRST202','42P01','42883'].includes(error.code))throw fail(503,'Operational workflow database setup awaits authorized release. Totals are unavailable.');
    if(error.code==='42501')throw fail(403,error.message);
    if(['23505','40001'].includes(error.code))throw fail(409,error.message);
    if(error.code==='22023')throw fail(400,error.message);
    throw fail(503,'Operational report unavailable. No save or reporting result can be confirmed.');
  }
  return data;
}
export async function retailOperationsSource(client,profile,kind,input={}) {
  access(profile,kind);const month=input.month||indiaToday().slice(0,7);
  let first;try{first=operationMonth(month);}catch(e){throw fail(400,e.message);}
  const source=await rpc(client,'rpc_retail_operations_snapshot',{p_actor:profile.id,p_month:first});
  if(input.store&&!source.stores.some(s=>s.id===input.store))throw fail(403,'Store is outside the authorized scope.');
  return {source,month};
}
export async function retailOperationsReport(client,profile,kind,input={}) {
  const {source,month}=await retailOperationsSource(client,profile,kind,input);
  if(kind!=='maintenance')return thermographyReport(source,month,input);
  const report=maintenanceReport(source,month,input);
  // Read the lightweight saved client snapshots from the same authorized store scope.
  // Never make the user wait for the unrelated full Retail dashboard.
  const first=operationMonth(month),last=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10);
  const today=indiaToday(),through=input.client_report_through|| (last<today?last:today);
  let states=reportedMaintenanceStates({isAdmin:retailAccess({...profile,business:''}).allowed||(isRetailSouthHead(profile)&&Array.isArray(profile._retailRoleStates)&&profile._retailRoleStates.length>0),profile,stores:source.stores});
  if(input.state)states=states.filter(state=>state===reportingState(input.state));
  const reference=async()=>{
   if(input.store||!states.length||through<first||through>last||through>today)return [];
   try{validDate(through);const {data,error}=await client.from('retail_maintenance_reported_status')
     .select('reporting_state,kind,reported_on,received_on,reported_percentage,completed_tasks,pending_tasks,total_tasks,distinct_stores,source_label')
     .in('reporting_state',states).gte('reported_on',first).lte('reported_on',through).order('reported_on',{ascending:false}).limit(400);
    if(error)throw error;return latestReportedMaintenance(data,{from:first,to:through},states);
   }catch{return [];}
  };
  const matched=(!input.store&&states.length&&through>=first&&through<=last&&through<=today)?readStoreMatchedMaintenance(client,{from:first,to:through},states):[];
  const [decorated,references,store_matched_maintenance]=await Promise.all([decorateMaintenanceConfirmations(client,report,month),reference(),matched]);
  return {...decorated,reported_maintenance:references,...(store_matched_maintenance.length?{store_matched_maintenance}:{}),client_report_from:first,client_report_through:through};
}
async function decorateMaintenanceConfirmations(client,report,month){
  if(month!=='2026-12')return report;
  // Read only after the existing provider has checked access and returned the
  // authorized store cohort. Never use the submitted list to expand the cohort.
  const cm=report.modules.cm;
  let data;
  try{
    const result=await client.from('retail_december_2026_cm_team_confirmations')
      .select('retail_store_id,confirmed_as_of').limit(1000);
    if(result.error||!Array.isArray(result.data))throw Error('Team confirmation lookup unavailable');
    data=result.data;
  }catch{
    cm.team_confirmation_available=false;
    return report;
  }
  const scoped=new Set(cm.stores.map(store=>store.id));
  const dates=new Map(data.filter(row=>scoped.has(row.retail_store_id)&&row.confirmed_as_of==='2026-12-15')
    .map(row=>[row.retail_store_id,row.confirmed_as_of]));
  cm.team_confirmation_available=true;
  for(const store of cm.stores)store.team_confirmed_as_of=dates.get(store.id)??null;
  const counts=new Map();
  for(const store of cm.stores)if(store.team_confirmed_as_of)counts.set(store.reporting_state,(counts.get(store.reporting_state)||0)+1);
  for(const row of cm.rows)row.team_confirmed=counts.get(row.state)||0;
  cm.total.team_confirmed=dates.size;
  return report;
}
export async function completeRetailMaintenance(client,profile,input) {
  access(profile,'maintenance');
  if(!uuid(input.store_id)||!uuid(input.request_id))throw fail(400,'Select an authorized store and provide a request ID.');
  if(!['CM','PM'].includes(input.kind))throw fail(400,'Select CM or PM.');
  let first;try{first=operationMonth(input.month);}catch(e){throw fail(400,e.message);}
  return rpc(client,'rpc_retail_maintenance_complete',{p_actor:profile.id,p_store:input.store_id,p_kind:input.kind,p_month:first,p_request:input.request_id});
}
export async function commandRetailThermography(client,profile,input) {
  access(profile,'thermography');
  if(!uuid(input.request_id)||!['Scheduled','Completed','Client Approved'].includes(input.status))throw fail(400,'Valid status and request ID required.');
  if(input.status==='Scheduled'){
    if(!uuid(input.store_id))throw fail(400,'Select an authorized store.');
    try{validDate(input.scheduled_date);}catch{throw fail(400,'Select a valid scheduled date.');}
  }else if(!uuid(input.id)||!Number.isInteger(input.revision)||input.revision<1)throw fail(400,'Inspection and current revision required.');
  return rpc(client,'rpc_retail_thermography_command',{p_actor:profile.id,p_action:input.status,p_store:input.store_id||null,p_record:input.id||null,p_scheduled:input.scheduled_date||null,p_revision:input.revision??null,p_request:input.request_id});
}

export async function mepcMaintenanceReport(client,profile,access,input={}){
 if(!['MIS_MEPC','CENTRAL_MIS'].includes(profile.role)||access.role!==profile.role)throw fail(403,'MEPC MIS assignment required.');
 assertRetailMis(access,'maintenance');
 const month=input.month||indiaToday().slice(0,7),first=operationMonth(month),
  last=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10);
 const state=input.state?retailMisState(input.state):null;
 if(input.state&&!state)throw fail(400,'Select a valid state.');
 if(state)assertRetailMis(access,'maintenance',state);
 const cutoff=profile.role==='CENTRAL_MIS'&&input.to&&input.to>=first&&input.to<=last?input.to:last;
 const source=await retailMisReport(client,profile,access,'maintenance',{from:first,to:cutoff,state:state||undefined});
 const states=new Set(access.states.map(retailMisState)),ids=new Set(source.stores?.map(s=>s.id));
 if(source.complete!==true||!Array.isArray(source.stores)||!source.stores.every(s=>states.has(retailMisState(s.state)))||
   !Array.isArray(source.rows)||!source.rows.every(r=>ids.has(r.retail_store_id)))throw fail(503,'Authorized CM/PM report unavailable.');
 if(input.store&&!ids.has(input.store))throw fail(403,'Store is outside assigned state.');
 const calls=source.rows,events=[];
 for(let i=0;i<calls.length;i+=100){
  const result=await client.from('reliance_retail_management_audit').select('id,entity_id,action,actor_profile_id,created_at,before_state,after_state')
   .eq('entity_type','retail_maintenance').in('entity_id',calls.slice(i,i+100).map(c=>c.id)).limit(1000);
  if(result.error||!Array.isArray(result.data)||result.data.length===1000)throw fail(503,'CM/PM audit unavailable.');
  events.push(...result.data);
 }
 const report=maintenanceReport({today:indiaToday(),stores:source.stores.map(s=>({...s,can_save:s.status==='Active'&&access.read_only!==true})),calls,events},month,{store:input.store});
 const allowedReporting=new Set(access.states.map(s=>s==='KA'?'KN':s==='PY'?'TN':s));
 for(const kind of ['cm','pm'])report.modules[kind].rows=report.modules[kind].rows.filter(r=>allowedReporting.has(r.state));
 const today=indiaToday(),through=input.client_report_through|| (profile.role==='CENTRAL_MIS'&&input.to?cutoff:last<today?last:today);
 const refStates=reportedMaintenanceMisStates({profile,access,stores:source.stores,selectedState:state,store:input.store});
 const references=async()=>{
  if(!refStates.length||through<first||through>last||through>today)return [];
  try{validDate(through);const {data,error}=await client.from('retail_maintenance_reported_status')
   .select('reporting_state,kind,reported_on,received_on,reported_percentage,completed_tasks,pending_tasks,total_tasks,distinct_stores,source_label')
   .in('reporting_state',refStates).gte('reported_on',first).lte('reported_on',through).order('reported_on',{ascending:false}).limit(400);
   if(error)throw error;
   return latestReportedMaintenance(data,{from:first,to:through},refStates);
  }catch{return [];}
 };
 const matched=(refStates.length&&through>=first&&through<=last&&through<=today)?readStoreMatchedMaintenance(client,{from:first,to:through},refStates):[];
 const [decorated,refs,store_matched_maintenance]=await Promise.all([decorateMaintenanceConfirmations(client,report,month),references(),matched]);
 return {...decorated,available_states:access.states,reported_maintenance:refs,...(store_matched_maintenance.length?{store_matched_maintenance}:{}),client_report_from:first,client_report_through:through};
}
export async function mepcMaintenanceComplete(client,profile,access,input){
 if(!['MIS_MEPC','CENTRAL_MIS'].includes(profile.role)||access.role!==profile.role||access.read_only===true)throw fail(403,'MEPC MIS editor required.');
 assertRetailMis(access,'maintenance');
 if(!uuid(input.store_id)||!uuid(input.request_id)||!['CM','PM'].includes(input.kind))throw fail(400,'Select an authorized store and call kind.');
 return misRpc(client,'rpc_retail_mis_command',{p_actor:profile.id,p_module:'maintenance',p_action:'COMPLETE',p_data:{store_id:input.store_id,request_id:input.request_id,kind:input.kind,month:operationMonth(input.month),reason:'MEPC MIS recorded call completion'}});
}
