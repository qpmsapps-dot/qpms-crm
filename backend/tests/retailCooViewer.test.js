import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {isCooRetailViewer,COO_RETAIL_REPORT_PATHS,RETAIL_COO_PROFILE,RETAIL_COO_CODE} from '../shared/retailCooViewer.js';
import {retailWebAccess,canAccessRoute} from '../../src/utils/authRoles.js';
import {attendanceAccess} from '../services/retailAttendanceService.js';
import {createRelianceRetailManagementRouter} from '../routes/relianceRetailManagementRoutes.js';

const profile={id:RETAIL_COO_PROFILE,auth_user_id:'synthetic-auth',employee_code:RETAIL_COO_CODE,
  role:'COO',state:'TN',business:null,status:'Active',is_active:true,web_access_enabled:true};
const web={profileId:profile.id,id:'synthetic-auth',employeeCode:profile.employee_code,rawRole:'COO',role:'COO',
  isActive:true,status:'Active',webAccessEnabled:true,business:null};
test('exact COO can navigate only the designated Retail report routes without admin role',()=>{
  assert.ok(isCooRetailViewer(web)); assert.ok(isCooRetailViewer(profile));
  for(const path of COO_RETAIL_REPORT_PATHS)assert.equal(canAccessRoute(web,path),true,path);
  for(const path of ['/reliance-retail/store-master','/reliance-retail/oos','/reliance-retail/mis/imports','/reliance-retail/manpower'])
    assert.equal(canAccessRoute(web,path),false,path);
  assert.equal(retailWebAccess(web).master,false);
  assert.equal(isCooRetailViewer({...web,profileId:'other'}),false);
  assert.equal(isCooRetailViewer({...web,employeeCode:'other'}),false);
  assert.equal(isCooRetailViewer({...web,rawRole:'South Head'}),false);
  assert.equal(isCooRetailViewer({...web,webAccessEnabled:false}),false);
});
test('COO attendance reports are global and cannot be uploaded or corrected',()=>{
  assert.deepEqual(attendanceAccess(profile),{admin:false,state:null});
  assert.throws(()=>attendanceAccess(profile,true),e=>e.statusCode===403);
});
test('mounted router blocks COO mutations but retains access read',async()=>{
 const app=express(); let dbCalls=0;
 app.use('/retail',createRelianceRetailManagementRouter({
    requireAuth(req,res,next){req.profile=profile;req.authUser={id:profile.auth_user_id};next();},
    getClient(){dbCalls++;throw Error('Unexpected database call');},
 }));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 try{
  const base='http://127.0.0.1:'+server.address().port+'/retail';
  const access=await fetch(base+'/access');assert.equal(access.status,200);
  const body=await access.json();for(const key of ['dashboard','training','cmpm','thermography','deepCleaning','faultTracker'])assert.equal(body.access[key],true);
  for(const path of ['/operations/maintenance','/attendance/commit','/mis/thermography/uploads/prepare','/unified-master/apply']){
   const r=await fetch(base+path,{method:'POST'});assert.equal(r.status,403,path);
   assert.equal((await r.json()).code,'retail_coo_read_only',path);
  }
  assert.equal(dbCalls,0);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
