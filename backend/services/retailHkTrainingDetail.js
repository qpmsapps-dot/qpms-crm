import {assertRetailMis} from '../shared/retailMisAccess.js';
import {retailMisReport} from './retailMisService.js';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail=(statusCode,message)=>Object.assign(Error(message),{statusCode});
async function rows(request){
 const {data,error}=await request;
 if(error||!Array.isArray(data))throw fail(503,'Training detail unavailable.');
 return data;
}
function context(profile,access,mepc){
 const role=mepc?'MIS_MEPC':'MIS_HK',module=mepc?'training-mepc':'training-hk',category=mepc?'technical_mep':'hk',trainingClass=mepc?'MEPC':'HK';
 if(![role,'CENTRAL_MIS'].includes(access?.role)||(access?.role==='CENTRAL_MIS'&&profile?.role!==access.role)||!Array.isArray(access.states)||!access.states.length)throw fail(403,'Active HK MIS assignment required.');
 assertRetailMis(access,module);
 return {module,category,trainingClass};
}
const notFound=()=>fail(404,"Training session was not found in your scope.");
function locate(report,id,trainingDate,access,category,trainingClass){
 const row=report.category===category&&report.rows?.find(r=>r.id===id&&r.training_date===trainingDate&&r.training_class===trainingClass&&["submitted","completed"].includes(r.status)&&access.states.includes(r.state));
 const store=row&&report.stores?.find(s=>s.id===row.retail_store_id&&s.state===row.state);
 if(!row||!store)throw notFound();
 const allowedFiles=new Set((report.evidence||[]).filter(e=>e.existing===true&&e.record_id===id&&e.status==="uploaded").map(e=>e.id));
 return {row,store,allowedFiles};
}
export async function retailHkTrainingDetail(client,profile,access,id,{mepc=false}={}){
 const {module,category,trainingClass}=context(profile,access,mepc);
 if(!uuid.test(id))throw fail(400,'Select a valid Training session.');
 const pointer=(await rows(client.from('training_sessions').select('id,training_date').eq('id',id).limit(1)))[0];
 if(!pointer?.training_date)throw notFound();
 const report=await retailMisReport(client,profile,access,module,{from:pointer.training_date,to:pointer.training_date});
 const {row,store,allowedFiles}=locate(report,id,pointer.training_date,access,category,trainingClass);
 const [topics,attendees,evidence]=await Promise.all([
  rows(client.from('training_session_topics').select('id,topic_id,is_covered,topic:training_topics(id,category_id,module_name)').eq('training_session_id',id).order('created_at')),
  rows(client.from('training_session_attendees').select('id,employee_name,employee_code').eq('training_session_id',id).order('created_at')),
  allowedFiles.size?rows(client.from('training_evidence').select('id,training_session_topic_id,evidence_type,file_name,mime_type,file_size').eq('training_session_id',id).in('id',[...allowedFiles]).order('created_at')):[],
 ]);
 return shapeDetail({row,store,allowedFiles},category,topics,attendees,evidence);
}
function shapeDetail({row,store,allowedFiles},category,topics,attendees,evidence){
 const safeTopics=topics.filter(t=>t.topic?.category_id===row.category_id);
 return {
  session:{id:row.id,status:row.status,training_date:row.training_date,created_at:row.created_at,submitted_at:row.submitted_at,trainer_name_snapshot:row.trainer_name_snapshot,trainer_employee_code_snapshot:row.submitted_by_employee_code},
  store:{id:store.id,store_code:store.store_code,store_name:store.store_name,state:store.state},
  category:{code:category},attendees,topics:safeTopics,evidence:evidence.filter(e=>allowedFiles.has(e.id)),
  counts:{topics:safeTopics.length,topics_covered:safeTopics.filter(t=>t.is_covered===true).length,attendees:attendees.length},
 };
}


// A bounded collection endpoint for exports. Authorize all requested IDs with
// the same report RPC before reading *any* attendee/topic/evidence detail.
// A missing or outside-scope session aborts the whole batch as the old export did.
export async function retailHkTrainingDetails(client,profile,access,ids,{mepc=false}={}){
 const {module,category,trainingClass}=context(profile,access,mepc);
 if(!Array.isArray(ids)||!ids.length||ids.length>25||ids.some(id=>typeof id!=='string'||!uuid.test(id))||new Set(ids).size!==ids.length)throw fail(400,'Select 1 to 25 distinct Training sessions.');
 const pointers=await rows(client.from('training_sessions').select('id,training_date').in('id',ids));
 const dates=new Map(pointers.map(p=>[p.id,p.training_date]));
 if(pointers.length!==ids.length||ids.some(id=>!/^\d{4}-\d{2}-\d{2}$/.test(dates.get(id)||'')))throw notFound();
 const groups=new Map(),authorized=new Map();
 for(const id of ids){
  const month=dates.get(id).slice(0,7);
  if(!groups.has(month))groups.set(month,[]);
  groups.get(month).push(id);
 }
 // One scoped report per represented month instead of one per session.
 for(const group of groups.values()){
  const days=group.map(id=>dates.get(id)).sort();
  const report=await retailMisReport(client,profile,access,module,{from:days[0],to:days.at(-1)});
  for(const id of group)authorized.set(id,locate(report,id,dates.get(id),access,category,trainingClass));
 }
 const readPages=async make=>{
  const all=[];
  for(let offset=0;offset<25000;offset+=1000){
   const page=await rows(make().order('training_session_id').order('created_at').order('id').range(offset,offset+999));
   all.push(...page);if(page.length<1000)return all;
  }
  throw fail(413,'Narrow the Training export selection.');
 };
 const allowedIds=[...new Set([...authorized.values()].flatMap(a=>[...a.allowedFiles]))];
 // Evidence IDs are unique but URL length is bounded. Never read an
 // unauthorized evidence id, even where its session id is authorized.
 const evidenceRead=async()=>{
  const result=[];
  for(let offset=0;offset<allowedIds.length;offset+=100){
   const chunk=allowedIds.slice(offset,offset+100);
   result.push(...await readPages(()=>client.from('training_evidence').select('id,training_session_id,training_session_topic_id,evidence_type,file_name,mime_type,file_size,created_at').in('training_session_id',ids).in('id',chunk)));
  }
  return result;
 };
 const [allTopics,allAttendees,allEvidence]=await Promise.all([
  readPages(()=>client.from('training_session_topics').select('id,training_session_id,topic_id,is_covered,topic:training_topics(id,category_id,module_name)').in('training_session_id',ids)),
  readPages(()=>client.from('training_session_attendees').select('id,training_session_id,employee_name,employee_code').in('training_session_id',ids)),
  evidenceRead(),
 ]);
 const bySession=(list,verify=()=>true)=>{
  const groups=new Map(ids.map(id=>[id,[]]));
  for(const {training_session_id,...row} of list){
   const bucket=groups.get(training_session_id);
   if(!bucket||!verify(training_session_id,row))throw fail(503,'Training detail returned unverified evidence.');
   bucket.push(row);
   if(bucket.length>1000)throw fail(413,'Narrow the Training export selection.');
  }
  return groups;
 };
 const evidenceOrdered=allEvidence.sort((a,b)=>String(a.created_at||'').localeCompare(String(b.created_at||''))||String(a.id).localeCompare(String(b.id))).map(item=>{const row={...item};delete row.created_at;return row;});
 const topics=bySession(allTopics),attendees=bySession(allAttendees),evidence=bySession(evidenceOrdered,(id,row)=>authorized.get(id).allowedFiles.has(row.id));
 return ids.map(id=>shapeDetail(authorized.get(id),category,topics.get(id),attendees.get(id),evidence.get(id)));
}
