begin;

-- Requires requester device enrollment, Maple Grove password, and monthly supplies proposals first.
-- Do not change operational FO/Head Office statuses or backfill existing closures.
alter table gurukulam.tickets
  add column requester_review_required_at timestamptz,
  add column requester_confirmed_at timestamptz;

create function gurukulam.mark_requester_review() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if old.status in ('open','accepted') and new.status = 'closed' and new.after_photo is not null then
    -- Admit only current school requester or current Maple Grove password tester.
    if exists (select 1 from gurukulam.requesters r where r.auth_user_id = new.requester_auth_id
        and r.school_code = new.school_code and r.active)
       or (new.school_code = 'MAPLE-GROVE-DEMO' and exists (
         select 1 from gurukulam.maple_grove_password_binding b where b.tester_id = new.requester_auth_id
       )) then
      new.requester_review_required_at := statement_timestamp();
      new.requester_confirmed_at := null;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function gurukulam.mark_requester_review() from public, anon, authenticated;
create trigger mark_requester_review before update of status on gurukulam.tickets
  for each row execute function gurukulam.mark_requester_review();

create index gurukulam_requester_closed_history_idx
on gurukulam.tickets (school_code, requester_auth_id, number desc) where status = 'closed';

create function public.gurukulam_client_review(
  p_device text, p_mode text, p_pilot text, p_expected_fo text, p_action text, p_input jsonb
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_demo boolean := p_mode = 'demo';
  v_session jsonb;
  v_actor uuid;
  v_school text;
  v_id uuid := (p_input->>'id')::uuid;
  v_ticket gurukulam.tickets%rowtype;
  v_kind text := p_input->>'kind';
  v_offset integer := coalesce((p_input->>'offset')::integer,0);
  v_photo bytea;
  pilot gurukulam.supplies_pilots%rowtype;
  review gurukulam.supplies_reviews%rowtype;
  route gurukulam.school_routing%rowtype;
  linked_ticket uuid;
  current_month date := gurukulam.supplies_month_at(statement_timestamp());
  action text := case p_action when 'supplies-list' then 'list' when 'supplies-submit' then 'submit' end;
  supply_month date := (p_input->>'month')::date;
  decision text := p_input->>'status';
begin
  if v_demo then
    v_session := public.gurukulam_maple_grove_principal_ui(p_device,'session',p_pilot,p_expected_fo,'{}');
    v_actor := (v_session->>'requester_id')::uuid;
    v_school := 'MAPLE-GROVE-DEMO';
  elsif p_mode = 'requester' then
    v_session := public.gurukulam_requester_device('session',p_pilot,p_device);
    v_actor := (v_session->>'auth_user_id')::uuid;
    v_school := v_session->>'school_code';
    if v_school is distinct from p_pilot or v_school = 'MAPLE-GROVE-DEMO' then v_actor := null; end if;
  end if;
  if v_actor is null then raise sqlstate 'PT401' using message = 'Sign in again to review school tickets.'; end if;

  if p_action = 'history' then
    if v_offset < 0 or v_offset > 2147483597 or coalesce(p_input->>'tab','') not in ('pending','closed')
      then raise sqlstate 'PT400' using message = 'Invalid ticket history page.'; end if;
    return (with rows as (
      select v.*, t.requester_confirmed_at,
        t.requester_review_required_at is not null and t.requester_confirmed_at is null as awaiting_confirmation
      from gurukulam.tickets t join gurukulam.ticket_rows v on v.id=t.id
      where t.school_code=v_school and t.requester_auth_id=v_actor and t.status='closed'
        and ((t.requester_review_required_at is not null and t.requester_confirmed_at is null) = (p_input->>'tab'='pending'))
      order by t.number desc limit 51 offset v_offset
    ) select jsonb_build_object('tickets',coalesce((
      select jsonb_agg(to_jsonb(r) order by r.number desc) from (select * from rows order by number desc limit 50) r
    ),'[]'::jsonb),'has_more',(select count(*)>50 from rows)));
  elsif p_action in ('detail','evidence','confirm') then
    select * into v_ticket from gurukulam.tickets t
      where t.id=v_id and t.school_code=v_school and t.requester_auth_id=v_actor
        and t.status in ('open','accepted','closed') for update;
    if not found then raise sqlstate 'PT404' using message = 'Ticket not found.'; end if;
    if p_action = 'evidence' then
      v_photo := case v_kind when 'before' then v_ticket.before_photo
        when 'after' then case when v_ticket.status='closed' then v_ticket.after_photo end end;
      if v_photo is null then raise sqlstate 'PT404' using message = 'Photo not found.'; end if;
      return to_jsonb(encode(v_photo,'base64'));
    elsif p_action = 'confirm' then
      if v_ticket.status <> 'closed' or v_ticket.requester_review_required_at is null or v_ticket.after_photo is null
        then raise sqlstate 'PT409' using message = 'This ticket does not need closure confirmation.'; end if;
      if v_ticket.requester_confirmed_at is null then
        update gurukulam.tickets set requester_confirmed_at=statement_timestamp() where id=v_id
          returning * into v_ticket;
      end if;
    end if;
    return jsonb_build_object('ticket',(select to_jsonb(v) || jsonb_build_object(
      'awaiting_confirmation', v_ticket.requester_review_required_at is not null and v_ticket.requester_confirmed_at is null,
      'requester_confirmed_at', v_ticket.requester_confirmed_at)
      from gurukulam.ticket_rows v where v.id=v_id));
  elsif action is null then
    raise sqlstate 'PT403' using message = 'This review action is unavailable.';
  end if;

  if v_demo then
    perform 1 from gurukulam.schools s where s.code=v_school and s.active
      and s.client_code='AP_GURUKULAM' and s.district='Internal demo' and s.name='Maple Grove Demo School';
    if not found then raise sqlstate 'PT403' using message='Demo school unavailable.'; end if;
    insert into gurukulam.supplies_pilots (school_code, building_area, first_month)
    select v_school, a.id, current_month from gurukulam.areas a
      where a.school_code=v_school and a.code='SCHOOL-BUILDING' and a.active
      and not exists (select 1 from gurukulam.supplies_pilots p where p.school_code=v_school)
    on conflict (school_code) do nothing;
  end if;
  select p.* into pilot from gurukulam.supplies_pilots p where p.school_code = v_school;
  if not found then
    if action = 'list' then return jsonb_build_object('reviews', '[]'::jsonb); end if;
    raise sqlstate 'PT403' using message = 'Monthly supplies review is unavailable for this school.';
  end if;

  if action = 'list' then
    return jsonb_build_object('reviews', coalesce((
      select jsonb_agg(jsonb_build_object(
        'month', months.start_at::date, 'status', coalesce(r.status, 'pending'), 'reference', v.reference
      ) order by months.start_at desc)
      from generate_series(pilot.first_month::timestamp, current_month::timestamp, interval '1 month') months(start_at)
      left join gurukulam.supplies_reviews r on r.school_code = v_school and r.month = months.start_at::date
      left join gurukulam.tickets own on own.id=r.ticket_id and own.requester_auth_id=v_actor
      left join gurukulam.ticket_rows v on v.id = own.id
      where r.status is distinct from 'received'
    ), '[]'::jsonb));
  end if;

  if action is distinct from 'submit' or decision is null or decision not in ('received', 'not_received')
    or supply_month is null or extract(day from supply_month) <> 1
    or supply_month < pilot.first_month or supply_month > current_month then
    raise sqlstate 'PT400' using message = 'Choose a supplies status for an available month.';
  end if;

  insert into gurukulam.supplies_reviews (school_code, month) values (v_school, supply_month)
    on conflict (school_code, month) do nothing;
  select r.* into strict review from gurukulam.supplies_reviews r
    where r.school_code = v_school and r.month = supply_month for update;

  if review.status <> 'received' then
    linked_ticket := review.ticket_id;
    if decision = 'not_received' and linked_ticket is null then
      if not exists (
        select 1 from gurukulam.areas a where a.school_code = v_school and a.id = pilot.building_area and a.active
      ) then
        raise sqlstate 'PT409' using message = 'The school area configuration needs review.';
      end if;
      select r.* into strict route from gurukulam.school_routing r where r.code = v_school;
      if v_demo and (route.assignee_id is null or not exists (
        select 1 from gurukulam.school_routing r join public.profiles p on p.id = r.assignee_id
        where r.code = p_pilot and r.assignee_id = route.assignee_id and p.employee_code = p_expected_fo
      )) then raise sqlstate 'PT409' using message = 'The expected demo Field Officer is unavailable.'; end if;
      if v_demo and (select count(*) from gurukulam.tickets where school_code=v_school and status in ('open','accepted')) >= 20
        then raise sqlstate 'PT409' using message = 'The demo ticket queue is full.'; end if;
      insert into gurukulam.tickets (
        school_code, area_id, requester_auth_id, request_id, issue, assignee_id, routing_issue
      ) values (
        v_school, pilot.building_area, v_actor, gen_random_uuid(),
        (case when v_demo then '[DEMO] ' else '' end) || 'Monthly cleaning supplies not received for ' || to_char(supply_month, 'FMMonth YYYY') || '.',
        route.assignee_id, route.routing_issue
      ) returning id into linked_ticket;
    end if;
    update gurukulam.supplies_reviews r set status = decision, ticket_id = linked_ticket
      where r.school_code = v_school and r.month = supply_month returning r.* into review;
  end if;

  return jsonb_build_object('month', review.month, 'status', review.status, 'ticket', (
    select case when v.status in ('open', 'accepted') then to_jsonb(v)
      else jsonb_build_object('id', v.id, 'status', v.status, 'reference', v.reference) end
    from gurukulam.ticket_rows v join gurukulam.tickets own on own.id=v.id
    where v.id = review.ticket_id and own.requester_auth_id=v_actor
  ));
end;
$$;
revoke all on function public.gurukulam_client_review(text,text,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.gurukulam_client_review(text,text,text,text,text,jsonb) to service_role;
grant insert on gurukulam.supplies_pilots to service_role;
grant select (tester_id) on gurukulam.maple_grove_password_binding to service_role;
notify pgrst, 'reload schema';
commit;
