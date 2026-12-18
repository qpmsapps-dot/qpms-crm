begin;

-- Install after the Gurukulam pilot contract. Installation issues no grants.
create table gurukulam.requester_device_grants (
  school_code text primary key references gurukulam.schools(code),
  auth_user_id uuid unique not null references gurukulam.requesters(auth_user_id) on delete cascade,
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  redeem_before timestamptz not null,
  session_hash text unique check (session_hash ~ '^[0-9a-f]{64}$'),
  session_expires_at timestamptz,
  revoked_at timestamptz,
  check ((session_hash is null) = (session_expires_at is null))
);
alter table gurukulam.requester_device_grants enable row level security;
revoke all on gurukulam.requester_device_grants from public, anon, authenticated;
grant select, update on gurukulam.requester_device_grants to service_role;

-- A database operator supplies the verified identity and a SHA-256 digest.
-- Reissue for the same principal revokes the previous device.
create function gurukulam.issue_requester_device_code(
  p_school text, p_principal uuid, p_code_hash text
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  insert into gurukulam.requester_device_grants
    (school_code, auth_user_id, code_hash, redeem_before)
  select s.code, r.auth_user_id, p_code_hash, now() + interval '20 minutes'
  from gurukulam.requesters r
  join gurukulam.schools s on s.code = r.school_code
  join gurukulam.clients c on c.code = s.client_code
  join auth.users u on u.id = r.auth_user_id
  where r.auth_user_id = p_principal and r.active and s.code = p_school
    and s.active and c.active and c.code = 'AP_GURUKULAM'
    and u.phone is not null and u.phone_confirmed_at is not null
    and exists (select 1 from gurukulam.areas a where a.school_code = s.code and a.active)
  on conflict (school_code) do update
    set code_hash = excluded.code_hash, redeem_before = excluded.redeem_before,
        session_hash = null, session_expires_at = null, revoked_at = null
    where gurukulam.requester_device_grants.auth_user_id = excluded.auth_user_id;
  if not found then
    raise sqlstate 'PT403' using message = 'A verified school requester and active school area are required.';
  end if;
end;
$$;
revoke all on function gurukulam.issue_requester_device_code(text, uuid, text)
  from public, anon, authenticated, service_role;

create function public.gurukulam_requester_device(
  action text, pilot_school text, session_digest text,
  registered_phone text default null, enrollment_digest text default null
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  principal uuid;
  permitted jsonb;
begin
  if pilot_school is null or session_digest is null or session_digest !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  if action = 'enroll' then
    if enrollment_digest is null or enrollment_digest !~ '^[0-9a-f]{64}$' or registered_phone is null then
      return null;
    end if;
    permitted := public.gurukulam_requester_auth('lookup', registered_phone, null, null);
    if permitted is null or permitted->>'school_code' is distinct from pilot_school then return null; end if;

    -- An interrupted response can retry with the same device token.
    update gurukulam.requester_device_grants g
      set session_hash = session_digest,
          session_expires_at = coalesce(g.session_expires_at, now() + interval '24 hours')
      where g.school_code = pilot_school and g.auth_user_id = (permitted->>'auth_user_id')::uuid
        and g.code_hash = enrollment_digest and g.redeem_before > now() and g.revoked_at is null
        and (g.session_hash is null or (g.session_hash = session_digest and g.session_expires_at > now()))
      returning g.auth_user_id into principal;
  elsif action = 'session' then
    select g.auth_user_id into principal from gurukulam.requester_device_grants g
      where g.school_code = pilot_school and g.session_hash = session_digest
        and g.session_expires_at > now() and g.revoked_at is null;
  elsif action = 'sign-out' then
    update gurukulam.requester_device_grants g set revoked_at = now()
      where g.school_code = pilot_school and g.session_hash = session_digest
        and g.session_expires_at > now() and g.revoked_at is null
      returning g.auth_user_id into principal;
  else
    return null;
  end if;

  return (
    select jsonb_build_object('auth_user_id', r.auth_user_id, 'school_code', s.code)
    from gurukulam.requesters r
    join gurukulam.schools s on s.code = r.school_code
    join gurukulam.clients c on c.code = s.client_code
    where r.auth_user_id = principal and r.active and s.code = pilot_school
      and s.active and c.active and c.code = 'AP_GURUKULAM'
  );
end;
$$;
revoke all on function public.gurukulam_requester_device(text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.gurukulam_requester_device(text, text, text, text, text) to service_role;

-- The requester-only RPC wraps the live ticket contract without replacing it.
create function public.gurukulam_device_ticket_api(
  pilot_school text, session_digest text, operation text, input jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  access jsonb;
  principal uuid;
  ticket gurukulam.tickets%rowtype;
  result jsonb;
begin
  access := public.gurukulam_requester_device('session', pilot_school, session_digest);
  if access is null then
    raise sqlstate 'PT401' using message = 'Sign in again to access AP Gurukulam.';
  end if;
  principal := (access->>'auth_user_id')::uuid;
  if operation is null or operation not in ('access', 'schools', 'list', 'submit', 'receipt', 'get', 'evidence', 'cancel') then
    raise sqlstate 'PT403' using message = 'This ticket action is unavailable for your account.';
  end if;

  if operation in ('get', 'evidence', 'cancel', 'receipt') then
    select t.* into ticket from gurukulam.tickets t
    where t.school_code = pilot_school and t.requester_auth_id = principal
      and case when operation = 'receipt' then t.request_id = (input->>'request_id')::uuid
        else t.id = (input->>'id')::uuid end
    for update of t;

    if operation = 'receipt' then
      if not found then return null; end if;
      if ticket.status not in ('open', 'accepted') then
        return jsonb_build_object(
          'id', ticket.id, 'reference', 'APG-' || ticket.number, 'status', ticket.status
        );
      end if;
    elsif operation = 'cancel' and found and ticket.status = 'cancelled' then
      return jsonb_build_object(
        'id', ticket.id, 'reference', 'APG-' || ticket.number, 'status', ticket.status
      );
    elsif not found or ticket.status not in ('open', 'accepted')
      or (operation = 'evidence' and input->>'kind' is distinct from 'before') then
      raise sqlstate 'PT404' using message = 'Ticket or evidence not found.';
    end if;
  end if;

  result := public.gurukulam_ticket_api(principal, 'requester', operation,
    coalesce(input, '{}'::jsonb) || jsonb_build_object('session_school', pilot_school, 'pilot_school', pilot_school));
  if operation in ('submit', 'cancel') and result->>'status' not in ('open', 'accepted') then
    return jsonb_build_object('id', result->'id', 'reference', result->'reference', 'status', result->'status');
  end if;
  return result;
end;
$$;
revoke all on function public.gurukulam_device_ticket_api(text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.gurukulam_device_ticket_api(text, text, text, jsonb) to service_role;

commit;
