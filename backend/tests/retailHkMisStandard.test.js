import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createRetailMisRouter} from '../routes/retailMisRoutes.js';
import {retailHkStandardAttendance} from '../services/retailHkMisStandardService.js';
import {attendanceExportRows} from '../../src/utils/retailAttendanceExport.js';

const profile={id:'hk-test',auth_user_id:'test-auth',role:'MIS_HK',is_active:true};
const both={active:true,role:'MIS_HK',states:['AP-1','AP-2']};
const dates={from:'2026-11-01',to:'2026-11-30'};
const stores=[{id:'a1',state:'AP-1',store_code:'S1',store_name:'Synthetic AP-1',status:'Active'},
 {id:'a2',state:'AP-2',store_code:'S2',store_name:'Synthetic AP-2',status:'Active'},
 {id:'other',state:'TN',store_code:'S3',store_name:'Synthetic TN',status:'Active'}];
const fixture=({access=both,unsafe=false}={})=>{
 const calls=[];
 return {calls,async rpc(name,args){
  calls.push({name,args});
  if(name==='rpc_retail_mis_access')return {data:access};
  const scoped=stores.filter(s=>unsafe||access.states.includes(s.state)&&(!args.p_state||s.state===args.p_state));
  if(args.p_module==='attendance-hk')return {data:{stores:scoped,aop:[],rows:scoped.flatMap(s=>[
   {retail_store_id:s.id,attendance_date:dates.from,class:'HK',credit:1},
   {retail_store_id:s.id,attendance_date:dates.from,class:'MEPC',credit:200}])}};
  throw Error('Unexpected backend read '+name);
 }};
};

test('shared MIS attendance is HK-only and server scoped; wrong state, role and anomalous inventory fail closed',async()=>{
 const access={...both,states:['AP-1']},client=fixture({access});
 const r=await retailHkStandardAttendance(client,profile,access,{cutoff:dates.to,state:'AP-1',actor:'not-the-caller'});
 assert.equal(r.available_states.join(),'AP-1');
 assert.equal(r.can_upload,false);
 assert.equal(r.scope,'hk-mis');
 assert.equal(r.total.hk_actual,1);
 assert.equal(r.total.mepc_actual,0);
 assert.deepEqual(attendanceExportRows(r,'states')[0],['State','HK AOP','HK actual','HK target','HK %']);
 await assert.rejects(retailHkStandardAttendance(client,profile,access,{cutoff:dates.to,state:'AP-2'}),{statusCode:403});
 await assert.rejects(retailHkStandardAttendance(client,{...profile,role:'MIS_MEPC'},access,{cutoff:dates.to}),{statusCode:403});
 await assert.rejects(retailHkStandardAttendance(fixture({access,unsafe:true}),profile,access,{cutoff:dates.to}),{statusCode:503});
});
test('mounted shared reads authenticate server actor and do not unlock mutations',async()=>{
 const access={...both,states:['AP-1']},db=fixture({access}),app=express();
 app.use((req,_res,next)=>{req.profile=profile;req.authUser={id:profile.auth_user_id};next()});
 app.use('/api/reliance-retail/mis',createRetailMisRouter({getClient:()=>db,environment:{}}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const start='http://127.0.0.1:'+server.address().port+'/api/reliance-retail/mis';
 try{
  const pass=await fetch(start+'/hk-standard/attendance?cutoff=2026-11-30&state=AP-1&actor=forged');
  assert.equal(pass.status,200);
  assert.equal((await pass.json()).result.total.hk_actual,1);
  assert.equal((await fetch(start+'/hk-standard/attendance?cutoff=2026-11-30&state=AP-2')).status,403);
  assert.equal((await fetch(start+'/hk-standard/attendance',{method:'POST'})).status,403);
  assert.equal((await fetch(start+'/evidence/any',{method:'DELETE'})).status,403);
  assert.ok(db.calls.every(x=>x.args.p_actor===profile.id));
 }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
