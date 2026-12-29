import { createHash } from 'node:crypto';
import { ordinaryFoCohort } from './ordinaryFoMobileAccess.js';
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v);
const key=v=>String(v??'').trim().toUpperCase().replace(/[^A-Z0-9]/g,'');
const roleKey=v=>({OM:'OPERATIONSMANAGER',KEYACCOUNTMANAGER:'KAM'})[key(v)]||key(v);
const deny=()=>Object.assign(new Error('mobile_access_denied'),{status:403,code:'mobile_access_denied'});
const unavailable=()=>Object.assign(new Error('mobile_access_unavailable'),{status:503,code:'mobile_access_unavailable'});
const demo=v=>v?.is_demo===true||v?.read_only===true||v?.isDemoReadOnly===true;

export function klManagerIdentityHash(authId,profileId,role,state){
 return createHash('sha256').update([authId.toLowerCase(),profileId.toLowerCase(),roleKey(role),key(state)].join(':')).digest('hex');
}

export async function resolveKlRetailManagerMobileAccess(client,auth,profile,configured,now=Date.now(),branchHeadConfigured){
 if(!uuid(auth?.id)||!uuid(profile?.id))return null;
 const role=roleKey(profile.role),state=key(profile.state);
 const branchHead=role==='BRANCHHEAD';
 const cohort=branchHead?branchHeadConfigured:configured;
 if(!ordinaryFoCohort(cohort).has(klManagerIdentityHash(auth.id,profile.id,role,profile.state)))return null;
 if(auth.is_anonymous===true||profile.auth_user_id!==auth.id||profile.is_active!==true||
    profile.mobile_access_enabled!==true||key(profile.status)!=='ACTIVE'||
    !(branchHead?key(profile.business)==='ALLBUSINESSES':
      ['OPERATIONSMANAGER','KAM'].includes(role)&&['RELIANCERETAIL','RELIANCE'].includes(key(profile.business)))||
    !['KL','KERALA'].includes(state)||typeof profile.employee_code!=='string'||!profile.employee_code.trim()||
    demo(profile)||demo(profile.metadata)||demo(auth.app_metadata))throw deny();
 const {data,error}=await client.rpc(branchHead?'rpc_mobile_kl_branch_head_scope_v1':'rpc_mobile_kl_retail_manager_scope_v1',{
   p_auth_user_id:auth.id,p_profile_id:profile.id,
 });
 if(error)throw error.code==='42501'?deny():unavailable();
 if(data?.kind==='pilot')return null;
 if(data?.kind!=='kl_retail_manager'||data.auth_user_id!==auth.id||data.profile_id!==profile.id||
  data.employee_code!==profile.employee_code.trim()||data.role!==role||data.state!==profile.state||
  typeof data.mepc_training!=='boolean')throw unavailable();
 // Preserve ordinary self work and legacy site activity capability; the existing
 // structured Training backend remains the authority for MEPC category/store.
 // No FO/HK structured grant, Deep Cleaning independent grant or cross-employee admin grant.
 const permissions=['mobile.login','attendance.start_day','attendance.end_day','travel.gps_tracking',
 'travel.km_tracking','travel.claim.create','site_visit.create','mobile.tasks.view','mobile.activity.create'];
 const modules=['travel','site_visits','tasks'];
 if(data.mepc_training){permissions.push('training.mepc.create');modules.push('training');}
 const access={
  schema_version:1,channel:'mobile',admission_enabled:true,
  identity:{auth_user_id:auth.id,profile_id:profile.id,employee_code:data.employee_code,role:profile.role,business:profile.business},
  account:{active:true,mobile_access_enabled:true,web_access_enabled:profile.web_access_enabled===true,status:profile.status},
  permissions,modules,
  assignments:[{id:profile.id,role:profile.role,module:'retail_management',permissions,
    scopes:[{scope_type:'employee_self',scope_id:profile.id}],
    configuration:{training_contract:'retail_management',retail_state:profile.state}}],
 };
 return {...access,revision:createHash('sha256').update(JSON.stringify(access)).digest('hex'),
   issued_at:new Date(now).toISOString(),expires_at:new Date(now+60000).toISOString(),refresh_after_seconds:30};
}
