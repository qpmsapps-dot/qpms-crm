import {isRetailSouthHead} from '../shared/retailSouthHeadAccess.js';
import {batchSignedUrls} from './batchSignedUrls.js';
import {unifiedSnapshot} from './retailUnifiedService.js';
import {assertRetailAccess,retailAccess} from './relianceRetailManagementService.js';
import {canonicalActivityStore,cleaningReport,completedTrainingReport,submittedCleaningReport} from '../shared/retailModuleReports.js';
import {resolveTrainingReadScope,RELIANCE_TRAINING_CLIENT_ID} from './trainingAccessService.js';
import {retailTrainingEnvelopeIds,applyRetailTrainingStoreScope,isWideRetailTrainingScope,retailTrainingStorePredicate,applyRetailTrainingStateScope} from './retailTrainingReadScopeService.js';
import {indiaToday,validDate,stateLabel,reportingState,storeKey} from '../shared/retailAttendance.js';
import {attendanceAccess} from './retailAttendanceService.js';
import {retailMonthlyAopSource} from './retailMonthlyAopSource.js';
import {uploadedAttendanceCutoff,authorizedAttendanceSummary} from '../shared/retailAttendanceReporting.js';
import {CLIENT_DEEP_CLEANING_BUCKET,buildClientDeepCleaningStoragePath,verifyClientDeepCleaningStorageObject} from './clientDeepCleaningService.js';
import {retailOperationsSource} from './retailOperationsService.js';
import {maintenanceReport,thermographyReport} from '../shared/retailOperations.js';
import {reportedMaintenanceStates,latestReportedMaintenance,readStoreMatchedMaintenance} from '../shared/retailReportedMaintenance.js';
import {linkedFoCleaningSource,linkedFoCleaningSources,signLinkedFoCleaningEvidence,signVerifiedFoCleaningSource,boundedCleaningReads,reportRead} from './retailCleaningFoLinkService.js';
const fail=(statusCode,message)=>Object.assign(Error(message),{statusCode});
export function moduleReportRange(input={}) {
 let to,from;try{to=validDate(input.to||indiaToday());from=validDate(input.from||to.slice(0,7)+'-01');}catch{throw fail(400,'Select valid reporting dates.');}
 if(to<from||(Date.parse(to)-Date.parse(from))/86400000>366)throw fail(400,'Select a reporting range up to 366 days.');
 return {from,to};
}
async function authorizedSnapshot(client,profile,range){
 try{return await reportRead('rpc_retail_unified_snapshot',()=>unifiedSnapshot(client,profile,range));}catch(e){
  if(['PGRST202','42P01','42883'].includes(e.code))throw Object.assign(fail(503,'Existing Retail reporting infrastructure awaits separate authorized database setup.'),{code:e.code,reportOperation:e.reportOperation,reportDurationMs:e.reportDurationMs});
  if(e.code==='42501')throw Object.assign(fail(403,'Verified Retail state/store permission required.'),{code:e.code,reportOperation:e.reportOperation,reportDurationMs:e.reportDurationMs});throw e;
 }
}
// Opt in only after the new service-only RPC passes parity and permission checks.
async function dashboardSnapshot(client,profile,range){
 if(process.env.RETAIL_LIGHTWEIGHT_DASHBOARD_ENABLED!=='true')return authorizedSnapshot(client,profile,range);
 try{
  return await reportRead('rpc_retail_dashboard_snapshot',async()=>{
   const {data,error}=await client.rpc('rpc_retail_dashboard_snapshot',{p_actor:profile.id,p_from:range.from,p_to:range.to});
   if(error)throw error;
   if(!data||!['stores','fos','attendance','aop','deep_cleaning','images'].every(key=>Array.isArray(data[key]))||!(data.schedules===null||Array.isArray(data.schedules)))throw fail(503,'Invalid lightweight dashboard response.');
   return data;
  });
 }catch(e){
  if(e.code==='42501')throw Object.assign(fail(403,'Verified Retail state/store permission required.'),{code:e.code});
  // Only a missing installation may fall back; permission and data failures must not.
  if(e.code==='PGRST202')return authorizedSnapshot(client,profile,range);
  throw e;
 }
}
export async function retailCleaningReport(client,profile,input={}) {
 assertRetailAccess(profile,'deepCleaning');
 if(profile.is_active===false||['INACTIVE','DISABLED'].includes(String(profile.status||'').toUpperCase()))throw fail(403,'Active Retail access required.');
 const range=moduleReportRange(input),original=await authorizedSnapshot(client,profile,range);
 return {...range,...await cleaningFromSnapshot(client,profile,original,range,input)};
}
async function includeVerifiedCleaningSources(client,snapshot,range){
 const existing=new Set((snapshot.deep_cleaning||[]).map(row=>row.id));
 const plans=(snapshot.schedules||[]).filter(plan=>plan.metadata?.verified_link_contract==='cleaning-match.manual.v2'&&!existing.has(plan.metadata.verified_submission_id));
 const ids=[...new Set(plans.map(plan=>plan.metadata.verified_submission_id))];
 if(ids.length>1000)throw fail(413,'Narrow the manual-link reporting range.');
 for(let start=0;start<ids.length;start+=100){
  const result=await client.from('client_deep_cleaning_submissions').select('id,business,schedule_id,retail_store_id,store_code,store_name,state,deep_cleaning_date,status,final_outcome,submitted_by_user_id,submitted_by_employee_code,submitted_at,metadata').in('id',ids.slice(start,start+100)).eq('status','submitted');
  if(result.error)throw result.error;
  for(const row of result.data||[]){
   if(plans.some(plan=>plan.retail_store_id===row.retail_store_id&&plan.metadata.verified_submission_id===row.id&&plan.metadata.verified_actual_date===row.deep_cleaning_date))snapshot.deep_cleaning.push({...row,linked_only:row.deep_cleaning_date<range.from||row.deep_cleaning_date>range.to});
  }
 }
 return snapshot;
}
async function cleaningFromSnapshot(client,profile,original,range,input={}) {
 const snapshot={...original,deep_cleaning:[...(original.deep_cleaning||[])],images:[...(original.images||[])]};
 await includeVerifiedCleaningSources(client,snapshot,range);
 // Names come only from the already-authorized Retail FO envelope; ambiguous
 // identities remain unrecorded rather than resolving against company-wide staff.
 snapshot.deep_cleaning=snapshot.deep_cleaning.map(row=>{
  const matches=(original.fos||[]).filter(fo=>fo.auth_user_id?fo.auth_user_id===row.submitted_by_user_id:fo.employee_code&&fo.employee_code===row.submitted_by_employee_code);
  return matches.length===1?{...row,fo_name:row.fo_name||matches[0].name||matches[0].full_name}:row;
 });
 snapshot.schedules=snapshot.schedules?.map(plan=>{
  const matches=(original.fos||[]).filter(fo=>fo.id===plan.assigned_fo_profile_id);
  return matches.length===1?{...plan,assigned_fo_name:matches[0].name||matches[0].full_name,assigned_fo_employee_code:matches[0].employee_code}:plan;
 })??snapshot.schedules;
 const linked=(snapshot.schedules||[]).filter(s=>s.metadata?.retail_fo_completion);
 if(linked.length>1000)throw fail(413,'Narrow the schedule reporting range.');
 const sources=await reportRead('rpc_retail_cleaning_link_source',()=>linkedFoCleaningSources(client,profile,linked));
 for(const source of sources){
  if(source){snapshot.deep_cleaning=[...(snapshot.deep_cleaning||[]),{...source,uploads:undefined}];snapshot.images=[...(snapshot.images||[]),...(source.uploads||[]).map(u=>({submission_id:source.id,photo_type:u.upload_role==='deep_cleaning_before'?'before':'after',uploaded:true}))];}
 }
 return {...range,...cleaningReport(snapshot,{state:input.state,store:input.store,...range}),stores:snapshot.stores.map(({id,store_code,store_name,state})=>({id,store_code,store_name,state}))};
}
async function cleaningEvidenceScope(client,profile,input={}) {
 // Recheck the authenticated actor's canonical state/store scope before signing anything.
 assertRetailAccess(profile,'deepCleaning');
 if(profile.is_active===false||['INACTIVE','DISABLED'].includes(String(profile.status||'').toUpperCase()))throw fail(403,'Active Retail access required.');
 const range=moduleReportRange(input),original=await authorizedSnapshot(client,profile,range);
 const snapshot=await includeVerifiedCleaningSources(client,{...original,deep_cleaning:[...(original.deep_cleaning||[])]},range);
 const report=cleaningReport(snapshot,{state:input.state,store:input.store,to:range.to});
 return {snapshot,report,range};
}
export async function retailCleaningEvidence(client,profile,id,input={}) {
 return cleaningEvidenceForScope(client,profile,id,input,await cleaningEvidenceScope(client,profile,input));
}
async function cleaningEvidenceForScope(client,profile,id,input,{snapshot,report,range},prefetched=null) {
 const submission=report.submissions.find(s=>s.id===id);
 if(!submission&&String(id).startsWith('fo:')){
  const schedule=report.schedules?.find(s=>s.metadata?.retail_fo_completion?.source_id===id.slice(3));
  if(!schedule)throw fail(403,'Submission is outside the authorized report scope.');
  const source=await reportRead('rpc_retail_cleaning_link_source',()=>linkedFoCleaningSource(client,profile,schedule.id));
  if(!source||source.id!==id||!cleaningReport({...snapshot,deep_cleaning:[source]},{state:input.state,store:input.store,to:range.to}).submissions.length)
   throw fail(403,'Submission is outside the authorized report scope.');
  return reportRead('legacy_cleaning_storage_evidence',()=>signVerifiedFoCleaningSource(client,source));
 }
 if(!submission)throw fail(403,'Submission is outside the authorized report scope.');
 if(submission.source_kind==='verified_fo_link')return signLinkedFoCleaningEvidence(client,profile,submission.schedule_id);
 const prefix=buildClientDeepCleaningStoragePath({submission:{...submission,store_code:submission.store_code||submission.store.store_code},uploadType:'before',mimeType:'image/jpeg',id:'prefix'}).split('/').slice(0,-2).join('/')+'/';
 const {data,error}=prefetched!==null?{data:prefetched}:await reportRead('client_deep_cleaning_uploads.select',async()=>{
  const result=await client.from('client_deep_cleaning_uploads').select('id,submission_id,upload_type,storage_bucket,storage_path,original_filename,mime_type,file_size,uploaded_at').eq('submission_id',id).eq('upload_status','uploaded').order('id').limit(101);
  if(result.error)throw result.error;return result;
 });
 if(error)throw error;if(data.length>100)throw fail(413,'This submission exceeds the evidence viewing limit.');
 const verified=await boundedCleaningReads(data,async row=>{
  if(row.storage_bucket!==CLIENT_DEEP_CLEANING_BUCKET||!row.storage_path||!['image/jpeg','image/png','image/webp','application/pdf'].includes(row.mime_type))return null;
  if(!row.storage_path.startsWith(prefix)||row.storage_path.split('/').some(p=>p==='..'||p==='.'||p.includes('\\')))throw fail(409,'Recorded evidence path is outside this submission.');
  await reportRead('cleaning_storage.object_verify',()=>verifyClientDeepCleaningStorageObject(client,CLIENT_DEEP_CLEANING_BUCKET,row.storage_path,row.file_size==null?null:Number(row.file_size)));
  return row;
 });
 const allowed=verified.filter(Boolean);
 const signed=await reportRead('cleaning_storage.sign_read_url',()=>batchSignedUrls(client,allowed.map(row=>({bucket:CLIENT_DEEP_CLEANING_BUCKET,path:row.storage_path})),600));
 return allowed.map((row,index)=>{
  if(signed[index].error)throw signed[index].error;
  return {id:row.id,type:row.upload_type,name:row.original_filename,mime_type:row.mime_type,url:signed[index].signedUrl,...(row.uploaded_at?{uploaded_at:row.uploaded_at}:{})};
 });
}

// Bound each export request; the same actor's verified report is read once.
export function cleaningBatchIds(ids){
 if(!Array.isArray(ids)||!ids.length||ids.length>25||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||! /^(?:fo:)?[a-zA-Z0-9_-]{1,100}$/.test(id)))throw fail(400,'Select up to 25 distinct cleaning submission IDs.');
 return ids;
}
export async function retailCleaningEvidenceBatch(client,profile,ids,input={}){
 cleaningBatchIds(ids);
 const scope=await cleaningEvidenceScope(client,profile,input);
 const ordinary=ids.filter(id=>scope.report.submissions.some(s=>s.id===id&&s.source_kind!=='verified_fo_link'));
 const grouped=new Map(ordinary.map(id=>[id,[]]));
 // Retain a stable order and exact per-record 100-object guard. Pagination is bounded
 // by requested IDs and the limit; fail closed on excess rather than return a partial list.
 if(ordinary.length){
  for(let start=0;;start+=500){
   const {data,error}=await client.from('client_deep_cleaning_uploads')
    .select('id,submission_id,upload_type,storage_bucket,storage_path,original_filename,mime_type,file_size,uploaded_at')
    .in('submission_id',ordinary).eq('upload_status','uploaded').order('id').range(start,start+499);
   if(error||!Array.isArray(data))throw fail(503,'Authorized cleaning evidence could not be read.');
   for(const row of data){const files=grouped.get(row.submission_id);if(!files)throw fail(503,'Unexpected evidence identity.');if(files.length<=100)files.push(row);}
   if(data.length<500)break;
   if(start+500>=5000)throw fail(413,'Narrow the Deep Cleaning reporting range.');
  }
 }
 const results=[];
 for(const id of ids){
  try{results.push({id,status:200,uploads:await cleaningEvidenceForScope(client,profile,id,input,scope,grouped.get(id)??null)});}
  catch(e){results.push({id,status:e.statusCode||503});}
 }
 return results;
}

export async function retailCompletedTraining(client,profile,input={},existingSnapshot=null) {
 assertRetailAccess(profile,'training');
 const range=moduleReportRange(input),scope=await resolveTrainingReadScope(client,profile);
 const snapshot=existingSnapshot||await authorizedSnapshot(client,profile,range);
 const ids=await retailTrainingEnvelopeIds(client,[...scope.employeeCodes]),sessions=new Map();
 const wideScope=isWideRetailTrainingScope(scope.retailScope);
 const matchesScope=wideScope?retailTrainingStorePredicate(scope.retailScope):null;
 const batchSize=wideScope?100:200;
 // Bounded ID batches preserve the employee-envelope and verified store scope.
 // Wide store grants are checked before any child data/identity is returned.
 for(let start=0;start<ids.length;start+=batchSize){
  let q=client.from('training_sessions').select('id,store_id,retail_store_id,store_code_snapshot,state_snapshot,training_date,status,category_id,submitted_at,trainer_name_snapshot')
   .eq('access_client_id',RELIANCE_TRAINING_CLIENT_ID).eq('access_client_code','reliance_retail').in('id',ids.slice(start,start+batchSize))
   .in('status',['submitted','completed']).gte('training_date',range.from).lte('training_date',range.to).order('id').range(0,batchSize-1);
  if(scope.retailScope)q=wideScope?applyRetailTrainingStateScope(q,scope.retailScope):applyRetailTrainingStoreScope(q,scope.retailScope);
  const {data,error}=await q;if(error)throw error;
  const batchIds=new Set(ids.slice(start,start+batchSize));
  for(const s of data||[])if(!matchesScope||batchIds.has(s.id)&&matchesScope(s))sessions.set(s.id,s);
 }
 const values=[...sessions.values()],categoryIds=[...new Set(values.map(s=>s.category_id))];
 // Resolve legacy identities only after employee-envelope/client/HK store guards.
 const legacyIds=[...new Set(values.filter(s=>!s.retail_store_id&&!s.store_code_snapshot&&s.store_id).map(s=>s.store_id))],legacyStores=[];
 for(let start=0;start<legacyIds.length;start+=200){
  const result=await client.from('store_master').select('id,store_code,state,business').in('id',legacyIds.slice(start,start+200)).in('business',['Reliance Retail','Reliance']).order('id').range(0,199);
  if(result.error)throw result.error;legacyStores.push(...result.data||[]);
 }
 const normalized=values.map(s=>{
  const legacy=legacyStores.find(row=>row.id===s.store_id);
  if(legacy&&s.state_snapshot&&stateLabel(s.state_snapshot)!==stateLabel(legacy.state))throw fail(409,'Conflicting legacy Training state mapping.');
  return {...s,store_code_snapshot:s.store_code_snapshot||legacy?.store_code,state_snapshot:s.state_snapshot||legacy?.state,
   canonical_store_id:!s.retail_store_id&&snapshot.stores.some(store=>store.id===s.store_id)?s.store_id:undefined};
 });
 const categories=categoryIds.length?await client.from('training_categories').select('id,code').in('id',categoryIds):{data:[]};if(categories.error)throw categories.error;
 const categoryById=new Map(categories.data.map(c=>[c.id,c]));
 // A regional leader's FO envelope spans multiple states. Do not expose even
 // exception IDs for out-of-scope sessions through state-scoped reports.
 const scopedSessions=Array.isArray(profile._retailRoleStates)
  ? normalized.filter(s=>canonicalActivityStore(snapshot.stores,s))
  : normalized;
 return {...range,...completedTrainingReport(scopedSessions.map(s=>({...s,category:categoryById.get(s.category_id),trainer_name:s.trainer_name_snapshot})),snapshot.stores,{state:input.state,store:input.store}),complete:true};
}

export async function retailModuleDashboard(client,profile,input={}) {
 assertRetailAccess(profile,'dashboard');
 if(profile.is_active===false||['INACTIVE','DISABLED'].includes(String(profile.status||'').toUpperCase()))throw fail(403,'Active Retail access required.');
 const range=moduleReportRange(input);
 if(range.from!==range.to.slice(0,7)+'-01'||range.to>indiaToday())throw fail(400,'Select a month-to-date or historical monthly reporting period.');
 const snapshot=await dashboardSnapshot(client,profile,range),modules={};
 const unavailable=reason=>({status:'unavailable',reason});
 try{
  const scope=attendanceAccess(profile);
  const grantedStates=scope.states?new Set(scope.states.map(stateLabel)):null;
  // Build a request-local canonical code inventory once; duplicate codes remain excluded.
  const codes=new Map(),idsWithoutCode=new Map();
  for(const s of snapshot.stores){
   const code=storeKey(s.store_code);
   codes.set(code,(codes.get(code)||0)+1);
   idsWithoutCode.set(s.id,(idsWithoutCode.get(s.id)||0)+1);
  }
  const stores=snapshot.stores.filter(s=>(storeKey(s.store_code)?codes.get(storeKey(s.store_code))===1:idsWithoutCode.get(s.id)===1)&&(!scope.state||stateLabel(s.state)===scope.state)&&(!grantedStates||grantedStates.has(stateLabel(s.state))));
  const ids=new Set(stores.map(s=>s.id));
  const attendance=(snapshot.attendance||[]).filter(r=>ids.has(r.retail_store_id));
  const cutoff=uploadedAttendanceCutoff(attendance,range.to);
  const aop=await retailMonthlyAopSource(client,stores,range.to,snapshot.aop||[]);
  const summary=authorizedAttendanceSummary({stores,catalogStores:snapshot.stores,authorizedStates:scope.states||(scope.state?[scope.state]:snapshot.stores.map(s=>s.state)),attendance,aop,cutoff:cutoff||range.to});
  modules.attendance={status:'ready',rows:summary.states,total:summary.total,attendance_cutoff:cutoff,requested_cutoff:range.to,aop_scope_note:summary.aop_scope_note};
 }catch{modules.attendance=unavailable('Attendance is unavailable in this authorized scope.');}
 try{
  assertRetailAccess(profile,'deepCleaning');const report=await cleaningFromSnapshot(client,profile,snapshot,range);
  modules.cleaning={status:'ready',rows:report.summary.rows,stores:report.summary.stores,
   schedule_available:report.summary.schedule_available,identity_exceptions:report.exceptions.length};
  modules.cleaning.submitted_reports=submittedCleaningReport(snapshot,range);
 }catch{modules.cleaning=unavailable('Deep Cleaning is unavailable in this authorized scope.');}
 const trainingRead=(async()=>{try{
  const report=await reportRead('dashboard.completed_training',()=>retailCompletedTraining(client,profile,range,snapshot));
  modules.technical={status:'ready',rows:report.states.map(r=>({state:r.state,completed:r.mepc})),identity_exceptions:report.exceptions.length};
  modules.soft={status:'ready',rows:report.states.map(r=>({state:r.state,completed:r.hk})),identity_exceptions:report.exceptions.length};
 }catch{modules.technical=modules.soft=unavailable('Completed Training is unavailable in this authorized scope or its reporting dependency failed.');}})();
 const operationsRead=(async()=>{try{
  const {source,month}=await reportRead('dashboard.operations_source',()=>retailOperationsSource(client,profile,'maintenance',{month:range.from.slice(0,7)}));
  const current={...source,calls:source.calls.filter(c=>c.completed_on<=range.to),thermography:source.thermography.filter(t=>t.scheduled_date<=range.to)};
  const maintenance=maintenanceReport(current,month),thermography=thermographyReport(current,month);
  modules.cm=maintenance.modules.cm;modules.pm=maintenance.modules.pm;
  modules.thermography={status:'ready',rows:thermography.states};
 }catch(e){for(const key of ['cm','pm','thermography'])modules[key]=unavailable(e.statusCode===503?e.message:'Operational data is unavailable in this authorized scope.');}})();
 // Workbook-reported state aggregates are historical, not canonical completion or OOS orders.
 // State totals can exceed a single FO/store's authorization; expose to platform admin only.
 let historical_ifms=null;
 const historicalRead=(async()=>{if(retailAccess({...profile,business:''}).allowed&&range.from==='2026-10-01'&&range.to>='2026-10-28'){
  try{
   const result=await client.from('retail_ifms_historical_summary')
    .select('source_filename,source_sha256,snapshot_date,module,reporting_state,source_rows,distinct_store_codes,metrics,source_class')
    .gte('snapshot_date',range.from).lte('snapshot_date',range.to)
    .order('snapshot_date',{ascending:false}).limit(100);
   if(result.error)throw result.error;
   const authorizedStates=new Set(snapshot.stores.map(store=>reportingState(store.state)));
   const rows=(result.data||[]).filter(record=>authorizedStates.has(reportingState(record.reporting_state)));
   historical_ifms=rows.length?{status:'ready',snapshot_date:rows[0].snapshot_date,
    source_filename:rows[0].source_filename,source_class:'EXCEL_REPORTED_HISTORICAL_UNVERIFIED',
    rows:rows.map(record=>({...record,state:reportingState(record.reporting_state)}))}:null;
  }catch{
   historical_ifms={status:'unavailable',rows:[]};
  }
 }
 })();
 // Keep reported activity percentages separate from store-level completion and South rollups.
 let reported_maintenance=[],store_matched_maintenance=[];
 const reportedRead=(async()=>{
  const states=reportedMaintenanceStates({isAdmin:retailAccess({...profile,business:''}).allowed||(isRetailSouthHead(profile)&&Array.isArray(profile._retailRoleStates)&&profile._retailRoleStates.length>0),profile,stores:snapshot.stores});
  if(!states.length||range.from.slice(0,7)!==range.to.slice(0,7))return;
  const matchedRead=readStoreMatchedMaintenance(client,range,states);
  try {
   const {data,error}=await client.from('retail_maintenance_reported_status')
    .select('reporting_state,kind,reported_on,received_on,reported_percentage,completed_tasks,pending_tasks,total_tasks,distinct_stores,source_label')
    .in('reporting_state',states).gte('reported_on',range.from).lte('reported_on',range.to)
    .order('reported_on',{ascending:false}).limit(400);
   if(error)throw error;
   reported_maintenance=latestReportedMaintenance(data,range,states);
  }catch{ /* Reference unavailable: canonical report remains usable. */ }
  store_matched_maintenance=await matchedRead;
 })();
 await Promise.all([trainingRead,operationsRead,historicalRead,reportedRead]);
 return {...range,updated_at:new Date().toISOString(),stores:snapshot.stores.map(({id,store_code,store_name,state})=>({id,store_code,store_name,state})),modules,historical_ifms,...(reported_maintenance.length?{reported_maintenance}:{}),...(store_matched_maintenance.length?{store_matched_maintenance}:{})};
}
