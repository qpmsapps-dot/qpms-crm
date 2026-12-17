import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const proposal = (name) => readFile(new URL('../supabase/proposals/' + name + '.sql', import.meta.url), 'utf8');

test('ticketing extends the installed draft master and scopes tickets and evidence to the pilot', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());

  const admin = randomUUID();
  const assignedProfile = randomUUID();
  const otherProfile = randomUUID();
  const headOfficeProfile = randomUUID();
  const assignedFo = randomUUID();
  const otherFo = randomUUID();
  const principal = randomUUID();
  const otherPrincipal = randomUUID();
  const monitor = randomUUID();
  const area = randomUUID();
  const otherArea = randomUUID();
  await db.exec(
    'create role anon; create role authenticated; create role service_role bypassrls;' +
    'create schema auth; create table auth.users (id uuid primary key, phone text, phone_confirmed_at timestamptz);' +
    'create table public.profiles (id uuid primary key, auth_user_id uuid, role text, status text,' +
    ' is_active boolean, web_access_enabled boolean, mobile_access_enabled boolean,' +
    ' display_name text, full_name text, employee_code text); grant select on public.profiles to service_role;',
  );
  await db.query("insert into public.profiles values ($1, null, 'Admin', 'Active', true, true, false, null, 'Test Admin', null)", [admin]);
  await db.exec(await proposal('ap_gurukulam_principal_draft_import_only'));
  await db.exec("insert into gurukulam.schools (code, client_code, name, district) values ('A', 'AP_GURUKULAM', 'Demo A', 'Demo District'), ('B', 'AP_GURUKULAM', 'Demo B', 'Demo District')");
  const intake = [{ source_row: 1, district: 'Demo District', school_name: 'Demo A', full_name: 'Synthetic Draft', mobile: '+919000000000', expected_school_code: 'A' }];
  const draft = () => db.query(
    'select public.gurukulam_bulk_principal_drafts($1, true, $2::jsonb) as result',
    [admin, JSON.stringify(intake)],
  );
  assert.equal((await draft()).rows[0].result.rows[0].status, 'saved');
  await db.exec(await proposal('ap_gurukulam_ticketing'));
  await db.exec(await proposal('ap_gurukulam_pilot'));
  assert.equal((await draft()).rows[0].result.rows[0].status, 'already_saved');
  const state = await db.query(
    "select (select count(*)::int from gurukulam.clients where active) as clients," +
    " (select count(*)::int from gurukulam.schools where active) as schools," +
    " (select count(*)::int from gurukulam.requesters) as requesters," +
    " (select count(*)::int from gurukulam.principal_registrations) as drafts",
  );
  assert.deepEqual(state.rows[0], { clients: 0, schools: 0, requesters: 0, drafts: 1 });
  await db.exec('set role authenticated');
  await assert.rejects(db.query('select id from gurukulam.tickets'), { code: '42501' });
  await assert.rejects(db.query("select public.gurukulam_ticket_api(null, 'fo', 'access')"), { code: '42501' });
  await db.exec('reset role; set role service_role');
  await assert.rejects(db.query('select school_code from gurukulam.principal_registrations'), { code: '42501' });
  await db.exec('reset role');

  await db.exec("update gurukulam.clients set active = true; update gurukulam.schools set active = true");
  await db.query("insert into auth.users values ($1, null, null), ($2, null, null)", [principal, otherPrincipal]);
  await db.query("insert into gurukulam.requesters (auth_user_id, school_code) values ($1, 'A'), ($2, 'B')", [principal, otherPrincipal]);
  await db.query(
    "insert into public.profiles values ($1, $2, 'FO', 'Active', true, false, true, null, 'Assigned FO', null)," +
    " ($3, $4, 'FO', 'Active', true, false, true, null, 'Other FO', null)," +
    " ($5, $6, 'AP Gurukulam Head Office', 'Active', true, true, false, null, 'Test Monitor', null)",
    [assignedProfile, assignedFo, otherProfile, otherFo, headOfficeProfile, monitor],
  );
  await db.query("insert into gurukulam.fo_assignments (school_code, profile_id) values ('A', $1), ('B', $2)", [assignedProfile, otherProfile]);
  await db.query("insert into gurukulam.areas (id, school_code, code, name) values ($1, 'A', 'CORRIDOR', 'Corridor'), ($2, 'B', 'CANTEEN', 'Canteen')", [area, otherArea]);
  await db.query('insert into gurukulam.head_office (profile_id) values ($1)', [headOfficeProfile]);
  await db.exec('set role service_role');

  async function call(actor, surface, operation, input = {}, pilot = 'A') {
    const { rows } = await db.query(
      'select public.gurukulam_ticket_api($1, $2, $3, $4::jsonb) as result',
      [actor, surface, operation, JSON.stringify({ ...input, pilot_school: pilot })],
    );
    return rows[0].result;
  }
  const photo = Buffer.from('synthetic evidence').toString('base64');
  const submission = { area_id: area, session_school: 'A', issue: 'Synthetic issue', request_id: randomUUID(), photo };
  await assert.rejects(call(otherPrincipal, 'requester', 'list', { session_school: 'A' }), { code: 'PT403' });
  await assert.rejects(call(principal, 'requester', 'submit', { ...submission, area_id: otherArea }), { code: 'PT400' });
  await assert.rejects(call(otherFo, 'fo', 'access'), { code: 'PT403' });
  const ticket = await call(principal, 'requester', 'submit', submission);
  const foreign = await call(otherPrincipal, 'requester', 'submit',
    { ...submission, session_school: 'B', area_id: otherArea, request_id: randomUUID() }, 'B');
  assert.equal((await call(principal, 'requester', 'submit', submission)).id, ticket.id);
  assert.deepEqual((await call(assignedFo, 'fo', 'list')).map((row) => row.id), [ticket.id]);
  assert.equal(await call(assignedFo, 'fo', 'evidence', { id: ticket.id, kind: 'before' }), photo);
  await assert.rejects(call(assignedFo, 'fo', 'evidence', { id: foreign.id, kind: 'before' }), { code: 'PT404' });
  await assert.rejects(call(principal, 'requester', 'evidence',
    { id: foreign.id, kind: 'before', session_school: 'A' }), { code: 'PT404' });
  await assert.rejects(call(monitor, 'head-office', 'close', { id: ticket.id, photo }), { code: 'PT403' });
  const resolved = await call(assignedFo, 'fo', 'close', { id: ticket.id, photo });
  assert.equal(resolved.status, 'closed');
  assert.deepEqual(await call(assignedFo, 'fo', 'list'), []);
  assert.deepEqual((await call(monitor, 'head-office', 'list')).map((row) => row.reference), [ticket.reference]);
  assert.equal(await call(monitor, 'head-office', 'evidence', { id: ticket.id, kind: 'after' }), photo);
});
