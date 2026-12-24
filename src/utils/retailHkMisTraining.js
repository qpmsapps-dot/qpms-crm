import {filterTrainingRows} from './trainingView.js';
const ROOT = '/api/reliance-retail/mis';
const encode = encodeURIComponent;
export const hkTrainingEvidenceReference = (id, item, mepc=false) => `${ROOT}/existing-evidence/${mepc?'training-mepc':'training-hk'}/${encode(id)}/${encode(item)}`;

export async function loadHkMisTraining(request, range, mepc=false) {
 const trainingClass=mepc?'MEPC':'HK',category=mepc?'technical_mep':'hk';
 const {data} = await request({url:`${ROOT}/report/${mepc?'training-mepc':'training-hk'}`,params:{from:range.from,to:range.to}});
 const report = data?.result;
 if (report?.category !== category || report.read_only !== true ||
     report.from !== range.from || report.to !== range.to ||
     !Array.isArray(report.stores) || !Array.isArray(report.rows) || !Array.isArray(report.evidence) ||
     report.counts?.completed_sessions !== report.rows.length) {
  throw Error('The server did not confirm a complete authorized HK Training report.');
 }
 const stores = report.stores.map(({id,store_code,store_name,state})=>({id,store_code,store_name,state}));
 const storeIndex = new Map();
 for (const store of stores) {
  const key = String(store.store_code).toUpperCase().trim();
  if (!store.id || !store.state || !store.store_code || storeIndex.has(key)) throw Error('Authorized HK Training store identity could not be verified.');
  storeIndex.set(key,store);
 }
 const byId = new Map(), details = new Map(), evidenceIds = new Set();
 for (const row of report.rows) {
  const store = storeIndex.get(String(row.store_code).toUpperCase().trim());
  if (!row.id || byId.has(row.id) || row.source_kind !== 'existing_fo_training' || row.training_class !== trainingClass ||
      !['submitted','completed'].includes(row.status) || !store || store.state !== row.state ||
      (row.retail_store_id && row.retail_store_id !== store.id) || !/^\d{4}-\d{2}-\d{2}$/.test(row.training_date) ||
      row.training_date < range.from || row.training_date > range.to) {
   throw Error('An HK Training record is outside the verified scope. No records or export were loaded.');
  }
  const topicNames = Array.isArray(row.topic_names) ? row.topic_names.filter(name=>typeof name==='string'&&name.trim()) : null;
  const derived = {id:row.id,store,state:store.state,canonical_store_id:store.id,training_class:trainingClass,ownership:{known:false,zone_id:null,fo_profile_id:null},training_date:row.training_date,category:{code:category},
   status:row.status,source_kind:row.source_kind,trainer_name:row.trainer_name_snapshot,submitted_at:row.submitted_at,
   topic_count:topicNames?.length??null,attendee_count:null,evidence_count:0};
  byId.set(row.id,derived);
  details.set(row.id,{session:{id:row.id,training_date:row.training_date,trainer_name_snapshot:row.trainer_name_snapshot,
   status:row.status,submitted_at:row.submitted_at},store,category:{code:category},topics:topicNames?.map(name=>({topic:{module_name:name}}))??[],evidence:[]});
 }
 for (const evidence of report.evidence) {
  const detail = details.get(evidence.record_id);
  if (!detail || !evidence.id || evidenceIds.has(evidence.id) || evidence.existing !== true || evidence.status !== 'uploaded') {
   throw Error('HK Training evidence scope could not be verified.');
  }
  evidenceIds.add(evidence.id);
  const mime = typeof evidence.mime_type==='string'?evidence.mime_type:'';
  detail.evidence.push({id:evidence.id,mime_type:mime,
   evidence_type:mime.startsWith('image/')?'photo':mime==='application/pdf'?'document':null,
   label:evidence.topic_name||'Training evidence'});
  byId.get(evidence.record_id).evidence_count++;
 }
 return {rows:[...byId.values()],details,snapshot:{stores,zones:[],fos:[],assignments:[],ownership:[]},range,mepc};
}

export function scopedTrainingDetail(report,id) {
 const detail=report?.details.get(id);
 if (!detail) throw Error('This HK Training record is no longer in your authorized selection. Refresh the report.');
 return detail;
}

export async function authorizeHkTrainingEvidence(request,id,evidenceId,mepc=false) {
 const response=await request({url:hkTrainingEvidenceReference(id,evidenceId,mepc)});
 const url=response.data?.result?.url;
 if(!url||new URL(url).protocol!=='https:')throw Error('Evidence link unavailable.');
 return url;
}

export function filterHkTrainingRows(rows,filter={},query) {
 return filterTrainingRows(rows.filter(row=>!filter.state||row.state===filter.state),{...filter,state:''},query);
}

export async function fetchHkTrainingDetail(request,scoped,id) {
 const expected=scopedTrainingDetail(scoped,id);
 const {data}=await request({url:`${ROOT}/${scoped.mepc?'mepc':'hk'}-training/sessions/${encode(id)}`});
 return verifyHkTrainingDetail(scoped,id,expected,data?.result);
}
function verifyHkTrainingDetail(scoped,id,expected,detail){
 if(detail?.session?.id!==id||detail.category?.code!==(scoped.mepc?'technical_mep':'hk')||detail.session.training_date!==expected.session.training_date||detail.store?.id!==expected.store.id||detail.store.state!==expected.store.state||!['submitted','completed'].includes(detail.session.status)||!Array.isArray(detail.topics)||!Array.isArray(detail.attendees)||!Array.isArray(detail.evidence))
  throw Error('The HK Training detail no longer matches this report. Refresh and retry.');
 return detail;
}


export async function fetchHkTrainingDetails(request,scoped,ids){
 if(!Array.isArray(ids)||ids.length>25||new Set(ids).size!==ids.length)throw Error('Invalid Training session batch.');
 if(!ids.length)return [];
 const expected=ids.map(id=>scopedTrainingDetail(scoped,id));
 const {data}=await request({url:`${ROOT}/${scoped.mepc?'mepc':'hk'}-training/sessions/batch`,params:{ids:ids.join(',')}});
 const details=data?.result;
 if(!Array.isArray(details)||details.length!==ids.length)throw Error('The Training batch is incomplete. Refresh and retry.');
 return details.map((detail,index)=>verifyHkTrainingDetail(scoped,ids[index],expected[index],detail));
}
