import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const sql = (path) => readFile(new URL('../supabase/' + path, import.meta.url),'utf8');

test('the saved, verified roster Principal gets one audited activation and a school-scoped device grant', async () => {
  const db = new PGlite();
  try {
    await db.exec(
      'create role anon; create role authenticated; create role service_role; ' +
      'create schema auth; ' +
      'create table auth.users(id uuid primary key, phone text, phone_confirmed_at timestamptz, banned_until timestamptz); ' +
      'create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$; ' +
      'create table public.profiles(id uuid primary key, auth_user_id uuid, full_name text, display_name text, employee_code text, mobile text, role text, status text default \'Active\', ' +
      'is_active boolean default true, mobile_access_enabled boolean default true, web_access_enabled boolean default true);'
    );
    for (const name of [
      'ap_gurukulam_principal_draft_import_only',
      'ap_gurukulam_ticketing',
      'ap_gurukulam_pilot',
      'ap_gurukulam_requester_device_enrollment',
      'ap_gurukulam_roster_principal_activation',
    ]) await db.exec(await sql('proposals/' + name + '.sql'));
    await db.exec(await sql('tests/ap_gurukulam_roster_principal_activation_test.sql'));
  } finally {
    await db.close();
  }
});
