import test from 'node:test';
import assert from 'node:assert/strict';
import {retailHkMisOperations} from '../services/retailHkMisOperationsService.js';
import {retailMisReport} from '../services/retailMisService.js';
import {retailMisAttendanceMonth} from '../../src/utils/retailMisPeriod.js';
import {indiaToday} from '../shared/retailAttendance.js';
import express from 'express';
import {createRetailMisRouter} from '../routes/retailMisRoutes.js';

const access=states=>({role:'MIS_HK',states,active:true});
const fo=(id,state='AP')=>({id,employee_code:id,full_name:id,state,business:'Reliance Retail',role:'FO',status:'Active',is_active:true});
const zone=(id,state)=>({id,state,status:'Active'});
const assignment=(id,zoneId,extra={})=>({fo_profile_id:id,fo_employee_code:id,zone_id:zoneId,status:'Active',effective_from:'2026-01-01',effective_to:null,...extra});
function client(tables,calls=[]){return {from(table){const q={
 select(columns){calls.push({table,columns});return q;},eq(){return q;},in(){return q;},gte(){return q;},lt(){return q;},order(){return q;},
 then(resolve,reject){return Promise.resolve(tables[table] instanceof Error?{error:tables[table]}:{data:tables[table]||[]}).then(resolve,reject);}
 };return q;}};}
const fixture=()=>({profiles:[fo('FO-AP1'),fo('FO-AP2'),fo('FO-UNASSIGNED'),fo('FO-TN','TN')],
 reliance_retail_zones:[zone('z1','AP-1'),zone('z2','AP-2')],
 reliance_retail_zone_fo_assignments:[assignment('FO-AP1','z1'),assignment('FO-AP2','z2')]});

test('selecting a prior attendance month moves cutoff; empty December cannot masquerade as November',()=>{
 assert.deepEqual(retailMisAttendanceMonth('2026-11','2026-12-02'),{from:'2026-11-01',to:'2026-11-30'});
 assert.deepEqual(retailMisAttendanceMonth('2026-12','2026-12-02'),{from:'2026-12-01',to:'2026-12-02'});
 assert.deepEqual(retailMisAttendanceMonth('2024-02','2026-12-02'),{from:'2024-02-01',to:'2024-02-29'});
 for(const value of ['AP','2026-13','2027-01'])assert.equal(retailMisAttendanceMonth(value,'2026-12-02'),null);
});
for(const state of ['AP-1','AP-2'])test(state+' shows the shared AP officer roster with selected regional scope',async()=>{
 const r=await retailHkMisOperations(client(fixture()),access(['AP-1','AP-2']),{state});
 assert.deepEqual(r.states,[state]);
 assert.deepEqual(r.officers.map(x=>x.employee_code).sort(),['FO-AP1','FO-AP2','FO-UNASSIGNED']);
 assert.ok(r.officers.every(x=>x.state===state));
});
test('AP roster needs no zone assignments; ungranted region and generic AP are denied',async()=>{
 const rows=fixture();rows.reliance_retail_zone_fo_assignments=[];
 rows.reliance_retail_zones=[];
 assert.equal((await retailHkMisOperations(client(rows),access(['AP-1']))).officers.length,3);
 const calls=[];
 await assert.rejects(retailHkMisOperations(client(rows,calls),access(['AP-1']),{state:'AP-2'}),e=>e.statusCode===403);
 await assert.rejects(retailHkMisOperations(client(rows,calls),access(['AP-1']),{state:'AP'}),e=>e.statusCode===403);
 assert.equal(calls.length,0);
});
test('non-Retail and inactive AP officers are excluded',async()=>{
 for(const change of [{business:'Hospitals'},{role:'Admin'},{is_active:false},{status:'Inactive'}]){
  const data={profiles:[{...fo('FO-AP1'),...change}]};
  assert.equal((await retailHkMisOperations(client(data),access(['AP-1']))).officers.length,0);
 }
});
test('AP visits require unique canonical Store Code and authorized region; GPS history/finance never returned',async()=>{
 const rows=fixture(),date=indiaToday(),calls=[];
 rows.fo_attendance=[{employee_code:'FO-AP1',attendance_date:date,login_time:date+'T04:00Z',status:'started'}];
 rows.fo_live_status=[{fo_user_id:'FO-AP1',latitude:15,longitude:80,last_seen_at:new Date().toISOString(),is_online:true,route_km_today:99}];
 rows.reliance_retail_store_master=[{id:'s1',store_code:'A1',state:'AP-1'},{id:'s2',store_code:'A2',state:'AP-2'}];
 const visit=(code,extra={})=>({employee_code:'FO-AP1',state:'AP',business:'Retail',site_code:code,site_name:code,check_in_time:date+'T05:00Z',...extra});
 rows.fo_site_visits=[visit('A1'),visit('A2',{state:'AP-1'}),visit('UNKNOWN',{state:'AP-1'}),visit('A1',{state:'AP-1',retail_store_id:'wrong'}),visit('A2'),visit('UNKNOWN'),visit('A1',{business:'Standalone'}),visit('A1',{retail_store_id:'wrong'})];
 const result=await retailHkMisOperations(client(rows,calls),access(['AP-1']));
 assert.equal(result.officers[0].active_today,true);assert.equal(result.officers[0].online,true);
 assert.equal(result.officers[0].visited_count,1);assert.equal(result.officers[0].visits.length,1);
 assert.equal(result.officers[0].latitude,15);
 assert.ok(!/route_km|petrol|eligible_km|rate_per_km|amount|travel_mode|check_in_latitude/i.test(JSON.stringify(result)));
 assert.ok(calls.every(row=>!/route_km|petrol|eligible_km|rate_per_km|amount|travel_mode/i.test(row.columns)));
 rows.reliance_retail_store_master.push({id:'duplicate',store_code:'A1',state:'AP-2'});
 assert.equal((await retailHkMisOperations(client(rows),access(['AP-1']))).officers[0].visited_count,0);
});
for(const state of ['TN','PY','KA','KL','TG'])test(state+' direct FO reporting stays scoped and nonfinancial',async()=>{
 const rows={profiles:[fo('FO-OWN',state),fo('FO-OUT','AP')]};
 assert.deepEqual((await retailHkMisOperations(client(rows),access([state]))).officers.map(row=>row.employee_code),['FO-OWN']);
});
for(const [role,module,kind,expected] of [['MIS_HK','attendance-hk','HK',3]])test(role+' dashboard attendance uses its permitted class, not combined credits',async()=>{
 const calls=[];const db={async rpc(name,args){calls.push({name,args});
  if(name==='rpc_retail_mis_training_v4')return {data:{counts:{completed_sessions:0}}};
  if(args.p_module==='dashboard')return {data:{stores:[{id:'s1',state:'AP-1'}],rows:[{attendance_credits:999,active_stores:1,existing_cleaning_submissions:2,maintenance_completed:9,thermography_inspections:8,oos_orders:7,payroll_amount:123}]}};
  return {data:{stores:[{id:'s1',state:'AP-1'}],rows:[
   {retail_store_id:'s1',attendance_date:'2026-11-29',class:'HK',credit:3},
   {retail_store_id:'s1',attendance_date:'2026-11-29',class:'MEPC',credit:7},
   {retail_store_id:'outside',attendance_date:'2026-11-29',class:kind,credit:100},
   {retail_store_id:'s1',attendance_date:'2026-12-01',class:kind,credit:100},
   {retail_store_id:'s1',attendance_date:'2026-11-29',class:kind,credit:100,batch_status:'preview'}]}};
 }};
 const result=await retailMisReport(db,{id:'actor',auth_user_id:'auth',is_active:true},{role,active:true,states:['AP-1']},'dashboard',{from:'2026-11-01',to:'2026-11-30',state:'AP-1'});
 assert.equal(result.rows[0].attendance_credits,expected);
 assert.deepEqual(Object.keys(result.rows[0]).sort(),['active_stores','attendance_credits','existing_cleaning_submissions','existing_training_sessions','hk_training_completed'].sort());
 const source=calls.find(call=>call.args.p_module===module);assert.equal(source.args.p_actor,'actor');assert.equal(source.args.p_state,'AP-1');
 assert.ok(calls.filter(call=>call.name==='rpc_retail_mis_training_v4').every(call=>call.args.p_category==='hk'));
});

test('MEPC retains its existing dashboard denial and its attendance module exposes only MEPC',async()=>{
 let calls=0;
 const access={role:'MIS_MEPC',active:true,states:['KL']};
 const db={async rpc(){calls++;return {data:{stores:[{id:'s',store_code:'KL1',state:'KL',status:'Active'}],aop:[],rows:[
  {retail_store_id:'s',attendance_date:'2026-11-29',class:'MEPC',credit:7},
  {retail_store_id:'s',attendance_date:'2026-11-30',class:'HK',credit:99}]}};}};
 await assert.rejects(retailMisReport(db,{id:'actor'},access,'dashboard'),e=>e.statusCode===403);assert.equal(calls,0);
 const result=await retailMisReport(db,{id:'actor'},access,'attendance-mepc',{from:'2026-11-01',to:'2026-11-30',state:'KL'});
 assert.equal(result.attendance_cutoff,'2026-11-29');assert.equal(result.summary.total.mepc_actual,7);assert.equal(result.summary.total.hk_actual,0);
 assert.ok(result.rows.every(row=>row.class==='MEPC'));
 await assert.rejects(retailMisReport(db,{id:'actor'},access,'attendance-mepc',{from:'2026-11-01',to:'2026-11-30',state:'AP-1'}),e=>e.statusCode===403);
 const december=await retailMisReport(db,{id:'actor'},access,'attendance-mepc',{from:'2026-12-01',to:'2026-12-02',state:'KL'});
 assert.equal(december.attendance_cutoff,null);assert.equal(december.rows.length,0);assert.equal(december.summary.total.mepc_pct,null);
});

test('mounted Operations API honors approved shared AP roster and server-bound regional grants',async()=>{
 const data=fixture(),db=client(data);
 db.rpc=async(name,args)=>{
  assert.equal(name,'rpc_retail_mis_access');assert.deepEqual(args,{p_actor:'actor',p_auth:'auth'});
  return {data:access(['AP-1'])};
 };
 const app=express();
 app.use((req,res,next)=>{req.authUser={id:'auth'};req.profile={id:'actor',auth_user_id:'auth',role:'MIS_HK',is_active:true};next();});
 app.use('/api/reliance-retail/mis',createRetailMisRouter({getClient:()=>db,environment:{}}));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const url='http://127.0.0.1:'+server.address().port+'/api/reliance-retail/mis/hk-operations';
 try{
  const allowed=await fetch(url+'?state=AP-1&actor=forged&states=AP-2');
  assert.equal(allowed.status,200);assert.deepEqual((await allowed.json()).result.officers.map(row=>row.employee_code).sort(),['FO-AP1','FO-AP2','FO-UNASSIGNED']);
  assert.equal((await fetch(url+'?state=AP-2&states=AP-1')).status,403);
  assert.equal((await fetch(url,{method:'POST'})).status,403);
 }finally{await new Promise(resolve=>server.close(resolve));}
});

test('shared AP roster never widens another state or another role/module',async()=>{
 for(const state of ['TN','PY','KA','KL','TG']){
  const rows=fixture();rows.profiles=rows.profiles.filter(row=>row.state==='AP');
  assert.equal((await retailHkMisOperations(client(rows),access([state]),{state})).officers.length,0);
  await assert.rejects(retailHkMisOperations(client(rows),access([state]),{state:'AP-1'}),e=>e.statusCode===403);
 }
 for(const role of ['MIS_MEPC','MIS_OOS','FO','Admin'])await assert.rejects(
  retailHkMisOperations(client(fixture()),{role,active:true,states:['AP-1','AP-2']},{state:'AP-1'}),e=>e.statusCode===403);
 await assert.rejects(retailHkMisOperations(client(fixture()),{...access(['AP-1']),active:false},{state:'AP-1'}),e=>e.statusCode===403);
});
