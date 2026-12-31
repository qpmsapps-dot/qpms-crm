import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import {parseClientMaintenance,importClientMaintenance} from '../services/retailMaintenanceImportService.js';
const header=['Vendor','State ','Store ID','Task Name','Completion Status','Status 2','Work Order Start Time','SR.NO'];
const row=(state,kind='CM',status='COMPLETED',id='id',vendor='QPMS',store='T001',start='01-12-2026')=>[vendor,state,store,kind+'_Monthly_MEPC',status,status==='COMPLETED'?'COMPLETED':'PENDING',start,id];
const bytes=(rows,format='xlsx')=>{const w=XLSX.utils.book_new();XLSX.utils.book_append_sheet(w,XLSX.utils.aoa_to_sheet([header,...rows]),'Ticket Details');return XLSX.write(w,{bookType:format,type:'buffer'});};
const parse=(rows,format='xlsx')=>parseClientMaintenance(bytes(rows,format),'daily.'+format,'2026-12','2026-12-31','2026-12-31');
test('six states, both kinds, vendor exclusion, distinct stores and repeated task rows',()=>{
 const p=parse([row('Tamil Nadu'),row('Pondicherry','CM','DEFAULT','id'),row('Karnataka-1'),row('Karnataka-2','PM','PENDING_FOR_AUDIT'),row('Kerala'),row('Andhra Pradesh-1'),row('Andhra Pradesh-2'),row('Telangana-2'),row('Delhi'),row('Kerala','CM','COMPLETED','x','SFS')],'xlsb');
 assert.equal(p.rows.length,7);assert.equal(p.matched,8);assert.equal(p.other_vendors,1);assert.deepEqual(p.excluded_states,[{state:'DELHI',count:1}]);assert.equal(p.repeated_ids,7);
 assert.deepEqual(p.rows.find(r=>r.reporting_state==='TN'),{reporting_state:'TN',kind:'CM',completed_tasks:1,pending_tasks:1,total_tasks:2,distinct_stores:1,reported_percentage:50});
 assert.equal(p.rows.find(r=>r.reporting_state==='KN'&&r.kind==='PM').pending_tasks,1);
});
test('file dates verified, wrong month and status rejected; missing sheet/vendor fail',()=>{
 assert.throws(()=>parse([row('Kerala','CM','UFO')]),/Unknown completion/);
 assert.throws(()=>parse([row('Kerala','CM','COMPLETED','x','QPMS','X','01-11-2026')]),/outside/);
 assert.throws(()=>parse([row('Kerala','CM','COMPLETED','x','SFS')]),/No QPMS/);
 assert.throws(()=>parseClientMaintenance(bytes([row('Kerala')]),'daily.xlsx','2026-12','2026-12-31','2026-12-30'),/not in the future/);
});
test('unapproved callers rejected before any read or parsing',async()=>{
 let called=false;await assert.rejects(importClientMaintenance({from(){called=true;}},{profile:{role:'FO'},authUser:{id:'x'}}),/Admin/);assert.equal(called,false);
});
test('mount authenticated import route, preview then confirm identical workbook',async()=>{
 const {default:express}=await import('express');
 const {createRetailOperationsRouter}=await import('../routes/retailOperationsRoutes.js');
 const {INITIAL_RETAIL_ADMIN}=await import('../services/retailInitialAdminAccess.js');
 const profile={id:INITIAL_RETAIL_ADMIN.profileId,auth_user_id:INITIAL_RETAIL_ADMIN.authUserId,employee_code:INITIAL_RETAIL_ADMIN.employeeCode,role:'Admin',is_active:true,status:'Active'};
 let rpcCalls=0;
 const mock={from(){const q={select(){return q;},gte(){return q;},lte(){return q;},order(){return q;},limit(){return Promise.resolve({data:[],error:null});}};return q;},async rpc(name,args){assert.equal(name,'rpc_import_retail_client_maintenance');assert.equal(args.p_rows[0].completed_tasks,1);rpcCalls++;return {data:{duplicate:false},error:null};}};
 const app=express();app.use((req,res,next)=>{req.profile=profile;req.authUser={id:profile.auth_user_id};next();});app.use('/operations',createRetailOperationsRouter({getClient:()=>mock}));
 const server=app.listen(0,'127.0.0.1');await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
 try{
  const today=(await import('../shared/retailAttendance.js')).indiaToday(),month=today.slice(0,7),start=month.slice(5,7)+'-'+month.slice(0,4);
  const data=bytes([row('Kerala','CM','COMPLETED','x','QPMS','X','01-'+start)]),url='http://127.0.0.1:'+server.address().port+'/operations/maintenance/client-report/',headers={'Content-Type':'application/octet-stream','x-file-name':'daily.xlsx'};
  const send=(path,extra={})=>fetch(url+path+'?month='+month+'&as_of='+today,{method:'POST',headers:{...headers,...extra},body:data});
  let response=await send('preview');assert.equal(response.status,200);const p=(await response.json()).result;assert.equal(p.matched,1);assert.equal(rpcCalls,0);
  response=await send('confirm',{'x-preview-sha256':'bad','x-preview-current':'[]'});assert.equal(response.status,409);assert.equal(rpcCalls,0);
  response=await send('confirm',{'x-preview-sha256':p.sha256,'x-preview-current':encodeURIComponent(JSON.stringify(p.current))});assert.equal(response.status,200);assert.equal(rpcCalls,1);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
test('operations page reads only authorized state snapshots and uses selected report date',async()=>{
 const {retailOperationsReport}=await import('../services/retailOperationsService.js');
 const today=(await import('../shared/retailAttendance.js')).indiaToday(),month=today.slice(0,7);
 const row={reporting_state:'KL',kind:'CM',reported_on:today,reported_percentage:90,completed_tasks:9,pending_tasks:1,total_tasks:10,distinct_stores:3};
 const source={today,stores:[{id:'00000000-0000-0000-0000-000000000001',store_code:'TEST01',store_name:'Test',state:'KL',status:'Active',can_save:true}],calls:[],thermography:[],events:[]};
 let read=0;const client={rpc:async()=>({data:source,error:null}),from(name){if(name==='retail_december_2026_cm_team_confirmations')return {select(){return this;},limit(){return Promise.resolve({data:[],error:null});}};assert.equal(name,'retail_maintenance_reported_status');read++;const q={select(){return q;},in(field,states){assert.deepEqual(states,['KL']);return q;},gte(){return q;},lte(field,date){assert.equal(date,today);return q;},order(){return q;},limit(){return Promise.resolve({data:[row],error:null});}};return q;}};
 const profile={id:'admin',role:'Admin',is_active:true,status:'Active'};
 const report=await retailOperationsReport(client,profile,'maintenance',{month,client_report_through:today});assert.deepEqual(report.reported_maintenance,[row]);assert.equal(read,1);
 await retailOperationsReport(client,profile,'maintenance',{month,store:source.stores[0].id,client_report_through:today});assert.equal(read,1);
});
test('Kerala named PM sheet and separate CM/PM sheets are both supported',()=>{
 const w=XLSX.utils.book_new();XLSX.utils.book_append_sheet(w,XLSX.utils.aoa_to_sheet([['Summary'],['Totals']]),'Summary');
 XLSX.utils.book_append_sheet(w,XLSX.utils.aoa_to_sheet([header,row('Kerala','PM','COMPLETED','a'),row('Kerala','PM','PENDING_FOR_AUDIT','b')]),'PM');
 XLSX.utils.book_append_sheet(w,XLSX.utils.aoa_to_sheet([header,row('Kerala','CM','COMPLETED','c')]),'CM');
 const p=parseClientMaintenance(XLSX.write(w,{bookType:'xlsx',type:'buffer'}),'PM_Dec26.xlsx','2026-12','2026-12-31','2026-12-31');
 assert.deepEqual(p.sheets,['PM','CM']);assert.equal(p.rows.find(r=>r.kind==='PM').pending_tasks,1);assert.equal(p.rows.find(r=>r.kind==='CM').completed_tasks,1);
});
