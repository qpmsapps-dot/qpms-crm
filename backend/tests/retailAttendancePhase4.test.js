// Synthetic source/HTTP fixtures only. No SDK, environment files or production requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {retailAttendanceReport} from '../services/retailAttendanceService.js';
import {retailModuleDashboard} from '../services/retailModuleReportService.js';
import {retailMisReport} from '../services/retailMisService.js';
import {createRelianceRetailManagementRouter} from '../routes/relianceRetailManagementRoutes.js';
import {INITIAL_RETAIL_ADMIN} from '../services/retailInitialAdminAccess.js';
import {uploadedAttendanceCutoff,authorizedAttendanceSummary,completeAttendanceRegionScope} from '../shared/retailAttendanceReporting.js';
import {attendanceExportRows,attendancePeriodRows} from '../../src/utils/retailAttendanceExport.js';
const catalog=['TN','TN','PY','KA','KL','AP-1','AP-2','TG'].map((state,i)=>({id:'s'+i,store_code:'C'+i,store_name:'Synthetic '+i,state,status:'Active'}));
const admin={id:'admin',auth_user_id:'auth',employee_code:'ADMIN',role:'Admin',business:'Reliance Retail',state:'TN',status:'Active',is_active:true,web_access_enabled:true};
const leader=states=>({...admin,id:'leader',role:'Branch Head',_retailRoleStates:states});
const monthRows=(days=29,classes=['HK','MEPC'])=>catalog.flatMap(s=>Array.from({length:days},(_,i)=>classes.map(kind=>({retail_store_id:s.id,attendance_date:'2026-11-'+String(i+1).padStart(2,'0'),class:kind,credit:1}))).flat());
const budgets=catalog.map(s=>({retail_store_id:s.id,hk_count:2,mepc_count:1,effective_from:'2026-11-01',effective_to:null}));
function fixture({rows=monthRows(),aop=[],states=null}={}){
 const calls=[];
 const client={from(table){
  let values=table==='reliance_retail_store_master'?catalog:table==='retail_attendance_aop_versions'?aop:[];
  const isAop=table==='retail_attendance_aop_versions';
  const q={select(){return q},order(){return q},eq(){return q},
   in(field,list){if(isAop)values=values.filter(r=>list.includes(r[field]));return q},
   gte(){return q},lte(field,date){if(isAop)values=values.filter(r=>r[field]<=date);return q},
   is(field){if(isAop)values=values.filter(r=>r[field]==null);return q},
   or(){return q},limit(){return q},range(a,b){return Promise.resolve({data:values.slice(a,b+1)})},
   then(ok,bad){return Promise.resolve({data:values}).then(ok,bad)}};
  return q;
 },async rpc(name,args){
  calls.push({name,args});
  if(name==='retail_role_states')return {data:states||[]};
  const stores=catalog.filter(s=>!states||states.includes(s.state)),ids=new Set(stores.map(s=>s.id));
  if(name==='rpc_retail_unified_snapshot'||name==='rpc_retail_dashboard_snapshot')return {data:{stores,attendance:rows.filter(r=>ids.has(r.retail_store_id)),aop,deep_cleaning:[],images:[],schedules:[],fos:[]}};
  if(name==='rpc_retail_attendance_report_source')return {data:{attendance:rows.filter(r=>args.p_store_ids.includes(r.retail_store_id)&&r.attendance_date>=args.p_from&&r.attendance_date<=args.p_to),aop,latest_date:'2026-11-29'}};
  if(name==='rpc_retail_mis_report')return {data:{stores,rows:structuredClone(rows),aop:structuredClone(aop),from:args.p_from,to:args.p_to}};
  return {error:{code:'42P01'}};
 }};
 return {client,calls};
}
const request={cutoff:'2026-11-30'},range={from:'2026-11-01',to:'2026-11-30'};
for(const states of [['TN'],['PY']])test(states.join()+'-only detailed, daily, trend and Excel never disclose combined AOP',async()=>{
 const f=fixture({states}),profile=leader(states),r=await retailAttendanceReport(f.client,profile,request);
 assert.equal(r.total.hk_target,0);assert.equal(r.total.hk_pct,null);assert.match(r.aop_scope_note,/store-level/);
 assert.equal(r.cutoff,'2026-11-29');assert.ok(r.trend.every(p=>p.hk_target===null));
 assert.equal(attendanceExportRows(r,'consolidated')[1][1],'N/A');
 const daily=await retailAttendanceReport(f.client,profile,{cutoff:'2026-11-29',view:'daily'});
 assert.equal(daily.total.hk_target,0);assert.equal(daily.total.hk_pct,null);
 const dashboard=(await retailModuleDashboard(f.client,profile,range)).modules.attendance;
 assert.deepEqual(dashboard.total,r.total);
});
test('partial geographic scope uses approved store AOP without inventing a state allocation',async()=>{
 const f=fixture({states:['TN'],aop:budgets});const r=await retailAttendanceReport(f.client,leader(['TN']),request);
 assert.equal(r.total.hk_target,2*2*29);assert.equal(r.total.hk_actual,2*29);assert.equal(r.total.hk_pct,50);
 assert.equal(r.state_aop_source,undefined);
});
for(const [name,profile,states] of [
 ['combined TN/PY Branch Head',leader(['TN','PY']),['TN','PY']],
 ['full-state Karnataka Branch Head',leader(['KA']),['KA']],
 ['South Head',{...leader(catalog.map(s=>s.state)),role:'South Head'},catalog.map(s=>s.state)],
 ['Super Admin canonical QPMSADMIN',{...admin,id:INITIAL_RETAIL_ADMIN.profileId,auth_user_id:INITIAL_RETAIL_ADMIN.authUserId,employee_code:'QPMSADMIN'},null],
 ['Admin',admin,null]
])test(name+' retains the approved November policy across dashboard, detail, daily, trend and export',async()=>{
 const f=fixture({states}),r=await retailAttendanceReport(f.client,profile,request);
 assert.equal(r.state_aop_source,'nov_2026_central_mis_temporary');assert.equal(r.total.complete,true);
 const dashboard=(await retailModuleDashboard(f.client,profile,range)).modules.attendance;
 assert.deepEqual(dashboard.total,r.total);assert.equal(dashboard.attendance_cutoff,r.cutoff);
 const daily=await retailAttendanceReport(f.client,profile,{cutoff:'2026-11-29',view:'daily'});
 assert.equal(daily.total.hk_target,r.total.hk_aop);assert.equal(daily.total.mepc_target,r.total.mepc_aop);
 assert.equal(r.trend.at(-1).hk_target,r.total.hk_aop);assert.equal(r.trend.at(-1).mepc_target,r.total.mepc_aop);
 assert.equal(attendanceExportRows(r,'consolidated')[1][7],r.total.hk_target);
 assert.deepEqual(attendancePeriodRows(r).slice(0,2),[['Selected reporting date','2026-11-30'],['Attendance updated through','2026-11-29']]);
});
test('partial-store selection cannot use state AOP and never expands store permission',async()=>{
 const f=fixture({aop:budgets}),r=await retailAttendanceReport(f.client,admin,{...request,store_id:'s0'});
 assert.equal(r.stores.length,1);assert.equal(r.total.hk_target,58);assert.equal(r.total.hk_pct,50);
 assert.equal(r.state_aop_source,undefined);
 await assert.rejects(retailAttendanceReport(f.client,leader(['TN']),{...request,store_id:'s2'}),e=>e.statusCode===403);
 assert.equal(completeAttendanceRegionScope({stores:[catalog[3]],catalogStores:[catalog[3],{...catalog[3],id:'other',store_code:'OTHER'}],authorizedStates:['KA']}),false);
});
for(const [module,role,kind,last] of [['attendance-hk','MIS_HK','HK','2026-11-29'],['attendance-mepc','MIS_MEPC','MEPC','2026-11-28']])test(module+' independently clips to its own authorized class and advances on new zero-credit uploads',async()=>{
 const rows=monthRows().filter(r=>r.class==='HK'||r.attendance_date<='2026-11-28');
 rows.push({retail_store_id:'s0',attendance_date:'2026-11-30',class:kind,credit:99,superseded_at:'2026-11-30T00:00:00Z'},
  {retail_store_id:'s0',attendance_date:'2026-11-30',class:kind,credit:99,batch_status:'preview'},
  {retail_store_id:'s0',attendance_date:'2026-12-01',class:kind,credit:99});
 const f=fixture({rows,states:['TN','PY']}),access={active:true,role,states:['TN','PY']};
 const r=await retailMisReport(f.client,{...admin,role},access,module,range);
 assert.equal(r.to,last);assert.equal(r.summary.cutoff,last);assert.equal(r.summary.total.complete,true);
 assert.ok(r.rows.every(x=>x.class===kind));assert.equal(r.summary.total[kind==='HK'?'mepc_target':'hk_target'],0);
 assert.ok(r.aop.every(a=>a[kind==='HK'?'mepc_count':'hk_count']===null));
 const detail=await retailAttendanceReport(f.client,leader(['TN','PY']),{cutoff:last});
 const prefix=kind==='HK'?'hk':'mepc';assert.equal(r.summary.total[prefix+'_target'],detail.total[prefix+'_target']);assert.equal(r.summary.total[prefix+'_actual'],detail.total[prefix+'_actual']);
 rows.push({retail_store_id:'s0',attendance_date:'2026-11-30',class:kind,credit:0,batch_status:'committed'});
 const next=await retailMisReport(f.client,{...admin,role},access,module,range);assert.equal(next.to,'2026-11-30');
 const daily=await retailMisReport(f.client,{...admin,role},access,module,{to:'2026-11-29',view:'daily'});assert.equal(daily.summary.cutoff,'2026-11-29');assert.equal(daily.summary.view,'daily');
});
test('MIS TN-only budgets remain store-level even if an opposite class has later uploads',async()=>{
 const f=fixture({states:['TN'],aop:budgets});const r=await retailMisReport(f.client,admin,{active:true,role:'MIS_HK',states:['TN']},'attendance-hk',range);
 assert.equal(r.summary.total.hk_target,116);assert.equal(r.summary.total.mepc_target,0);assert.equal(r.summary.total.hk_pct,50);
});
test('historical missing dates stay incomplete while an absent current-day upload is clipped',async()=>{
 const f=fixture({rows:monthRows().filter(r=>r.attendance_date!=='2026-11-15')});const r=await retailAttendanceReport(f.client,admin,request);
 assert.equal(r.cutoff,'2026-11-29');assert.ok(r.total.missing_dates.includes('2026-11-15'));assert.equal(r.total.hk_pct,null);
 const mis=await retailMisReport(f.client,admin,{active:true,role:'MIS_HK',states:catalog.map(s=>s.state)},'attendance-hk',range);
 assert.ok(mis.summary.total.missing_dates.includes('2026-11-15'));assert.equal(mis.summary.total.hk_pct,null);
});
test('empty selected month never borrows earlier/future uploads or fabricates a percentage',async()=>{
 const rows=[{retail_store_id:'s0',attendance_date:'2026-10-31',class:'HK',credit:1},{retail_store_id:'s0',attendance_date:'2026-12-01',class:'HK',credit:1}];
 const f=fixture({rows}),r=await retailAttendanceReport(f.client,admin,request);
 assert.equal(r.attendance_cutoff,null);assert.equal(r.cutoff,'2026-11-30');assert.equal(r.total.hk_pct,null);
 const mis=await retailMisReport(f.client,admin,{active:true,role:'MIS_HK',states:['TN']},'attendance-hk',range);
 assert.equal(mis.attendance_cutoff,null);assert.equal(mis.summary.total.hk_pct,null);
});
test('month transitions, future records, zero credits and explicit commit provenance are handled deterministically',()=>{
 const row=(attendance_date,extra={})=>({class:'HK',credit:0,attendance_date,...extra});
 assert.equal(uploadedAttendanceCutoff([row('2026-11-30'),row('2026-12-01')],'2026-12-02',['HK'],'2026-12-02'),'2026-12-01');
 assert.equal(uploadedAttendanceCutoff([row('2026-11-30')],'2026-12-02',['HK'],'2026-12-02'),null);
 assert.equal(uploadedAttendanceCutoff([row('2026-12-02'),row('2026-12-03'),row('2026-12-04',{batch_status:'preview'})],'2026-12-31',['HK'],'2026-12-02'),'2026-12-02');
 const summary=authorizedAttendanceSummary({stores:[catalog[0]],catalogStores:catalog,authorizedStates:['TN'],attendance:[],aop:budgets,cutoff:'2026-10-31'});
 assert.equal(summary.state_aop_source,undefined);
});
test('December attendance detail, dashboard, restricted MIS, trend and Excel use the same whole-month AOP',async()=>{
 const targetStore=catalog[4];
 const rows=['HK','MEPC'].map(kind=>({retail_store_id:targetStore.id,attendance_date:'2026-12-01',class:kind,credit:1}));
 const aop=[
  {retail_store_id:targetStore.id,hk_count:4,mepc_count:2,effective_from:'2026-11-01',effective_to:'2026-11-30'},
  {retail_store_id:targetStore.id,hk_count:5,mepc_count:null,aop_class:'HK',effective_from:'2026-12-05'},
  {retail_store_id:targetStore.id,hk_count:99,mepc_count:99,effective_from:'2027-01-01'},
 ];
 const end='2026-12-01',f=fixture({rows,aop,states:['KL']}),profile=leader(['KL']);
 const detail=await retailAttendanceReport(f.client,profile,{cutoff:end});
 const dashboard=await retailModuleDashboard(f.client,profile,{from:end,to:end});
 const hk=await retailMisReport(f.client,admin,{active:true,role:'MIS_HK',states:['KL']},'attendance-hk',{to:end,view:'daily'});
 assert.equal(detail.total.hk_pct,20);
 assert.equal(detail.total.mepc_pct,50);
 assert.equal(detail.trend[0].hk_pct,20);
 assert.deepEqual(dashboard.modules.attendance.total,detail.total);
 assert.equal(hk.summary.total.hk_pct,20);
 assert.equal(hk.trend[0].hk_pct,20);
 assert.equal(hk.aop[0].mepc_count,null);
 assert.equal(hk.summary.total.mepc_target,0);
 assert.equal(attendanceExportRows(detail,'consolidated')[1][7],5);
 assert.equal(detail.total.hk_actual,1);
});

test('unauthorized, inactive and forged geographic requests fail before broad source access',async()=>{
 for(const profile of [{...admin,role:'FO'},{...admin,is_active:false},{...admin,status:'Inactive'}])await assert.rejects(retailAttendanceReport(fixture().client,profile,request),e=>e.statusCode===403);
 await assert.rejects(retailMisReport(fixture().client,{...admin,is_active:false},{active:true,role:'MIS_HK',states:['TN']},'attendance-hk',range),e=>e.statusCode===403);
 await assert.rejects(retailMisReport(fixture().client,admin,{active:true,role:'MIS_HK',states:['TN']},'attendance-mepc',range),e=>e.statusCode===403);
 const f=fixture({states:['TN']}),app=express(),profile={...leader(['TN'])};delete profile._retailRoleStates;
 const prior=process.env.RETAIL_ATTENDANCE_ENABLED;process.env.RETAIL_ATTENDANCE_ENABLED='true';
 app.use(createRelianceRetailManagementRouter({requireAuth(req,_res,next){req.profile=profile;req.authUser={id:profile.auth_user_id};next()},getClient:()=>f.client}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
  const base='http://127.0.0.1:'+server.address().port;
  assert.equal((await fetch(base+'/attendance/summary?cutoff=2026-11-30&state=KL&p_actor=admin&_retailRoleStates=KL')).status,403);
  const r=await fetch(base+'/attendance/summary?cutoff=2026-11-30&p_actor=admin&_retailRoleStates=KL');assert.equal(r.status,200);
  const call=f.calls.filter(c=>c.name==='rpc_retail_attendance_report_source').at(-1);assert.deepEqual(call.args.p_store_ids,['s0','s1']);
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));if(prior===undefined)delete process.env.RETAIL_ATTENDANCE_ENABLED;else process.env.RETAIL_ATTENDANCE_ENABLED=prior;}
});

test('administrator apply still checks stored kind, server actor and write gate after retired wrapper removal',async()=>{
 const proposal='00000000-0000-4000-8000-000000000004';
 let kind='DC_SCHEDULE';const calls=[],policyReads=[],client={from:table=>({select:()=>({in:async(key,ids)=>{policyReads.push({table,key,ids});return{data:[{id:proposal,changes:{}}]};}})}),rpc:async(name,args)=>{calls.push({name,args});return {data:name==='rpc_retail_unified_snapshot'?{proposals:[{id:proposal,kind}]}:{saved:true}}}};
 const app=express();app.use(express.json());app.use(createRelianceRetailManagementRouter({requireAuth(req,_res,next){req.profile=admin;req.authUser={id:admin.auth_user_id};next()},getClient:()=>client}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const prior=process.env.RETAIL_STORE_IMPORT_WRITES_ENABLED;
 try{
  const request=()=>fetch('http://127.0.0.1:'+server.address().port+'/unified-master/apply',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({proposal_id:proposal,kind:'HK',p_actor:'forged'})});
  assert.equal((await request()).status,403);assert.equal(calls.some(c=>c.name==='rpc_retail_unified_apply'),false);
  calls.length=0;kind=null;assert.equal((await request()).status,503);assert.equal(calls.some(c=>c.name==='rpc_retail_unified_apply'),false);
  calls.length=0;kind='HK';process.env.RETAIL_STORE_IMPORT_WRITES_ENABLED='false';assert.equal((await request()).status,409);assert.equal(calls.some(c=>c.name==='rpc_retail_unified_apply'),false);
  calls.length=0;process.env.RETAIL_STORE_IMPORT_WRITES_ENABLED='true';assert.equal((await request()).status,200);
  assert.equal(calls[0].name,'rpc_retail_unified_snapshot');assert.equal(calls.at(-1).name,'rpc_retail_unified_apply');assert.ok(calls.every(c=>c.args.p_actor===admin.id));
  assert.ok(policyReads.length>0);assert.ok(policyReads.every(r=>r.table==='retail_provisional_proposals'&&r.key==='id'&&r.ids.length===1&&r.ids[0]===proposal));
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));if(prior===undefined)delete process.env.RETAIL_STORE_IMPORT_WRITES_ENABLED;else process.env.RETAIL_STORE_IMPORT_WRITES_ENABLED=prior;}
});

test('December state fallback keeps November rates at state level, not in partial scope or store export',async()=>{
 const s=catalog[4],end='2026-12-01',rows=['HK','MEPC'].map(kind=>({retail_store_id:s.id,attendance_date:end,class:kind,credit:1}));
 const aop=[{retail_store_id:s.id,hk_count:7,mepc_count:null,aop_class:'HK',effective_from:'2026-12-05'}];
 const f=fixture({rows,aop,states:['KL']}),profile=leader(['KL']);
 const detail=await retailAttendanceReport(f.client,profile,{cutoff:end});
 const dash=await retailModuleDashboard(f.client,profile,{from:end,to:end});
 const mis=await retailMisReport(f.client,admin,{active:true,role:'MIS_MEPC',states:['KL']},'attendance-mepc',{to:end,view:'daily'});
 assert.equal(detail.state_aop_source,'nov_2026_central_mis_carry_forward');
 assert.equal(detail.total.hk_target,7);
 assert.equal(detail.total.mepc_target,54);
 assert.equal(detail.total.complete,true);
 assert.equal(detail.trend[0].mepc_target,54);
 assert.equal(detail.stores[0].mepc_target,0);
 assert.deepEqual(dash.modules.attendance.total,detail.total);
 assert.equal(mis.summary.total.mepc_target,54);
 assert.equal(mis.summary.total.hk_target,0);
 assert.equal(attendanceExportRows(detail,'states')[1][2],54);
 assert.equal(attendanceExportRows(detail,'stores')[1][5],'N/A');
 const single=await retailAttendanceReport(f.client,profile,{cutoff:end,store_id:s.id});
 // An explicit store filter must not authorize the state fallback, even if
 // synthetic inventory contains only one store for this state.
 assert.equal(single.state_aop_source,undefined);
});

test('state baseline stays unavailable for partial TN or PY scope and cannot invent missed uploads',()=>{
 const rows=[{retail_store_id:catalog[0].id,attendance_date:'2026-12-01',class:'HK',credit:1}];
 const base={catalogStores:catalog,attendance:rows,aop:[],cutoff:'2026-12-02'};
 const tn=catalog.filter(s=>['TN','PY'].includes(s.state));
 const full=authorizedAttendanceSummary({...base,stores:tn,authorizedStates:['TN','PY']});
 assert.equal(full.total.hk_aop,296.5);
 assert.equal(full.total.hk_pct,null);
 assert.deepEqual(full.total.missing_dates,['2026-12-01','2026-12-02']);
 const partial=authorizedAttendanceSummary({...base,stores:tn.filter(s=>s.state==='TN'),authorizedStates:['TN']});
 assert.equal(partial.total.hk_target,0);
 assert.equal(partial.state_aop_source,undefined);
});

test('December 1 aggregate matches the approved November rates across reporting regions',()=>{
 const byState={TN:[100,10],KA:[120,30],KL:[80,20],TG:[60,15],'AP-1':[40,8],'AP-2':[70,12]};
 const attendance=Object.entries(byState).flatMap(([state,actual])=>actual.map((credit,i)=>({
  retail_store_id:catalog.find(s=>s.state===state).id,attendance_date:'2026-12-01',class:i?'MEPC':'HK',credit
 })));
 const r=authorizedAttendanceSummary({stores:catalog,catalogStores:catalog,authorizedStates:catalog.map(s=>s.state),
  attendance,aop:[],cutoff:'2026-12-01'});
 assert.equal(r.total.total_actual,565);
 assert.equal(r.total.total_target,2031.53);
 assert.equal(r.total.overall_pct.toFixed(2),'27.81');
});
