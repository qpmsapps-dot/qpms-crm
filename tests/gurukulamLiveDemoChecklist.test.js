import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {createRequire} from 'node:module';
const express = createRequire(new URL('../backend/package.json', import.meta.url))('express');
import {createGurukulamTicketRouter} from '../backend/routes/gurukulamTicketRoutes.js';

const proposal=name=>readFile(new URL('../supabase/proposals/'+name+'.sql',import.meta.url),'utf8');
test('Maple Grove demo check-in and submission are isolated to the designated FO and dashboard',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create table public.profiles(id uuid primary key,auth_user_id uuid,role text,status text,is_active boolean,web_access_enabled boolean,mobile_access_enabled boolean,display_name text,full_name text,employee_code text,state text,business text);grant select on public.profiles to service_role");
 await db.exec(await proposal('ap_gurukulam_ticketing'));
 await db.exec("alter table gurukulam.head_office add column tickets_only_web boolean not null default false");
 await db.exec(await proposal('ap_gurukulam_checklist_demo_catalogue'));
 await db.exec(await proposal('ap_gurukulam_live_demo_checklist'));
 await db.exec("update gurukulam.clients set active=true;insert into gurukulam.schools(code,client_code,name,district,active) values('MAPLE-GROVE-DEMO','AP_GURUKULAM','Maple Grove Demo School','Internal demo',true),('REAL-SCHOOL','AP_GURUKULAM','Real School','District',true)");
 const dev=[randomUUID(),randomUUID()], nag=[randomUUID(),randomUUID()], other=[randomUUID(),randomUUID()];
 for(const [ids,role,code] of [[dev,'FO','QPMSAPC17018'],[nag,'Branch Head','QPMSAPC17012'],[other,'FO','OTHER-FO']]){
  await db.query("insert into public.profiles values($1,$2,$3,'Active',true,true,true,$3,$3,$4,'AP','Gurukulam')",[...ids,role,code]);
 }
 await db.query("insert into gurukulam.fo_assignments(school_code,profile_id) values ('MAPLE-GROVE-DEMO',$1),('REAL-SCHOOL',$1),('REAL-SCHOOL',$2)",[dev[0],other[0]]);
 await db.query('insert into gurukulam.head_office(profile_id,tickets_only_web) values($1,true)',[nag[0]]);
 const run=async(actor,action,input={})=>(await db.query('select public.gurukulam_demo_checklist_submission($1,$2,$3::jsonb) as r',[actor,action,JSON.stringify(input)])).rows[0].r;
 await db.exec('set role authenticated');await assert.rejects(run(dev[1],'access'),{code:'42501'});await db.exec('reset role;set role service_role');
 if(Date.now()>=Date.parse('2027-01-01T00:00:00+05:30')){
   await assert.rejects(run(dev[1],'access'),{code:'PT403'});return;
 }
 assert.deepEqual(await run(dev[1],'access'),{allowed:true});
 await assert.rejects(run(other[1],'access'),{code:'PT403'});
 await assert.rejects(run(nag[1],'check-in'),{code:'PT403'});
 await assert.rejects(run(dev[1],'list'),{code:'PT403'});
 const form=await run(dev[1],'form');assert.equal(form.questions.length,20);assert.equal(form.open_visit,null);
 assert.equal((await run(nag[1],'list')).submissions.length,0);
 const answer=Object.fromEntries(form.questions.map((q,i)=>[q.key,i===0?'no':'yes']));
 const request_id=randomUUID();const base={request_id,visit_id:randomUUID(),version:1,answers:answer};
 await assert.rejects(run(dev[1],'submit',base),{code:'PT409'});
 const visit=await run(dev[1],'check-in');assert.equal((await run(dev[1],'check-in')).visit_id,visit.visit_id);
 assert.equal((await run(dev[1],'form')).open_visit.id,visit.visit_id);
 const content={...base,visit_id:visit.visit_id};
 await assert.rejects(run(dev[1],'submit',{...content,school_code:'REAL-SCHOOL'}),{code:'PT400'});
 await assert.rejects(run(dev[1],'submit',{...content,answers:{}}),{code:'PT400'});
 const receipt=await run(dev[1],'submit',content);assert.ok(receipt.id);
 assert.equal((await run(dev[1],'submit',content)).id,receipt.id);
 assert.equal((await run(dev[1],'form')).open_visit,null);
 assert.equal((await run(nag[1],'list')).submissions[0].answers.classrooms,'no');
 assert.deepEqual((await run(nag[1],'list')).submissions[0].answers,answer);
 assert.equal((await run(nag[1],'list')).submissions[0].gps_collected,false);
 await assert.rejects(run(dev[1],'submit',{...content,request_id:randomUUID()}),{code:'PT409'});
 const newVisit=await run(dev[1],'check-in');assert.notEqual(newVisit.visit_id,visit.visit_id);
 await assert.rejects(run(dev[1],'submit',{...content,visit_id:newVisit.visit_id}),{code:'PT409'});
 await assert.rejects(run(other[1],'list'),{code:'PT403'});
 // No row was created in real ticketing or location tables.
 assert.equal((await db.query('select count(*)::int n from gurukulam.tickets')).rows[0].n,0);
});
test('demo routes use verified session, isolate school, and remain disabled outside the existing demo setting',async t=>{
 const calls=[];
 const serviceClient={rpc:async(name,args)=>{calls.push([name,args]);return {data:name==='gurukulam_ticket_api' && args.operation==='list'?[{id:'demo-ticket',school_code:'MAPLE-GROVE-DEMO'},{id:'real-ticket',school_code:'REAL-SCHOOL'}]:{allowed:true}}}};
 const serve=async adminDemo=>{
  const app=express();app.use(express.json());
  app.use(createGurukulamTicketRouter({serviceClient,anonClient:{auth:{getUser:async()=>({data:{user:{id:'verified-actor'}}})}},pilotSchool:'PILOT',adminDemo}));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s))});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return (path,body,auth=true)=>fetch('http://127.0.0.1:'+server.address().port+path,{method:body===undefined?'GET':'POST',
     headers:{...(auth&&{Authorization:'Bearer verified-session'}),...(body!==undefined&&{'Content-Type':'application/json'})},
     ...(body===undefined?{}:{body:JSON.stringify(body)})});
 };
 const off=await serve(false);assert.equal((await off('/fo/demo-checklist')).status,404);
 const on=await serve(true);assert.equal((await on('/fo/demo-checklist',undefined,false)).status,401);
 assert.equal((await on('/fo/demo-checklist/access')).status,200);
 assert.equal(calls.at(-1)[1].p_actor,'verified-actor');
 const filtered=await on('/fo/tickets?demo_only=true');
 assert.equal(filtered.status,200);
 assert.deepEqual((await filtered.json()).tickets.map(t=>t.id),['demo-ticket']);
 assert.equal(calls.at(-1)[1].p_action,'access');
 assert.equal((await on('/fo/demo-checklist/check-in',{})).status,200);
 assert.equal(calls.at(-1)[1].p_action,'check-in');
 const body={request_id:randomUUID(),visit_id:randomUUID(),version:1,answers:Object.fromEntries(Array.from({length:20},(_,i)=>['a'+i,'yes']))};
 assert.equal((await on('/fo/demo-checklist',{...body,school_code:'REAL-SCHOOL'})).status,400);
 assert.equal((await on('/fo/demo-checklist',{...body,actor_id:'forged'})).status,200);
 assert.equal(calls.at(-1)[1].p_input.school_code,'MAPLE-GROVE-DEMO');
 assert.equal(calls.at(-1)[1].p_actor,'verified-actor');
 assert.equal((await on('/head-office/visit-checklist-dashboard?mode=demo-visits')).status,200);
 assert.equal(calls.at(-1)[1].p_action,'list');
});
