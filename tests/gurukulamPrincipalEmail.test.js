import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const sql = (path) => readFile(new URL('../supabase/' + path, import.meta.url), 'utf8');
test('Principal email onboarding binds only the invited school and never replaces legacy access', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      create table auth.users(id uuid primary key, phone text, email text, encrypted_password text,
        phone_confirmed_at timestamptz, email_confirmed_at timestamptz, invited_at timestamptz,
        banned_until timestamptz, is_anonymous boolean);
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create table public.profiles(id uuid primary key, auth_user_id uuid, full_name text, display_name text,
        employee_code text, email text, mobile text, role text, status text default 'Active',
        is_active boolean default true, mobile_access_enabled boolean default true, web_access_enabled boolean default true);
    `);
    for (const p of [
      'ap_gurukulam_principal_draft_import_only', 'ap_gurukulam_ticketing', 'ap_gurukulam_pilot',
      'ap_gurukulam_requester_device_enrollment', 'ap_gurukulam_roster_principal_activation',
      'ap_gurukulam_principal_email_onboarding',
    ]) await db.exec(await sql('proposals/' + p + '.sql'));
    await db.exec(await sql('tests/ap_gurukulam_principal_email_onboarding_test.sql'));
    // The proposal is safe to reapply without issuing or replacing any grants.
    await db.exec(await sql('proposals/ap_gurukulam_principal_email_onboarding.sql'));
  } finally { await db.close(); }
});
