import {batchSignedUrls} from './batchSignedUrls.js';
const fail=(statusCode,message)=>Object.assign(Error(message),{statusCode});
export async function reportRead(operation,work){
 const start=performance.now();
 try{return await work();}catch(error){
  error.reportOperation ||= operation;
  error.reportDurationMs ??= Math.round(performance.now()-start);
  throw error;
 }
}
export async function boundedCleaningReads(rows,work){
 const result=new Array(rows.length);let next=0;
 await Promise.all(Array.from({length:Math.min(4,rows.length)},async()=>{
  for(;;){const index=next++;if(index>=rows.length)return;result[index]=await work(rows[index],index);}
 }));
 return result;
}
export async function linkedFoCleaningSource(client,profile,scheduleId){
 const {data,error}=await client.rpc('rpc_retail_cleaning_link_source',{p_actor:profile.id,p_schedule:scheduleId});
 if(error){if(error.code==='42501')throw Object.assign(fail(403,'Outside authorized cleaning scope.'),{code:error.code});throw Object.assign(fail(503,'Verified FO completion evidence is unavailable.'),{code:error.code});}return data;
}
// Collection read: preserve the exact single-source verifier as fallback
// only until the service-only set-based proposal is installed.
export async function linkedFoCleaningSources(client,profile,schedules,{mis=false,fallback= s=>linkedFoCleaningSource(client,profile,s.id)}={}){
 if(!schedules.length)return [];
 const result=[];
 for(let offset=0;offset<schedules.length;offset+=50){
  const batch=schedules.slice(offset,offset+50);
  const {data,error}=await client.rpc('rpc_retail_cleaning_link_sources_n1_v1',{p_actor:profile.id,p_schedules:batch.map(s=>s.id),p_mis:mis});
  if(error){
   if(['PGRST202','42883'].includes(error.code)&&offset===0)return boundedCleaningReads(schedules,fallback);
   throw Object.assign(fail(error.code==='42501'?403:503,'Verified FO completion evidence is unavailable.'),{code:error.code});
  }
  if(!Array.isArray(data)||data.length!==batch.length)throw fail(503,'Verified FO completion evidence is incomplete.');
  for(const [index,source] of data.entries()){
   const schedule=batch[index],sourceId=schedule.metadata?.retail_fo_completion?.source_id;
   if(sourceId&&(!source||source.id!=='fo:'+sourceId||source.schedule_id!==schedule.id||source.retail_store_id!==schedule.retail_store_id)||!sourceId&&source!==null)
    throw fail(403,'The linked submission is outside your assigned report scope.');
   result.push(source);
  }
 }
 return result;
}
export async function linkFoCleaning(client,profile,scheduleId,input){
 if(!['ADMIN','QPMSADMIN'].includes(String(profile.role||'').toUpperCase().replace(/[^A-Z0-9]/g,''))||profile.is_active!==true)throw fail(403,'Existing active Admin required to confirm linkage.');
 if(!/^[a-f0-9-]{36}$/i.test(input.source_id||''))throw fail(400,'Existing verified FO submission ID required.');
 if(input.source_kind&&!['legacy','client'].includes(input.source_kind))throw fail(400,'Unsupported Deep Cleaning source kind.');
 if(input.source_kind==='client'){
  if(!profile.auth_user_id)throw fail(403,'Verified Admin identity required.');
  const {data,error}=await client.rpc('rpc_retail_cleaning_manual_link_v2',{p_actor:profile.id,p_auth:profile.auth_user_id,p_action:input.action||'link',p_data:{schedule_id:scheduleId,source_id:input.source_id,reason:input.reason,revision:input.revision,allow_date_exception:input.allow_date_exception===true}});
  if(error)throw fail(error.code==='42501'?403:['40001','23505'].includes(error.code)?409:['PGRST202','42883'].includes(error.code)?503:400,'Manual link was not confirmed. Verify authorization, canonical identity, stored evidence, dates, revision and review reason.');
  return data;
 }
 const {data,error}=await client.rpc('rpc_retail_cleaning_link_fo',{p_actor:profile.id,p_schedule:scheduleId,p_source:input.source_id});
 if(error)throw fail(error.code==='42501'?403:error.code==='40001'?409:['PGRST202','42883'].includes(error.code)?503:400,error.code==='42501'?'Link is outside authorized schedule/FO scope.':error.code==='PGRST202'?'Verified linking awaits the reviewed database capability.':'Link was not saved: verify approval, exact store/date/FO and stored before/after evidence.');
 return {saved:true,schedule_id:scheduleId,submission_id:data.id};
}
export async function signLinkedFoCleaningEvidence(client,profile,scheduleId){
 const source=await linkedFoCleaningSource(client,profile,scheduleId);if(!source)throw fail(403,'Verified link unavailable.');
 return signVerifiedFoCleaningSource(client,source);
}
export async function signVerifiedFoCleaningSource(client,source,expires=600){
 const bucket='fo-activity-uploads';
 const info=await client.storage.getBucket(bucket);if(info.error||info.data?.public!==false)throw fail(503,'Legacy evidence bucket must be private before report links are issued.');
 const prefix=`${source.employee_code}/${source.deep_cleaning_date}/deep_cleaning/${source.id.slice(3)}/`,uploads=source.uploads||[];
 if(uploads.length>100)throw fail(413,'Too many evidence objects.');
 await boundedCleaningReads(uploads,async row=>{
  const path=String(row.file_url||'').replace(/^fo-activity-uploads\//,'');
  if(row.storage_bucket!==bucket||!path.startsWith(prefix)||path.split('/').some(p=>['.','..'].includes(p)||p.includes('\\'))||!['image/jpeg','image/png','image/webp'].includes(row.file_type))throw fail(409,'Evidence path is outside this verified submission.');
  // Keep the dedicated Deep Cleaning verifier restricted to its own bucket.
  const slash=path.lastIndexOf('/'),name=path.slice(slash+1);
  const result=await client.storage.from(bucket).list(path.slice(0,slash),{limit:100,search:name});
  if(result.error)throw fail(503,'Stored evidence could not be verified.');
  const object=(result.data||[]).find(item=>item.name===name);
  const size=Number(object?.size??object?.metadata?.size??object?.metadata?.contentLength);
  if(!object||!Number.isFinite(size)||size!==Number(row.file_size))throw fail(409,'Stored evidence is missing or its size no longer matches.');
 });
 const signed=await batchSignedUrls(client,uploads.map(row=>({bucket,path:row.file_url.slice(bucket.length+1)})),expires);
 return uploads.map((row,index)=>{if(signed[index].error)throw signed[index].error;return {id:row.id,type:row.upload_role==='deep_cleaning_before'?'before':'after',name:row.file_name,mime_type:row.file_type,url:signed[index].signedUrl};});
}
