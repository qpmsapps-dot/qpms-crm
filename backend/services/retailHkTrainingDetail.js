import {assertRetailMis} from '../shared/retailMisAccess.js';
import {retailMisReport} from './retailMisService.js';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail=(statusCode,message)=>Object.assign(Error(message),{statusCode});
async function rows(request){
 const {data,error}=await request;
 if(error||!Array.isArray(data))throw fail(503,'Training detail unavailable.');
 return data;
}
export async function retailHkTrainingDetail(client,profile,access,id,{mepc=false}={}){
 const role=mepc?'MIS_MEPC':'MIS_HK',module=mepc?'training-mepc':'training-hk',category=mepc?'technical_mep':'hk',trainingClass=mepc?'MEPC':'HK';
 if(![role,'CENTRAL_MIS'].includes(access?.role)||(access?.role==='CENTRAL_MIS'&&profile?.role!==access.role)||!Array.isArray(access.states)||!access.states.length)throw fail(403,'Active HK MIS assignment required.');
 assertRetailMis(access,module);
 if(!uuid.test(id))throw fail(400,'Select a valid Training session.');
 const pointer=(await rows(client.from('training_sessions').select('id,training_date').eq('id',id).limit(1)))[0];
 const notFound=()=>fail(404,'Training session was not found in your scope.');
 if(!pointer?.training_date)throw notFound();
 const report=await retailMisReport(client,profile,access,module,{from:pointer.training_date,to:pointer.training_date});
 const row=report.category===category&&report.rows?.find(r=>r.id===id&&r.training_class===trainingClass&&['submitted','completed'].includes(r.status)&&access.states.includes(r.state));
 const store=row&&report.stores?.find(s=>s.id===row.retail_store_id&&s.state===row.state);
 if(!row||!store)throw notFound();
 const allowedFiles=new Set((report.evidence||[]).filter(e=>e.existing===true&&e.record_id===id&&e.status==='uploaded').map(e=>e.id));
 const [topics,attendees,evidence]=await Promise.all([
  rows(client.from('training_session_topics').select('id,topic_id,is_covered,topic:training_topics(id,category_id,module_name)').eq('training_session_id',id).order('created_at')),
  rows(client.from('training_session_attendees').select('id,employee_name,employee_code').eq('training_session_id',id).order('created_at')),
  allowedFiles.size?rows(client.from('training_evidence').select('id,training_session_topic_id,evidence_type,file_name,mime_type,file_size').eq('training_session_id',id).in('id',[...allowedFiles]).order('created_at')):[],
 ]);
 const safeTopics=topics.filter(t=>t.topic?.category_id===row.category_id);
 return {
  session:{id:row.id,status:row.status,training_date:row.training_date,created_at:row.created_at,submitted_at:row.submitted_at,trainer_name_snapshot:row.trainer_name_snapshot,trainer_employee_code_snapshot:row.submitted_by_employee_code},
  store:{id:store.id,store_code:store.store_code,store_name:store.store_name,state:store.state},
  category:{code:category},attendees,topics:safeTopics,evidence:evidence.filter(e=>allowedFiles.has(e.id)),
  counts:{topics:safeTopics.length,topics_covered:safeTopics.filter(t=>t.is_covered===true).length,attendees:attendees.length},
 };
}
