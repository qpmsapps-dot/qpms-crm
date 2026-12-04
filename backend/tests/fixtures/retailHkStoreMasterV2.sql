-- Disposable PostgreSQL only. Shapes and constraints reflect the audited
-- production Store Master and combined numeric(14,4) AOP contract.
create role anon;create role authenticated;create role service_role bypassrls;create role authenticator login;
grant service_role to authenticator;
create schema auth;create table auth.users(id uuid primary key);
create table profiles(id uuid primary key,auth_user_id uuid,employee_code text,full_name text,role text,state text,business text,mobile text,designation text,is_active boolean default true,status text default 'Active',web_access_enabled boolean default true);
create table retail_mis_assignments(profile_id uuid primary key references profiles(id),auth_user_id uuid,employee_code text,role text,states text[],active boolean default true,revision integer default 0,previous_profile jsonb,changed_by uuid,changed_at timestamptz);
create table retail_mis_audit(id uuid primary key default gen_random_uuid(),actor_id uuid,action text,target_id uuid,reason text,before_value jsonb,after_value jsonb,created_at timestamptz default now());
create table reliance_retail_zones(id uuid primary key,zone_code text,zone_name text,state text,status text,created_by_profile_id uuid,created_at timestamptz default now(),updated_at timestamptz default now());
create table reliance_retail_store_master(id uuid primary key default gen_random_uuid(),store_code text not null,store_name text not null,state text not null check(state in ('AP-1','AP-2','TN','PY','KA','KL','TG')),city text,store_format text,status text not null default 'Active' check(status in ('Active','Inactive')),latitude numeric(10,7),longitude numeric(10,7),gps_accuracy numeric(10,2),location_status text not null default 'LOCATION_PENDING',assigned_fo_profile_id uuid,assigned_fo_employee_code text,assigned_fo_name_snapshot text,assigned_fo_phone_snapshot text,source_name text not null,metadata jsonb not null default '{}',created_at timestamptz not null default now(),updated_at timestamptz not null default now(),zone_id uuid references reliance_retail_zones(id));
create unique index ux_reliance_retail_store_master_code on reliance_retail_store_master(upper(btrim(store_code)));
alter table reliance_retail_store_master add constraint reliance_retail_store_fo_assignment_consistency_check check(assigned_fo_profile_id is not null or metadata->>'operational_model'='SUPERVISOR_ONLY');
create table retail_attendance_uploads(id uuid primary key default gen_random_uuid(),kind text,filename text,checksum text,uploaded_by uuid references profiles(id),total_rows integer,valid_rows integer,rejected_rows integer,status text,validation_summary jsonb,payload jsonb,raw_source jsonb,committed_at timestamptz,date_from date,date_to date);
create table retail_attendance_aop_versions(id uuid primary key default gen_random_uuid(),retail_store_id uuid not null references reliance_retail_store_master(id) on delete restrict,hk_count numeric(14,4) check(hk_count>=0),mepc_count numeric(14,4) check(mepc_count>=0),mepc_cycle_anchor date,effective_from date not null,effective_to date,source_version text not null,batch_id uuid not null references retail_attendance_uploads(id),created_by uuid not null references profiles(id),created_at timestamptz not null default now(),superseded_at timestamptz,superseded_by_batch uuid,aop_class text check(aop_class in ('HK','MEPC')),components jsonb,approval_ref text,calculation_ref text,proposal_id uuid,constraint retail_aop_class_values check((aop_class is null and hk_count is not null and mepc_count is not null) or (aop_class='HK' and hk_count is not null and mepc_count is null) or (aop_class='MEPC' and mepc_count is not null and hk_count is null)),check(effective_to is null or effective_to>=effective_from));
create function retail_attendance_aop_no_overlap() returns trigger language plpgsql as $$begin if new.superseded_at is null and exists(select 1 from retail_attendance_aop_versions a where a.retail_store_id=new.retail_store_id and a.id<>new.id and a.superseded_at is null and (a.aop_class is null or new.aop_class is null or a.aop_class=new.aop_class) and daterange(a.effective_from,a.effective_to,'[]')&&daterange(new.effective_from,new.effective_to,'[]')) then raise exception 'Overlapping approved AOP periods';end if;return new;end $$;
create trigger retail_aop_no_overlap before insert or update on retail_attendance_aop_versions for each row execute function retail_attendance_aop_no_overlap();
create table reliance_retail_store_manpower_budgets(id uuid primary key,retail_store_id uuid references reliance_retail_store_master(id),budget_period text,hk_budget numeric(12,2),mepc_budget numeric(12,2),updated_at timestamptz);
create table retail_provisional_proposals(id uuid primary key default gen_random_uuid(),row_id uuid,revision integer,kind text,target_store uuid references reliance_retail_store_master(id),target_zone uuid,state text,changes jsonb,baseline jsonb,reason text,status text default 'PENDING',proposed_by uuid,decided_by uuid,created_at timestamptz default now(),decided_at timestamptz,decision_reason text);
create table reliance_retail_management_audit(id uuid primary key default gen_random_uuid(),action text,entity_type text,entity_id uuid,actor_profile_id uuid,before_state jsonb,after_state jsonb,created_at timestamptz default now());
create function test_audit_immutable() returns trigger language plpgsql as $$begin raise exception using errcode='42501',message='Immutable audit';end $$;
create trigger trg_retail_management_audit_immutable before update or delete on reliance_retail_management_audit for each row execute function test_audit_immutable();
create table reliance_retail_zone_fo_assignments(id uuid primary key default gen_random_uuid(),zone_id uuid,fo_profile_id uuid,fo_employee_code text,effective_from timestamptz,effective_to timestamptz,status text,assigned_by_profile_id uuid,metadata jsonb);
create table reliance_retail_store_zone_history(id uuid primary key default gen_random_uuid(),retail_store_id uuid,previous_zone_id uuid,new_zone_id uuid,changed_by_profile_id uuid,changed_at timestamptz,reason text,metadata jsonb);
create table retail_provisional_rows(id uuid,revision integer,batch_id uuid);create table retail_provisional_files(id uuid,withdrawn_at timestamptz);
create table client_deep_cleaning_schedules(id uuid primary key default gen_random_uuid(),retail_store_id uuid,scheduled_date date,source_reference text,created_by_profile_id uuid,metadata jsonb);
create table retail_employee_daily_attendance(id uuid primary key,retail_store_id uuid references reliance_retail_store_master(id),credit numeric);
create function retail_store_import_admin(p_actor uuid) returns void language plpgsql as $$begin if not exists(select 1 from profiles where id=p_actor and role='Admin' and is_active) then raise exception using errcode='42501',message='Admin required';end if;end $$;
-- Production-shaped authority (read-only verified 4 December 2026). These
-- delegates ARE operational Super Admins; historical V2 must deny them without
-- changing this shared capability. UUIDs are public identifiers, not credentials.
create function retail_mis_super(p_actor uuid) returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
 select exists(select 1 from profiles p where p.id=p_actor and p.is_active is true and upper(coalesce(p.status,'Active'))='ACTIVE' and (
 (p.id='d40c2b3f-87f1-4c34-8798-cf9b0d9ca784'::uuid and p.auth_user_id='79cd196c-c6f3-404a-b22a-d4683afefa3f'::uuid and p.employee_code='QPMSADMIN' and p.role in ('Admin','QPMS Admin'))
 or p.role='Super Admin' or (p.role='Admin' and p.web_access_enabled is true and (p.id,p.auth_user_id,p.employee_code) in (
 ('2a1d8895-ce8d-4bf0-9d70-dbc6af60414b'::uuid,'7e84cddf-821a-4513-b7ce-25895d660393'::uuid,'QPMSAP25191'),
 ('e2457d7a-018b-477e-9ba6-bd1021ed16aa'::uuid,'377ca7a2-95cc-4891-8840-338f2cb20bb9'::uuid,'QPMSTNC17010'),
 ('a2edb589-ff09-4df8-8cd3-543dae919f79'::uuid,'f9238141-8f44-4073-86aa-2749b8a3dccf'::uuid,'QPMSTN4887')))))
$$;
create function retail_unified_owner(uuid,timestamptz) returns jsonb language sql as $$select '{}'::jsonb$$;
create function retail_oos_operator_allowed(uuid,text) returns boolean language sql as $$select false$$;
create function retail_oos_state(text) returns text language sql as $$select case when $1='PY' then 'TN' else $1 end$$;
create function retail_unified_access(p_actor uuid,p_state text,p_action text) returns boolean language sql as $$select exists(select 1 from profiles where id=p_actor and role='Admin' and is_active)$$;
create function rpc_retail_unified_apply(uuid,uuid) returns jsonb language sql as $$select '{}'::jsonb$$;
create function rpc_retail_unified_decide(uuid,uuid,boolean,text) returns uuid language sql as $$select null::uuid$$;
create function rpc_retail_mis_assign(uuid,uuid,uuid,text,text,text[],text,integer) returns jsonb language sql as $$select '{}'::jsonb$$;
revoke all on function rpc_retail_mis_assign(uuid,uuid,uuid,text,text,text[],text,integer) from public,anon,authenticated;grant execute on function rpc_retail_mis_assign(uuid,uuid,uuid,text,text,text[],text,integer) to service_role;
create function retail_mis_allowed(uuid,text,text,boolean default false) returns boolean language sql as $$select false$$;
revoke all on function rpc_retail_unified_decide(uuid,uuid,boolean,text),retail_mis_allowed(uuid,text,text,boolean) from public,anon,authenticated;grant execute on function rpc_retail_unified_decide(uuid,uuid,boolean,text) to service_role;
revoke all on function rpc_retail_unified_apply(uuid,uuid) from public,anon,authenticated;grant execute on function rpc_retail_unified_apply(uuid,uuid) to service_role;
do $$declare t text;begin foreach t in array array['reliance_retail_store_master','retail_attendance_aop_versions','retail_mis_assignments','reliance_retail_management_audit'] loop execute format('alter table %I enable row level security',t);end loop;end $$;
