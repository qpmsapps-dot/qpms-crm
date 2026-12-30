// Separate field Training route. Only fresh server-derived scope is attached;
// a body, header, profile metadata or role alias cannot set this WeakMap.
import {resolveRetailMisFieldAccess} from './retailMisMobileAccessService.js';
const grants=new WeakMap();
const error=(statusCode,code,message)=>Object.assign(new Error(message),{statusCode,code});
const deny=()=>error(403,'retail_mis_training_scope','Training is outside your assigned field scope.');
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
export const fieldTrainingScope=p=>grants.get(p)||null;
export {retailMisFieldTrainingPath as fieldTrainingPath} from '../shared/retailMisAccess.js';
export async function bindFieldTrainingProfile(client,auth,profile){
 let access;try{access=await resolveRetailMisFieldAccess(client,auth,profile)}catch(e){throw error(e.status||403,e.code||'mobile_access_denied','Retail MIS field Training access is not enabled.')}
 const a=access.assignments.find(x=>x.module==='retail_mis_field'),permissions=access.permissions;
 const categories=[...(permissions.includes('training.hk.create')?['hk']:[]),...(permissions.includes('training.mepc.create')?['technical_mep']:[])];
 if(!a||!categories.length)throw deny();
 const next={...profile};grants.set(next,Object.freeze({employee:access.identity.employee_code,states:Object.freeze([...a.configuration.states]),categories:Object.freeze(categories)}));
 return next;
}
export function assertFieldTrainingCategory(profile,category){
 const scope=fieldTrainingScope(profile);if(scope&&!scope.categories.includes(category))throw deny();
}
export const fieldTrainingOwn=(scope,row)=>row?.fo_user_id===scope.employee&&row?.employee_code===scope.employee;
export function assertFieldTrainingVisit(scope,duty,visit,{active=false}={}){
 if(!fieldTrainingOwn(scope,duty)||!fieldTrainingOwn(scope,visit)||visit.attendance_id!==duty.id||!uuid(visit.retail_store_id)||
 !scope.states.includes(visit.state)||visit.business!=='Reliance Retail'||!visit.check_in_time||
 !uuid(visit.metadata?.retail_mis_checkin_receipt_id))throw deny();
 if(active&&(duty.logout_time||String(duty.status).toLowerCase()!=='active'||visit.checkout_time||visit.check_out_time))
 throw error(409,'site_visit_not_active','Start Day and an active Check-In are required.');
}
const rows=async q=>{const {data,error:e}=await q;if(e)throw e;return data||[]};
export async function currentFieldTrainingVisit(client,profile){
 const scope=fieldTrainingScope(profile);if(!scope)throw deny();
 const found=await rows(client.from('fo_site_visits').select('*').eq('employee_code',scope.employee).eq('fo_user_id',scope.employee)
 .is('checkout_time',null).is('check_out_time',null).limit(2));
 if(found.length!==1)throw error(409,'site_visit_not_active','Start Day and an active Check-In are required.');
 const visit=found[0];
 const {data:duty,error:e}=await client.from('fo_attendance').select('*').eq('id',visit.attendance_id).maybeSingle();if(e)throw e;
 assertFieldTrainingVisit(scope,duty,visit,{active:true});
 const {data:store,error:se}=await client.from('reliance_retail_store_master').select('*').eq('id',visit.retail_store_id).eq('status','Active').in('state',scope.states).maybeSingle();
 if(se)throw se;if(!store||store.id!==visit.retail_store_id||store.state!==visit.state||store.status!=='Active')throw deny();
 return {duty,visit,store};
}
// Own field history only. Batch parent/category/store checks for list (no
// per-session queries); called before reading attendees, evidence or topics.
export async function filterFieldTrainingSessions(client,profile,sessions,envelopes){
 const scope=fieldTrainingScope(profile);if(!scope)return sessions;
 const eligible=sessions.filter(s=>{const e=envelopes.get(s.id);return e&&fieldTrainingOwn(scope,e)&&e.attendance_id===s.attendance_id&&e.site_visit_id===s.site_visit_id&&
 e.retail_store_id===s.retail_store_id&&scope.states.includes(s.state_snapshot)&&uuid(s.retail_store_id)&&uuid(s.attendance_id)&&uuid(s.site_visit_id)&&s.access_client_code==='reliance_retail';});
 if(!eligible.length)return [];
 const uniq=k=>[...new Set(eligible.map(s=>s[k]))];
 const [duty,visit,store,categories]=await Promise.all([
 rows(client.from('fo_attendance').select('id,fo_user_id,employee_code,status,logout_time').in('id',uniq('attendance_id'))),
 rows(client.from('fo_site_visits').select('id,fo_user_id,employee_code,attendance_id,retail_store_id,state,business,check_in_time,checkout_time,check_out_time,metadata').in('id',uniq('site_visit_id'))),
 rows(client.from('reliance_retail_store_master').select('id,state').in('id',uniq('retail_store_id'))),
 rows(client.from('training_categories').select('id,code').in('id',uniq('category_id')))
 ]);
 const by=xs=>new Map(xs.map(x=>[x.id,x]));const d=by(duty),v=by(visit),r=by(store),c=by(categories);
 return eligible.filter(s=>{
  const store=r.get(s.retail_store_id),visit=v.get(s.site_visit_id);
  if(!store||store.state!==s.state_snapshot||visit?.retail_store_id!==s.retail_store_id||visit?.state!==s.state_snapshot||!scope.categories.includes(c.get(s.category_id)?.code))return false;
  try{assertFieldTrainingVisit(scope,d.get(s.attendance_id),visit);return true}catch{return false}
 });
}

// Only used by the explicit authenticated upload-grant handler. Never applied
// to session lists/detail or view responses; no URL signing is performed here.
export function fieldTrainingUploadResult(upload) {
 const path=upload?.signed_upload_url;
 return typeof path==='string'&&path.startsWith('/api/training/sessions/')
  ? {...upload,signed_upload_url:path.replace('/api/training/','/api/mobile-access/training/')}
  : upload;
}
