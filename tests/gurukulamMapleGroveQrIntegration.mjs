import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createRequire} from 'node:module';
const backendRequire = createRequire(new URL('../backend/package.json', import.meta.url));
const express = backendRequire('express');
const sharp = backendRequire('sharp');
import {createGurukulamAdminDraftRouter} from '../backend/routes/gurukulamAdminDraftRoutes.js';
import {createGurukulamDemoDeviceRouter} from '../backend/routes/gurukulamDemoDeviceRoutes.js';
import {createGurukulamTicketRouter} from '../backend/routes/gurukulamTicketRoutes.js';

const db = new PGlite();
const read = (name) => readFileSync(new URL('../supabase/proposals/'+name,import.meta.url),'utf8');
await db.exec(`
create role anon; create role authenticated; create role service_role nologin bypassrls;
create schema auth;
create table auth.users(id uuid primary key, phone text, phone_confirmed_at timestamptz);
create table public.profiles(id uuid primary key,auth_user_id uuid,is_active boolean,mobile_access_enabled boolean,
web_access_enabled boolean,status text,role text,employee_code text,display_name text,full_name text);
grant select on public.profiles to service_role;`);
await db.exec(read('ap_gurukulam_ticketing.sql'));
await db.exec(read('ap_gurukulam_pilot.sql'));
await db.exec(read('ap_gurukulam_maple_grove_admin_demo.sql'));
await db.exec(read('ap_gurukulam_maple_grove_demo_device.sql'));
const U={admin:randomUUID(), staff:randomUUID(), dev:randomUUID(), other:randomUUID(), head:randomUUID(), school:randomUUID()};
const P=Object.fromEntries(Object.keys(U).map(key=>[key,randomUUID()]));
for(const [key, role, employee] of [['admin','ADMIN','ADMIN'],['staff','Employee','STAFF'],['dev','FO','EXPECTED-FO'],['other','FO','OTHER-FO'],['head','AP Gurukulam Head Office','HO']]) {
  await db.query("insert into profiles values($1,$2,true,$4='FO',true,'active',$4,$3,$3,$3)",[P[key],U[key],employee,role]);
}
await db.exec("update gurukulam.clients set active=true where code='AP_GURUKULAM';");
await db.query("insert into gurukulam.schools(code,client_code,name,district,active) values ('PILOT','AP_GURUKULAM','Duppalavalasa','Srikakulam',true),('OTHER','AP_GURUKULAM','Another School','Srikakulam',true)");
await db.query("insert into gurukulam.fo_assignments(school_code,profile_id,active) values ('PILOT',$1,true),('PILOT',$2,false),('OTHER',$2,true)",[P.dev,P.other]);
await db.query("insert into gurukulam.head_office(profile_id,active) values($1,true)",[P.head]);
await db.query("insert into auth.users(id) values($1)",[U.school]);
await db.query("insert into gurukulam.requesters(auth_user_id,school_code,active) values($1,'PILOT',true)",[U.school]);
const priv = await db.query("select has_function_privilege('anon','public.gurukulam_submit_admin_demo_ticket(uuid,uuid,text,text,uuid,text)','execute') anon, has_function_privilege('authenticated','public.gurukulam_submit_admin_demo_ticket(uuid,uuid,text,text,uuid,text)','execute') auth");
assert.deepEqual(priv.rows,[{anon:false,auth:false}]);
const rpc = async (fn,args) => {
  try {
    const columns=Object.keys(args).map((key,i)=>key+' => $'+(i+1)).join(',');
    return await db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      const result=await tx.query('select public.'+fn+'('+columns+') as result',Object.values(args));
      return {data:result.rows[0].result,error:null};
    });
  } catch (error) { return {data:null,error}; }
};
const app=express(); app.use(express.json({limit:'10mb'}));
const adminAuth=(req,res,next)=>{
  const key=req.get('x-test-auth');
  if(!key)return res.sendStatus(401);
  req.authUser={id:U[key]};
  req.profile={id:P[key],is_active:true,web_access_enabled:true,role:key==='admin'?'ADMIN':'Employee'};
  next();
};
const config={getClient:()=>({rpc}),isAdmin:p=>p.role==='ADMIN'};
app.use('/admin',adminAuth,createGurukulamAdminDraftRouter({...config,adminDemoDevice:true,adminDemo:{pilot:'PILOT',fo:'EXPECTED-FO'}}));
app.use('/device',createGurukulamDemoDeviceRouter({serviceClient:{rpc},config:{pilot:'PILOT',fo:'EXPECTED-FO'}}));
app.use('/device-off',createGurukulamDemoDeviceRouter({serviceClient:{rpc}}));
app.use('/off',adminAuth,createGurukulamAdminDraftRouter(config));
app.use('/route',createGurukulamTicketRouter({anonClient:{auth:{getUser:async key=>({data:{user:U[key]?{id:U[key]}:null}})}},serviceClient:{rpc},pilotSchool:'PILOT',adminDemo:true}));
app.use('/route-off',createGurukulamTicketRouter({anonClient:{auth:{getUser:async key=>({data:{user:{id:U[key]}}})}},serviceClient:{rpc},pilotSchool:'PILOT'}));
const appServer=app.listen(0,'127.0.0.1');
await new Promise(r=>appServer.once('listening',r));
const base='http://127.0.0.1:'+appServer.address().port;
const post=(path,body,key)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...(key?{'x-test-auth':key,Authorization:'Bearer '+key}:{})},body:JSON.stringify(body)});
const get=(path,key)=>fetch(base+path,{headers:{Authorization:'Bearer '+key}});
const makeImage=async(r)=> (await sharp({create:{width:10,height:10,channels:3,background:{r,g:100,b:120}}}).png().toBuffer()).toString('base64');
try {
  const body={request_id:randomUUID(),photo:await makeImage(33)};
  const deviceToken='apgmd_'+'e'.repeat(64);
  const deviceOther='apgmd_'+'9'.repeat(64);
  const mobilePost=(path,payload,token=deviceToken)=>fetch(base+path,{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(payload)});
  const makeQr=()=>post('/admin/demo-device/issue',{confirmed:true},'admin').then(async response=>{
    assert.equal(response.status,200);
    const result=await response.json();
    assert.match(result.code,/^apg_demo_[a-f0-9]{64}$/);
    assert.match(result.qr,/^data:image\/png;base64,/);
    return result.code;
  });
  assert.equal((await post('/admin/demo-device/issue',{confirmed:true},'staff')).status,403);
  assert.equal((await post('/admin/demo-device/issue',{},'admin')).status,400);
  assert.equal((await post('/off/demo-device/issue',{confirmed:true},'admin')).status,404);
  assert.equal((await get('/device-off/session',deviceToken)).status,404);
  assert.equal((await get('/device/session',deviceToken)).status,401);
  const firstQr=await makeQr();
  await db.exec('update gurukulam.maple_grove_demo_devices set expires_at=now()-interval \'1 second\'');
  assert.equal((await mobilePost('/device/enroll',{code:firstQr,device_token:deviceToken})).status,401);
  const setupCode=await makeQr();
  const enroll=await mobilePost('/device/enroll',{code:setupCode,device_token:deviceToken});
  assert.deepEqual(await enroll.json(),{school:'Maple Grove Demo School'});
  assert.equal((await mobilePost('/device/enroll',{code:setupCode,device_token:deviceOther})).status,401);
  assert.deepEqual(await (await get('/device/session',deviceToken)).json(),{school:'Maple Grove Demo School'});
  assert.equal((await get('/device/session',deviceOther)).status,401);
  assert.equal((await mobilePost('/device/tickets',{...body,school_code:'PILOT'})).status,400);

  assert.equal((await post('/admin/demo-ticket',body)).status,401);
  assert.equal((await post('/admin/demo-ticket',body,'staff')).status,403);
  assert.equal((await post('/off/demo-ticket',body,'admin')).status,404);
  assert.equal((await post('/admin/demo-ticket',{...body,school_code:'PILOT'},'admin')).status,400);
  assert.equal((await post('/admin/demo-ticket',{...body,photo:'aaaa'},'admin')).status,400);
  const spoof=await rpc('gurukulam_submit_admin_demo_ticket',{p_actor:P.admin,p_auth:U.staff,p_pilot:'PILOT',p_expected_fo:'EXPECTED-FO',p_request:body.request_id,p_photo:body.photo});
  assert.equal(spoof.error.code,'42501');
  const wrong=await rpc('gurukulam_submit_admin_demo_ticket',{p_actor:P.admin,p_auth:U.admin,p_pilot:'PILOT',p_expected_fo:'OTHER-FO',p_request:body.request_id,p_photo:body.photo});
  assert.equal(wrong.error.code,'PT409');
  const submit=await mobilePost('/device/tickets',body);
  const receipt=await submit.json();
  assert.equal(submit.status,200,JSON.stringify(receipt));
  assert.deepEqual(await (await mobilePost('/device/tickets',body)).json(),receipt);
  const secondResponse=await mobilePost('/device/tickets',{...body,request_id:randomUUID()});
  assert.equal(secondResponse.status,200);
  const second=await secondResponse.json();
  assert.notEqual(second.reference,receipt.reference);
  const devResult=await get('/route/fo/tickets','dev');
  const queue=await devResult.json();
  assert.equal(devResult.status,200,JSON.stringify(queue));
  assert.equal(queue.tickets.length,2);
  const ticket=queue.tickets.find(t=>t.reference===receipt.reference);
  assert.equal(ticket.reference,receipt.reference);
  assert.equal(ticket.school,'Maple Grove Demo School');
  await assert.rejects(db.query("update gurukulam.requesters set school_code='MAPLE-GROVE-DEMO' where auth_user_id=$1",[U.school]),{code:'23514'});
  assert.match(ticket.issue,/^\[DEMO\]/);
  const id=ticket.id;
  assert.equal((await get('/route-off/fo/tickets/'+id,'dev')).status,404);
  assert.equal((await get('/route/fo/tickets/'+id,'other')).status,403);
  assert.equal((await get('/route/head-office/tickets/'+id,'head')).status,404);
  assert.equal((await get('/route/requester/tickets/'+id,'school')).status,401);
  assert.equal((await get('/route/fo/tickets/'+id+'/evidence/before','dev')).status,200);
  const start=await post('/route/fo/tickets/'+id+'/start',{},'dev');
  assert.equal((await start.json()).ticket.status,'accepted');
  const close=await post('/route/fo/tickets/'+id+'/close',{photo:await makeImage(77)},'dev');
  const closed=await close.json();
  assert.equal(closed.ticket.status,'closed');
  assert.equal(closed.ticket.reference,receipt.reference);
  assert.equal((await get('/route/fo/tickets/'+id+'/evidence/after','dev')).status,200);
  assert.equal((await (await get('/route/fo/tickets','dev')).json()).tickets.length,1);
  const audit=await db.query("select school_code,requester_auth_id,status from gurukulam.tickets where status='closed'");
  assert.deepEqual(audit.rows,[{school_code:'MAPLE-GROVE-DEMO',requester_auth_id:U.admin,status:'closed'}]);
  const count=await db.query("select count(*)::int n from gurukulam.requesters");
  assert.equal(count.rows[0].n,1);
  assert.equal((await post('/admin/demo-device/revoke',{confirmed:true},'admin')).status,200);
  assert.equal((await get('/device/session',deviceToken)).status,401);
  assert.equal((await mobilePost('/device/tickets',body)).status,401);
  assert.equal((await mobilePost('/device/enroll',{code:await makeQr(),device_token:deviceOther})).status,200);
  assert.equal((await mobilePost('/device/sign-out',{},deviceOther)).status,200);
  assert.equal((await get('/device/session',deviceOther)).status,401);
  const privileges=await db.query("select has_function_privilege('authenticated','public.gurukulam_maple_grove_demo_device(text,text,text,text,text,uuid,text)','execute') direct");
  assert.equal(privileges.rows[0].direct,false);
  console.log('QR issue, expiry, one-time redemption, restore, repeat tickets, FO closure, and revoke passed.');
} finally { appServer.close(); await db.close(); }
