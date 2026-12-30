import {ownedEndDayKmStatus} from './foOwnedEndDayKmService.js';
// Review-only queries. All callers must resolve the exact fresh MIS field
// contract; no caller-provided profile, employee code or unrestricted state.
const error = (code,status=400) => Object.assign(new Error(code),{code,status});
const uuid = value => typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
function granted(contract, permission) {
  const w=contract?.assignments?.find(a=>a.module==='retail_mis_field'&&a.configuration?.workspace==='retail_mis_field');
  if (!w||!contract.permissions?.includes(permission)||w.role!==contract.identity?.role||
    !Array.isArray(w.configuration.states)||!w.configuration.states.length||!contract.identity?.employee_code) throw error('mobile_access_denied',403);
  return {states:w.configuration.states,employee:contract.identity.employee_code};
}
const rows=async query=>{const {data,error:err}=await query;if(err)throw error('mobile_data_unavailable',503);if(!Array.isArray(data))throw error('mobile_data_unavailable',503);return data;};
const string=(v,max)=>typeof v==='string'?v.slice(0,max):'';
function int(v,d,min,max){if(v===undefined)return d;if(typeof v!=='string'||!/^\d+$/.test(v))throw error('invalid_pagination');const n=Number(v);if(!Number.isSafeInteger(n)||n<min||n>max)throw error('invalid_pagination');return n;}
function keys(input,allowed){if(!input||typeof input!=='object'||Object.keys(input).some(x=>!allowed.includes(x)))throw error('unsupported_query');}
function validCoordinate(lat,lon){return lat!==null&&lon!==null&&lat!==''&&lon!==''&&Number.isFinite(Number(lat))&&Number.isFinite(Number(lon))&&Math.abs(Number(lat))<=90&&Math.abs(Number(lon))<=180&&Number(lat)!==0&&Number(lon)!==0;}
export async function listRetailMisFieldStores(client,contract,input={}){
 keys(input,['q','offset','limit']);
 const {states}=granted(contract,'site_visit.create');
 const offset=int(input.offset,0,0,2500),limit=int(input.limit,100,1,500);
 const q=string(input.q,80).replace(/[^\p{L}\p{N} -]/gu,' ').trim();
 let query=client.from('reliance_retail_store_master').select('id,store_code,store_name,state,status,latitude,longitude,gps_accuracy,location_status')
   .eq('status','Active').in('state',states);
 if(q)query=query.or(`store_code.ilike.%${q}%,store_name.ilike.%${q}%`);
 const result=await rows(query.order('store_code').order('id').range(offset,offset+limit));
 if(result.some(r=>!uuid(r.id)||r.status!=='Active'||!states.includes(r.state)))throw error('store_scope_unverified',503);
 return {stores:result.slice(0,limit).map(s=>({id:s.id,store_code:s.store_code,store_name:s.store_name,state:s.state,
  latitude:validCoordinate(s.latitude,s.longitude)?s.latitude:null,longitude:validCoordinate(s.latitude,s.longitude)?s.longitude:null,
  gps_accuracy:s.gps_accuracy,location_status:s.location_status,client_name:'Reliance Retail',business:'Reliance Retail',store_source:'RELIANCE_RETAIL'})),
  has_more:result.length>limit,offset,limit};
}
function date(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))throw error('invalid_date_range');const d=new Date(v+'T00:00:00Z');if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==v)throw error('invalid_date_range');return d;}
function amount(v){if(v===null||v===undefined||v==='')return null;const n=Number(v);return Number.isFinite(n)&&n>=0?n:null;}
function total(values){const valid=values.filter(n=>n!==null);return valid.length?Math.round(valid.reduce((a,b)=>a+b,0)*100)/100:null;}
function groupSummary(items,claims,periodKey){
 const periods=new Map();for(const r of items){const k=periodKey(r.date);if(!periods.has(k))periods.set(k,[]);periods.get(k).push(r);}
 return [...periods.entries()].map(([period,attendance])=>{
   const ids=new Set(attendance.map(r=>r.id)),related=claims.filter(c=>ids.has(c.attendance_id));
   return {period,sessions:attendance.length,approved_km:total(attendance.map(r=>r.total_approved_km)),route_km:total(attendance.map(r=>r.total_route_km)),unknown_route_km:attendance.filter(r=>r.total_route_km===null).length,petrol_amount:total(attendance.map(r=>r.petrol_amount)),claim_count:related.length,fare_amount:total(related.map(r=>r.fare_amount))};
 });
}
export async function listRetailMisOwnTravel(client,contract,input={}){
 keys(input,['from','to']);
 const {employee}=granted(contract,'travel.claim.view_own');
 const from=date(input.from),to=date(input.to);if(to<from||to-from>30*86400000)throw error('invalid_date_range');
 const attendance=await rows(client.from('fo_attendance').select('id,fo_user_id,employee_code,attendance_date,status,travel_mode,total_approved_km,total_route_km,petrol_amount')
  .eq('fo_user_id',employee).eq('employee_code',employee).gte('attendance_date',input.from).lte('attendance_date',input.to)
  .order('attendance_date').order('id').limit(501));
 if(attendance.length>500||attendance.some(r=>!uuid(r.id)||r.employee_code!==employee||r.fo_user_id!==employee||r.attendance_date<input.from||r.attendance_date>input.to))throw error('travel_scope_unverified',503);
 const days=new Map(attendance.map(r=>[r.id,r.attendance_date]));if(days.size!==attendance.length)throw error('travel_scope_unverified',503);
 const claims=[];
 // Bound each batch and reject possible truncation, never include another
 // employee's claim or an orphan. Read existing amounts, never credit/reprice.
 for(let i=0;i<attendance.length;i+=100){
  const batch=attendance.slice(i,i+100).map(r=>r.id),ids=new Set(batch);
  const result=await rows(client.from('fo_travel_expense_claims').select('id,attendance_id,employee_code,fo_user_id,travel_mode,fare_amount,status')
   .eq('fo_user_id',employee).eq('employee_code',employee).in('attendance_id',batch).order('id').limit(501));
  if(result.length>500||result.some(r=>!uuid(r.id)||!ids.has(r.attendance_id)||r.employee_code!==employee||r.fo_user_id!==employee))throw error('travel_scope_unverified',503);
  for(const c of result) claims.push({id:c.id,attendance_id:c.attendance_id,date:days.get(c.attendance_id),travel_mode:c.travel_mode,fare_amount:amount(c.fare_amount),status:c.status});
 }
 if(new Set(claims.map(c=>c.id)).size!==claims.length)throw error('travel_scope_unverified',503);
 const items=attendance.map(r=>({id:r.id,date:r.attendance_date,status:r.status,travel_mode:r.travel_mode,total_approved_km:amount(r.total_approved_km),total_route_km:amount(r.total_route_km),petrol_amount:amount(r.petrol_amount)}));
 return {from:input.from,to:input.to,rows:items,claims,daily_summary:groupSummary(items,claims,d=>d),monthly_summary:groupSummary(items,claims,d=>d.slice(0,7)),note:'Existing recorded payable and submitted expense values; not a payment confirmation.'};
}

// Same existing completed-duty confirmation, strictly own actor. Never calls
// manual recalculation, worker enqueue, or any financial write path.
export async function retailMisOwnEndDayStatus(client,contract,profile,input={},environment=process.env){
 const {employee}=granted(contract,'attendance.end_day');
 keys(input,['attendance_id','fo_user_id','date']);
 if(!uuid(input.attendance_id)||(input.fo_user_id!==undefined&&input.fo_user_id!==employee))throw error('invalid_end_day_request');
 if(input.date!==undefined)date(input.date);
 if(profile.employee_code!==employee||profile.id!==contract.identity.profile_id)throw error('mobile_access_denied',403);
 const result=await ownedEndDayKmStatus(client,profile,{attendance_id:input.attendance_id},environment,{strictOwnerCode:employee});
 if(!result||(input.date!==undefined&&input.date!==result.date))throw error('end_day_not_found',404);
 return result;
}
