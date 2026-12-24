import {retainFaultTrackerUpdates} from './faultTrackerPersistence.js';
import {stateLabel,reportingState,validDate} from '../shared/retailAttendance.js';
import {summarizeDisappearedFaultTickets} from '../shared/retailFaultWorkflow.js';
import {resolveCurrentUserAccess} from './accessControlService.js';
import {canEditFaultTracker} from './faultTrackerEditAccess.js';
import {retailStoreCodeIndex,alternateRetailStoreCodes} from '../shared/retailStoreCodes.js';

export const normalizedFaultStoreCode=value=>String(value??'').trim().toUpperCase();
const fail=(statusCode,message)=>Object.assign(Error(message),{statusCode});
const compact=value=>String(value??'').toUpperCase().replace(/[^A-Z0-9]/g,'');
async function rows(query){const {data,error}=await query;if(error)throw error;return data||[];}
async function pages(makeQuery){const result=[];for(let from=0;from<100000;from+=1000){const page=await rows(makeQuery().range(from,from+999));result.push(...page);if(page.length<1000)return result;}throw fail(503,'Fault Tracker source exceeds the safe reporting bound; no partial totals are returned.');}
function geographicState(value,stateCode){const state=stateLabel(value);return state==='PY'?'PY':stateCode(state)||stateCode(value);}

// Existing role/state authorization remains an upper bound. Explicit verified
// module assignments, when present, may narrow it; they never enlarge it.
export async function faultTrackerAssignmentGrants(client,profile,isAdmin){
 if(isAdmin)return null;
 const {data:module,error}=await client.from('access_modules').select('id').eq('code','fault_tracker').maybeSingle();
 if(error)throw error;if(!module)return null;
 const match=[`profile_id.eq.${profile.id}`,...(profile.auth_user_id?[`auth_user_id.eq.${profile.auth_user_id}`]:[])].join(',');
 const assigned=await rows(client.from('access_user_assignments').select('id').eq('module_id',module.id).or(match).limit(1));
 if(!assigned.length)return null;
 const {data:retail,error:clientError}=await client.from('access_clients').select('id').eq('code','reliance_retail').eq('active',true).maybeSingle();
 if(clientError)throw clientError;if(!retail)throw fail(403,'Verified Retail Fault Tracker scope required.');
 const access=await resolveCurrentUserAccess({client,profile,authUser:{id:profile.auth_user_id},requestedModule:'fault_tracker',requestedClientId:retail.id});
 if(!access.access_granted||access.source!=='unified')throw fail(403,'Verified Retail Fault Tracker scope required.');
 return access.assignments.map(a=>({states:a.scopes.filter(s=>s.scope_type==='state').map(s=>s.scope_code||s.scope_text),stores:a.scopes.filter(s=>s.scope_type==='store').map(s=>s.scope_id),all:a.scopes.some(s=>['global','client','all_client'].includes(s.scope_type))}));
}
export function scopeFaultTickets(source,master,{readAll=false,profileState='',stateCode,isAdmin=false,grants=null,allowedStates=null,includeInactiveStores=false}={}){
 const ownState=geographicState(profileState,stateCode);
 // A verified leadership state scope overrides generic all-state role defaults.
 // An explicitly supplied but empty/invalid scope denies rather than falling back.
 const roleStates=allowedStates===null?null:new Set(
  Array.isArray(allowedStates)?allowedStates.map(s=>geographicState(s,stateCode)).filter(Boolean):[]);
 if(roleStates&&roleStates.size===0)throw fail(403,'Verified Retail state grant required.');
 if(!readAll&&!ownState&&!roleStates)throw fail(403,'State mapping not configured for your profile.');
 const byCode=retailStoreCodeIndex(master);
 const allowed=store=>{
  const storeState=geographicState(store.state,stateCode);
  if(roleStates ? !roleStates.has(storeState) : !readAll&&storeState!==ownState)return false;
  if(!grants)return true;
  return grants.some(g=>(!g.states.length||g.states.some(s=>geographicState(s,stateCode)===geographicState(store.state,stateCode)))&&(!g.stores.length||g.stores.includes(store.id))&&(g.all||g.states.length||g.stores.length));
 };
 const unmatched=new Set(),tickets=[];
 for(const ticket of source){
  const code=normalizedFaultStoreCode(ticket.store_code),store=byCode.get(code);
  if(!store){unmatched.add(code||'[MISSING STORE CODE]');continue;}
  if(ticket.is_active===false||(!includeInactiveStores&&compact(store.status)!=='ACTIVE')||!allowed(store))continue;
  tickets.push({...ticket,canonical_store_id:store.id,canonical_store_code:normalizedFaultStoreCode(store.store_code),alternate_store_codes:alternateRetailStoreCodes(store),canonical_store_status:store.status,operational_state_code:stateCode(reportingState(store.state))});
 }
 return {tickets,...(isAdmin?{reconciliation:{imported_tickets:source.length,matched_in_scope_tickets:tickets.length,excluded_tickets:source.length-tickets.length,unmatched_store_codes:[...unmatched].sort()}}:{})};
}
export function filterScopedFaultTickets(tickets,input={},stateCode){
 const state=input.state?stateCode(reportingState(input.state)):'',store=normalizedFaultStoreCode(input.store_code||input.store),search=String(input.search||'').trim().toLowerCase();
 if(input.state&&!state)throw fail(400,'Select a supported reporting state.');
 if(input.month&&!/^\d{4}-\d{2}$/.test(input.month))throw fail(400,'Select a reporting month.');
 try{for(const value of [input.date_from,input.date_to])if(value)validDate(value);}catch{throw fail(400,'Select valid reporting dates.');}
 return tickets.filter(t=>(!state||t.operational_state_code===state)&&(!store||t.canonical_store_code===store||t.alternate_store_codes?.includes(store))
  &&(!input.ticket_id||t.id===input.ticket_id)&&(!input.id||t.id===input.id)&&(!input.ticket_no||t.ticket_no===input.ticket_no)
  &&(!input.stage||t.stage===input.stage)&&(!input.ageing_bucket||t.ageing_bucket===input.ageing_bucket)&&(!input.category||t.category_group===input.category)
  &&(!input.supervisor||t.supervisor_name===input.supervisor)&&(!input.month||String(t.created_at_source||'').startsWith(input.month))
  &&(!(input.date_from||input.date_to)||/^\d{4}-\d{2}-\d{2}/.test(String(t.created_at_source||'')))
  &&(!input.date_from||String(t.created_at_source||'').slice(0,10)>=input.date_from)&&(!input.date_to||String(t.created_at_source||'').slice(0,10)<=input.date_to)
  &&(!search||[t.ticket_no,t.canonical_store_code,...(t.alternate_store_codes||[]),t.store_name,t.supervisor_name,t.remarks,t.stage].some(v=>String(v??'').toLowerCase().includes(search))));
}
// Scoped snapshots replace only their own canonical states; the last full Admin
// snapshot remains the baseline for every untouched state.
const mepcBatch=batch=>batch?.uploaded_by_role==='MIS_MEPC'&&batch?.source_name==='Reliance Retail IFMS'&&Array.isArray(batch.metadata?.mepc_scoped_states);
export function composeFaultSnapshotPlan(batches){
 const byState=new Map(),base=batches.find(b=>!mepcBatch(b));
 for(const b of batches){
  if(!mepcBatch(b))break;
  const states=b.metadata.mepc_scoped_states;
  if(!states.length||states.some(s=>!['AP-1','AP-2','KA','KL','TG','TN','PY'].includes(s)))throw fail(503,'Scoped IFMS batch metadata is incomplete.');
  for(const state of states)if(!byState.has(state))byState.set(state,b.id);
 }
 return {base:base?.id||null,byState};
}
export function composeFaultSnapshotRows(plan,master,sources){
 const map=retailStoreCodeIndex(master);
 const stateFor=row=>map.get(normalizedFaultStoreCode(row.store_code))?.state;
 const rows=(sources.get(plan.base)||[]).filter(row=>!plan.byState.has(stateFor(row)));
 for(const id of new Set(plan.byState.values()))for(const row of sources.get(id)||[])if(plan.byState.get(stateFor(row))===id)rows.push(row);
 return rows;
}
export async function scopedFaultTrackerReport(client,profile,input,authorization){
 if(profile.is_active===false||String(profile.status||'Active').toUpperCase()!=='ACTIVE')throw fail(403,'Active profile required.');
 let batchId=String(input.import_batch_id||'').trim(),latestBatch=null;
 if(!batchId||input.latest==='true'){const latest=await rows(client.from('fault_tracker_import_batches').select('*').order('imported_at',{ascending:false}).limit(1));latestBatch=latest[0];batchId=latestBatch?.id;}
 if(!batchId)return {ok:true,import_batch:null,tickets:[]};
 const [master,initialSource,grants]=await Promise.all([
  pages(()=>client.from('reliance_retail_store_master').select('id,store_code,state,status,alternate_store_codes:metadata->alternate_store_codes').order('id')),
  pages(()=>client.from('fault_tracker_tickets').select('*').eq('import_batch_id',batchId).order('created_at_source',{ascending:false,nullsFirst:false}).order('id')),
  faultTrackerAssignmentGrants(client,profile,authorization.isAdmin),
 ]);
 let source=initialSource,combined=false;
 if(mepcBatch(latestBatch)){
  const batches=await pages(()=>client.from('fault_tracker_import_batches').select('id,source_name,uploaded_by_role,metadata,imported_at').eq('source_name','Reliance Retail IFMS').order('imported_at',{ascending:false}).order('id',{ascending:false}));
  const plan=composeFaultSnapshotPlan(batches),ids=[...new Set([plan.base,...plan.byState.values()].filter(Boolean))],sources=new Map([[batchId,initialSource]]);
  const missing=ids.filter(id=>!sources.has(id));
  if(missing.length){
   // A bounded, paginated IN query, not one query per state snapshot.
   // Preserve each batch's original descending ticket order and safety limit.
   for(const id of missing)sources.set(id,[]);
   const query=()=>client.from('fault_tracker_tickets').select('*').in('import_batch_id',missing)
    .order('import_batch_id').order('created_at_source',{ascending:false,nullsFirst:false}).order('id');
   for(let from=0;;from+=1000){
    const page=await rows(query().range(from,from+999));
    for(const row of page){
     const group=sources.get(row.import_batch_id);
     if(!missing.includes(row.import_batch_id)||!group)throw fail(503,'Unexpected Fault Tracker snapshot source.');
     group.push(row);
     if(group.length>=100000)throw fail(503,'Fault Tracker source exceeds the safe reporting bound; no partial totals are returned.');
    }
    if(page.length<1000)break;
    if(from+1000>=missing.length*100000)throw fail(503,'Fault Tracker source exceeds the safe reporting bound; no partial totals are returned.');
   }
  }
  source=composeFaultSnapshotRows(plan,master,sources);combined=true;
 }
 // Explicit reporting-only history. State/store grants still intersect, and the
 // update service never supplies this option. Default operational scope is unchanged.
 const includeInactiveStores=input.include_inactive_stores==='true';
 const scoped=scopeFaultTickets(source,master,{...authorization,profileState:profile.state,grants,includeInactiveStores});
 // Authorize source rows before resolving history; filter retained values.
 const retained=await retainFaultTrackerUpdates(client,scoped.tickets);
 const filtered=filterScopedFaultTickets(retained,input,authorization.stateCode);
 for(const ticket of filtered)ticket.can_update=ticket.canonical_store_status==='Active'&&authorization.isAdmin===true&&canEditFaultTracker(profile);
 if((input.ticket_id||input.id||input.ticket_no)&&!filtered.length)throw fail(404,'Ticket unavailable in the authorized operational scope.');
 const batches=await rows(client.from('fault_tracker_import_batches').select('*').eq('id',batchId).limit(1)),batch=batches[0];
 // A pending IFMS Excel is a snapshot. Only compare the latest to an older
 // same-family report; duplicate uploads must not reset the closure baseline.
 let closed_since_previous=null;
 if(batch&&!combined&&!mepcBatch(batch)){
  // An explicitly opened old batch must not be treated as today's latest.
  const newest=(!input.import_batch_id||input.latest==='true')?[{id:batch.id}]:await rows(client.from('fault_tracker_import_batches').select('id').order('imported_at',{ascending:false}).limit(1));
  if(newest[0]?.id===batch.id){
  const family=name=>{const key=String(name||'').trim().toLowerCase();return key.startsWith('corrective')?'corrective':key.startsWith('overall')?'overall':'other';};
  const candidateBatches=await rows(client.from('fault_tracker_import_batches')
   .select('id,original_file_name,imported_at,source_name,ticket_count,metadata')
   .order('imported_at',{ascending:false}).limit(50));
  const previous=candidateBatches.filter(item=>item.source_name===batch.source_name
   && String(item.imported_at)<String(batch.imported_at));
  const prior=previous.find(b=>family(b.original_file_name)===family(batch.original_file_name)
    && (b.original_file_name!==batch.original_file_name||b.ticket_count!==batch.ticket_count
      ||(b.metadata?.file_sha256&&batch.metadata?.file_sha256&&b.metadata.file_sha256!==batch.metadata.file_sha256)));
  if(prior){
   const previousSource=await pages(()=>client.from('fault_tracker_tickets').select('*')
    .eq('import_batch_id',prior.id).order('created_at_source',{ascending:false,nullsFirst:false}).order('id'));
   const earlier=scopeFaultTickets(previousSource,master,{...authorization,profileState:profile.state,grants,includeInactiveStores}).tickets;
   const missing=summarizeDisappearedFaultTickets(earlier,scoped.tickets);
   closed_since_previous={...missing,previous_file:prior.original_file_name,latest_file:batch.original_file_name,
    basis:'inferred_missing_from_latest_pending_snapshot',scope:'eligible_active_unique_store_master'};
  }
  }
 }
 let tickets=filtered;
 if(input.page||input.limit){const size=Math.min(500,Math.max(1,parseInt(input.limit,10)||100)),page=Math.max(1,parseInt(input.page,10)||1);tickets=filtered.slice((page-1)*size,page*size);}
 return {ok:true,import_batch:batch?{id:batch.id,original_file_name:combined?'Latest state-scoped snapshots':batch.original_file_name,imported_at:batch.imported_at,ticket_count:scoped.tickets.length}:null,tickets,total:filtered.length,closed_since_previous,...(scoped.reconciliation?{reconciliation:scoped.reconciliation}:{})};
}
