import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import sharp from 'sharp';
import {createGurukulamTicketRouter} from '../routes/gurukulamTicketRoutes.js';

test('Gurukulam approved FO routes are authenticated, default off, and use verified actor',async t=>{
 const calls=[];
 const actor='fixture-fo-identity';
 const serviceClient={rpc:async (name,args)=>{calls.push([name,args]);return {data:name==='gurukulam_tracked_fo_ticket_api' && args.p_action==='list'?[]:name==='gurukulam_fo_profile_photo'?{photo:args.p_photo}:name==='gurukulam_fo_duty_tracking' && args.p_action==='history'?{duties:[]}:{id:'ticket-id',status:'closed'}}}};
 const old=process.env.ENABLE_GURUKULAM_FO_DUTY_TRACKING;
 t.after(()=>{if(old===undefined)delete process.env.ENABLE_GURUKULAM_FO_DUTY_TRACKING;else process.env.ENABLE_GURUKULAM_FO_DUTY_TRACKING=old});
 const serve=async enabled=>{
  process.env.ENABLE_GURUKULAM_FO_DUTY_TRACKING=String(enabled);
  const app=express();
  app.use(express.json({limit:'3mb'}));
  app.use(createGurukulamTicketRouter({serviceClient,anonClient:{auth:{getUser:async ()=>({data:{user:{id:actor}}})}},pilotSchool:'FIXTURE'}));
  const server=await new Promise(resolve=>{const x=app.listen(0,'127.0.0.1',()=>resolve(x))});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return async(path,body,token=true)=>fetch('http://127.0.0.1:'+server.address().port+path,{
    method:body===undefined?'GET':'POST',
    headers:{...(token&&{Authorization:'Bearer fixture-token'}),...(body!==undefined&&{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})
  });
 };
 const off=await serve(false);
 assert.equal((await off('/fo/duty-tracking/history')).status,404);
 assert.equal((await off('/fo/duty-tracking/restart-day',{})).status,404);
 assert.equal((await off('/fo/profile-photo')).status,404);
 assert.equal(calls.length,0);
 const on=await serve(true);
 assert.equal((await on('/fo/profile-photo',undefined,false)).status,401);
 assert.equal(calls.length,0);
 assert.equal((await on('/fo/duty-tracking/restart-day',{latitude:17.6,longitude:83.2,accuracy_m:10,mocked:false,captured_at_ms:1234567890123})).status,200);
 assert.equal(calls.at(-1)[1].p_action,'restart-day');
 assert.equal(calls.at(-1)[1].p_actor,actor);
 assert.equal((await on('/fo/duty-tracking/history')).status,200);
 assert.deepEqual(calls.at(-1),['gurukulam_fo_duty_tracking',{p_actor:actor,p_surface:'fo',p_action:'history',p_input:{}}]);
 assert.equal((await on('/fo/profile-photo')).status,200);
 assert.deepEqual(calls.at(-1),['gurukulam_fo_profile_photo',{p_actor:actor,p_photo:null}]);
 assert.equal((await on('/fo/profile-photo',{photo:'not-valid'})).status,400);
 const photo=(await sharp({create:{width:12,height:12,channels:3,background:'#2879ff'}}).png().toBuffer()).toString('base64');
 const saved=await on('/fo/profile-photo',{photo,actor_id:'ignored'});
 assert.equal(saved.status,200);
 assert.equal(calls.at(-1)[0],'gurukulam_fo_profile_photo');
 assert.equal(calls.at(-1)[1].p_actor,actor);
 assert.equal((await sharp(Buffer.from(calls.at(-1)[1].p_photo,'base64')).metadata()).format,'jpeg');
 assert.equal((await on('/fo/tickets')).status,200);
 assert.equal(calls.at(-1)[0],'gurukulam_tracked_fo_ticket_api');
 const id='a18c450d-1a3d-4c5d-a627-61e5686fef81';
 assert.equal((await on('/fo/tickets/'+id+'/close',{photo,resolution:'Cleaned corridor'})).status,200);
 assert.equal(calls.at(-1)[1].p_input.resolution,'Cleaned corridor');
 assert.equal(calls.at(-1)[1].p_actor,actor);
});
