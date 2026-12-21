import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { gurukulamChecklistDemoVisit as demo } from '../src/pages/client-ticketing/gurukulamVisitChecklistDemo.js';

const proposal = (name) => readFile(new URL('../supabase/proposals/' + name + '.sql', import.meta.url), 'utf8');

test('Gurukulam checklist stores valid current device coordinates only, with school-scoped FO and monitor access', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const officer = [randomUUID(), randomUUID()];
  const otherOfficer = [randomUUID(), randomUUID()];
  const monitor = [randomUUID(), randomUUID()];
  const ungrantedMonitor = [randomUUID(), randomUUID()];
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    create table public.profiles (
      id uuid primary key, auth_user_id uuid, role text, status text, is_active boolean,
      web_access_enabled boolean, mobile_access_enabled boolean, display_name text, full_name text,
      employee_code text, state text, business text
    );
    grant select on public.profiles to service_role;
  `);
  await db.exec(await proposal('ap_gurukulam_ticketing'));
  // The checklist relies on this existing workspace-grant column only.
  await db.exec('alter table gurukulam.head_office add column tickets_only_web boolean not null default false');
  await db.exec(await proposal('ap_gurukulam_visit_checklist'));
  await db.exec(`
    update gurukulam.clients set active = true;
    insert into gurukulam.schools(code, client_code, name, active) values
      ('SCHOOL-A','AP_GURUKULAM','Test School A',true),
      ('SCHOOL-B','AP_GURUKULAM','Test School B',true),
      ('MAPLE-GROVE-DEMO','AP_GURUKULAM','Maple Grove Demo School',true);
  `);
  for (const [identity, role, name] of [
    [officer, 'FO', 'Test FO'], [otherOfficer, 'Field Officer', 'Other FO'],
    [monitor, 'Branch Head', 'Test Monitor'], [ungrantedMonitor, 'Branch Head', 'Other Monitor'],
  ]) {
    await db.query(
      `insert into public.profiles values
        ($1, $2, $3, 'Active', true, $4, $5, null, $6, null, 'AP', 'Gurukulam')`,
      [...identity, role, role === 'Branch Head', role !== 'Branch Head', name],
    );
  }
  await db.query(
    `insert into gurukulam.fo_assignments (school_code, profile_id) values
      ('SCHOOL-A',$1),('SCHOOL-B',$2),('MAPLE-GROVE-DEMO',$1)`, [officer[0], otherOfficer[0]],
  );
  await db.query(
    'insert into gurukulam.head_office(profile_id,tickets_only_web) values ($1,true),($2,true)',
    [monitor[0], ungrantedMonitor[0]],
  );
  await db.query(
    "insert into gurukulam.visit_checklist_monitor_schools values ($1,'SCHOOL-A')", [monitor[0]],
  );
  const call = async (id, surface, operation, body = {}) => (await db.query(
    'select public.gurukulam_visit_checklist_api($1,$2,$3,$4::jsonb) as result',
    [id, surface, operation, JSON.stringify(body)],
  )).rows[0].result;
  await db.exec('set role authenticated');
  await assert.rejects(call(officer[1], 'fo', 'form'), { code: '42501' });
  await assert.rejects(db.query('select * from gurukulam.visit_checklist_submissions'), { code: '42501' });
  await db.exec('reset role; set role service_role');
  const inactive = await call(officer[1], 'fo', 'form');
  assert.equal(inactive.version, null);
  assert.deepEqual(inactive.questions, []);
  assert.deepEqual(inactive.schools.map((school) => school.code), ['SCHOOL-A']);
  await db.exec('reset role');
  const template = await proposal('ap_gurukulam_visit_checklist_template_v1');
  await db.exec(template);
  await db.exec(template); // reapplying must not duplicate or activate the template
  assert.deepEqual((await db.query('select version,active from gurukulam.visit_checklist_templates')).rows,
    [{version: 1, active: false}]);
  const approved = (await db.query('select key,label from gurukulam.visit_checklist_questions where version = 1 order by position')).rows;
  assert.equal(approved.length, 20);
  assert.deepEqual(approved, demo.questions);
  assert.deepEqual(Object.keys(demo.answers), approved.map((q) => q.key));
  assert.deepEqual(Object.values(demo.answers).reduce((counts, answer) => ({...counts, [answer]: (counts[answer] || 0) + 1}), {}),
    {yes: 16, no: 3, not_applicable: 1});
  assert.deepEqual((await db.query('select id from gurukulam.visit_checklist_submissions')).rows, []);
  await db.exec('set role service_role');
  assert.equal((await call(officer[1], 'fo', 'form')).version, null);
  await db.exec('reset role; update gurukulam.visit_checklist_templates set active=true where version=1; set role service_role');
  const form = await call(officer[1], 'fo', 'form');
  assert.equal(form.version, 1);
  assert.deepEqual(form.questions, approved);
  const fix = {
    school_code: 'SCHOOL-A', request_id: randomUUID(), version: 1, answers: demo.answers,
    latitude: 17.5, longitude: 83.2, accuracy_m: 12, mocked: false, captured_at_ms: Date.now(),
  };
  const submit = (actor, changes = {}) => call(actor[1], 'fo', 'submit', { ...fix, ...changes });
  await assert.rejects(submit(officer, { latitude: undefined }), { code: 'PT400' });
  await assert.rejects(submit(officer, { longitude: '83.2' }), { code: 'PT400' });
  await assert.rejects(submit(officer, { latitude: 91 }), { code: 'PT400' });
  await assert.rejects(submit(officer, { latitude: 0, longitude: 0 }), { code: 'PT400' });
  await assert.rejects(submit(officer, { mocked: true }), { code: 'PT400' });
  await assert.rejects(submit(officer, { captured_at_ms: fix.captured_at_ms - 180000 }), { code: 'PT400' });
  await assert.rejects(submit(officer, { answers: {} }), { code: 'PT400' });
  await assert.rejects(submit(officer, { school_code: 'SCHOOL-B' }), { code: 'PT403' });
  await assert.rejects(submit(officer, { school_code: 'MAPLE-GROVE-DEMO' }), { code: 'PT403' });
  await assert.rejects(submit(monitor), { code: 'PT403' });
  const result = await submit(officer);
  assert.equal((await submit(officer)).id, result.id);
  await assert.rejects(submit(officer, { latitude: 17.51 }), { code: 'PT409' });
  await submit(otherOfficer, { school_code: 'SCHOOL-B', request_id: randomUUID() });
  await assert.rejects(call(ungrantedMonitor[1], 'head-office', 'list', { offset: 0 }), { code: 'PT403' });
  await assert.rejects(call(monitor[1], 'head-office', 'submit', fix), { code: 'PT403' });
  await assert.rejects(call(officer[1], 'head-office', 'list', { offset: 0 }), { code: 'PT403' });
  const rows = await call(monitor[1], 'head-office', 'list', { offset: 0 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, result.id);
  assert.equal(rows[0].latitude, fix.latitude);
  assert.equal(rows[0].longitude, fix.longitude);
  assert.equal(rows[0].accuracy_m, fix.accuracy_m);
  assert.equal(rows[0].captured_at === undefined, false);
  assert.equal(rows[0].questions[0].label, 'Example test question only');
  await db.exec("reset role; update gurukulam.fo_assignments set active=false where school_code='SCHOOL-A'; set role service_role");
  await assert.rejects(submit(officer), { code: 'PT403' });
});

test('checklist HTTP code parses and passes only named form fields, never a caller-supplied actor', async () => {
  const route = new URL('../backend/routes/gurukulamTicketRoutes.js', import.meta.url);
  const result = spawnSync(process.execPath, ['--check', decodeURIComponent(route.pathname)], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const code = await readFile(route, 'utf8');
  assert.match(code, /rpc\('gurukulam_visit_checklist_api',\s*{\s*actor_id: request.gurukulamActorId/);
  assert.match(code, /Number\.isFinite\(latitude\).*Number\.isFinite\(longitude\)/);
});
