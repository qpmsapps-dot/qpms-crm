import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const uid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const run = (actor, operation, input = {}) => db.transaction(async tx => {
  await tx.exec('set local role service_role');
  const { rows } = await tx.query(`select public.gurukulam_ticket_api($1,'head-office',$2,$3) result`,
    [uid(actor), operation, JSON.stringify(input)]);
  return rows[0].result;
});
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, phone text, phone_confirmed_at timestamptz);
    create table public.profiles(id uuid primary key, auth_user_id uuid, role text, status text,
      is_active boolean, mobile_access_enabled boolean, web_access_enabled boolean,
      employee_code text, display_name text, full_name text, business text, state text);
    grant select on public.profiles to service_role;
  `);
  for (const name of ['ticketing','pilot','maple_grove_admin_demo','pilot_dashboard_preview','admin_maple_grove_dashboard_preview','tickets_only_web','tickets_only_web']) {
    await db.exec(readFileSync(new URL('../supabase/proposals/ap_gurukulam_'+name+'.sql', import.meta.url), 'utf8'));
  }
  await db.exec(`
    update gurukulam.clients set active=true where code='AP_GURUKULAM';
    insert into gurukulam.schools(code,client_code,name,district,active) values
      ('PILOT','AP_GURUKULAM','Duppalavalasa','Srikakulam',true),
      ('OTHER','AP_GURUKULAM','Other','Other',true),
      ('MAPLE-GROVE-DEMO','AP_GURUKULAM','Maple Grove Demo School','Internal demo',true);
    insert into gurukulam.areas(school_code,code,name,active)
      select code,'BUILDING','School Building',true from gurukulam.schools;
    insert into public.profiles(id,auth_user_id,role,status,is_active,mobile_access_enabled,web_access_enabled) values
      ('${uid(11)}','${uid(1)}','Admin','active',true,true,true),
      ('${uid(12)}','${uid(2)}','Admin','active',true,true,true),
      ('${uid(13)}','${uid(3)}','AP Gurukulam Head Office','active',true,false,true),
      ('${uid(14)}','${uid(4)}','FO','active',true,true,true);
    insert into gurukulam.head_office(profile_id,active,pilot_preview_school,pilot_preview_until) values
      ('${uid(11)}',true,'PILOT',now()+interval '24 hours'),
      ('${uid(13)}',true,null,null),
      ('${uid(14)}',true,'PILOT',now()+interval '24 hours');
    insert into auth.users(id) values ('${uid(9)}');
    insert into gurukulam.tickets(school_code,area_id,requester_auth_id,request_id,issue,before_photo,routing_issue)
      select school_code,id,'${uid(9)}',gen_random_uuid(),'Fixture issue',decode('ffd8','hex'),'missing_fo' from gurukulam.areas;
  `);
  const request = { pilot_school: 'PILOT' };
  const denied = (actor, operation, args) => assert.rejects(run(actor, operation, args), { code: 'PT403' });
  assert.equal((await run(1, 'access', request)).allowed, true);
  const rows = await run(1, 'list', { ...request, admin_demo: true });
  assert.deepEqual(rows.map(row => row.school_code), ['PILOT']);
  assert.equal((await run(1, 'get', { ...request, id: rows[0].id })).id, rows[0].id);
  assert.equal(typeof await run(1, 'evidence', { ...request, id: rows[0].id, kind: 'before' }), 'string');
  await denied(1, 'close', { ...request, id: rows[0].id });
  await denied(1, 'access', { pilot_school: 'OTHER' });
  await denied(1, 'access', {});
  await denied(2, 'access', request);
  await denied(4, 'access', request);
  assert.equal((await run(3, 'access', request)).allowed, true);
  await db.exec(`
    insert into public.profiles(id,auth_user_id,role,status,is_active,mobile_access_enabled,web_access_enabled,business,state) values
      ('${uid(15)}','${uid(5)}','Branch Head','active',true,true,true,'Gurukulam','AP'),
      ('${uid(16)}','${uid(6)}','Branch Head','active',true,true,true,'Gurukulam','AP');
    insert into gurukulam.head_office(profile_id,active,tickets_only_web) values ('${uid(15)}',true,true);
  `);
  assert.equal((await run(5, 'access', request)).allowed, true);
  assert.deepEqual(await run(5, 'list', { ...request, admin_demo: true }), await run(3, 'list', request));
  assert.equal((await run(5, 'get', { ...request, id: rows[0].id })).id, rows[0].id);
  assert.equal(typeof await run(5, 'evidence', { ...request, id: rows[0].id, kind: 'before' }), 'string');
  const demoId = (await db.query("select id from gurukulam.tickets where school_code = 'MAPLE-GROVE-DEMO'")).rows[0].id;
  await assert.rejects(run(5, 'get', { ...request, id: demoId }), {code:'PT404'});
  await assert.rejects(run(5, 'evidence', { ...request, id: demoId, kind:'before' }), {code:'PT404'});
  await denied(5, 'close', {...request, id: rows[0].id});
  await denied(5, 'access', {});
  await denied(5, 'access', {pilot_school:'MAPLE-GROVE-DEMO'});
  await denied(6, 'access', request);
  await db.exec(`update gurukulam.head_office set active=false where profile_id='${uid(15)}'`);
  await denied(5, 'access', request);

  await db.exec(`update gurukulam.head_office set pilot_preview_until=now()-interval '1 minute' where profile_id='${uid(11)}'`);
  await denied(1, 'access', request);
  console.log('Pilot dashboard: expiry, school scoping, read-only access, demo exclusion and existing Head Office passed.');
} finally { await db.close(); }
