import {centralStandardProfile,centralAttendance,centralDashboard,centralManpowerHistory} from '../services/retailCentralStandardService.js';
import {phase6AdminReadAccess} from '../services/phase6AdminReadAccess.js';
import {createRetailHkStoreMasterRouter} from './retailHkStoreMasterRoutes.js';
import express from 'express';
import {gateCombinedMutationRoutes} from '../services/combinedReleaseGate.js';
import {assertRetailMis,RETAIL_MIS_ROLES,RETAIL_MIS_MODULES,retailMisScopeStates,RETAIL_MIS_ASSIGNABLE_ROLES,isRetailMisOnboardingAdmin} from '../shared/retailMisAccess.js';
import {retailMisAccess,retailMisReport,retailMisPermissions,retailMisQuotation,misRpc,signMisTrainingEvidence,signMisTrainingEvidenceBatch} from '../services/retailMisService.js';
import {mepcMaintenanceReport,mepcMaintenanceComplete} from '../services/retailOperationsService.js';
import {isInitialRetailAdmin} from '../services/retailInitialAdminAccess.js';
import {retailHkStandardAttendance,retailMepcStandardAttendance} from '../services/retailHkMisStandardService.js';
import {retailHkMisOperations} from '../services/retailHkMisOperationsService.js';
import {retailHkMisOperationsRoute} from '../services/retailHkMisOperationsRouteService.js';
import {retailHkMisOperationsHistory} from '../services/retailHkMisOperationsHistoryService.js';
import {previewRetailAttendance,retailAttendanceEmployees,retailAttendanceExceptions} from '../services/retailAttendanceService.js';
import {commitMisAttendance,misAttendanceStatus} from '../services/retailAttendanceCommitService.js';
import {parseCleaningPlan,cleaningPlanCommand,cleaningScheduleWriterAccess,cleaningScheduleAdminAccess} from '../services/retailCleaningPlanService.js';
import {hkMisScheduleImportCapability,hkMisScheduleImportCommand} from '../services/retailHkMisSchedule.js';
import {retailHkTrainingDetail,retailHkTrainingDetails} from '../services/retailHkTrainingDetail.js';
import {retailHkCleaningReport,retailHkCleaningEvidence,retailHkCleaningEvidenceBatch} from '../services/retailHkCleaningReadService.js';
import {signVerifiedFoCleaningSource} from '../services/retailCleaningFoLinkService.js';
import {isOos12Specialist,requireOos12Environment} from '../shared/retailOos12Workflow.js';
export function createRetailMisRouter({getClient,environment=process.env}){
 const router=express.Router();
gateCombinedMutationRoutes(router,{normalOperations:true,getClient,matches:path=>path==='/command/:module'||path.startsWith('/evidence/')||path.startsWith('/cleaning/')&&!path.endsWith('/preview'),shouldGate:async req=>{
  const scoped=module=>['cleaning','training-hk','training-mepc'].includes(module);
  if(req.params.module)return !(req.params.module==='training-mepc'&&req.retailMis?.role==='MIS_MEPC')&&scoped(req.params.module);
  if(req.path==='/evidence/prepare')return !(req.body?.module==='training-mepc'&&req.retailMis?.role==='MIS_MEPC')&&scoped(req.body?.module);
  if(req.path.startsWith('/evidence/')){
   const module=await misRpc(getClient(),'rpc_retail_mis_evidence_module_v1',{p_actor:req.profile.id,p_evidence:req.params.id||req.body?.id});
   if(typeof module!=='string')throw Error('Evidence scope unavailable');
   return scoped(module);
  }
  return true;
 }});
 const run=fn=>async(req,res)=>{try{res.json({ok:true,result:await fn(req,getClient())});}catch(e){res.status(e.statusCode||400).json({ok:false,message:e.statusCode===503?'Retail MIS capability or approved activation is unavailable.':e.message});}};
 const planAccess=r=>{if((r.cleaningScheduleAdmin||r.cleaningScheduleWriter)&&r.retailMis?.active)return;assertRetailMis(r.retailMis,'cleaning');};
 router.get('/mepc-training/review',run(async(r,c)=>{
  if(!isInitialRetailAdmin(r.profile,r.authUser))throw Object.assign(Error('Retail administrator required.'),{statusCode:403});
  if(environment.RETAIL_MEPC_TRAINING_WRITES_ENABLED!=='true')return {active:false,rows:[]};
  return {active:true,rows:await misRpc(c,'rpc_retail_mepc_training_review',{p_actor:r.profile.id,p_auth:r.authUser.id,p_from:r.query.from,p_to:r.query.to})};
 }));
 router.get('/mepc-training/review/evidence/:id',run(async(r,c)=>{
  if(!isInitialRetailAdmin(r.profile,r.authUser)||environment.RETAIL_MEPC_TRAINING_WRITES_ENABLED!=='true')throw Object.assign(Error('Retail administrator required.'),{statusCode:403});
  const meta=await misRpc(c,'rpc_retail_mepc_training_review_evidence',{p_actor:r.profile.id,p_auth:r.authUser.id,p_evidence:r.params.id});
  if(meta?.bucket!=='retail-mis-evidence'||typeof meta.path!=='string')throw Object.assign(Error('MIS evidence unavailable.'),{statusCode:403});
  const signed=await c.storage.from(meta.bucket).createSignedUrl(meta.path,120);if(signed.error||!signed.data?.signedUrl?.startsWith('https://'))throw Object.assign(Error('MIS evidence unavailable.'),{statusCode:503});return {url:signed.data.signedUrl};
 }));
 router.get('/assignments',run(async(r,c)=>{if(!isRetailMisOnboardingAdmin(r.profile,r.authUser))throw Object.assign(Error('Super Admin required.'),{statusCode:403});return {roles:RETAIL_MIS_ROLES,permissions:RETAIL_MIS_MODULES,assignments:await misRpc(c,'rpc_retail_mis_assignments_channels_v1',{p_actor:r.profile.id})};}));
 router.get('/identity',run(async(r,c)=>{if(!isRetailMisOnboardingAdmin(r.profile,r.authUser))throw Object.assign(Error('Super Admin required.'),{statusCode:403});return misRpc(c,'rpc_retail_mis_identity',{p_actor:r.profile.id,p_employee:r.query.employee_code});}));
 router.get('/store-reviews',run(async(r,c)=>{if(!isInitialRetailAdmin(r.profile,r.authUser))throw Object.assign(Error('Super Admin required.'),{statusCode:403});return misRpc(c,'rpc_retail_mis_store_reviews',{p_actor:r.profile.id});}));
 router.post('/store-reviews',express.json({limit:'8kb'}),run(async(r,c)=>{if(!isInitialRetailAdmin(r.profile,r.authUser))throw Object.assign(Error('Super Admin required.'),{statusCode:403});if(environment.RETAIL_STORE_IMPORT_WRITES_ENABLED!=='true')throw Object.assign(Error('Existing Store Master write gate remains closed.'),{statusCode:503});return misRpc(c,'rpc_retail_mis_store_review',{p_actor:r.profile.id,p_proposal:r.body?.proposal_id,p_approve:r.body?.approve,p_reason:r.body?.reason});}));
 router.post('/assignments',express.json({limit:'8kb'}),run(async(r,c)=>{if(!isRetailMisOnboardingAdmin(r.profile,r.authUser))throw Object.assign(Error('Super Admin required.'),{statusCode:403});const b=r.body||{};if(b.role!==null&&!RETAIL_MIS_ASSIGNABLE_ROLES.includes(b.role))throw Object.assign(Error('Select a Retail MIS role or revoke assignment.'),{statusCode:400});const states=b.role===null||b.role==='CENTRAL_MIS'?[]:retailMisScopeStates(b.states,{role:b.role});return misRpc(c,'rpc_retail_mis_assign',{p_actor:r.profile.id,p_target:b.profile_id,p_auth:b.auth_user_id,p_employee:b.employee_code,p_role:b.role,p_states:states,p_reason:b.reason,p_expected:b.revision??0});}));
 // Monthly administrator capability never authorizes corrections or other modules.
 router.use(async(req,res,next)=>{
  if(!(req.path==='/access'||/^\/cleaning\/plans(?:\/?$|\/(?:preview|import)\/?$|\/[^/]+\/history\/?$)/.test(req.path)))return next();
  try{req.cleaningScheduleAdmin=await cleaningScheduleAdminAccess(getClient(),req.profile,req.authUser);next();}
  catch(e){res.status(e.statusCode||503).json({ok:false,message:'Deep Cleaning administrator capability could not be verified.'});}
 });
 router.use(async(req,res,next)=>{try{req.retailMis=(req.cleaningScheduleAdmin?phase6AdminReadAccess(req)||{active:true,role:req.profile.role,modules:[],read_only:false}:null)||phase6AdminReadAccess(req)||await retailMisAccess(getClient(),req.profile,req.authUser);if(!req.retailMis?.active&&(req.path==='/access'||/^\/cleaning\/plans(?:\/|$)/.test(req.path))&&!Object.hasOwn(RETAIL_MIS_ROLES,req.profile?.role||'')){req.retailMis=await cleaningScheduleWriterAccess(getClient(),req.profile,req.authUser);req.cleaningScheduleWriter=req.retailMis.active;}if(!req.retailMis?.active&&isOos12Specialist(req.profile)&&(/^\/oos(?:\/|$)/.test(req.path)||req.path==='/access'||req.path==='/command/oos'))req.retailMis=await misRpc(getClient(),'rpc_retail_oos12_access',{p_actor:req.profile.id,p_auth:req.authUser.id});if(!req.retailMis?.active)return res.status(403).json({ok:false,message:'Active verified Retail MIS assignment required.'});next();}catch(e){res.status(e.statusCode||503).json({ok:false,message:'Retail MIS assignment could not be verified.'});}});
 // The approved Store Master exception has its own actor/auth/state checks.
 // Keep the remaining HK module mutation denial unchanged.
 router.use('/store-master',createRetailHkStoreMasterRouter({getClient,environment}));
 // Only the new scoped monthly Excel workflow bypasses the general HK mutation denial.
 const hkPlansOnly=(req,res,next)=>req.retailMis?.role==='MIS_HK'?next():next('route');
 router.post('/cleaning/plans/preview',hkPlansOnly,express.raw({type:'application/octet-stream',limit:'10mb'}),run((r,c)=>hkMisScheduleImportCommand(c,r,environment,'preview',{month:r.query.month,rows:parseCleaningPlan(r.body,decodeURIComponent(r.get('x-file-name')||''))})));
 router.post('/cleaning/plans/import',hkPlansOnly,express.json({limit:'2mb'}),run((r,c)=>hkMisScheduleImportCommand(c,r,environment,'import',r.body||{})));
 // Other HK MIS modules remain view/download-only.
 router.use((req,res,next)=>{
  if(req.retailMis?.role==='MIS_HK'&&!['GET','HEAD','OPTIONS'].includes(req.method))
   return res.status(403).json({ok:false,message:'HK MIS is view and download only.'});
  next();
 });
 router.get('/central-standard/dashboard',run((r,c)=>centralDashboard(c,r.profile,r.retailMis,r.query)));
 router.get('/central-standard/attendance',run((r,c)=>centralAttendance(c,r.profile,r.retailMis,r.query)));
 router.get('/central-standard/attendance/employees',run((r,c)=>retailAttendanceEmployees(c,centralStandardProfile(r.profile,r.retailMis,'imports'),r.query)));
 router.get('/central-standard/attendance/exceptions',run((r,c)=>retailAttendanceExceptions(c,centralStandardProfile(r.profile,r.retailMis,'imports'),r.query)));
 router.get('/central-standard/manpower',run((r,c)=>centralManpowerHistory(c,r.profile,r.retailMis,r.query)));
 router.get('/mepc-standard/maintenance',run((r,c)=>mepcMaintenanceReport(c,r.profile,r.retailMis,r.query)));
 router.post('/mepc-standard/maintenance',express.json({limit:'8kb'}),run((r,c)=>mepcMaintenanceComplete(c,r.profile,r.retailMis,r.body||{})));
 const mepcAttendanceProfile=r=>{if(r.retailMis.role!=='MIS_MEPC')throw Object.assign(Error('MEPC MIS assignment required.'),{statusCode:403});assertRetailMis(r.retailMis,'attendance-mepc');return {...r.profile,_retailMis:r.retailMis,_retailMisModule:'attendance-mepc'};};
 router.get('/mepc-standard/attendance/employees',run((r,c)=>retailAttendanceEmployees(c,mepcAttendanceProfile(r),r.query)));
 router.get('/mepc-standard/attendance/exceptions',run((r,c)=>retailAttendanceExceptions(c,mepcAttendanceProfile(r),r.query)));
 router.get('/mepc-standard/attendance',run((r,c)=>retailMepcStandardAttendance(c,r.profile,r.retailMis,r.query)));
 router.get('/hk-standard/attendance',run((r,c)=>retailHkStandardAttendance(c,r.profile,r.retailMis,r.query)));
 router.get('/hk-standard/operations',run((r,c)=>retailHkMisOperations(c,r.retailMis,{state:r.query.state,mapScope:r.query.map_scope,presenceOnly:true})));
 router.get('/hk-standard/operations/route',run((r,c)=>retailHkMisOperationsRoute(c,r.retailMis,r.query)));
 router.get('/hk-standard/operations/history',run((r,c)=>retailHkMisOperationsHistory(c,r.retailMis,r.query)));
 router.get('/hk-operations',run((r,c)=>retailHkMisOperations(c,r.retailMis,{state:r.query.state})));
 router.get('/mepc-training/topics',run(async(r,c)=>{
  if(r.retailMis.role!=='MIS_MEPC')throw Object.assign(Error('MEPC MIS assignment required.'),{statusCode:403});assertRetailMis(r.retailMis,'training-mepc');
  const category=await c.from('training_categories').select('id').eq('code','technical_mep').single();
  if(category.error||!category.data?.id)throw Object.assign(Error('MEPC Training topics unavailable.'),{statusCode:503});
  const {data,error}=await c.from('training_topics').select('id,module_name,sort_order').eq('category_id',category.data.id).order('sort_order').limit(100);
  if(error||!Array.isArray(data))throw Object.assign(Error('MEPC Training topics unavailable.'),{statusCode:503});return data;
 }));
 router.get('/mepc-training/sessions/batch',run((r,c)=>retailHkTrainingDetails(c,r.profile,r.retailMis,typeof r.query.ids==='string'?r.query.ids.split(','):[],{mepc:true})));
 router.get('/hk-training/sessions/batch',run((r,c)=>retailHkTrainingDetails(c,r.profile,r.retailMis,typeof r.query.ids==='string'?r.query.ids.split(','):[])));
 router.get('/mepc-training/sessions/:id',run((r,c)=>retailHkTrainingDetail(c,r.profile,r.retailMis,r.params.id,{mepc:true})));
 router.get('/hk-training/sessions/:id',run((r,c)=>retailHkTrainingDetail(c,r.profile,r.retailMis,r.params.id)));
 const cleaningRead=(key,read)=>async(req,res)=>{
  try{res.json({ok:true,[key]:await read(req,getClient())});}
  catch(error){res.status(error.statusCode||503).json({ok:false,message:error.statusCode?error.message:'Deep Cleaning report unavailable.'});}
 };
 router.get('/cleaning/report',cleaningRead('report',(r,c)=>retailHkCleaningReport(c,r.profile,r.retailMis,r.query)));
 router.get('/cleaning/report/evidence-batch',cleaningRead('records',(r,c)=>retailHkCleaningEvidenceBatch(c,r.profile,r.retailMis,typeof r.query.ids==='string'?r.query.ids.split(','):[],r.query)));
 router.get('/cleaning/report/:id/evidence',cleaningRead('uploads',(r,c)=>retailHkCleaningEvidence(c,r.profile,r.retailMis,r.params.id,r.query)));
 // Existing HK read-only middleware above remains authoritative. The SQL RPC
 // independently verifies actor/auth, state scope, mutation fence and conflicts.
 router.get('/cleaning/plans',run((r,c)=>{planAccess(r);return cleaningPlanCommand(c,r.profile,'list',{month:r.query.month});}));
 router.get('/cleaning/plans/:id/history',run((r,c)=>{planAccess(r);return cleaningPlanCommand(c,r.profile,'history',{schedule_id:r.params.id});}));
 router.post('/cleaning/plans/preview',express.raw({type:'application/octet-stream',limit:'10mb'}),run((r,c)=>{planAccess(r);return cleaningPlanCommand(c,r.profile,'preview',{month:r.query.month,rows:parseCleaningPlan(r.body,decodeURIComponent(r.get('x-file-name')||''))});}));
 router.post('/cleaning/plans/import',express.json({limit:'2mb'}),run((r,c)=>{planAccess(r);return cleaningPlanCommand(c,r.profile,'import',r.body||{});}));
 router.post('/cleaning/plans/:id/correct',express.json({limit:'8kb'}),run((r,c)=>{planAccess(r);return cleaningPlanCommand(c,r.profile,'correct',{...r.body,schedule_id:r.params.id});}));
 router.post('/cleaning/schedule',express.json({limit:'6kb'}),run(async(r,c)=>{
  assertRetailMis(r.retailMis,'cleaning');
  const body=r.body||{};
  if(typeof body.store_id!=='string'||typeof body.request_id!=='string'||typeof body.scheduled_date!=='string')throw Object.assign(Error('Store, date and request required.'),{statusCode:400});
  return misRpc(c,'rpc_retail_cleaning_schedule_direct',{p_actor:r.profile.id,p_store:body.store_id,p_scheduled:body.scheduled_date,p_request:body.request_id,p_reason:String(body.reason||'')});
 }));
 router.get('/access',run(async(r,c)=>({...(r.cleaningScheduleWriter?r.retailMis:r.retailMis?.phase6_admin_read?{...r.retailMis,modules:['training-hk','training-mepc'],can_administer:false}:retailMisPermissions(r.retailMis)),...(r.cleaningScheduleAdmin?{cleaning_schedule_admin:true}:{}),...(r.retailMis.role==='MIS_MEPC'?{mepc_training_writes_enabled:environment.RETAIL_MEPC_TRAINING_WRITES_ENABLED==='true',mepc_fault_import_enabled:environment.RETAIL_MEPC_FAULT_IMPORT_ENABLED==='true'}:{}),...(r.retailMis.role==='MIS_HK'?{hk_monthly_cleaning_import:await hkMisScheduleImportCapability(c,r,environment)}:{})})));
 router.get('/oos/register',run((r,c)=>{assertRetailMis(r.retailMis,'oos');return misRpc(c,'rpc_retail_oos_register',{p_actor:r.profile.id});}));
 router.get('/oos/capabilities',run(async(r,c)=>{assertRetailMis(r.retailMis,'oos');const result=await misRpc(c,'rpc_retail_oos12_capabilities',{p_actor:r.profile.id});return {...result,environment_writes_enabled:environment.RETAIL_OOS_MUTATIONS_FROZEN==='false'&&environment.RETAIL_MIS_OOS_WRITES_ENABLED==='true',writes_enabled:result.database_writes_enabled===true&&environment.RETAIL_OOS_MUTATIONS_FROZEN==='false'&&environment.RETAIL_MIS_OOS_WRITES_ENABLED==='true'};}));
 router.get('/oos/history/:id',run((r,c)=>{assertRetailMis(r.retailMis,'oos');return misRpc(c,'rpc_retail_oos12_history',{p_actor:r.profile.id,p_order:r.params.id});}));
 router.post('/oos/evidence/prepare',express.json({limit:'8kb'}),run(async(r,c)=>{assertRetailMis(r.retailMis,'oos');requireOos12Environment(environment);const b=r.body||{};const meta=await misRpc(c,'rpc_retail_oos12_evidence_prepare',{p_actor:r.profile.id,p_order:b.order_id,p_revision:b.revision,p_filename:b.filename,p_mime:b.mime_type,p_size:b.file_size});const upload=await c.storage.from('retail-oos12-evidence').createSignedUploadUrl(meta.path,{upsert:false});if(upload.error)throw Object.assign(Error('Evidence upload unavailable.'),{statusCode:503});return {id:meta.id,...upload.data};}));
 router.post('/oos/evidence/finalize',express.json({limit:'4kb'}),run((r,c)=>{assertRetailMis(r.retailMis,'oos');requireOos12Environment(environment);return misRpc(c,'rpc_retail_oos12_evidence_object',{p_actor:r.profile.id,p_evidence:r.body?.id,p_finalize:true});}));
 router.get('/oos/evidence/:id',run(async(r,c)=>{assertRetailMis(r.retailMis,'oos');const meta=await misRpc(c,'rpc_retail_oos12_evidence_object',{p_actor:r.profile.id,p_evidence:r.params.id,p_finalize:false});const signed=await c.storage.from('retail-oos12-evidence').createSignedUrl(meta.path,120);if(signed.error)throw Object.assign(Error('Evidence unavailable.'),{statusCode:503});return {url:signed.data.signedUrl};}));
 router.get('/oos/attachment/:id',run((r,c)=>{assertRetailMis(r.retailMis,'oos');return misRpc(c,'rpc_retail_mis_oos_attachment',{p_actor:r.profile.id,p_event:r.params.id});}));
 router.get('/report/:module',run((r,c)=>retailMisReport(c,r.profile,r.retailMis,r.params.module,r.query)));
 router.post('/attendance/:module/preview',express.raw({type:'application/octet-stream',limit:'15mb'}),run((r,c)=>{assertRetailMis(r.retailMis,r.params.module);if(!['attendance-hk','attendance-mepc','imports'].includes(r.params.module))throw Object.assign(Error('Attendance class required.'),{statusCode:400});return previewRetailAttendance(c,{...r.profile,_retailMis:r.retailMis,_retailMisModule:r.params.module},r.body,decodeURIComponent(r.get('x-file-name')||''));}));
 const attendanceRun=fn=>async(req,res)=>{
  const controller=new AbortController();res.on('close',()=>{if(!res.writableEnded)controller.abort();});
  try{res.json({ok:true,result:await fn(req,getClient(),{signal:controller.signal})});}
  catch(e){res.status(e.statusCode||503).json({ok:false,code:e.code||'ATTENDANCE_UNCONFIRMED',outcome:e.outcome||'unconfirmed',message:e.code?.startsWith('ATTENDANCE_')?e.message:'Attendance service unavailable. No result could be confirmed; check batch status before retrying.'});}
 };
 router.post('/attendance/commit',express.json({limit:'8kb'}),attendanceRun((r,c,context)=>commitMisAttendance(c,r.profile,r.body,context)));
 router.get('/attendance/status/:id',attendanceRun((r,c,context)=>misAttendanceStatus(c,r.profile,{id:r.params.id,preview_key:r.query.preview_key},context)));
 router.get('/existing-evidence/:module/:record/batch',run((r,c)=>signMisTrainingEvidenceBatch(c,r.profile,r.retailMis,r.params.module,r.params.record,typeof r.query.ids==='string'?r.query.ids.split(','):[])));
 router.get('/existing-evidence/:module/:record/:id',run(async(r,c)=>{assertRetailMis(r.retailMis,r.params.module);if(['training-hk','training-mepc'].includes(r.params.module))return signMisTrainingEvidence(c,r.profile,r.retailMis,r.params.module,r.params.record,r.params.id);const meta=await misRpc(c,'rpc_retail_mis_existing_evidence',{p_actor:r.profile.id,p_module:r.params.module,p_record:r.params.record,p_evidence:r.params.id});const result=await c.storage.from(meta.bucket).createSignedUrl(meta.path,120);if(result.error)throw Object.assign(Error('Private evidence unavailable.'),{statusCode:503});return {url:result.data.signedUrl};}));
 router.get('/linked-evidence/:schedule',run(async(r,c)=>{assertRetailMis(r.retailMis,'cleaning');const source=await misRpc(c,'rpc_retail_mis_linked_evidence',{p_actor:r.profile.id,p_schedule:r.params.schedule});if(!source)throw Object.assign(Error('Verified linked evidence unavailable.'),{statusCode:403});return signVerifiedFoCleaningSource(c,source,120);}));
 for(const operation of ['preview','import'])router.post('/oos/quotation/'+operation,express.raw({type:'application/octet-stream',limit:'10mb'}),run((r,c)=>retailMisQuotation(c,r.profile,r.retailMis,r.body,decodeURIComponent(r.get('x-file-name')||''),operation==='import',environment,r.get('x-quotation-review')?JSON.parse(r.get('x-quotation-review')):null)));
 router.post('/command/:module',express.json({limit:'64kb'}),run((r,c)=>{const module=r.params.module;assertRetailMis(r.retailMis,module);if(module==='training-mepc'&&r.retailMis.role==='MIS_MEPC'&&environment.RETAIL_MEPC_TRAINING_WRITES_ENABLED!=='true')throw Object.assign(Error('MEPC MIS Training writes await activation.'),{statusCode:403});if(module==='oos')requireOos12Environment(environment);const b=r.body||{},d=b.data||{};if(module==='oos'&&String(b.action).startsWith('OOS12_'))return misRpc(c,'rpc_retail_oos12_transition',{p_actor:r.profile.id,p_order:d.order_id,p_action:b.action,p_revision:d.revision,p_request:d.request_id,p_fields:d.fields,p_evidence:d.evidence_ids,p_remarks:d.reason});return misRpc(c,'rpc_retail_mis_command',{p_actor:r.profile.id,p_module:module,p_action:b.action,p_data:d});}));
 router.post('/evidence/prepare',express.json({limit:'8kb'}),run(async(r,c)=>{if(r.body?.module==='training-mepc'&&r.retailMis.role==='MIS_MEPC'&&environment.RETAIL_MEPC_TRAINING_WRITES_ENABLED!=='true')throw Object.assign(Error('MEPC MIS Training writes await activation.'),{statusCode:403});const meta=await misRpc(c,'rpc_retail_mis_evidence_prepare',{p_actor:r.profile.id,p_module:r.body?.module,p_record:r.body?.record_id,p_mime:r.body?.mime_type,p_size:r.body?.file_size});const result=await c.storage.from(meta.bucket).createSignedUploadUrl(meta.path,{upsert:false});if(result.error)throw Object.assign(Error('Evidence upload unavailable.'),{statusCode:503});return {id:meta.id,...result.data};}));
 router.post('/evidence/finalize',express.json({limit:'4kb'}),run(async(r,c)=>{if(r.retailMis.role==='MIS_MEPC'&&environment.RETAIL_MEPC_TRAINING_WRITES_ENABLED!=='true')throw Object.assign(Error('MEPC MIS Training writes await activation.'),{statusCode:403});const meta=await misRpc(c,'rpc_retail_mis_evidence_object',{p_actor:r.profile.id,p_evidence:r.body?.id,p_write:true});const slash=meta.path.lastIndexOf('/'),objects=await c.storage.from(meta.bucket).list(meta.path.slice(0,slash),{limit:10,search:meta.path.slice(slash+1)});if(objects.error||!(objects.data||[]).some(x=>x.name===meta.path.slice(slash+1)&&Number(x.metadata?.size)===meta.file_size&&x.metadata?.mimetype===meta.mime_type))throw Object.assign(Error('Stored evidence size/type does not match.'),{statusCode:409});return misRpc(c,'rpc_retail_mis_evidence_finalize',{p_actor:r.profile.id,p_evidence:r.body?.id});}));
 router.get('/evidence/:id',run(async(r,c)=>{const meta=await misRpc(c,'rpc_retail_mis_evidence_object',{p_actor:r.profile.id,p_evidence:r.params.id,p_write:false});const result=await c.storage.from(meta.bucket).createSignedUrl(meta.path,120);if(result.error)throw Object.assign(Error('Evidence unavailable.'),{statusCode:503});return {url:result.data.signedUrl};}));
 router.delete('/evidence/:id',run((r,c)=>{if(r.retailMis.role==='MIS_MEPC'&&environment.RETAIL_MEPC_TRAINING_WRITES_ENABLED!=='true')throw Object.assign(Error('MEPC MIS Training writes await activation.'),{statusCode:403});return misRpc(c,'rpc_retail_mis_evidence_retire',{p_actor:r.profile.id,p_evidence:r.params.id,p_reason:r.body?.reason});}));
 return router;
}
