import { assertRetailMis, retailMisState } from '../shared/retailMisAccess.js';
import { cleaningReport } from '../shared/retailModuleReports.js';
import { moduleReportRange } from './retailModuleReportService.js';
import { misRpc } from './retailMisService.js';
import { boundedCleaningReads, signVerifiedFoCleaningSource } from './retailCleaningFoLinkService.js';

const fail = (statusCode,message) => Object.assign(Error(message),{statusCode});
const cleanCode = value => String(value||'').trim().toUpperCase();
const cleanBucket = 'client-deep-cleaning-uploads';
const acceptableMimes = new Set(['image/jpeg','image/png','image/webp','application/pdf']);
const completed = value => ['submitted','completed'].includes(String(value||'').toLowerCase());
const evidencePageSize = 200;

async function reportSource(client,profile,access,input) {
  if(!['MIS_HK','CENTRAL_MIS'].includes(access?.role)||!profile?.id||!profile.auth_user_id)throw fail(403,'Verified Retail MIS assignment required.');
  assertRetailMis(access,'cleaning');
  const state=input.state?retailMisState(input.state):null;
  if(input.state&&!state)throw fail(403,'Select an assigned region.');
  if(state)assertRetailMis(access,'cleaning',state);
  const range=moduleReportRange(input);
  const src=await misRpc(client,'rpc_retail_mis_report',{p_actor:profile.id,p_module:'cleaning',p_from:range.from,p_to:range.to,p_state:state});
  if(src?.complete!==true||!Array.isArray(src.stores)||!Array.isArray(src.rows)||!Array.isArray(src.evidence))throw fail(503,'The scoped Deep Cleaning report is incomplete.');
  const stores=src.stores.filter(store=>store.id&&retailMisState(store.state)===store.state&&access.states?.includes(store.state)&&(!state||store.state===state));
  if(stores.length!==src.stores.length)throw fail(503,'The scoped Deep Cleaning report contained an unexpected region.');
  if(input.store&&!stores.some(store=>store.id===input.store))throw fail(403,'Store is outside your authorized scope.');
  const inScope=new Map(stores.filter(store=>!input.store||store.id===input.store).map(store=>[store.id,store]));
  const schedules=src.rows.filter(r=>r.source_kind==='existing_schedule'&&inScope.has(r.retail_store_id));
  const submissions=src.rows.filter(r=>{
    const store=inScope.get(r.retail_store_id);
    return r.source_kind==='existing_submission'&&store&&store.state===r.state&&cleanCode(store.store_code)===cleanCode(r.store_code)&&completed(r.status);
  });
  return {range,stores,inScope,schedules,submissions};
}

async function clientEvidenceMetadata(client,ids) {
  if(ids.length>2500)throw fail(413,'Narrow the Deep Cleaning reporting range.');
  const rows=[];
  for(let start=0;start<ids.length;start+=30){
    for(let page=0;;page+=evidencePageSize){
      const {data,error}=await client.from('client_deep_cleaning_uploads')
        .select('id,submission_id,upload_type,original_filename,mime_type,uploaded_at')
        .in('submission_id',ids.slice(start,start+30)).eq('upload_status','uploaded').order('id').range(page,page+evidencePageSize-1);
      if(error||!Array.isArray(data))throw fail(503,'Authorized cleaning evidence could not be read.');
      rows.push(...data);
      if(rows.length>8000||ids.length===1&&rows.length>100)throw fail(413,'Narrow the Deep Cleaning reporting range.');
      if(data.length<evidencePageSize)break;
    }
  }
  return rows;
}

async function verifiedLegacy(client,profile,schedule){
  const sourceId=schedule.metadata?.retail_fo_completion?.source_id;
  if(!sourceId)return null;
  const result=await misRpc(client,'rpc_retail_mis_linked_evidence',{p_actor:profile.id,p_schedule:schedule.id});
  if(!result||result.id!=='fo:'+sourceId||result.retail_store_id!==schedule.retail_store_id||result.schedule_id!==schedule.id)throw fail(403,'The linked submission is outside your assigned report scope.');
  return result;
}

async function addManualLinked(client,source){
  const ids=new Set(source.submissions.map(r=>r.id));
  const plans=source.schedules.filter(s=>s.metadata?.verified_link_contract==='cleaning-match.manual.v2'&&s.metadata.verified_submission_id&&!ids.has(s.metadata.verified_submission_id));
  if(plans.length>1000)throw fail(413,'Narrow the Deep Cleaning reporting range.');
  const missing=[...new Set(plans.map(plan=>plan.metadata.verified_submission_id))];
  for(let start=0;start<missing.length;start+=100){
    const {data,error}=await client.from('client_deep_cleaning_submissions')
      .select('id,business,schedule_id,retail_store_id,store_code,store_name,state,deep_cleaning_date,status,final_outcome,submitted_by_employee_code,submitted_at,metadata')
      .in('id',missing.slice(start,start+100)).eq('status','submitted');
    if(error||!Array.isArray(data))throw fail(503,'Verified linked cleaning submissions could not be read.');
    for(const row of data){
      const store=source.inScope.get(row.retail_store_id);
      if(!store||store.state!==row.state||cleanCode(store.store_code)!==cleanCode(row.store_code))continue;
      if(row.metadata?.contract_version==='cleaning-independent.phase1b.v1'&&!row.schedule_id&&row.final_outcome==='Completed'&&plans.some(plan=>plan.retail_store_id===row.retail_store_id&&plan.metadata.verified_submission_id===row.id&&plan.metadata.verified_actual_date===row.deep_cleaning_date&&plan.metadata.manual_reason?.length>=20))
        source.submissions.push({...row,source_kind:'existing_submission',linked_only:row.deep_cleaning_date<source.range.from||row.deep_cleaning_date>source.range.to});
    }
  }
}

export async function retailHkCleaningReport(client,profile,access,input={}){
  const source=await reportSource(client,profile,access,input);
  await addManualLinked(client,source);
  const meta=await clientEvidenceMetadata(client,source.submissions.map(r=>r.id));
  const images=meta.map(row=>({submission_id:row.submission_id,photo_type:row.upload_type,uploaded:true}));
  const legacy=source.schedules.filter(s=>s.metadata?.retail_fo_completion?.source_id);
  if(legacy.length>1000)throw fail(413,'Narrow the Deep Cleaning reporting range.');
  for(const row of await boundedCleaningReads(legacy,s=>verifiedLegacy(client,profile,s))){
    if(!row)continue;
    const {uploads,...submission}=row;
    source.submissions.push(submission);
    images.push(...(uploads||[]).map(e=>({submission_id:row.id,photo_type:e.upload_role==='deep_cleaning_before'?'before':'after',uploaded:true})));
  }
  return {complete:true,...source.range,...cleaningReport({stores:source.stores,schedules:source.schedules,deep_cleaning:source.submissions,images},source.range),stores:source.stores};
}

export async function retailHkCleaningEvidence(client,profile,access,id,input={}){
  const source=await reportSource(client,profile,access,input);
  if(String(id).startsWith('fo:')){
    const schedule=source.schedules.find(s=>'fo:'+s.metadata?.retail_fo_completion?.source_id===id);
    if(!schedule)throw fail(403,'Submission is outside the authorized Deep Cleaning report scope.');
    return signVerifiedFoCleaningSource(client,await verifiedLegacy(client,profile,schedule),120);
  }
  await addManualLinked(client,source);
  const submission=source.submissions.find(r=>r.id===id);
  if(!submission)throw fail(403,'Submission is outside the authorized Deep Cleaning report scope.');
  const files=await clientEvidenceMetadata(client,[id]);
  if(files.length>100)throw fail(413,'This submission exceeds the evidence viewing limit.');
  return boundedCleaningReads(files.filter(f=>f.submission_id===id&&acceptableMimes.has(f.mime_type)),async file=>{
    // The SQL independently rechecks canonical store, assignment, record and evidence ID,
    // verified storage bucket, object existence and dedicated path before signing.
    const key=await misRpc(client,'rpc_retail_mis_existing_evidence',{p_actor:profile.id,p_module:'cleaning',p_record:id,p_evidence:file.id});
    if(key?.bucket!==cleanBucket||typeof key.path!=='string'||!key.path.startsWith('deep-cleaning/reliance-retail/'))throw fail(403,'Private evidence reference is invalid.');
    const result=await client.storage.from(cleanBucket).createSignedUrl(key.path,120);
    if(result.error||!result.data?.signedUrl?.startsWith('https://'))throw fail(503,'Authorized evidence is unavailable.');
    return {id:file.id,type:file.upload_type,name:file.original_filename,mime_type:file.mime_type,uploaded_at:file.uploaded_at,url:result.data.signedUrl};
  });
}
