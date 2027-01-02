begin;

-- Additive proposal only. No school, account or requirement is activated/seeded.
-- The catalog describes the MOU reference; each school/month still needs approved requirements.
create table gurukulam.principal_app_access (
  auth_user_id uuid primary key references auth.users(id),
  school_code text not null references gurukulam.schools(code),
  registered_mobile text not null check (registered_mobile ~ '^\+91[0-9]{10}$'),
  active boolean not null default false,
  activated_at timestamptz,
  check (not active or activated_at is not null)
);
create unique index principal_app_active_school on gurukulam.principal_app_access(school_code) where active;
create unique index principal_app_active_mobile on gurukulam.principal_app_access(registered_mobile) where active;

create table gurukulam.principal_consumable_catalog (
  code text primary key, name text not null, unit text not null,
  unique(code,unit)
);
insert into gurukulam.principal_consumable_catalog(code,name,unit) values
 ('bleach','Bleaching powder','kg'),('bathroom_cleaner','Surface Bathroom Cleaner','L'),
 ('air_freshener','Air Freshener','L'),('toilet_brush','Toilet Brush','pc'),
 ('naphthalene','Naphthalene Balls','g'),('soft_broom','Soft Brooms','pc'),
 ('coconut_broom','Coconut Broom Big','pc'),('cobweb_stick','Cobweb Sticks','pc'),
 ('wet_mop','Wet Mops','pc'),('wiper','Wipers','pc'),('bucket','Buckets (Hard Plastic, 18 L)','pc'),
 ('mug','Mugs (1.5 L)','pc'),('dust_bin','Dust Bins (HDPE, 80 L)','pc'),
 ('trash_bag','Trash Bags','kg'),('gloves','Hand Gloves','pc');

create table gurukulam.principal_supply_requirements (
  id uuid primary key default gen_random_uuid(),
  school_code text not null references gurukulam.schools(code),
  category text not null check(category in ('one_time','consumable')),
  month date,
  item_code text not null check(length(btrim(item_code)) between 1 and 100),
  item_name text not null check(length(btrim(item_name)) between 1 and 200),
  unit text not null check(length(btrim(unit)) between 1 and 20),
  catalog_code text,
  required_qty numeric(12,3) not null check(required_qty > 0 and required_qty <> 'NaN'::numeric),
  configured_at timestamptz not null default now(),
  unique(school_code,id),
  unique nulls not distinct (school_code,category,month,item_code),
  foreign key(catalog_code,unit) references gurukulam.principal_consumable_catalog(code,unit),
  check ((category='one_time' and month is null and catalog_code is null)
     or (category='consumable' and month is not null and extract(day from month)=1
         and catalog_code is not null and catalog_code=item_code)),
  check (unit <> 'pc' or required_qty=trunc(required_qty))
);

create table gurukulam.principal_supply_receipts (
  school_code text not null,
  requirement_id uuid not null,
  request_id uuid not null,
  provided_qty numeric(12,3) not null check(provided_qty>0),
  actor_id uuid not null references auth.users(id),
  recorded_at timestamptz not null default now(),
  primary key(school_code,request_id),
  foreign key(school_code,requirement_id) references gurukulam.principal_supply_requirements(school_code,id)
);
create index principal_receipts_requirement on gurukulam.principal_supply_receipts(school_code,requirement_id,recorded_at);

create table gurukulam.principal_manpower_requirements (
  school_code text not null references gurukulam.schools(code),
  month date not null check(extract(day from month)=1),
  required integer not null check(required between 0 and 100000),
  configured_at timestamptz not null default now(),
  primary key(school_code,month)
);
create table gurukulam.principal_manpower_updates (
  id bigint generated always as identity primary key,
  school_code text not null,
  month date not null,
  request_id uuid not null,
  deployed integer not null check(deployed between 0 and 100000),
  actor_id uuid not null references auth.users(id),
  recorded_at timestamptz not null default now(),
  foreign key(school_code,month) references gurukulam.principal_manpower_requirements(school_code,month),
  unique(school_code,request_id)
);
create index principal_manpower_latest on gurukulam.principal_manpower_updates(school_code,month,id desc);

alter table gurukulam.principal_app_access enable row level security;
alter table gurukulam.principal_consumable_catalog enable row level security;
alter table gurukulam.principal_supply_requirements enable row level security;
alter table gurukulam.principal_supply_receipts enable row level security;
alter table gurukulam.principal_manpower_requirements enable row level security;
alter table gurukulam.principal_manpower_updates enable row level security;
revoke all on gurukulam.principal_app_access, gurukulam.principal_consumable_catalog,
  gurukulam.principal_supply_requirements, gurukulam.principal_supply_receipts,
  gurukulam.principal_manpower_requirements, gurukulam.principal_manpower_updates
  from public, anon, authenticated, service_role;
grant select on gurukulam.principal_app_access, gurukulam.principal_consumable_catalog,
  gurukulam.principal_supply_requirements, gurukulam.principal_supply_receipts,
  gurukulam.principal_manpower_requirements, gurukulam.principal_manpower_updates to service_role;
grant insert on gurukulam.principal_supply_receipts, gurukulam.principal_manpower_updates to service_role;
revoke all on sequence gurukulam.principal_manpower_updates_id_seq from public, anon, authenticated, service_role;
grant usage on sequence gurukulam.principal_manpower_updates_id_seq to service_role;

-- Every call independently derives the school from the verified server-side auth ID.
-- Scope does not accept a caller-provided school or allow demo or staff identities.
create function gurukulam.principal_app_school(p_actor uuid)
returns text language plpgsql stable security invoker set search_path='' as $$
declare v_school text;
begin
  select a.school_code into v_school
  from gurukulam.principal_app_access a
  join gurukulam.requesters r on r.auth_user_id=a.auth_user_id and r.school_code=a.school_code and r.active
  join gurukulam.schools s on s.code=a.school_code and s.active
  join gurukulam.clients c on c.code=s.client_code and c.active
  where a.auth_user_id=p_actor and a.active and c.code='AP_GURUKULAM'
    and s.code <> 'MAPLE-GROVE-DEMO'
    and not exists(select 1 from public.profiles p where p.id=p_actor or p.auth_user_id=p_actor
      or right(regexp_replace(coalesce(p.mobile::text,''),'[^0-9]','','g'),10)=right(a.registered_mobile,10));
  if v_school is null then
    raise sqlstate 'PT403' using message='School Principal access is unavailable.';
  end if;
  return v_school;
end;
$$;
revoke all on function gurukulam.principal_app_school(uuid) from public, anon, authenticated;
grant execute on function gurukulam.principal_app_school(uuid) to service_role;

-- No dynamic SQL; only the service-role backend invokes this function.
-- Requirements and activation are deliberately read-only until separately authorized admin configuration.
create function public.gurukulam_principal_supply(p_actor uuid,p_action text,p_input jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_school text := gurukulam.principal_app_school(p_actor);
  v_now_month date := date_trunc('month',statement_timestamp() at time zone 'Asia/Kolkata')::date;
  v_month date;
  v_id uuid;
  v_request uuid;
  v_qty numeric;
  v_deployed integer;
  v_requirement gurukulam.principal_supply_requirements%rowtype;
  v_receipt gurukulam.principal_supply_receipts%rowtype;
  v_update gurukulam.principal_manpower_updates%rowtype;
  v_required integer;
  v_result jsonb;
begin
  if p_input is null or jsonb_typeof(p_input)<>'object' or p_input ? 'school_code' then
    raise sqlstate 'PT400' using message='Invalid school operation.';
  end if;
  if p_input ? 'month' then
    if coalesce(p_input->>'month','') !~ '^20[0-9]{2}-(0[1-9]|1[0-2])
      raise sqlstate 'PT400' using message='Choose a valid reporting month.';
    end if;
    v_month := ((p_input->>'month')||'-01')::date;
  else v_month := v_now_month;
  end if;
  if v_month > v_now_month or v_month < date '2000-01-01' then
    raise sqlstate 'PT400' using message='Reporting month is unavailable.';
  end if;

  if p_action in ('receive','manpower') then
    if v_month <> v_now_month then raise sqlstate 'PT409' using message='Previous months are read-only.'; end if;
    if coalesce(p_input->>'request_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise sqlstate 'PT400' using message='A valid submission ID is required.';
    end if;
    v_request := (p_input->>'request_id')::uuid;
    if p_action='receive' then
      if coalesce(p_input->>'requirement_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or coalesce(p_input->>'quantity','') !~ '^[0-9]{1,9}(\.[0-9]{1,3})?$' then
        raise sqlstate 'PT400' using message='Enter a valid supply quantity.';
      end if;
      v_id := (p_input->>'requirement_id')::uuid;
      v_qty := (p_input->>'quantity')::numeric;
      select * into v_requirement from gurukulam.principal_supply_requirements r
        where r.id=v_id and r.school_code=v_school and (r.month is null or r.month=v_month);
      if not found then raise sqlstate 'PT404' using message='Supply requirement not found.'; end if;
      if v_qty<=0 or (v_requirement.unit='pc' and v_qty<>trunc(v_qty)) then
        raise sqlstate 'PT400' using message='Enter a positive quantity in the required unit.';
      end if;
      insert into gurukulam.principal_supply_receipts(school_code,requirement_id,request_id,provided_qty,actor_id)
      values(v_school,v_id,v_request,v_qty,p_actor) on conflict(school_code,request_id) do nothing;
      select * into strict v_receipt from gurukulam.principal_supply_receipts r where r.school_code=v_school and r.request_id=v_request;
      if v_receipt.requirement_id<>v_id or v_receipt.provided_qty<>v_qty or v_receipt.actor_id<>p_actor then
        raise sqlstate 'PT409' using message='That submission ID is already used.';
      end if;
    else
      if coalesce(p_input->>'deployed','') !~ '^[0-9]{1,6}$' then
        raise sqlstate 'PT400' using message='Enter a whole-number headcount.';
      end if;
      v_deployed := (p_input->>'deployed')::integer;
      if v_deployed>100000 then raise sqlstate 'PT400' using message='Headcount is too large.'; end if;
      select r.required into v_required from gurukulam.principal_manpower_requirements r
        where r.school_code=v_school and r.month=v_month;
      if not found then raise sqlstate 'PT409' using message='Manpower requirement is not configured.'; end if;
      insert into gurukulam.principal_manpower_updates(school_code,month,request_id,deployed,actor_id)
      values(v_school,v_month,v_request,v_deployed,p_actor) on conflict(school_code,request_id) do nothing;
      select * into strict v_update from gurukulam.principal_manpower_updates u where u.school_code=v_school and u.request_id=v_request;
      if v_update.month<>v_month or v_update.deployed<>v_deployed or v_update.actor_id<>p_actor then
        raise sqlstate 'PT409' using message='That submission ID is already used.';
      end if;
    end if;
  elsif p_action is distinct from 'list' then
    raise sqlstate 'PT400' using message='Invalid supply operation.';
  end if;

  with receipts as (
    select r.requirement_id, sum(r.provided_qty) provided,
      jsonb_agg(jsonb_build_object('quantity',r.provided_qty,'recorded_at',r.recorded_at) order by r.recorded_at,r.request_id) history
    from gurukulam.principal_supply_receipts r where r.school_code=v_school group by r.requirement_id
  ), supplies as (
    select q.id,q.category,q.item_code,q.item_name,q.unit,q.required_qty as required,
      coalesce(r.provided,0) provided, greatest(q.required_qty-coalesce(r.provided,0),0) balance,
      least(1,coalesce(r.provided,0)/q.required_qty) score,
      coalesce(r.history,'[]'::jsonb) history
    from gurukulam.principal_supply_requirements q left join receipts r on r.requirement_id=q.id
    where q.school_code=v_school and (q.month=v_month or q.month is null)
  )
  select jsonb_build_object('school_code',v_school,'month',to_char(v_month,'YYYY-MM'),
    'items',coalesce((select jsonb_agg(to_jsonb(s) order by s.category,s.item_code) from supplies s),'[]'::jsonb),
    'one_time_required',(select case when count(*)>0 then count(*) end from supplies where category='one_time'),
    'one_time_supplied',(select case when count(*)>0 then count(*) filter(where score=1) end from supplies where category='one_time'),
    'consumables_configured',(select count(*) from supplies where category='consumable'),
    'consumables_score',(select case when count(*)=15 then sum(score) end from supplies where category='consumable'),
    'consumables_total',15,
    'manpower',(select jsonb_build_object('required',m.required,'deployed',u.deployed,
       'vacancy',case when u.deployed is not null then greatest(m.required-u.deployed,0) end,
       'history',coalesce((select jsonb_agg(jsonb_build_object('deployed',h.deployed,'recorded_at',h.recorded_at) order by h.id)
         from gurukulam.principal_manpower_updates h where h.school_code=v_school and h.month=v_month),'[]'::jsonb))
       from gurukulam.principal_manpower_requirements m
       left join lateral(select x.deployed from gurukulam.principal_manpower_updates x
          where x.school_code=m.school_code and x.month=m.month order by x.id desc limit 1) u on true
       where m.school_code=v_school and m.month=v_month)
  ) into v_result;
  return v_result;
end;
$$;
revoke all on function public.gurukulam_principal_supply(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.gurukulam_principal_supply(uuid,text,jsonb) to service_role;

commit;
 then
      raise sqlstate 'PT400' using message='Choose a valid reporting month.';
    end if;
    v_month := ((p_input->>'month')||'-01')::date;
  else v_month := v_now_month;
  end if;
  if v_month > v_now_month or v_month < date '2000-01-01' then
    raise sqlstate 'PT400' using message='Reporting month is unavailable.';
  end if;

  if p_action in ('receive','manpower') then
    if v_month <> v_now_month then raise sqlstate 'PT409' using message='Previous months are read-only.'; end if;
    if coalesce(p_input->>'request_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise sqlstate 'PT400' using message='A valid submission ID is required.';
    end if;
    v_request := (p_input->>'request_id')::uuid;
    if p_action='receive' then
      if coalesce(p_input->>'requirement_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or coalesce(p_input->>'quantity','') !~ '^[0-9]{1,9}(\.[0-9]{1,3})?$' then
        raise sqlstate 'PT400' using message='Enter a valid supply quantity.';
      end if;
      v_id := (p_input->>'requirement_id')::uuid;
      v_qty := (p_input->>'quantity')::numeric;
      select * into v_requirement from gurukulam.principal_supply_requirements r
        where r.id=v_id and r.school_code=v_school and (r.month is null or r.month=v_month);
      if not found then raise sqlstate 'PT404' using message='Supply requirement not found.'; end if;
      if v_qty<=0 or (v_requirement.unit='pc' and v_qty<>trunc(v_qty)) then
        raise sqlstate 'PT400' using message='Enter a positive quantity in the required unit.';
      end if;
      insert into gurukulam.principal_supply_receipts(school_code,requirement_id,request_id,provided_qty,actor_id)
      values(v_school,v_id,v_request,v_qty,p_actor) on conflict(school_code,request_id) do nothing;
      select * into strict v_receipt from gurukulam.principal_supply_receipts r where r.school_code=v_school and r.request_id=v_request;
      if v_receipt.requirement_id<>v_id or v_receipt.provided_qty<>v_qty or v_receipt.actor_id<>p_actor then
        raise sqlstate 'PT409' using message='That submission ID is already used.';
      end if;
    else
      if coalesce(p_input->>'deployed','') !~ '^[0-9]{1,6}$' then
        raise sqlstate 'PT400' using message='Enter a whole-number headcount.';
      end if;
      v_deployed := (p_input->>'deployed')::integer;
      if v_deployed>100000 then raise sqlstate 'PT400' using message='Headcount is too large.'; end if;
      select r.required into v_required from gurukulam.principal_manpower_requirements r
        where r.school_code=v_school and r.month=v_month;
      if not found then raise sqlstate 'PT409' using message='Manpower requirement is not configured.'; end if;
      insert into gurukulam.principal_manpower_updates(school_code,month,request_id,deployed,actor_id)
      values(v_school,v_month,v_request,v_deployed,p_actor) on conflict(school_code,request_id) do nothing;
      select * into strict v_update from gurukulam.principal_manpower_updates u where u.school_code=v_school and u.request_id=v_request;
      if v_update.month<>v_month or v_update.deployed<>v_deployed or v_update.actor_id<>p_actor then
        raise sqlstate 'PT409' using message='That submission ID is already used.';
      end if;
    end if;
  elsif p_action is distinct from 'list' then
    raise sqlstate 'PT400' using message='Invalid supply operation.';
  end if;

  with receipts as (
    select r.requirement_id, sum(r.provided_qty) provided,
      jsonb_agg(jsonb_build_object('quantity',r.provided_qty,'recorded_at',r.recorded_at) order by r.recorded_at,r.request_id) history
    from gurukulam.principal_supply_receipts r where r.school_code=v_school group by r.requirement_id
  ), supplies as (
    select q.id,q.category,q.item_code,q.item_name,q.unit,q.required_qty as required,
      coalesce(r.provided,0) provided, greatest(q.required_qty-coalesce(r.provided,0),0) balance,
      least(1,coalesce(r.provided,0)/q.required_qty) score,
      coalesce(r.history,'[]'::jsonb) history
    from gurukulam.principal_supply_requirements q left join receipts r on r.requirement_id=q.id
    where q.school_code=v_school and (q.month=v_month or q.month is null)
  )
  select jsonb_build_object('school_code',v_school,'month',to_char(v_month,'YYYY-MM'),
    'items',coalesce((select jsonb_agg(to_jsonb(s) order by s.category,s.item_code) from supplies s),'[]'::jsonb),
    'one_time_required',(select case when count(*)>0 then count(*) end from supplies where category='one_time'),
    'one_time_supplied',(select case when count(*)>0 then count(*) filter(where score=1) end from supplies where category='one_time'),
    'consumables_configured',(select count(*) from supplies where category='consumable'),
    'consumables_score',(select case when count(*)=15 then sum(score) end from supplies where category='consumable'),
    'consumables_total',15,
    'manpower',(select jsonb_build_object('required',m.required,'deployed',u.deployed,
       'vacancy',case when u.deployed is not null then greatest(m.required-u.deployed,0) end,
       'history',coalesce((select jsonb_agg(jsonb_build_object('deployed',h.deployed,'recorded_at',h.recorded_at) order by h.id)
         from gurukulam.principal_manpower_updates h where h.school_code=v_school and h.month=v_month),'[]'::jsonb))
       from gurukulam.principal_manpower_requirements m
       left join lateral(select x.deployed from gurukulam.principal_manpower_updates x
          where x.school_code=m.school_code and x.month=m.month order by x.id desc limit 1) u on true
       where m.school_code=v_school and m.month=v_month)
  ) into v_result;
  return v_result;
end;
$$;
revoke all on function public.gurukulam_principal_supply(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.gurukulam_principal_supply(uuid,text,jsonb) to service_role;

commit;
