import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createGurukulamAdminDraftRouter } from '../routes/gurukulamAdminDraftRoutes.js';

test('bulk-only routes deny unauthorized roles, call only the private bulk RPC, and have no legacy actions', async () => {
 const calls=[];
 const app=express();
 app.use(express.json());
 app.use((req,res,next)=>{req.profile={id:'fixture-admin-id',role:req.get('test-role'),is_active:true,web_access_enabled:true};next();});
 app.use('/api/admin/gurukulam-drafts', createGurukulamAdminDraftRouter({
  getClient:()=>({rpc:async(name,payload)=>{calls.push({name,payload}); return {data:{rows:[]}};}}),
  isAdmin:profile=>profile.role==='Admin',
 }));
 const server=app.listen(0,'127.0.0.1');
 try {
  await new Promise((resolve,reject)=>server.once('listening',resolve).once('error',reject));
  const endpoint='http://127.0.0.1:'+server.address().port+'/api/admin/gurukulam-drafts/';
  const payload={candidates:[{source_row:1,district:'Demo district',school_name:'Demo school',full_name:'Fixture',mobile:'9000000001'}],review:[{source_row:2}]};
  const post=(path,role)=>fetch(endpoint+path,{method:'POST',headers:{'test-role':role,'Content-Type':'application/json'},body:JSON.stringify(payload)});
  assert.equal((await post('principals/preview','FO')).status,403);
  assert.equal(calls.length,0);
  assert.equal((await post('principals/preview','Admin')).status,200);
  assert.equal((await post('principals/commit','Admin')).status,200);
  for(const path of ['principal','employees','employees/validate','requester/verify']){
   assert.equal((await post(path,'Admin')).status,404);
  }
  assert.deepEqual(calls.map(x=>[x.name,x.payload.p_commit]),[['gurukulam_bulk_principal_drafts',false],['gurukulam_bulk_principal_drafts',true]]);
  assert.equal(calls[1].payload.p_rows.length,1);
 } finally {await new Promise(resolve=>server.close(resolve));}
});
