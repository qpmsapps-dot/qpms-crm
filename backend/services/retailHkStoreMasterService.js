const failure=(message,statusCode=400)=>Object.assign(Error(message),{statusCode});
export const STORE_MASTER_FIELDS=Object.freeze(['id','baseline','request_id','store_code','store_name','state','store_format','city','hk_aop','mepc_aop','effective_from','reason','confirm_backdate','mode','preferred_store_code']);
export function validateStoreMasterSave(input={}){
 if(!input||Array.isArray(input)||Object.keys(input).some(k=>!STORE_MASTER_FIELDS.includes(k)))throw failure('Unsupported Store Master fields.');
 const data={...input};
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.request_id||''))throw failure('A submission request ID is required.');
 if(!['create','edit','deactivate','reactivate'].includes(data.mode))throw failure('Select a valid Store Master action.');
 if(typeof data.reason!=='string'||data.reason.trim().length<3||data.reason.length>2000)throw failure('Enter a reason of 3–2,000 characters.');
 if(Object.hasOwn(data,'preferred_store_code')){
  if(data.mode!=='edit'||['hk_aop','mepc_aop','store_code','state'].some(k=>Object.hasOwn(data,k)))throw failure('Save the store-code correction separately from AOP or geography.');
  if(typeof data.preferred_store_code!=='string'||!(/^[A-Z0-9][A-Z0-9_-]{0,99}$/.test(data.preferred_store_code.trim().toUpperCase())))throw failure('Enter a valid corrected store code.');
  data.preferred_store_code=data.preferred_store_code.trim().toUpperCase();
 }
 for(const field of ['hk_aop','mepc_aop'])if(Object.hasOwn(data,field)){
  const value=data[field];
  if(value===null||value===''){data[field]=null;continue;}
  if(!['string','number'].includes(typeof value)||!/^\d+(?:\.\d{1,4})?$/.test(String(value))||!Number.isFinite(Number(value))||Number(value)>9999999999.9999)throw failure('AOP must be nonnegative with up to four decimal places, within numeric(14,4).');
  data[field]=Number(value);
 }
 return data;
}
export async function hkStoreMasterCommand(client,profile,authUser,action,input={},environment=process.env){
 if(!['MIS_HK','CENTRAL_MIS'].includes(profile?.role)||!authUser?.id||profile.auth_user_id!==authUser.id)throw failure('Verified Retail MIS account required.',403);
 if(!['list','details','export','save','history-proposal'].includes(action))throw failure('Unsupported Store Master operation.');
 if(['save','history-proposal'].includes(action)&&environment.RETAIL_HK_STORE_MASTER_WRITES_ENABLED!=='true')throw failure('Store Master saving is not enabled for this release.',503);
 const data=action==='save'?validateStoreMasterSave(input):input;
 const {data:result,error}=await client.rpc('rpc_retail_hk_store_master_v2',{p_actor:profile.id,p_auth:authUser.id,p_action:action,p_data:data});
 if(error)throw failure(error.code==='23505'?'Store Code already exists. Use the existing store.':['PGRST202','42883','42P01'].includes(error.code)?'Store Master V2 database setup is pending.':error.message,({'42501':403,'23505':409,'40001':409,'PGRST202':503,'42883':503,'42P01':503}[error.code])||400);
 return result;
}
