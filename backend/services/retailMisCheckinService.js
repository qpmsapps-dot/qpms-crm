import { evaluateFoCheckInLocation } from './foCheckInLocationPolicyService.js';
const fail=(code,status=400)=>Object.assign(new Error(code),{code,status});
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
export async function validateRetailMisCheckin(client,access,body,options={}){
 const scope=access?.assignments?.find(a=>a.module==='retail_mis_field');
 const {identity}=access||{};
 if(!scope||!access.permissions?.includes('site_visit.create')||scope.role!==identity?.role||!uuid(identity?.profile_id)||!uuid(identity?.auth_user_id)||!identity?.employee_code)throw fail('mobile_access_denied',403);
 if(!body||Object.keys(body).some(k=>!['store_id','attendance_id','local_id','store_source','latitude','longitude','accuracy','gps_timestamp'].includes(k))||!uuid(body.store_id)||!uuid(body.attendance_id)||typeof body.local_id!=='string'||!/^[A-Za-z0-9_-]{1,160}$/.test(body.local_id)||body.store_source!=='RELIANCE_RETAIL')throw fail('invalid_checkin');
 const states=scope.configuration?.states;
 if(!Array.isArray(states)||!states.length)throw fail('mobile_access_denied',403);
 const [duty,store]=await Promise.all([
  client.from('fo_attendance').select('id,employee_code,fo_user_id,status,logout_time').eq('id',body.attendance_id).eq('fo_user_id',identity.employee_code).eq('employee_code',identity.employee_code).is('logout_time',null).maybeSingle(),
  client.from('reliance_retail_store_master').select('id,latitude,longitude,state,status,updated_at').eq('id',body.store_id).eq('status','Active').in('state',states).maybeSingle()
 ]);
 if(duty.error||store.error)throw fail('mobile_data_unavailable',503);
 const d=duty.data,s=store.data;
 if(!d||d.id!==body.attendance_id||d.employee_code!==identity.employee_code||d.fo_user_id!==identity.employee_code||d.logout_time!==null||String(d.status).toLowerCase()!=='active'||!s||s.id!==body.store_id||s.status!=='Active'||!states.includes(s.state))throw fail('retail_mis_checkin_denied',403);
 if(s.latitude===null||s.longitude===null||Number(s.latitude)===0||Number(s.longitude)===0)throw fail('invalid_store_coordinates',422);
 const evidence=evaluateFoCheckInLocation(body,s,options);
 const {data,error}=await client.rpc('rpc_retail_mis_issue_checkin',{p_actor:identity.profile_id,p_auth:identity.auth_user_id,p_duty:d.id,p_store:s.id,p_local:body.local_id,p_evidence:evidence});
 if(error||!uuid(data))throw fail('retail_mis_checkin_receipt_unavailable',error?.code==='42501'?403:error?.code==='22023'?409:503);
 return {...evidence,store_id:s.id,site_coordinates_updated_at:s.updated_at||null,retail_mis_checkin_receipt:data};
}
