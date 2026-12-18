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
create table auth.users(id uuid primary key, phone text, phone_confirmed_at timestamptz, email text, email_confirmed_at timestamptz, deleted_at timestamptz,banned_until timestamptz);
create table public.profiles(id uuid primary key,auth_user_id uuid,is_active boolean,mobile_access_enabled boolean,
web_access_enabled boolean,status text,role text,employee_code text,display_name text,full_name text);
grant select on public.profiles to service_role;`);
await db.exec(read('ap_gurukulam_ticketing.sql'));
await db.exec(read('ap_gurukulam_pilot.sql'));
await db.exec(read('ap_gurukulam_maple_grove_admin_demo.sql'));
await db.exec(read('ap_gurukulam_maple_grove_demo_device.sql'));
await db.exec(read('ap_gurukulam_maple_grove_multiple_devices.sql'));
await db.exec(read('ap_gurukulam_maple_grove_principal_password.sql'));
const tester=randomUUID(), demoEmail='maple-grove@example.invalid';
await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[tester,demoEmail]);
const U={admin:randomUUID(), staff:randomUUID(), dev:randomUUID(), other:randomUUID(), head:randomUUID(), school:randomUUID(), secondAdmin:randomUUID()};
const P=Object.fromEntries(Object.keys(U).map(key=>[key,randomUUID()]));
for(const [key, role, employee] of [['admin','ADMIN','ADMIN'],['secondAdmin','ADMIN','SECOND-ADMIN'],['staff','Employee','STAFF'],['dev','FO','EXPECTED-FO'],['other','FO','OTHER-FO'],['head','AP Gurukulam Head Office','HO']]) {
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
  req.profile={id:P[key],is_active:true,web_access_enabled:true,role:['admin','secondAdmin'].includes(key)?'ADMIN':'Employee'};
  next();
};
const config={getClient:()=>({rpc}),isAdmin:p=>p.role==='ADMIN'};
app.use('/admin',adminAuth,createGurukulamAdminDraftRouter({...config,adminDemoDevice:true,adminDemoPasswordEmail:demoEmail,adminDemo:{pilot:'PILOT',fo:'EXPECTED-FO'}}));
app.use('/device',createGurukulamDemoDeviceRouter({serviceClient:{rpc},config:{pilot:'PILOT',fo:'EXPECTED-FO'}}));
app.use('/password',createGurukulamDemoDeviceRouter({serviceClient:{rpc},config:{pilot:'PILOT',fo:'EXPECTED-FO',passwordEmail:demoEmail},
 passwordAuth:()=>({signInWithPassword:async ({email,password})=>email===demoEmail && password==='fixture-password'
   ? {data:{user:{id:tester,email,email_confirmed_at:new Date().toISOString()},session:{access_token:'never-return-provider-token'}}}
   : {error:{status:400}}}),
}));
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
  const pwDevice='apgmp_'+'e'.repeat(64);
  const authBody={login_id:'0000000001',password:'fixture-password',device_token:pwDevice};
  const pwPost=(path,payload,token=pwDevice)=>fetch(base+path,{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(payload)});
  assert.equal((await pwPost('/password/password-sign-in',authBody)).status,401);
  assert.equal((await post('/admin/demo-device/password-access',{action:'enable',confirmed:true},'staff')).status,403);
  const enabled=await post('/admin/demo-device/password-access',{action:'enable',confirmed:true},'admin');
  assert.equal(enabled.status,200);
  assert.deepEqual(await enabled.json(),{enabled:true});
  assert.equal((await post('/admin/demo-device/password-access',{action:'enable',confirmed:true},'secondAdmin')).status,409);
  assert.equal((await pwPost('/password/password-sign-in',{...authBody,login_id:'9876543210'})).status,401);
  assert.equal((await pwPost('/password/password-sign-in',{...authBody,password:'incorrect'})).status,401);
  assert.equal((await pwPost('/password/password-sign-in',{...authBody,device_token:'apgmd_'+'3'.repeat(64)})).status,401);
  const login=await pwPost('/password/password-sign-in',authBody);
  const session=await login.json();
  assert.equal(login.status,200,JSON.stringify(session));
  assert.deepEqual(session,{requester_id:tester,school:'Maple Grove Demo School'});
  assert.deepEqual(await (await get('/password/session',pwDevice)).json(),session);
  assert.equal((await get('/password/principal/schools','apgmp_'+'1'.repeat(64))).status,401);
  assert.equal((await get('/route/requester/schools',pwDevice)).status,401);
  const {schools}=await (await get('/password/principal/schools',pwDevice)).json();
  assert.equal(schools.length,1);
  assert.equal(schools[0].code,'MAPLE-GROVE-DEMO');
  assert.deepEqual(schools[0].areas.map(x=>x.name).sort(),['Open Area','School Building']);
  const raised={...body,issue:'Blocked drain sample',area_id:schools[0].areas.find(x=>x.name==='Open Area').id};
  const send=await pwPost('/password/principal/tickets',raised);
  const created=await send.json();
  assert.equal(send.status,200,JSON.stringify(created));
  const id=created.ticket.id;
  const ref=created.ticket.reference;
  assert.equal(created.ticket.area,'Open Area');
  assert.match(created.ticket.issue,/^\[DEMO\]/);
  assert.equal((await (await pwPost('/password/principal/tickets',raised)).json()).ticket.id,id);
  assert.equal((await (await get('/password/principal/receipts/'+body.request_id,pwDevice)).json()).ticket.id,id);
  assert.equal((await (await get('/password/principal/tickets',pwDevice)).json()).tickets.length,1);
  assert.equal((await get('/password/principal/tickets/'+id+'/evidence/before',pwDevice)).status,200);
  assert.equal((await get('/route/fo/tickets/'+id,'other')).status,403);
  const onFo=await (await get('/route/fo/tickets','dev')).json();
  assert.equal(onFo.tickets.find(x=>x.id===id).reference,ref);
  const accepted=await post('/route/fo/tickets/'+id+'/start',{},'dev');
  assert.equal((await accepted.json()).ticket.status,'accepted');
  const closed=await post('/route/fo/tickets/'+id+'/close',{photo:await makeImage(88)},'dev');
  assert.equal((await closed.json()).ticket.status,'closed');
  assert.equal((await get('/password/principal/tickets/'+id+'/evidence/after',pwDevice)).status,200);
  assert.equal((await (await get('/password/principal/tickets',pwDevice)).json()).tickets.length,0);
  const tally=await db.query("select count(*)::int as n from gurukulam.requesters where auth_user_id=$1",[tester]);
  assert.equal(tally.rows[0].n,0);
  assert.equal((await post('/admin/demo-device/password-access',{action:'disable',confirmed:true},'admin')).status,200);
  assert.equal((await get('/password/session',pwDevice)).status,401);
  console.log('Password authentication, real Principal UI API, demo-only scope, idempotency, FO photo closure and revocation passed.');
} finally { appServer.close(); await db.close(); }
