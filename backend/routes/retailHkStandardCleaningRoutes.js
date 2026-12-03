import {retailHkStandardCleaningReport,retailHkStandardCleaningEvidence} from '../services/retailHkStandardCleaningService.js';

// Mount only after authenticated Retail MIS assignment middleware.
export function registerRetailHkStandardCleaningRoutes(router,{getClient}){
 const send=(key,work)=>async(req,res)=>{
  try{
   const value=await work(getClient(),req);
   res.set('Cache-Control','private, no-store').json({ok:true,[key]:value});
  }catch(error){
   const status=error.statusCode||503;
   res.status(status).json({ok:false,message:status>=500?'Scoped HK MIS cleaning information unavailable.':error.message});
  }
 };
 router.get('/hk-standard/cleaning',send('report',(client,r)=>retailHkStandardCleaningReport(client,r.profile,r.retailMis,r.query)));
 router.get('/hk-standard/cleaning/:id/evidence',send('uploads',(client,r)=>retailHkStandardCleaningEvidence(client,r.profile,r.retailMis,r.params.id,r.query)));
}
