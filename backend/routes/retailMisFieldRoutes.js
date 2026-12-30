// Review-only mounted endpoints. No access if database entitlement is absent.
import express from 'express';
import {resolveRetailMisFieldAccess} from '../services/retailMisMobileAccessService.js';
import {validateRetailMisCheckin} from '../services/retailMisCheckinService.js';
import {listRetailMisFieldStores,listRetailMisOwnTravel,retailMisOwnEndDayStatus} from '../services/retailMisFieldQueries.js';
export function createRetailMisFieldRouter({requireAuth,getClient,resolveAccess=resolveRetailMisFieldAccess,stores=listRetailMisFieldStores,travel=listRetailMisOwnTravel,checkin=validateRetailMisCheckin,endDay=retailMisOwnEndDayStatus}){
 const router=express.Router();
 const handler=(key,fn)=>async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  try{
   const client=getClient(),access=await resolveAccess(client,req.authUser,req.profile);
   const value=await fn(client,access,req.query||{});
   res.json({ok:true,[key]:value});
  }catch(err){
   const status=[400,401,403,503].includes(err.status)?err.status:503;
   res.status(status).json({ok:false,code:status===503?'mobile_data_unavailable':err.code,message:status===403?'Retail MIS field access is not enabled.':status===400?'Invalid request.':'The authorized data could not be loaded.'});
  }
 };
 // Exact routes only; don't intercept or modify normal mobile login paths.
 router.get('/retail-stores',requireAuth,handler('result',stores));
 router.get('/travel/own',requireAuth,handler('report',travel));
 router.post('/travel/end-day-status',requireAuth,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  try{
   const client=getClient(),access=await resolveAccess(client,req.authUser,req.profile);
   const result=await endDay(client,access,req.profile,req.body);
   res.status(result.status==='persisted'?200:202).json({ok:true,...result});
  }catch(err){
   const code=err.status||err.statusCode,status=[400,401,403,404,409,503].includes(code)?code:503;
   res.status(status).json({ok:false,code:status===503?'KM_END_DAY_STATUS_UNAVAILABLE':err.code,
    retryable:status===503,message:status===409?'Completed attendance is required.':status===403?'Retail MIS field access is not enabled.':status===404?'Owned attendance was not found.':status===400?'Invalid End Day request.':'End Day status is unavailable.'});
  }
 });
 router.post('/retail-checkin',requireAuth,async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  try{
   const client=getClient(),access=await resolveAccess(client,req.authUser,req.profile);
   const evidence=await checkin(client,access,req.body);
   res.json({ok:true,evidence});
  }catch(err){
   const code=err.status||err.statusCode;
   const status=[400,401,403,409,422,503].includes(code)?code:503;
   res.status(status).json({ok:false,code:status===503?'mobile_data_unavailable':err.code,
    message:status===422?'A fresh, accurate GPS fix and registered store location are required.':status===409?'Check-in is no longer current. Refresh the active visit before retrying.':status===403?'Retail MIS check-in is not authorized.':'Check-in could not be validated.'});
  }
 });
 return router;
}
