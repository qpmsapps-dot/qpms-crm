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
  for(const name of ['ap_gurukulam_ticketing','ap_gurukulam_visit_checklist','ap_gurukulam_visit_checklist_template_v1','ap_gurukulam_fo_duty_tracking']){
    if(name==='ap_gurukulam_visit_checklist') await db.exec('alter table gurukulam.head_office add column tickets_only_web boolean not null default false');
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
  const gps=() => ({latitude:17.6,longitude:83.2,accuracy_m:12,mocked:false,captured_at_ms:Date.now()});
  await db.exec('set role authenticated');
  await assert.rejects(run(fo[1],'fo','status'),{code:'42501'});
  await db.exec('reset role; set role service_role');
  assert.equal((await run(fo[1],'fo','status')).duty,null);
  await assert.rejects(run(fo[1],'fo','register-site',{...gps(),school_code:'SCHOOL-A'}),{code:'PT409'});
  assert.deepEqual((await run(fo[1],'fo','status')).schools.map(s=>s.code),['SCHOOL-A']);
  await assert.rejects(run(other[1],'fo','start-day',gps()),{code:'PT403'});
  await assert.rejects(run(fo[1],'fo','location',gps()),{code:'PT409'});
  await assert.rejects(checklist('form'),{code:'PT409'});
  await assert.rejects(run(fo[1],'fo','start-day',{...gps(),mocked:true}),{code:'PT400'});
  const started=await run(fo[1],'fo','start-day',gps());
  assert.equal(started.duty.status,'on_duty');
  assert.equal((await run(fo[1],'fo','start-day',gps())).duty.id,started.duty.id);
  await new Promise(r=>setTimeout(r,30));
  await assert.rejects(run(fo[1],'fo','check-in',{...gps(),school_code:'SCHOOL-B'}),{code:'PT409'});
  await assert.rejects(run(fo[1],'fo','register-site',{...gps(),school_code:'SCHOOL-B'}),{code:'PT409'});
  await assert.rejects(run(fo[1],'fo','register-site',{...gps(),school_code:'SCHOOL-A',accuracy_m:51}),{code:'PT400'});
  const registered=await run(fo[1],'fo','register-site',{...gps(),school_code:'SCHOOL-A'});
  assert.equal(registered.schools[0].site_status,'pending');
  await assert.rejects(run(fo[1],'fo','check-in',{...gps(),school_code:'SCHOOL-A'}),{code:'PT409'});
  await assert.rejects(run(fo[1],'head-office','verify-site',{school_code:'SCHOOL-A'}),{code:'PT403'});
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
  const submission={...gps(),school_code:'SCHOOL-A',visit_id:visit,request_id:randomUUID(),version:1,answers:clean};
  await assert.rejects(checklist('submit',{...submission,school_code:'SCHOOL-B'}),{code:'PT409'});
  await assert.rejects(checklist('submit',{...submission,visit_id:randomUUID()}),{code:'PT409'});
  assert.ok((await checklist('submit',submission)).id);
  await assert.rejects(run(fo[1],'fo','check-in',{...gps(),school_code:'SCHOOL-A'}),{code:'PT409'});
  await assert.rejects(run(fo[1],'fo','check-out',{...gps(),latitude:17.60136,visit_id:visit}),{code:'PT409'});
  assert.equal((await run(fo[1],'fo','check-out',{...gps(),visit_id:visit})).open_visit,null);
  await assert.rejects(checklist('submit',submission),{code:'PT409'});
  const second=(await run(fo[1],'fo','check-in',{...gps(),school_code:'SCHOOL-A'})).open_visit.id;
  assert.ok(second);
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
  assert.equal(monitored.school_visits.find(v=>v.id===second).checked_out_at,null);
  assert.equal(report.officers.find(o=>o.id===other[0]).last_location,null);
});
