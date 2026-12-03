import {cleaningReport,canonicalActivityStore} from '../shared/retailModuleReports.js';
import {retailMisState,assertRetailMis} from '../shared/retailMisAccess.js';
import {moduleReportRange} from './retailModuleReportService.js';
import {misRpc} from './retailMisService.js';
import {boundedCleaningReads,signVerifiedFoCleaningSource} from './retailCleaningFoLinkService.js';
import {CLIENT_DEEP_CLEANING_BUCKET,buildClientDeepCleaningStoragePath,verifyClientDeepCleaningStorageObject} from './clientDeepCleaningService.js';

const fail=(statusCode,message)=>Object.assign(Error(message),{statusCode});
const mimeTypes=new Set(['image/jpeg','image/png','image/webp','application/pdf']);
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fields='id,retail_store_id,store_code,store_name,state,schedule_id,deep_cleaning_date,status,final_outcome,submitted_at,submitted_by_employee_code,metadata';
const uploadFields='id,submission_id,upload_type,original_filename,mime_type,file_size,uploaded_at';
function cleanScope(profile,access,input){
 if(profile?.role!=='MIS_HK'||!profile.id||profile.is_active!==true||String(profile.status||'Active').toUpperCase()!=='ACTIVE'||access?.role!=='MIS_HK'||!access.states?.length)
  throw fail(403,'Active verified HK MIS scope required.');
 const state=input.state?retailMisState(input.state):null;
 if(input.state&&!state||input.store&&!uuid.test(input.store))throw fail(400,'Select a valid state and store.');
 assertRetailMis(access,'cleaning',state);
 return {state,store:input.store||null,range:moduleReportRange(input)};
}
const after=(row,from,to,key)=>row[key]>=from&&row[key]<=to;
const pick=(row,list)=>Object.fromEntries(list.split(',').filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]]));
const scheduleFields='id,retail_store_id,store_code,store_name,state,scheduled_date,status,not_done_reason,assigned_fo_name,assigned_fo_employee_code';
const scheduleMeta='verified_link_contract,verified_submission_id,verified_actual_date,manual_reason,verified_linked_at,verified_actor_profile_id';
const publicSubmission=row=>({...pick(row,fields+',source_kind,linked_only,employee_code,fo_name'),metadata:pick(row.metadata||{},'contract_version,executor_name,executor_employee_code')});
const publicPlan=row=>({...pick(row,scheduleFields),metadata:pick(row.metadata||{},scheduleMeta)});
async function listUploads(client,ids,wantMeta=false){
 if(!ids.length)return [];
 const results=[];
 for(let i=0;i<ids.length;i+=75){
  for(let offset=0;offset<=7500;offset+=500){
   const {data,error}=await client.from('client_deep_cleaning_uploads').select(wantMeta?uploadFields:'id,submission_id,upload_type')
    .in('submission_id',ids.slice(i,i+75)).eq('upload_status','uploaded').order('id').range(offset,offset+499);
   if(error||!Array.isArray(data))throw fail(503,'Deep Cleaning evidence index unavailable.');
   results.push(...data);
   if(data.length<500)break;
   if(offset===7500)throw fail(413,'Narrow the date range to view evidence.');
  }
 }
 return results;
}

async function readScopedCleaning(client,profile,access,input,wantIndex=true){
 const {state,store,range}=cleanScope(profile,access,input);
 const {from,to}=range;
 const result=await misRpc(client,'rpc_retail_mis_report',{p_actor:profile.id,p_module:'cleaning',p_from:from,p_to:to,p_state:state});
 if(result?.module!=='cleaning'||result.complete!==true||result.from!==from||result.to!==to||!Array.isArray(result.stores)||!Array.isArray(result.rows))
  throw fail(503,'Verified HK MIS Deep Cleaning report unavailable.');
 const allowed=new Set(access.states.map(retailMisState).filter(Boolean));
 const allStores=result.stores.filter(s=>uuid.test(s.id)&&allowed.has(retailMisState(s.state))&&(!state||retailMisState(s.state)===state));
 if(store&&!allStores.some(s=>s.id===store))throw fail(403,'Store outside verified HK MIS assignment.');
 const validStore=row=>allStores.some(s=>s.id===row.retail_store_id&&(!store||s.id===store))&&canonicalActivityStore(allStores,row);
 const selectedStores=allStores.filter(s=>!store||s.id===store);
 const plans=result.rows.filter(row=>row.source_kind==='existing_schedule'&&uuid.test(row.id)&&validStore(row)&&after(row,from,to,'scheduled_date'));
 const submissions=result.rows.filter(row=>row.source_kind==='existing_submission'&&uuid.test(row.id)&&validStore(row)&&after(row,from,to,'deep_cleaning_date'));
 // Cross-date links are permitted only from a present, independently verified schedule
 // in this actor's exact scope. Any reconstructed row must match its recorded store/date.
 const existing=new Set(submissions.map(row=>row.id));
 const manual=plans.filter(row=>row.metadata?.verified_link_contract==='cleaning-match.manual.v2'&&
  uuid.test(row.metadata.verified_submission_id)&&!existing.has(row.metadata.verified_submission_id));
 const manualIds=[...new Set(manual.map(row=>row.metadata.verified_submission_id))];
 if(manualIds.length>1000)throw fail(413,'Narrow the date range to view linked reports.');
 for(let i=0;i<manualIds.length;i+=100){
  const {data,error}=await client.from('client_deep_cleaning_submissions').select(fields).in('id',manualIds.slice(i,i+100)).eq('status','submitted');
  if(error||!Array.isArray(data))throw fail(503,'Verified historical reports unavailable.');
  for(const row of data)if(validStore(row)&&manual.some(plan=>plan.retail_store_id===row.retail_store_id&&plan.metadata.verified_submission_id===row.id&&
    plan.metadata.verified_actual_date===row.deep_cleaning_date&&plan.metadata.verified_linked_at&&plan.metadata.manual_reason?.length>=20))
   submissions.push({...row,source_kind:'existing_submission',linked_only:true});
 }
 const legacyPlans=plans.filter(row=>uuid.test(row.metadata?.retail_fo_completion?.source_id||''));
 if(legacyPlans.length>1000)throw fail(413,'Narrow the date range to view linked reports.');
 const legacy=new Map();
 await boundedCleaningReads(legacyPlans,async plan=>{
  const source=await misRpc(client,'rpc_retail_mis_linked_evidence',{p_actor:profile.id,p_schedule:plan.id});
  if(source?.id==='fo:'+plan.metadata.retail_fo_completion.source_id&&source.schedule_id===plan.id&&
    source.retail_store_id===plan.retail_store_id&&source.deep_cleaning_date===plan.scheduled_date&&validStore(source)){
   legacy.set(source.id,source);
  }
 });
 const ids=new Set(submissions.map(row=>row.id));
 const images=(wantIndex?await listUploads(client,[...ids]):[]).filter(u=>ids.has(u.submission_id)).map(u=>({submission_id:u.submission_id,photo_type:u.upload_type,uploaded:true}));
 for(const row of legacy.values())for(const u of row.uploads||[])
  images.push({submission_id:row.id,photo_type:u.upload_role==='deep_cleaning_before'?'before':'after',uploaded:true});
 const stores=selectedStores.map(s=>pick(s,'id,store_code,store_name,state,status'));
 const report=cleaningReport({stores,schedules:plans.map(publicPlan),deep_cleaning:[...submissions,...legacy.values()].map(publicSubmission),images},{...range});
 return {report:{...range,...report,stores,complete:true},legacy};
}

export async function retailHkStandardCleaningReport(client,profile,access,input){
 return (await readScopedCleaning(client,profile,access,input)).report;
}

export async function retailHkStandardCleaningEvidence(client,profile,access,id,input){
 if(!uuid.test(id)&&!(id.startsWith('fo:')&&uuid.test(id.slice(3))))throw fail(400,'Invalid Deep Cleaning submission.');
 const {report,legacy}=await readScopedCleaning(client,profile,access,input,false);
 const matches=report.submissions.filter(row=>row.id===id);
 if(matches.length!==1)throw fail(403,'Submission outside verified HK MIS report scope.');
 const row=matches[0];
 if(legacy.has(id))return signVerifiedFoCleaningSource(client,legacy.get(id),120);
 const uploads=(await listUploads(client,[id],true)).filter(u=>u.submission_id===id&&uuid.test(u.id)&&mimeTypes.has(u.mime_type));
 if(uploads.length>100)throw fail(413,'This submission exceeds the evidence viewing limit.');
 const prefix=buildClientDeepCleaningStoragePath({submission:{...row,store_code:row.store.store_code},uploadType:'before',mimeType:'image/jpeg',id:'prefix'}).split('/').slice(0,-2).join('/')+'/';
 return boundedCleaningReads(uploads,async upload=>{
  const meta=await misRpc(client,'rpc_retail_mis_existing_evidence',{p_actor:profile.id,p_module:'cleaning',p_record:id,p_evidence:upload.id});
  if(meta?.bucket!==CLIENT_DEEP_CLEANING_BUCKET||typeof meta.path!=='string'||!meta.path.startsWith(prefix)||
   meta.path.split('/').some(p=>p==='.'||p==='..'||/[\\?#]/.test(p)))throw fail(403,'Evidence outside verified HK MIS submission.');
  await verifyClientDeepCleaningStorageObject(client,meta.bucket,meta.path,upload.file_size==null?null:Number(upload.file_size));
  const signed=await client.storage.from(meta.bucket).createSignedUrl(meta.path,120);
  if(signed.error||!signed.data?.signedUrl?.startsWith('https://'))throw fail(503,'Private cleaning evidence unavailable.');
  return {id:upload.id,type:upload.upload_type,name:upload.original_filename,mime_type:upload.mime_type,url:signed.data.signedUrl,uploaded_at:upload.uploaded_at};
 });
}
