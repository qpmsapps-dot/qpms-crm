import {batchSignedUrls} from './batchSignedUrls.js';
import {retainFaultTrackerUpdates} from './faultTrackerPersistence.js';
import {retailStoreCodeIndex} from '../shared/retailStoreCodes.js';
import {assertRetailMis,RETAIL_MIS_MODULES,retailOosState,retailMisState} from '../shared/retailMisAccess.js';
import {indiaToday,validDate,stateLabel} from '../shared/retailAttendance.js';
import {retailMonthlyAopSource} from './retailMonthlyAopSource.js';
import {uploadedAttendanceCutoff,authorizedAttendanceSummary,authorizedAttendanceTrend,liveAttendance,monthlyAttendanceAop,usesMonthlyAop} from '../shared/retailAttendanceReporting.js';
import {parseQuotation} from './retailQuotationImport.js';
import {assertScopedQuotation} from '../shared/retailMisAccess.js';
export async function misRpc(client,name,args){const {data,error}=await client.rpc(name,args);if(error){const statusCode=({'42501':403,'22023':400,'22007':400,'22008':400,'22P02':400,'22003':400,'23514':400,'23505':409,'40001':409,P0001:409,PGRST202:503,'42883':503}[error.code])||503;throw Object.assign(Error(statusCode===503?'Retail MIS capability unavailable; no result can be confirmed.':error.message),{statusCode});}return data;}
export async function retailMisAccess(client,profile,authUser){
 if(!profile?.id||!authUser?.id||profile.auth_user_id!==authUser.id)throw Object.assign(Error('Verified account required.'),{statusCode:401});
 return misRpc(client,'rpc_retail_mis_access',{p_actor:profile.id,p_auth:authUser.id});
}
async function verifiedMisTrainingEvidence(client,profile,access,module,sessionId,evidenceId){
 assertRetailMis(access,module);
 if(!['training-hk','training-mepc'].includes(module))throw Object.assign(Error('Training module required.'),{statusCode:403});
 const meta=await misRpc(client,'rpc_retail_mis_training_evidence_v4',{p_actor:profile.id,p_auth:profile.auth_user_id,p_category:module==='training-hk'?'hk':'technical_mep',p_session:sessionId,p_evidence:evidenceId});
 return validateMisEvidenceMeta(meta,sessionId,evidenceId);
}
function validateMisEvidenceMeta(meta,sessionId,evidenceId){
 if(meta?.bucket!=='training-evidence'||!meta.path?.startsWith(`training/${sessionId}/${evidenceId}/`)||/[\\?#]|\.\./.test(meta.path))throw Object.assign(Error('Private evidence metadata invalid.'),{statusCode:403});
 return meta;
}
export async function signMisTrainingEvidence(client,profile,access,module,sessionId,evidenceId){
 const meta=await verifiedMisTrainingEvidence(client,profile,access,module,sessionId,evidenceId);
 const result=await client.storage.from('training-evidence').createSignedUrl(meta.path,120);
 if(result.error||!result.data?.signedUrl?.startsWith('https://'))throw Object.assign(Error('Private evidence unavailable.'),{statusCode:503});
 return {url:result.data.signedUrl,expires_in:120};
}
// Existing per-file authorization stays the compatibility fallback until the
// equivalent set-based service-only proposal is approved and installed.
export async function signMisTrainingEvidenceBatch(client,profile,access,module,sessionId,ids){
 assertRetailMis(access,module);
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 if(!['training-hk','training-mepc'].includes(module))throw Object.assign(Error('Training module required.'),{statusCode:403});
 if(!uuid.test(sessionId)||!Array.isArray(ids)||!ids.length||ids.length>25||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!uuid.test(id)))throw Object.assign(Error('Select 1 to 25 distinct Training evidence files.'),{statusCode:400});
 const results=ids.map(id=>({id,url:null,status:403})),verified=[];
 // Use the reviewed set-based RPC when installed; compatibility fallback only
 // for missing function, never for a denied authorization or database failure.
 const native=await client.rpc('rpc_retail_mis_training_evidence_batch_v1',{p_actor:profile.id,p_auth:profile.auth_user_id,p_category:module==='training-hk'?'hk':'technical_mep',p_session:sessionId,p_evidence_ids:ids});
 if(!native.error){
  if(!Array.isArray(native.data))throw Object.assign(Error('Private evidence unavailable.'),{statusCode:503});
  const seen=new Set();
  for(const meta of native.data){
   const index=ids.indexOf(meta.id);
   if(index<0||seen.has(meta.id))throw Object.assign(Error('Private evidence metadata invalid.'),{statusCode:503});
   seen.add(meta.id);const result=results[index];
   try{validateMisEvidenceMeta(meta,sessionId,meta.id);verified.push({meta,result});}catch(error){result.status=Number(error.statusCode)||503;}
  }
 }else if(['PGRST202','42883'].includes(native.error.code)){
  for(let offset=0;offset<ids.length;offset+=4){
   await Promise.all(ids.slice(offset,offset+4).map(async(id,index)=>{
    const result=results[offset+index];
    try{const meta=await verifiedMisTrainingEvidence(client,profile,access,module,sessionId,id);verified.push({meta,result});}
    catch(error){result.status=Number(error.statusCode)||503;}
   }));
  }
 }else throw Object.assign(Error('Private evidence unavailable.'),{statusCode:native.error.code==='42501'?403:503});
 const signed=await batchSignedUrls(client,verified.map(({meta})=>({bucket:meta.bucket,path:meta.path})),120,{tolerateThrown:true});
 verified.forEach(({result},i)=>{
  if(signed[i].signedUrl?.startsWith('https://')){result.url=signed[i].signedUrl;result.status=200;result.expires_in=120;}else result.status=503;
 });
 return results;
}
export async function retailMisReport(client,profile,access,module,input={}){
 if(profile.is_active===false||profile.status&&String(profile.status).toUpperCase()!=='ACTIVE')throw Object.assign(Error('Active verified Retail account required.'),{statusCode:403});
 if(module==='manpower')return centralManpowerReport(client,access,input);
 assertRetailMis(access,module);
 const today=indiaToday(),to=input.to||today,from=input.from||(input.view==='daily'?to:to.slice(0,7)+'-01');
 if(module.startsWith('attendance-')){
  validDate(to);validDate(from);
  if(to>today||from>to||input.view&&!['daily','mtd'].includes(input.view))throw Object.assign(Error('Select a valid attendance reporting period.'),{statusCode:400});
 }
 const requestedState=input.state?(stateLabel(input.state)==='KN'?'KA':stateLabel(input.state)):null;
 if(module.startsWith('attendance-')&&requestedState)assertRetailMis(access,module,requestedState);
 if(module.startsWith('attendance-')&&from!==(input.view==='daily'?to:to.slice(0,7)+'-01'))throw Object.assign(Error('Attendance targets require a month-start to cutoff reporting period.'),{statusCode:400});
 if(['training-hk','training-mepc'].includes(module)&&input.view==='mis-records'){
  if(!((access.role==='CENTRAL_MIS'&&profile.role==='CENTRAL_MIS')||(module==='training-mepc'&&access.role==='MIS_MEPC'&&profile.role==='MIS_MEPC')))throw Object.assign(Error('MEPC MIS assignment required.'),{statusCode:403});
  if(input.state)assertRetailMis(access,module,input.state);
  const result=await misRpc(client,'rpc_retail_mis_report',{p_actor:profile.id,p_module:module,p_from:from,p_to:to,p_state:input.state||null});
  const allowed=new Set(access.states.map(retailMisState)),stores=result.stores;
  if(result.complete!==true||!Array.isArray(stores)||stores.some(s=>!allowed.has(retailMisState(s.state))))throw Object.assign(Error('Scoped MIS training records unavailable.'),{statusCode:503});
  const ids=new Set(stores.map(s=>s.id));
  const rows=result.rows.filter(r=>r.module===module&&ids.has(r.retail_store_id)&&r.details?.source_kind==='mis_operational').map(r=>({id:r.id,store_code:r.store_code,store_name:r.store_name,state:r.state,activity_date:r.activity_date,status:r.status,revision:r.revision,remarks:r.remarks,topic_id:r.details.topic_id,topic_name:r.details.topic_name,trainer_name:r.details.trainer_name,attendee_count:r.details.attendee_count,can_edit:r.created_by===profile.id&&r.status==='draft'&&access.read_only!==true}));
  const recordIds=new Set(rows.map(r=>r.id));return {rows,stores,evidence:result.evidence.filter(e=>recordIds.has(e.record_id)&&!e.existing),can_create:access.read_only!==true,complete:true};
 }
 if(['training-hk','training-mepc'].includes(module))return misRpc(client,'rpc_retail_mis_training_v4',{p_actor:profile.id,p_auth:profile.auth_user_id,p_category:module==='training-hk'?'hk':'technical_mep',p_from:from,p_to:to,p_state:input.state||null});
 const result=await misRpc(client,'rpc_retail_mis_report',{p_actor:profile.id,p_module:module,p_from:from,p_to:to,p_state:input.state||null});
 if(module==='fault'&&['MIS_MEPC','CENTRAL_MIS'].includes(access.role)&&input.view==='coordinator'){
  // Get row IDs only from the existing actor-authorized RPC above. Never
  // accept a caller-supplied batch or resolve history for unscoped tickets.
  if(result?.complete!==true||!Array.isArray(result.rows)||!Array.isArray(result.stores))
   throw Object.assign(Error('Authorized Fault Tracker report is incomplete.'),{statusCode:503});
  const code=value=>String(value??'').trim().toUpperCase();
  const allowed=new Set((access.states||[]).map(retailMisState).filter(Boolean));
  if(!allowed.size)throw Object.assign(Error('Verified MEPC MIS state assignment required.'),{statusCode:403});
  const stores=retailStoreCodeIndex(result.stores);
  const candidates=result.rows.flatMap(row=>{
   const store=stores.get(code(row.store_code)),state=retailMisState(store?.state);
   return store?.status==='Active'&&allowed.has(state)&&row.is_active===true&&row.import_batch_id?[{row,state}]:[];
  });
  const batchIds=[...new Set(candidates.map(({row})=>row.import_batch_id))],batches=new Map();
  for(let offset=0;offset<batchIds.length;offset+=100){
   const {data,error}=await client.from('fault_tracker_import_batches')
    .select('id,original_file_name,imported_at').eq('source_name','Reliance Retail IFMS')
    .in('id',batchIds.slice(offset,offset+100));
   if(error)throw Object.assign(Error('Latest assigned Fault Tracker import could not be verified.'),{statusCode:503});
   for(const batch of data||[])batches.set(batch.id,batch);
  }
  // A newer dump for another state must not erase the latest AP-1 snapshot.
  // Resolve the newest eligible snapshot separately for each assigned state.
  const latest=new Map();
  for(const {row,state} of candidates){
   const batch=batches.get(row.import_batch_id),prior=latest.get(state);
   if(batch&&(!prior||batch.imported_at>prior.imported_at||batch.imported_at===prior.imported_at&&batch.id>prior.id))latest.set(state,batch);
  }
  const tickets=await retainFaultTrackerUpdates(client,candidates
   .filter(({row,state})=>row.import_batch_id===latest.get(state)?.id).map(({row})=>row));
  return {...result,rows:tickets.map(row=>({...row,
   verified_updates:row.verified_updates.map(({id,update_type,previous_stage,new_stage,remarks,created_at,updated_by_employee_code,metadata})=>({
    id,update_type,previous_stage,new_stage,remarks,created_at,updated_by_employee_code,
    metadata:{retail_workflow_version:metadata?.retail_workflow_version},
   })),
   can_update:access.read_only!==true&&Boolean(row.updated_at),
  })),source_snapshots:[...latest].map(([state,batch])=>({state,original_file_name:batch.original_file_name,imported_at:batch.imported_at}))};
 }
 if(module==='dashboard'){
  const reports=await Promise.all(['hk','technical_mep'].map(category=>misRpc(client,'rpc_retail_mis_training_v4',{p_actor:profile.id,p_auth:profile.auth_user_id,p_category:category,p_from:from,p_to:to,p_state:input.state||null})));
  const hk=reports[0].counts.completed_sessions,mepc=reports[1].counts.completed_sessions;
  result.rows=(result.rows||[{}]).map(row=>({...row,existing_training_sessions:hk+mepc,hk_training_completed:hk,mepc_training_completed:mepc}));
 }
 if(module.startsWith('attendance-')){
  const kind=module==='attendance-hk'?'HK':'MEPC',catalogStores=result.stores;
  const storeId=input.store_id||input.store;
  if(storeId&&!catalogStores.some(s=>s.id===storeId))throw Object.assign(Error('Store is outside your authorized scope.'),{statusCode:403});
  result.stores=catalogStores.filter(s=>(!requestedState||s.state===requestedState)&&(!storeId||s.id===storeId));
  const ids=new Set(result.stores.map(s=>s.id));
  result.rows=result.rows.filter(r=>ids.has(r.retail_store_id)&&r.class===kind&&liveAttendance(r)&&r.attendance_date>=from&&r.attendance_date<=to);
  const budgets=await retailMonthlyAopSource(client,result.stores,to,result.aop,[kind]);
  result.aop=budgets.filter(a=>ids.has(a.retail_store_id)).map(a=>({...a,hk_count:kind==='HK'?a.hk_count:null,mepc_count:kind==='MEPC'?a.mepc_count:null}));
  const latest=uploadedAttendanceCutoff(result.rows,to,[kind]),cutoff=input.view==='daily'?to:latest||to;
  // Return the effective monthly targets, not an expanded historical AOP payload.
  if(usesMonthlyAop(cutoff))result.aop=monthlyAttendanceAop(result.aop,cutoff,[kind]).map(a=>({...a,hk_count:a.hk_count??null,mepc_count:a.mepc_count??null,aop_class:kind}));
  result.to=cutoff;result.requested_cutoff=to;result.attendance_cutoff=latest;
  result.summary=authorizedAttendanceSummary({stores:result.stores,allowStateBaseline:!storeId,catalogStores,authorizedStates:access.states,attendance:result.rows,aop:result.aop,classes:[kind],cutoff,view:input.view||'mtd'});
  Object.assign(result.summary,{requested_cutoff:to,attendance_cutoff:latest});
  result.trend=authorizedAttendanceTrend({stores:result.stores,allowStateBaseline:!storeId,catalogStores,authorizedStates:access.states,attendance:result.rows,aop:result.aop,classes:[kind],cutoff});
 }
 return result;
}
export async function retailMisQuotation(client,profile,access,bytes,name,save,environment,reviewed){
 assertRetailMis(access,'oos');if(save&&environment.RETAIL_OOS_MUTATIONS_FROZEN!=='false')throw Object.assign(Error('OOS mutations are frozen or configuration is unverified.'),{statusCode:503});
 // New MIS OOS writes remain closed until separate production go-live approval.
 if(save&&environment.RETAIL_MIS_OOS_WRITES_ENABLED!=='true')throw Object.assign(Error('Retail MIS OOS writes await separate activation.'),{statusCode:503});
 const report=await misRpc(client,'rpc_retail_oos12_stores',{p_actor:profile.id});
 const parsed=parseQuotation(bytes,name,report);if(!parsed.can_save)throw Object.assign(Error('Quotation contains invalid or unauthorized Store Codes; entire file rejected.'),{statusCode:400});
 assertScopedQuotation(parsed.groups,report,access);
 const current=await misRpc(client,'rpc_retail_oos_register',{p_actor:profile.id});
 const plan=parsed.groups.map(g=>{const order=current.rows.find(o=>o.reference===g.quotation_number);return {reference:g.quotation_number,expected_revision:order?.revision||0,workflow_version:order?.workflow_version||(current.twelve_stage_enabled?2:1),disposition:order?'REWORK_OR_REPLAY':'CREATE'};});
 if(!save)return {...parsed,plan,original_base64:undefined};
 if(!Array.isArray(reviewed)||reviewed.length!==parsed.groups.length)throw Object.assign(Error('Review the exact workbook and quotation revisions before import.'),{statusCode:409});
 for(const group of parsed.groups){const matches=reviewed.filter(p=>p.reference===group.quotation_number);if(matches.length!==1||!Number.isInteger(matches[0].expected_revision)||matches[0].expected_revision<0||![1,2].includes(matches[0].workflow_version??1))throw Object.assign(Error('Invalid reviewed quotation revision/version.'),{statusCode:409});group.expected_revision=matches[0].expected_revision;group.expected_workflow_version=matches[0].workflow_version??1;}
 return misRpc(client,'rpc_retail_oos12_import',{p_actor:profile.id,p_sha256:parsed.sha256,p_filename:name,p_original:parsed.original_base64,p_groups:parsed.groups});
}
export function retailMisPermissions(access){return {...access,...(access?.role==='MIS_OOS'?{states:[...new Set((access.states||[]).map(retailOosState))]}:{}),modules:RETAIL_MIS_MODULES[access?.role]||[],can_administer:false};}

export async function centralManpowerReport(client,access,input={}){
 if(access?.role!=='CENTRAL_MIS'||access.active!==true)throw Object.assign(Error('Verified Central MIS required.'),{statusCode:403});
 const allowed=['TN','KA','KL','TG','AP-1','AP-2'];
 const state=input.state?retailMisState(input.state):null;
 if(input.state&&(!state||!allowed.includes(state)&&state!=='PY'))throw Object.assign(Error('Select a valid reporting state.'),{statusCode:400});
 if((input.from&&input.from>'2026-10-31')||(input.to&&input.to<'2026-10-01')||state==='PY')return {module:'manpower',rows:[],read_only:true,complete:true};
 const rows=[];
 for(let offset=0;offset<10000;offset+=500){
  let q=client.from('retail_ifms_source_rows').select('id,module,reporting_state,store_code,record_date,status,data').in('module',['manpower_vacancy','shortage']).eq('snapshot_month','2026-10-01').in('reporting_state',allowed);
  if(state)q=q.eq('reporting_state',state);
  const {data,error}=await q.order('id').range(offset,offset+499);
  if(error||!Array.isArray(data))throw Object.assign(Error('Manpower source report unavailable.'),{statusCode:503});
  rows.push(...data.map(row=>({id:row.id,record_type:row.module,state:row.reporting_state,store_code:row.store_code,record_date:row.record_date,status:row.status,vacant_count:row.data?.vacant_count??null,total_shortage:row.data?.total_shortage??null})));
  if(data.length<500)return {module:'manpower',rows,read_only:true,complete:true,source:'October 2026 Excel-reported history; no live staffing write workflow'};
 }
 throw Object.assign(Error('Manpower report too large; select a state.'),{statusCode:413});
}
