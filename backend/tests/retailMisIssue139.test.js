import test from 'node:test';
import assert from 'node:assert/strict';
import {retailHkMisOperations} from '../services/retailHkMisOperationsService.js';
import {retailMisReport} from '../services/retailMisService.js';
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
 rows.fo_attendance=[{id:'current-attendance',employee_code:'FO-AP1',attendance_date:date,login_time:new Date(Date.now()-60000).toISOString(),status:'started'}];
 rows.fo_live_status=[{fo_user_id:'FO-AP1',attendance_id:'current-attendance',latitude:15,longitude:80,active_site_visit_id:'visit-ap1',last_seen_at:new Date().toISOString(),is_online:true,route_km_today:99}];
 rows.reliance_retail_store_master=[{id:'s1',store_code:'A1',store_name:'Canonical Store A1',state:'AP-1'},{id:'s2',store_code:'A2',store_name:'Canonical Store A2',state:'AP-2'}];
 const visit=(code,extra={})=>({employee_code:'FO-AP1',attendance_id:'current-attendance',state:'AP',business:'Retail',site_code:code,site_name:'Unverified visit name',status:'Checked In',check_in_time:new Date(Date.now()-30000).toISOString(),...extra});
 rows.fo_site_visits=[visit('A1',{id:'visit-ap1'}),visit('A2',{state:'AP-1'}),visit('UNKNOWN',{state:'AP-1'}),visit('A1',{state:'AP-1',retail_store_id:'wrong'}),visit('A2',{id:'visit-ap2'}),visit('UNKNOWN'),visit('A1',{business:'Standalone'}),visit('A1',{retail_store_id:'wrong'})];
 const result=await retailHkMisOperations(client(rows,calls),access(['AP-1']));
 assert.equal(result.officers[0].active_today,true);assert.equal(result.officers[0].online,true);
 assert.equal(result.presence_only,true);
 assert.equal(result.officers[0].current_site,'Canonical Store A1');
 assert.equal(result.officers[0].current_site_code,'A1');
 assert.ok(!JSON.stringify(result).includes('Unverified visit name'));
 const visitA=rows.fo_site_visits[0];
 for(const change of [
   {attendance_id:'prior-attendance'},
   {checkout_time:new Date().toISOString()},
   {visit_status:'Completed'},
   {check_in_time:new Date(Date.now()+5000).toISOString()},
 ]){
   rows.fo_site_visits[0]={...visitA,...change};
   const blocked=await retailHkMisOperations(client(rows),access(['AP-1']));
   assert.equal(blocked.officers[0].current_site,null);
   assert.equal(blocked.officers[0].current_site_code,null);
 }
 rows.fo_site_visits[0]=visitA;
 assert.ok(!('visits' in result.officers[0]));
 assert.ok(!('start_time' in result.officers[0]));
 assert.ok(!('end_time' in result.officers[0]));
 assert.equal(result.officers[0].latitude,15);
 assert.equal((await retailHkMisOperations(client(rows),access(['AP-2']))).officers[0].latitude,null);
 rows.fo_live_status[0].active_site_visit_id='visit-ap2';
 const outOfScope=await retailHkMisOperations(client(rows),access(['AP-1']));
 assert.equal(outOfScope.officers[0].online,true);
 assert.equal(outOfScope.officers[0].latitude,null);
 assert.equal(outOfScope.officers[0].longitude,null);
 assert.ok(!/route_km|petrol|eligible_km|rate_per_km|amount|travel_mode|check_in_latitude/i.test(JSON.stringify(result)));
 assert.ok(calls.every(row=>!/route_km|petrol|eligible_km|rate_per_km|amount|travel_mode/i.test(row.columns)));
 rows.fo_live_status[0].active_site_visit_id='visit-ap1';
 rows.reliance_retail_store_master.push({id:'duplicate',store_code:'A1',state:'AP-2'});
 assert.equal((await retailHkMisOperations(client(rows),access(['AP-1']))).officers[0].current_site,null);
});
for(const state of ['TN','PY','KA','KL','TG'])test(state+' direct FO reporting stays scoped and nonfinancial',async()=>{
 const rows={profiles:[fo('FO-OWN',state),fo('FO-OUT','AP')]};
 assert.deepEqual((await retailHkMisOperations(client(rows),access([state]))).officers.map(row=>row.employee_code),['FO-OWN']);
});
test('MEPC retains its existing dashboard denial and its attendance module exposes only MEPC',async()=>{
 let calls=0;
 const access={role:'MIS_MEPC',active:true,states:['KL']};
 const db={from(){const q={select(){return q},in(){return q},is(){return q},lte(){return q},or(){return q},order(){return q},async range(){return {data:[]}}};return q},async rpc(){calls++;return {data:{stores:[{id:'s',store_code:'KL1',state:'KL',status:'Active'}],aop:[],rows:[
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
  const standard=url.replace('/hk-operations','/hk-standard/operations');
  const presence=await fetch(standard+'?state=AP-1&presenceOnly=false');
  assert.equal(presence.status,200);
  const report=(await presence.json()).result;
  assert.equal(report.presence_only,true);
  assert.ok(report.officers.every(row=>!('visits' in row)&&!('start_time' in row)&&!('end_time' in row)));
  assert.equal((await fetch(standard+'?state=AP-2')).status,403);
  assert.equal((await fetch(standard,{method:'POST'})).status,403);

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
