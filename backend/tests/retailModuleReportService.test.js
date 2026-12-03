import test from 'node:test';
import assert from 'node:assert/strict';
import {retailCleaningReport,retailCleaningEvidence,retailCompletedTraining,retailModuleDashboard,moduleReportRange} from '../services/retailModuleReportService.js';
import {RELIANCE_TRAINING_CLIENT_ID} from '../services/trainingAccessService.js';
import {submittedCleaningReport,cleaningReport} from '../shared/retailModuleReports.js';
import express from 'express';
import http from 'node:http';
import {createRelianceRetailManagementRouter} from '../routes/relianceRetailManagementRoutes.js';
const admin={id:'actor',role:'Admin',is_active:true};
const snapshot={stores:[{id:'s',store_code:'T1',state:'TN'}],deep_cleaning:[{id:'d',retail_store_id:'s',status:'submitted',deep_cleaning_date:'2026-10-01'}],schedules:[],images:[]};
const range={from:'2026-10-01',to:'2026-10-31'};

test('Deep Cleaning resolves only unique names in the authorized FO envelope',async()=>{
 for(const fos of [[{auth_user_id:'author',name:'Scoped FO'}],[{auth_user_id:'author',name:'Scoped FO'},{auth_user_id:'author',name:'Ambiguous FO'}]]){
  const client={rpc:async()=>({data:{...snapshot,fos,deep_cleaning:[{...snapshot.deep_cleaning[0],submitted_by_user_id:'author'}]}})};
  const report=await retailCleaningReport(client,admin,range);assert.equal(report.submissions[0].fo_name,fos.length===1?'Scoped FO':undefined);
 }
});
test('A manually linked historical source outside the range completes only its authorized schedule',async()=>{
 const metadata={verified_link_contract:'cleaning-match.manual.v2',verified_submission_id:'historical',verified_actual_date:'2026-09-30',manual_reason:'Authorized historical review of both original dates'};
 const source={id:'historical',business:'Reliance Retail',retail_store_id:'s',store_code:'T1',state:'TN',status:'submitted',final_outcome:'Completed',deep_cleaning_date:'2026-09-30',metadata:{contract_version:'cleaning-independent.phase1b.v1'}};
 const current={...snapshot,deep_cleaning:[],schedules:[{id:'plan',retail_store_id:'s',scheduled_date:'2026-10-01',status:'Completed',metadata}]};
 let queries=0;const q={select(){return q;},in(k,ids){assert.deepEqual(ids,['historical']);return q;},eq(){return q;},then(resolve){queries++;return Promise.resolve({data:[source]}).then(resolve);}};
 const client={rpc:async()=>({data:current}),from:table=>{assert.equal(table,'client_deep_cleaning_submissions');return q;}};
 const report=await retailCleaningReport(client,admin,range);
 assert.equal(report.summary.total.scheduled_completed,1);assert.equal(report.summary.total.completed,0);assert.equal(report.submissions[0].linked_only,true);assert.equal(report.schedules[0].completion.actual_date,'2026-09-30');assert.equal(queries,1);
 const scoped=await retailCleaningReport(client,admin,{...range,state:'KA'});assert.equal(scoped.submissions.length,0);assert.equal(scoped.schedules.length,0);
});
test('module reports enforce capability and actor-specific database scope without writes',async()=>{
 let called=0;const client={rpc:async(name,args)=>{called++;assert.equal(name,'rpc_retail_unified_snapshot');assert.equal(args.p_actor,'actor');return {data:snapshot};}};
 const report=await retailCleaningReport(client,admin,range);assert.equal(report.submissions.length,1);
 await assert.rejects(()=>retailCleaningReport(client,{id:'other',role:'FO'},range),e=>e.statusCode===403);assert.equal(called,1);
 await assert.rejects(()=>retailCleaningReport(client,{...admin,is_active:false},range),e=>e.statusCode===403);
});
test('missing existing reporting infrastructure is unavailable rather than false zero; invalid ranges fail early',async()=>{
 await assert.rejects(()=>retailCleaningReport({rpc:async()=>({error:{code:'PGRST202'}})},admin,range),e=>e.statusCode===503);
 assert.throws(()=>moduleReportRange({from:'invalid'}),e=>e.statusCode===400);assert.throws(()=>moduleReportRange({from:'2024-01-01',to:'2026-10-31'}),e=>e.statusCode===400);
});
test('evidence outside authorized snapshot cannot access storage or database uploads',async()=>{
 const client={rpc:async()=>({data:snapshot}),from(){throw Error('Must not load unauthorized evidence');}};
 await assert.rejects(()=>retailCleaningEvidence(client,admin,'outside',range),e=>e.statusCode===403);
});
test('evidence signing rechecks submission, uploaded status and fixed private bucket',async()=>{
 const calls=[];const client={rpc:async()=>({data:snapshot}),from(table){assert.equal(table,'client_deep_cleaning_uploads');const q={select(){return q},eq(k,v){calls.push([k,v]);return q},order(){return q},limit:async()=>({data:[{id:'good',file_size:3,submission_id:'d',upload_type:'before',storage_bucket:'client-deep-cleaning-uploads',storage_path:'deep-cleaning/reliance-retail/T1/d/before/photo.jpg',mime_type:'image/jpeg'},{id:'wrong-bucket',storage_bucket:'other',storage_path:'secret',mime_type:'image/jpeg'}]})};return q;},storage:{from(bucket){assert.equal(bucket,'client-deep-cleaning-uploads');return {list:async()=>({data:[{name:'photo.jpg',metadata:{size:3,mimetype:'image/jpeg'}}]}),createSignedUrl:async(path,ttl)=>{assert.equal(path,'deep-cleaning/reliance-retail/T1/d/before/photo.jpg');assert.equal(ttl,600);return {data:{signedUrl:'https://example.test/temporary'}};}};}}};
 const urls=await retailCleaningEvidence(client,admin,'d',range);assert.equal(urls.length,1);assert.deepEqual(calls,[['submission_id','d'],['upload_status','uploaded']]);assert.equal(urls[0].storage_path,undefined);
});
test('tampered evidence paths cannot sign another submission object',async()=>{
 let signed=false;const client={rpc:async()=>({data:snapshot}),from(){const q={select(){return q},eq(){return q},order(){return q},limit:async()=>({data:[{storage_bucket:'client-deep-cleaning-uploads',storage_path:'deep-cleaning/reliance-retail/T1/other/before/photo.jpg',mime_type:'image/jpeg'}]})};return q;},storage:{from(){signed=true;throw Error('Must not sign');}}};
 await assert.rejects(()=>retailCleaningEvidence(client,admin,'d',range),e=>e.statusCode===409);assert.equal(signed,false);
});

function trainingFixture(count=501){
 const calls=[],tables={profiles:[{id:'fo',employee_code:'FO1',role:'FO',is_active:true,business:'Reliance Retail',state:'TN'}],employee_hierarchy:[],fo_activity_submissions:[],training_sessions:[],training_categories:[{id:'hk',code:'hk'},{id:'mep',code:'technical_mep'}]};
 for(let i=0;i<count;i++){const id='training-'+i;tables.fo_activity_submissions.push({id,activity_type:'training',employee_code:'FO1'});tables.training_sessions.push({id,retail_store_id:'s',store_code_snapshot:'T1',state_snapshot:'TN',training_date:'2026-10-01',status:'submitted',category_id:i%2?'mep':'hk',access_client_id:RELIANCE_TRAINING_CLIENT_ID,access_client_code:'reliance_retail'});}
 const client={rpc:async(name,args)=>{calls.push({name,args});return {data:{...snapshot,attendance:[],aop:[]}};},from(table){let rows=[...(tables[table]||[])];let first=0,last=Infinity;const q={select(){return q},eq(k,v){rows=rows.filter(r=>r[k]===v);return q},in(k,vs){rows=rows.filter(r=>vs.includes(r[k]));return q},gte(k,v){rows=rows.filter(r=>r[k]>=v);return q},lte(k,v){rows=rows.filter(r=>r[k]<=v);return q},order(){return q},limit(n){last=n-1;return q},range(a,b){first=a;last=b;calls.push({table,first:a,last:b});return q},then(resolve,reject){return Promise.resolve({data:rows.slice(first,last+1)}).then(resolve,reject)}};return q;}};
 return {client,calls,tables};
}
test('completed Training totals read beyond 200 rows in bounded batches and retain existing hierarchy envelope/client guards',async()=>{
 const {client,calls,tables}=trainingFixture();
 tables.training_sessions.push({...tables.training_sessions[0],id:'outside-envelope'});
 tables.training_sessions[0].access_client_code='other';
 const result=await retailCompletedTraining(client,{...admin,employee_code:'ADMIN'},range);
 assert.equal(result.complete,true);assert.equal(result.rows.length,500);assert.deepEqual(result.total,{hk:250,mepc:250,pc:0});
 assert.equal(calls.filter(c=>c.table==='training_sessions').length,3);assert.ok(calls.filter(c=>c.table==='training_sessions').every(c=>c.last-c.first<200));
});
test('dashboard uses scoped actual data and keeps absent CM/PM/Thermography sources unavailable',async()=>{
 const {client}=trainingFixture(2),r=await retailModuleDashboard(client,{...admin,employee_code:'ADMIN'},range);
 assert.equal(r.modules.technical.rows[0].completed,1);assert.equal(r.modules.soft.rows[0].completed,1);assert.equal(r.modules.cleaning.status,'ready');assert.equal(r.modules.attendance.rows[0].overall_pct,null);
 for(const key of ['cm','pm','thermography']){assert.equal(r.modules[key].status,'unavailable');assert.equal(r.modules[key].rows,undefined);}
 assert.deepEqual(r.stores.map(s=>s.store_code),['T1']);
});
test('historical Excel snapshot stays admin-only and is filtered by authorized Store Master state',async()=>{
 const {client,tables}=trainingFixture(0);
 tables.retail_ifms_historical_summary=[
  {snapshot_date:'2026-10-28',source_filename:'IFMS October.xlsx',module:'deep_cleaning',reporting_state:'TN',source_rows:10,metrics:{completed:6,pending:4}},
  {snapshot_date:'2026-10-28',source_filename:'IFMS October.xlsx',module:'deep_cleaning',reporting_state:'KL',source_rows:30,metrics:{completed:29,pending:1}}
 ];
 const result=await retailModuleDashboard(client,{...admin,employee_code:'ADMIN'},range);
 assert.equal(result.historical_ifms?.status,'ready');
 assert.deepEqual(result.historical_ifms.rows.map(r=>r.state),['TN']);
 assert.equal(result.historical_ifms.rows[0].source_rows,10);
 assert.equal(result.modules.cleaning.status,'ready');
 const restricted=await retailModuleDashboard(client,{...admin,role:'HK MIS',business:'Reliance Retail',employee_code:'HK1'},range);
 assert.equal(restricted.historical_ifms,null,'State-level historical totals must not leak through limited store access');
});
test('new Retail report HTTP routes require authentication and capability before reading any source',async()=>{
 let reads=0;const app=express();app.use('/retail',createRelianceRetailManagementRouter({requireAuth(req,res,next){if(req.get('authorization')!=='Bearer local-fixture')return res.status(401).json({ok:false});req.authUser={id:'outside-auth'};req.profile={id:'outside',auth_user_id:'outside-auth',role:'HK MIS',business:'Other',is_active:true};next();},getClient:()=>({rpc(){reads++;throw Error('Must not query');},from(){reads++;throw Error('Must not query');}})}));
 const server=http.createServer(app);await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{const base='http://127.0.0.1:'+server.address().port+'/retail/module-reports/';for(const path of ['dashboard','training','deep-cleaning','deep-cleaning/outside/evidence']){assert.equal((await fetch(base+path)).status,401);assert.equal((await fetch(base+path,{headers:{authorization:'Bearer local-fixture'}})).status,403);}assert.equal((await fetch(base+'deep-cleaning/outside/link-fo',{method:'POST'})).status,401);assert.equal((await fetch(base+'deep-cleaning/outside/link-fo',{method:'POST',headers:{authorization:'Bearer local-fixture'}})).status,403);assert.equal(reads,0);}
 finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});


test('independent submitted cleaning reports retain explicit outcomes, dates, identity and deduplication',()=>{
 const done={id:'done',store_code:'T1',state:'TN',status:'submitted',deep_cleaning_date:'2026-10-01'};
 const notDone={...done,id:'not-done',final_outcome:'Not Done'};
 const input={...snapshot,deep_cleaning:[done,done,notDone,{...done,id:'draft',status:'draft'},{...done,id:'outside',deep_cleaning_date:'2026-09-30'}],schedules:null};
 assert.deepEqual(submittedCleaningReport(input,range),{status:'ready',rows:[{state:'TN',submitted:2,done:1,not_done:1}],identity_exceptions:0});
 assert.equal(cleaningReport(input).totals.scheduled,null,'No schedule denominator is invented');
 assert.equal(submittedCleaningReport({stores:snapshot.stores},range).status,'unavailable');
 const unlinked={...snapshot,schedules:[{id:'plan',retail_store_id:'s',scheduled_date:'2026-10-01',status:'Scheduled'}],deep_cleaning:[done]};
 assert.equal(cleaningReport(unlinked).totals.completed,1,'Submitted reports complete independently of scheduling');
 assert.equal(cleaningReport(unlinked).schedules[0].display_status,'Scheduled','No schedule is completed by Store Code/date alone');
 for(const changed of [{store_code:'UNKNOWN'},{state:'KA'},{final_outcome:'Unknown'}]){
  const report=submittedCleaningReport({...input,deep_cleaning:[{...done,...changed}]},range);
  assert.equal(report.status,'unavailable');assert.deepEqual(report.rows,[]);
 }
});

test('submitted Not Done schedule report is not mislabeled pending; cancellation and Done priority remain',()=>{
 const plan={id:'plan',retail_store_id:'s',scheduled_date:'2026-10-01',status:'Scheduled'};
 const row={...snapshot.deep_cleaning[0],schedule_id:'plan',final_outcome:'Not Done'};
 const source={...snapshot,schedules:[plan],deep_cleaning:[row]};
 assert.deepEqual(cleaningReport(source).totals,{scheduled:1,completed:1,not_completed:1,pending:0});
 assert.equal(cleaningReport({...source,schedules:[{...plan,status:'Cancelled'}]}).schedules[0].display_status,'Cancelled');
 assert.equal(cleaningReport({...source,deep_cleaning:[row,{...row,id:'done',final_outcome:'Completed'}]}).totals.completed,2);
});

test('dashboard includes independent report counts without changing schedule totals',async()=>{
 const {client}=trainingFixture(0);const result=await retailModuleDashboard(client,{...admin,employee_code:'ADMIN'},range);
 assert.equal(result.modules.cleaning.rows[0].completed,1);
 assert.equal(result.modules.cleaning.rows[0].scheduled,0);
 assert.deepEqual(result.modules.cleaning.submitted_reports.rows,[{state:'TN',submitted:1,done:1,not_done:0}]);
});

test('page and dashboard reconcile scheduled and independent submitted reports without verification or schedule mutations',async()=>{
 const source={...snapshot,stores:[...snapshot.stores,{id:'ap',store_code:'AP2',state:'AP-2'}],
  schedules:[{id:'plan',retail_store_id:'s',scheduled_date:'2026-10-01',status:'Scheduled'},
   {id:'pending',retail_store_id:'ap',scheduled_date:'2026-10-02',status:'Scheduled'}],
  deep_cleaning:[{...snapshot.deep_cleaning[0],schedule_id:'plan'},
   {id:'independent',retail_store_id:'ap',status:'submitted',deep_cleaning_date:'2026-10-03'},
   {id:'independent',retail_store_id:'ap',status:'submitted',deep_cleaning_date:'2026-10-03'},
   {id:'another',retail_store_id:'ap',status:'submitted',deep_cleaning_date:'2026-10-04',ownership:null},
   ...['draft','uploading','failed','incomplete','completed'].map(status=>({id:status,retail_store_id:'ap',status,deep_cleaning_date:'2026-10-03'})),
   {id:'previous',retail_store_id:'s',status:'submitted',deep_cleaning_date:'2026-09-30'},
   {id:'future',retail_store_id:'s',status:'submitted',deep_cleaning_date:'2026-11-01'}]};
 const unchanged=structuredClone(source),{client}=trainingFixture(0);
 client.rpc=async name=>name==='rpc_retail_unified_snapshot'?{data:source}:{error:{code:'42P01'}};
 const page=await retailCleaningReport(client,admin,range),dashboard=await retailModuleDashboard(client,admin,range);
 assert.deepEqual(page.totals,{scheduled:2,completed:3,not_completed:0,pending:1});
 assert.deepEqual(dashboard.modules.cleaning.rows,page.summary.rows);
 assert.deepEqual(dashboard.modules.cleaning.stores,page.summary.stores);
 assert.equal(page.summary.total.scheduled_completed,1);
 assert.equal(page.schedules.find(row=>row.id==='pending').display_status,'Scheduled');
 const ap=await retailCleaningReport(client,admin,{...range,state:'AP-2',store:'ap'});
 assert.equal(ap.totals.completed,2);assert.equal(ap.totals.pending,1);
 assert.deepEqual(source,unchanged,'Read-only reports must not update schedules or submissions');
});

test('submitted report totals remain available when schedule infrastructure is absent',async()=>{
 const {client}=trainingFixture(0);
 client.rpc=async name=>name==='rpc_retail_unified_snapshot'?{data:{...snapshot,schedules:null}}:{error:{code:'42P01'}};
 const page=await retailCleaningReport(client,admin,range),dashboard=await retailModuleDashboard(client,admin,range);
 assert.deepEqual(page.totals,{scheduled:null,completed:1,not_completed:null,pending:null});
 assert.equal(dashboard.modules.cleaning.rows[0].completed,1);
 assert.equal(dashboard.modules.cleaning.schedule_available,false);
});

test('both report endpoints resolve the same existing linked source and deduplicate it',async()=>{
 const source={...snapshot,schedules:[{id:'linked-plan',retail_store_id:'s',scheduled_date:'2026-10-02',status:'Scheduled',metadata:{retail_fo_completion:{source_id:'legacy'}}}]};
 const linked={id:'fo:legacy',retail_store_id:'s',schedule_id:'linked-plan',status:'submitted',deep_cleaning_date:'2026-10-02',uploads:[]};
 const {client}=trainingFixture(0),requests=[];
 client.rpc=async name=>{requests.push(name);return name==='rpc_retail_unified_snapshot'?{data:source}:name==='rpc_retail_cleaning_link_source'?{data:linked}:{error:{code:'42P01'}};};
 const page=await retailCleaningReport(client,admin,range),dashboard=await retailModuleDashboard(client,admin,range);
 assert.equal(page.totals.completed,2);assert.deepEqual(page.summary.rows,dashboard.modules.cleaning.rows);
 assert.equal(requests.filter(name=>name==='rpc_retail_cleaning_link_source').length,2);
});

test('legacy Training identities resolve only inside the preserved employee/client envelope',async()=>{
 const {client,tables}=trainingFixture(4);
 tables.store_master=[{id:'legacy',store_code:'T1',state:'TN',business:'Reliance Retail'}];
 tables.training_sessions[0]={...tables.training_sessions[0],retail_store_id:null,store_code_snapshot:null,state_snapshot:null,store_id:'legacy'};
 tables.training_sessions[1]={...tables.training_sessions[1],retail_store_id:null,store_code_snapshot:null,store_id:'s'};
 tables.training_sessions[2]={...tables.training_sessions[2],retail_store_id:null,store_code_snapshot:null,store_id:'unknown'};
 tables.training_sessions.push({...tables.training_sessions[0],id:'outside-envelope'});
 const report=await retailCompletedTraining(client,{...admin,employee_code:'ADMIN'},range);
 assert.equal(report.rows.length,3);assert.equal(report.exceptions.length,1);assert.deepEqual(report.total,{hk:1,mepc:2,pc:0});
 assert.ok(!report.rows.some(r=>r.id==='outside-envelope'));
 tables.store_master[0].state='KA';
 assert.equal((await retailCompletedTraining(client,{...admin,employee_code:'ADMIN'},range)).rows.length,2);
});

test('Training reads more than 1000 employee envelopes and retains separate HK/MEPC counts',async()=>{
 const {client}=trainingFixture(1201);
 const result=await retailCompletedTraining(client,{...admin,employee_code:'ADMIN'},range);
 assert.equal(result.rows.length,1201);assert.deepEqual(result.total,{hk:601,mepc:600,pc:0});
});

test('Pest Control reporting uses the same authorized employee and client envelope and dashboard counts',async()=>{
 const {client,tables}=trainingFixture(4);
 tables.training_categories.push({id:'pc',code:'pest_control'},{id:'other',code:'unknown_category'});
 tables.training_sessions[0].category_id='pc';
 tables.training_sessions[1].category_id='pc';tables.training_sessions[1].access_client_code='other';
 tables.training_sessions[2].category_id='other';
 tables.training_sessions.push({...tables.training_sessions[0],id:'outside-pc-envelope'});
 const profile={...admin,employee_code:'ADMIN'};
 const result=await retailCompletedTraining(client,profile,range);
 assert.deepEqual(result.total,{hk:0,mepc:1,pc:1});
 assert.equal(result.exceptions.length,1);
 assert.ok(!result.rows.some(r=>r.id==='outside-pc-envelope'||r.id==='training-1'));
 const dashboard=await retailModuleDashboard(client,profile,range);
 assert.equal(dashboard.modules.pest_training.status,'ready');
 assert.equal(dashboard.modules.pest_training.rows[0].completed,1);
});

test('November dashboard uses uploaded date and the existing Central MIS state targets',async()=>{
 const {client}=trainingFixture(0);
 const attendance=Array.from({length:29},(_,i)=>['HK','MEPC'].map(kind=>({retail_store_id:'s',attendance_date:'2026-11-'+String(i+1).padStart(2,'0'),class:kind,credit:1}))).flat();
 client.rpc=async name=>name==='rpc_retail_unified_snapshot'?{data:{...snapshot,stores:[...snapshot.stores,{id:'py',store_code:'PY1',state:'PY'}],attendance,aop:[]}}:{error:{code:'42P01'}};
 const result=await retailModuleDashboard(client,{...admin,employee_code:'ADMIN'},{from:'2026-11-01',to:'2026-11-30'});
 const report=result.modules.attendance;
 assert.equal(report.attendance_cutoff,'2026-11-29');
 assert.equal(report.rows[0].hk_target,296.5*29);
 assert.equal(report.rows[0].mepc_target,56*25);
 assert.equal(report.rows[0].complete,true);
 assert.equal(report.rows[0].hk_actual,29);
 assert.equal(result.to,'2026-11-30');
});

test('November dashboard does not use combined TN/PY targets for a TN-only authorized scope',async()=>{
 const {client}=trainingFixture(0);
 const stores=[...snapshot.stores,{id:'py',store_code:'PY1',state:'PY'},{id:'kl',store_code:'KL1',state:'KL'}];
 const attendance=stores.flatMap(s=>['HK','MEPC'].map(kind=>({retail_store_id:s.id,attendance_date:'2026-11-01',class:kind,credit:s.id==='s'?1:99})));
 client.rpc=async name=>name==='rpc_retail_unified_snapshot'?{data:{...snapshot,stores,attendance,aop:[]}}:{error:{code:'42P01'}};
 const profile={id:'branch',auth_user_id:'branch-auth',employee_code:'BH1',role:'Branch Head',business:'Reliance Retail',status:'Active',is_active:true,web_access_enabled:true,_retailRoleStates:['TN']};
 const result=await retailModuleDashboard(client,profile,{from:'2026-11-01',to:'2026-11-02'});
 const report=result.modules.attendance;
 assert.equal(report.status,'ready');
 assert.deepEqual(report.rows.map(r=>r.state),['TN']);
 assert.equal(report.total.hk_actual,1);
 assert.equal(report.total.mepc_actual,1);
 assert.equal(report.total.hk_target,0);
 assert.equal(report.total.mepc_target,0);
 assert.equal(report.total.hk_pct,null);
 assert.equal(report.total.mepc_pct,null);
});
test('November dashboard applies combined targets only with both geographic grants',async()=>{
 const {client}=trainingFixture(0);
 const stores=[...snapshot.stores,{id:'py',store_code:'PY1',state:'PY'},{id:'kl',store_code:'KL1',state:'KL'}];
 const attendance=stores.flatMap(s=>['HK','MEPC'].map(kind=>({retail_store_id:s.id,attendance_date:'2026-11-01',class:kind,credit:s.id==='kl'?99:1})));
 client.rpc=async name=>name==='rpc_retail_unified_snapshot'?{data:{...snapshot,stores,attendance,aop:[]}}:{error:{code:'42P01'}};
 const profile={id:'branch',auth_user_id:'branch-auth',employee_code:'BH1',role:'Branch Head',business:'Reliance Retail',status:'Active',is_active:true,web_access_enabled:true,_retailRoleStates:['TN','PY']};
 const report=(await retailModuleDashboard(client,profile,{from:'2026-11-01',to:'2026-11-02'})).modules.attendance;
 assert.deepEqual(report.rows.map(r=>r.state),['TN']);
 assert.equal(report.total.hk_actual,2);
 assert.equal(report.total.mepc_actual,2);
 assert.equal(report.total.hk_target,296.5);
 assert.equal(report.total.mepc_target,56);
 assert.equal(report.total.complete,true);
});
