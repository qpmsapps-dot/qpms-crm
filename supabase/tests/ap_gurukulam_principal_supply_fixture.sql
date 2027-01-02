-- Synthetic native PostgreSQL fixture; no production credentials or records.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create schema gurukulam;
create table auth.users(id uuid primary key);
create table public.profiles(id uuid primary key,auth_user_id uuid,mobile text);
create table gurukulam.clients(code text primary key,active boolean not null);
create table gurukulam.schools(code text primary key,client_code text references gurukulam.clients(code),active boolean not null);
create table gurukulam.requesters(auth_user_id uuid primary key references auth.users(id),school_code text references gurukulam.schools(code),active boolean not null);
grant usage on schema gurukulam,auth to service_role;
grant select on public.profiles,gurukulam.clients,gurukulam.schools,gurukulam.requesters to service_role;
insert into auth.users values ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002'),('00000000-0000-4000-8000-000000000003');
insert into gurukulam.clients values('AP_GURUKULAM',true);
insert into gurukulam.schools values('A','AP_GURUKULAM',true),('B','AP_GURUKULAM',true),('MAPLE-GROVE-DEMO','AP_GURUKULAM',true);
insert into gurukulam.requesters values
 ('00000000-0000-4000-8000-000000000001','A',true),
 ('00000000-0000-4000-8000-000000000002','B',true),
 ('00000000-0000-4000-8000-000000000003','MAPLE-GROVE-DEMO',true);
