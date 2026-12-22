import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
const proposal = (name) => readFile(new URL('../supabase/proposals/' + name + '.sql', import.meta.url), 'utf8');

test('Gurukulam duty, geofenced school visits and checklist gates are isolated and stop after End Day', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const fo=[randomUUID(),randomUUID()], other=[randomUUID(),randomUUID()], viewer=[randomUUID(),randomUUID()];
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create table public.profiles (
      id uuid primary key, auth_user_id uuid, role text, status text, is_active boolean,
      web_access_enabled boolean, mobile_access_enabled boolean, display_name text, full_name text,
      employee_code text, state text, business text
    );
    grant select on public.profiles to service_role;
  `);
  for(const name of ['ap_gurukulam_ticketing','ap_gurukulam_visit_checklist','ap_gurukulam_visit_checklist_template_v1','ap_gurukulam_fo_duty_tracking','ap_gurukulam_fo_duty_restart']){
    if(name==='ap_gurukulam_visit_checklist') await db.exec('alter table gurukulam.head_office add column tickets_only_web boolean not null default false');
    if(name==='ap_gurukulam_fo_duty_tracking') await db.exec("alter table gurukulam.tickets add column requester_review_required_at timestamptz, add column requester_confirmed_at timestamptz");
    await db.exec(await proposal(name));
  }
  await db.exec(`
    update gurukulam.clients set active=true;
    insert into gurukulam.schools(code,client_code,name,active) values
      ('SCHOOL-A','AP_GURUKULAM','Test School A',true),('SCHOOL-B','AP_GURUKULAM','Test School B',true);
    update gurukulam.visit_checklist_templates set active=true where version=1;
  `);
  for(const [ids,role] of [[fo,'FO'],[other,'Field Officer'],[viewer,'Operations Manager']]){
    await db.query("insert into public.profiles values($1,$2,$3,'Active',true,true,true,$3,null,null,'AP','Gurukulam')",[...ids,role]);
  }
  await db.query("insert into gurukulam.fo_assignments(school_code,profile_id) values ('SCHOOL-A',$1),('SCHOOL-B',$2)",[fo[0],other[0]]);
  await db.query('insert into gurukulam.fo_tracking_officers values($1,true)',[fo[0]]);
  await db.query('insert into gurukulam.fo_tracking_viewers values($1,true)',[viewer[0]]);
  await db.query('insert into gurukulam.fo_tracking_site_reviewers values($1,true)',[viewer[0]]);
  const run = async(id,surface,action,body={}) => (await db.query(
    'select public.gurukulam_fo_duty_tracking($1,$2,$3,$4::jsonb) as r',[id,surface,action,JSON.stringify(body)]
  )).rows[0].r;
  const checklist = async(action,body={}) => (await db.query(
    'select public.gurukulam_tracked_visit_checklist($1,$2,$3::jsonb) as r',[fo[1],action,JSON.stringify(body)]
  )).rows[0].r;
  const trackedTicket=async (id,action,body={})=>(await db.query('select public.gurukulam_tracked_fo_ticket_api($1,$2,$3::jsonb) as r',[id,action,JSON.stringify(body)])).rows[0].r;
  const ticketId=randomUUID();
  const area=(await db.query("insert into gurukulam.areas(school_code,code,name) values ('SCHOOL-A','BUILDING','School Building') returning id")).rows[0].id;
  await db.query("insert into gurukulam.tickets(id,school_code,area_id,requester_auth_id,request_id,issue,assignee_id,status,accepted_at) values ($1,'SCHOOL-A',$2,$3,$4,'Test issue',$5,'accepted',now())",[ticketId,area,randomUUID(),randomUUID(),fo[0]]);
  const gps=() => ({latitude:17.6,longitude:83.2,accuracy_m:12,mocked:false,captured_at_ms:Date.now()});
  await db.exec('set role authenticated');
  await assert.rejects(run(fo[1],'fo','status'),{code:'42501'});
  await db.exec('reset role; set role service_role');
  assert.equal((await run(fo[1],'fo','status')).duty,null);
  const resolved=await trackedTicket(fo[1],'close',{id:ticketId,photo:'YWJj',resolution:'Cleaned the area'});
  assert.equal(resolved.status,'closed');
  assert.equal(resolved.resolution,'Cleaned the area');
  await assert.rejects(trackedTicket(fo[1],'close',{id:ticketId,photo:'YWJj',resolution:'Changed note'}),{code:'PT409'});
  await assert.rejects(trackedTicket(other[1],'get',{id:ticketId}),{code:'PT404'});
  await db.query("update gurukulam.tickets set requester_review_required_at=now() where id=$1",[ticketId]);
  assert.equal((await trackedTicket(fo[1],'get',{id:ticketId})).awaiting_confirmation,true);
  assert.equal((await trackedTicket(fo[1],'list',{}))[0].awaiting_confirmation,true);
  await db.query("update gurukulam.tickets set requester_confirmed_at=now() where id=$1",[ticketId]);
  assert.equal((await trackedTicket(fo[1],'get',{id:ticketId})).awaiting_confirmation,false);
  await assert.rejects(run(fo[1],'fo','register-site',{...gps(),school_code:'SCHOOL-A'}),{code:'PT409'});
  await assert.rejects(run(fo[1],'fo','restart-day',gps()),{code:'PT409'});
  assert.deepEqual((await run(fo[1],'fo','status')).schools.map(s=>s.code),['SCHOOL-A']);
  await assert.rejects(run(other[1],'fo','start-day',gps()),{code:'PT403'});
  await assert.rejects(run(fo[1],'fo','location',gps()),{code:'PT409'});
  await assert.rejects(checklist('form'),{code:'PT409'});
  await assert.rejects(run(fo[1],'fo','start-day',{...gps(),mocked:true}),{code:'PT400'});
  const started=await run(fo[1],'fo','start-day',gps());
  assert.equal(started.duty.status,'on_duty');
  assert.equal(started.duty.measured_km,null);
  assert.equal(started.duty.distance_status,'pending');
  // Advance only the fixture clock anchor to simulate a real sampled minute
  // without pausing the test. Never mutate a production location.
  await db.exec("reset role; update gurukulam.fo_tracking_duties set started_at=clock_timestamp()-interval '10 minutes',expires_at=clock_timestamp()+interval '1 hour',last_recorded_at=clock_timestamp()-interval '60 seconds'; update gurukulam.fo_tracking_samples set recorded_at=(select last_recorded_at from gurukulam.fo_tracking_duties); set role service_role");
  const sample={...gps(),latitude:17.601};
  const measured=await run(fo[1],'fo','location',sample);
  assert.equal(measured.duty.distance_status,'measured');
  assert.equal(Number(measured.duty.measured_km),0.11);
  const duplicate=await run(fo[1],'fo','location',sample);
  assert.equal(Number(duplicate.duty.measured_km),0.11);
  await db.exec("reset role; update gurukulam.fo_tracking_duties set last_recorded_at=clock_timestamp()-interval '3 minutes'; set role service_role");
  const partial=await run(fo[1],'fo','location',{...gps(),latitude:17.602});
  assert.equal(partial.duty.distance_status,'partial');
  assert.equal(Number(partial.duty.measured_km),0.11);
  assert.equal((await run(fo[1],'fo','history')).duties.length,1);
  const photo=async (actor,value=null)=>(await db.query('select public.gurukulam_fo_profile_photo($1,$2) as r',[actor,value])).rows[0].r;
  assert.equal((await photo(fo[1])).photo,null);
  assert.equal((await photo(fo[1],'YWJj')).photo,'YWJj');
  assert.equal((await photo(fo[1])).photo,'YWJj');
  await assert.rejects(photo(other[1]),{code:'PT403'});
  await assert.rejects(photo(viewer[1],'YWJj'),{code:'PT403'});
  assert.equal((await run(fo[1],'fo','start-day',gps())).duty.id,started.duty.id);
  await new Promise(r=>setTimeout(r,30));
  await assert.rejects(run(fo[1],'fo','check-in',{...gps(),school_code:'SCHOOL-B'}),{code:'PT409'});
  await assert.rejects(run(fo[1],'fo','register-site',{...gps(),school_code:'SCHOOL-B'}),{code:'PT409'});
  await assert.rejects(run(fo[1],'fo','register-site',{...gps(),school_code:'SCHOOL-A',accuracy_m:51}),{code:'PT400'});
  const registered=await run(fo[1],'fo','register-site',{...gps(),school_code:'SCHOOL-A'});
  assert.equal(registered.schools[0].site_status,'pending');
  await assert.rejects(run(fo[1],'fo','check-in',{...gps(),school_code:'SCHOOL-A'}),{code:'PT409'});
  await assert.rejects(run(fo[1],'head-office','verify-site',{school_code:'SCHOOL-A'}),{code:'PT403'});
  await assert.rejects(run(fo[1],'head-office','pending-sites'),{code:'PT403'});
  const pendingPins = await run(viewer[1],'head-office','pending-sites');
  assert.deepEqual(pendingPins.sites.map(site=>site.school_code),['SCHOOL-A']);
  assert.equal((await run(viewer[1],'head-office','verify-site',{school_code:'SCHOOL-A'})).site_status,'verified');
  assert.equal((await run(fo[1],'fo','register-site',{...gps(),latitude:17.61,school_code:'SCHOOL-A'})).schools[0].site_status,'verified');
  const stored = (await db.query("select latitude from gurukulam.fo_tracking_sites where school_code='SCHOOL-A'")).rows[0].latitude;
  assert.equal(stored,17.6);
  await assert.rejects(run(fo[1],'fo','check-in',{...gps(),latitude:17.60136,school_code:'SCHOOL-A'}),{code:'PT409'});
  const arrived=await run(fo[1],'fo','check-in',{...gps(),latitude:17.60134,school_code:'SCHOOL-A'});
  const visit=arrived.open_visit.id;
  const form=await checklist('form');
  assert.equal(form.locked_school,'SCHOOL-A');
  assert.equal(form.visit_id,visit);
  assert.deepEqual(form.schools.map(s=>s.code),['SCHOOL-A']);
  assert.equal(form.questions.length,20);
  const clean=Object.fromEntries(form.questions.map(q=>[q.key,'yes']));
  await new Promise(r=>setTimeout(r,10));
  const submission={...gps(),school_code:'SCHOOL-A',visit_id:visit,request_id:randomUUID(),version:1,answers:clean};
  await assert.rejects(checklist('submit',{...submission,school_code:'SCHOOL-B'}),{code:'PT409'});
  await assert.rejects(checklist('submit',{...submission,visit_id:randomUUID()}),{code:'PT409'});
  assert.equal(arrived.open_visit.checklist_submitted,false);
  await assert.rejects(run(fo[1],'fo','check-out',{...gps(),visit_id:visit}),{code:'PT409'});
  const submitted=await checklist('submit',submission);
  assert.ok(submitted.id);
  assert.equal(submitted.visit_id,visit);
  assert.equal(submitted.checklist_submitted,true);
  assert.equal((await checklist('submit',submission)).id,submitted.id);
  assert.equal((await run(fo[1],'fo','status')).open_visit.checklist_submitted,true);
  const savedForm=await checklist('form');
  assert.equal(savedForm.checklist_submitted,true);
  assert.equal(savedForm.submission_id,submitted.id);
  assert.deepEqual(savedForm.submitted_answers,clean);
  assert.equal((await db.query("select count(*)::int as n from gurukulam.fo_tracking_checklist_receipts")).rows[0].n,1);
  await assert.rejects(checklist('submit',{...submission,request_id:randomUUID()}),{code:'PT409'});
  await assert.rejects(run(fo[1],'fo','check-in',{...gps(),school_code:'SCHOOL-A'}),{code:'PT409'});
  await assert.rejects(run(fo[1],'fo','check-out',{...gps(),latitude:17.60136,visit_id:visit}),{code:'PT409'});
  assert.equal((await run(fo[1],'fo','check-out',{...gps(),visit_id:visit})).open_visit,null);
  await assert.rejects(checklist('submit',submission),{code:'PT409'});
  const second=(await run(fo[1],'fo','check-in',{...gps(),school_code:'SCHOOL-A'})).open_visit.id;
  assert.ok(second);
  await assert.rejects(run(fo[1],'fo','check-out',{...gps(),visit_id:second}),{code:'PT409'});
  await assert.rejects(checklist('submit',{...submission,visit_id:second}),{code:'PT409'});
  assert.equal((await run(fo[1],'fo','status')).open_visit.checklist_submitted,false);
  assert.equal((await run(fo[1],'fo','end-day')).duty.status,'ended');
  await assert.rejects(run(fo[1],'fo','location',gps()),{code:'PT409'});
  await assert.rejects(checklist('submit',submission),{code:'PT409'});
  await assert.rejects(run(fo[1],'head-office','access'),{code:'PT403'});
  assert.deepEqual(await run(viewer[1],'head-office','access'),{allowed:true});
  const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',day:'2-digit',month:'2-digit',year:'numeric'}).format(new Date());
  const report=await run(viewer[1],'head-office','list',{date});
  assert.equal(report.officers.length,2);
  const monitored=report.officers.find(o=>o.id===fo[0]);
  assert.equal(monitored.school_visits.length,2);
  assert.equal(monitored.school_visits.find(v=>v.id===visit).checklist_submitted,true);
  assert.equal(monitored.school_visits.find(v=>v.id===second).checklist_submitted,false);
  assert.equal(monitored.distance_status,'partial');
  const countBefore=(await db.query('select count(*)::int as n from gurukulam.fo_tracking_samples')).rows[0].n;
  await assert.rejects(run(fo[1],'fo','location',gps()),{code:'PT409'});
  assert.equal((await db.query('select count(*)::int as n from gurukulam.fo_tracking_samples')).rows[0].n,countBefore);
  assert.equal(monitored.school_visits.find(v=>v.id===second).checked_out_at,null);
  assert.equal(report.officers.find(o=>o.id===other[0]).last_location,null);
  // A deliberate pause creates a fresh anchor, not a travelled segment.
  const endedStatus=await run(fo[1],'fo','status');
  assert.equal(endedStatus.duty.restart_allowed,true);
  const originalStart=endedStatus.duty.started_at, kmBefore=endedStatus.duty.measured_km;
  await new Promise(r=>setTimeout(r,30));
  await assert.rejects(run(other[1],'fo','restart-day',gps()),{code:'PT403'});
  await assert.rejects(run(fo[1],'fo','restart-day',{...gps(),mocked:true}),{code:'PT400'});
  const resumed=await run(fo[1],'fo','restart-day',{...gps(),latitude:18.6,longitude:84.2});
  assert.equal(resumed.duty.id,started.duty.id);
  assert.equal(resumed.duty.started_at,originalStart);
  assert.equal(resumed.duty.status,'on_duty');
  assert.equal(resumed.duty.restart_count,1);
  assert.equal(resumed.duty.measured_km,kmBefore);
  assert.equal(resumed.open_visit,null);
  assert.equal((await db.query("select count(*)::int n from gurukulam.fo_tracking_day_restarts")).rows[0].n,1);
  const lastSample=(await db.query("select segment_m,gap from gurukulam.fo_tracking_samples order by recorded_at desc limit 1")).rows[0];
  assert.equal(lastSample.segment_m,null);
  assert.equal(lastSample.gap,false);
  const afterRestart=await run(viewer[1],'head-office','list',{date});
  const row=afterRestart.officers.find(o=>o.id===fo[0]);
  assert.equal(row.restart_count,1);
  assert.ok(row.school_visits.find(v=>v.id===second).interrupted_at);
  assert.equal(row.school_visits.find(v=>v.id===second).checked_out_at,null);
  assert.equal(row.school_visits.find(v=>v.id===visit).checklist_submitted,true);
  await assert.rejects(checklist('form'),{code:'PT409'});
  assert.equal((await run(fo[1],'fo','restart-day',gps())).duty.restart_count,1);
  await new Promise(r=>setTimeout(r,20));
  const newVisit=(await run(fo[1],'fo','check-in',{...gps(),school_code:'SCHOOL-A'})).open_visit.id;
  assert.notEqual(newVisit,second);
  await assert.rejects(checklist('submit',{...submission,visit_id:second}),{code:'PT409'});
  await run(fo[1],'fo','end-day');
  await assert.rejects(run(fo[1],'fo','location',gps()),{code:'PT409'});

  assert.deepEqual(await run(viewer[1],'head-office','pending-sites'),{sites:[]});
  await db.exec("reset role; update gurukulam.fo_tracking_officers set expires_at=now()-interval '1 second'; set role service_role");
  await assert.rejects(run(fo[1],'fo','status'),{code:'PT403'});
});
