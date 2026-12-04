import {isInitialRetailAdmin} from './retailInitialAdminAccess.js';

export const HK_HISTORICAL_APPROVAL_PATHS=['/decide','/apply','/saved-review/decide','/saved-review/aop-apply'];
// Read the persisted policy, never caller-supplied changes or actor IDs. The
// SQL decision/application functions independently enforce the same boundary.
export function createHkHistoricalApprovalGuard({getClient}){
 return async(req,res,next)=>{
  if(req.method!=='POST')return next();
  if(!req.profile?.id||!req.authUser?.id)return res.status(401).json({ok:false,message:'Authentication required.'});
  const ids=req.body?.proposal_id?[req.body.proposal_id]:req.body?.proposal_ids||[];
  if(!Array.isArray(ids)||ids.length>1000||ids.some(id=>typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))return res.status(400).json({ok:false,message:'Valid proposal IDs required.'});
  if(!ids.length)return next();
  try{
   const {data,error}=await getClient().from('retail_provisional_proposals').select('id,changes').in('id',[...new Set(ids)]);
   if(error||!Array.isArray(data))throw Error('Proposal policy unavailable');
   if(data.some(p=>p.changes?.authorization_policy==='HK_MIS_HISTORY_V2')&&!isInitialRetailAdmin(req.profile,req.authUser))return res.status(403).json({ok:false,message:'Historical HK-MIS AOP corrections require the authenticated QPMSADMIN account.'});
   return next();
  }catch{return res.status(503).json({ok:false,message:'Historical approval authority could not be verified. No change was applied.'});}
 };
}
