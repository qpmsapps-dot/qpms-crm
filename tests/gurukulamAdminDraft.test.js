import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const extras = await readFile(new URL('../supabase/proposals/ap_gurukulam_user_management.sql',import.meta.url),'utf8');
const actor = '10000000-0000-4000-8000-000000000001';
const fo = '10000000-0000-4000-8000-000000000002';
const inactive = '10000000-0000-4000-8000-000000000003';

test('Gurukulam drafts register one mobile without activating schools or assigning ticket roles', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema gurukulam;
      create table public.profiles (id uuid primary key, is_active bool, web_access_enabled bool, role text);
      create table gurukulam.schools (code text primary key, client_code text, district text, name text, active bool default false);
      insert into public.profiles values ('${actor}',true,true,'Admin'),('${fo}',true,true,'FO'),('${inactive}',false,true,'FO');
      insert into gurukulam.schools values ('DEMO-A','AP_GURUKULAM','Demo','Demo A',false),('DEMO-B','AP_GURUKULAM','Demo','Demo B',false),('NIMS-A','NIMS','Other','Other School',false);
    `);
    await db.exec(extras);
    const call = async (action, params, admin=actor) => (await db.query('select public.gurukulam_admin_draft($1,$2,$3) as result', [action,admin,JSON.stringify(params)])).rows[0].result;
    await db.exec('set role service_role');
    assert.equal((await call('schools',{})).schools.length,2);
    await assert.rejects(call('schools',{},inactive),/active web administrator/);
    assert.equal((await call('principal',{school_code:'DEMO-A',full_name:'Synthetic Principal',mobile:'+919000000001'})).draft,true);
    await assert.rejects(call('principal',{school_code:'DEMO-B',full_name:'Other Principal',mobile:'+919000000001'}),/unique/i);
    await assert.rejects(call('principal',{school_code:'NIMS-A',full_name:'Other Principal',mobile:'+919000000002'}),/Choose a Gurukulam school/);
    await assert.rejects(call('validate_employee',{role:'fo',school_codes:[]}),/school scope/);
    await assert.rejects(call('validate_employee',{role:'fo',school_codes:['NIMS-A']}),/school scope/);
    await assert.rejects(call('validate_employee',{role:'help_desk',school_codes:['DEMO-A']}),/school scope/);
    await assert.rejects(call('save_employee',{role:'fo',school_codes:['DEMO-A'],profile_id:inactive}),/eligible active employee/);
    assert.equal((await call('save_employee',{role:'fo',school_codes:['DEMO-A'],profile_id:fo})).draft,true);
    assert.equal((await call('save_employee',{role:'help_desk',school_codes:[],profile_id:actor})).draft,true);
    await db.exec('reset role');
    assert.equal((await db.query('select count(*)::int n from gurukulam.principal_registrations')).rows[0].n,1);
    assert.equal((await db.query('select count(*)::int n from gurukulam.employee_access_drafts')).rows[0].n,2);
    assert.equal((await db.query('select count(*)::int n from gurukulam.schools where active')).rows[0].n,0);
    for (const role of ['anon','authenticated']) {
      await db.exec('set role '+role);
      await assert.rejects(call('schools',{}),/permission denied/);
      await assert.rejects(db.query('select * from gurukulam.principal_registrations'),/permission denied/);
      await db.exec('reset role');
    }
  } finally { await db.close(); }
});

test('Principal and existing employee draft paths return before the existing employee invite path', async () => {
  const page = await readFile(new URL('../src/pages/settings/UserManagement.jsx',import.meta.url),'utf8');
  assert.match(page,/payload\.user_type === 'gurukulam_contact' \|\| payload\.user_type === 'gurukulam_employee_draft'/);
  const draftPath = page.slice(page.indexOf("if (payload.user_type === 'gurukulam_contact'"),page.indexOf('const {gurukulam_assignment'));
  assert.match(draftPath,/gurukulamAdminDraft\('principal'/);
  assert.match(draftPath,/gurukulamAdminDraft\('employees'/);
  assert.match(draftPath,/return;/);
  assert.doesNotMatch(draftPath,/createAdminUser\(/);
  assert.match(page,/await createAdminUser\(employeePayload\)/);
});
