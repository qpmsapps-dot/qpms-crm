-- Minimal synthetic ticket schema aligned with live constraints; no production rows.
alter table public.profiles add column is_active boolean default true;
insert into public.profiles(id) values('40000000-0000-4000-8000-000000000002');
create table gurukulam.areas(id uuid primary key default gen_random_uuid(),school_code text not null references gurukulam.schools(code),code text not null,name text not null,active boolean not null default true,unique(school_code,id));
insert into gurukulam.areas(school_code,code,name) values('A','SCHOOL_BUILDING','School Building'),('A','OPEN_AREA','Open Area'),('B','SCHOOL-BUILDING','School Building'),('B','OPEN-AREA','Open Area');
create table gurukulam.school_routing(code text primary key,assignee_id uuid references public.profiles(id),routing_issue text);
insert into gurukulam.school_routing values ('A','40000000-0000-4000-8000-000000000002',null),('B',null,'missing_fo');
create table gurukulam.tickets(
 id uuid primary key default gen_random_uuid(),number bigint generated always as identity unique,
 school_code text not null, area_id uuid not null, request_id uuid not null, requester_auth_id uuid not null,
 issue text not null,assignee_id uuid references public.profiles(id),routing_issue text,
 status text not null default 'open' check(status in ('open','accepted','closed','cancelled')),
 before_photo bytea,after_photo bytea, closed_at timestamptz,
 requester_review_required_at timestamptz,requester_confirmed_at timestamptz,
 unique(requester_auth_id,request_id),foreign key(school_code,area_id) references gurukulam.areas(school_code,id),
 check((assignee_id is null)=(routing_issue is not null)),
 check((status='closed')=(after_photo is not null)),
 check((status='closed')=(closed_at is not null))
);
create table gurukulam.assignment_alerts(ticket_id uuid not null references gurukulam.tickets(id), profile_id uuid not null references public.profiles(id),primary key(ticket_id,profile_id));
create function gurukulam.mark_requester_review() returns trigger language plpgsql set search_path='' as $$
begin
 if old.status in ('open','accepted') and new.status='closed' and new.after_photo is not null
  and exists(select 1 from gurukulam.requesters r where r.auth_user_id=new.requester_auth_id and r.school_code=new.school_code and r.active)
 then new.requester_review_required_at:=statement_timestamp();new.requester_confirmed_at:=null;end if;
 return new;
end;$$;
create trigger mark_requester_review before update of status on gurukulam.tickets for each row execute function gurukulam.mark_requester_review();
grant select on gurukulam.areas,gurukulam.school_routing,gurukulam.tickets,gurukulam.assignment_alerts to service_role;
grant insert on gurukulam.tickets,gurukulam.assignment_alerts to service_role;
grant update on gurukulam.tickets to service_role;
grant usage on sequence gurukulam.tickets_number_seq to service_role;
-- Remove only synthetic staff overlap created by supply test so principal A can exercise checklist.
delete from public.profiles where id='40000000-0000-4000-8000-000000000001';
