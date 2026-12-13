-- Staging proposal only. Run after standalone_site_master_staging.sql.
begin;
alter table public.standalone_ticket_sites
  add column if not exists client_contact_name text,
  add column if not exists client_whatsapp_e164 text;
alter table public.standalone_ticket_sites add constraint standalone_client_contact_valid
  check ((client_contact_name is null and client_whatsapp_e164 is null) or
    (client_contact_name is not null and client_whatsapp_e164 is not null and
     length(btrim(client_contact_name)) between 1 and 100 and client_whatsapp_e164 ~ '^\+91[6-9][0-9]{9}$'));

create table public.standalone_otp_challenges(
 id uuid primary key, site_id uuid not null references public.standalone_ticket_sites(id),
 recipient_key text not null, code_digest text not null,
 created_at timestamptz not null default now(), expires_at timestamptz not null,
 delivery_accepted boolean not null default false,
 attempts smallint not null default 0 check(attempts between 0 and 5),
 session_digest text unique, verified_until timestamptz, consumed_at timestamptz
);
create index standalone_otp_recipient_time on public.standalone_otp_challenges(recipient_key,created_at desc);
create index standalone_otp_site_time on public.standalone_otp_challenges(site_id,created_at desc);
create table public.standalone_qr_tickets(
 id uuid primary key default gen_random_uuid(),
 reference text not null unique default ('ST-'||upper(replace(gen_random_uuid()::text,'-',''))),
 site_id uuid not null references public.standalone_ticket_sites(id),
 verification_id uuid not null unique references public.standalone_otp_challenges(id),
 request_digest text not null,
 service text not null, issue text not null check(length(btrim(issue)) between 1 and 700),
 photo_jpeg bytea not null check(octet_length(photo_jpeg) between 1 and 1500000),
 status text not null default 'Open' check(status in ('Open','In Progress','Closed')),
 created_at timestamptz not null default now()
);
alter table public.standalone_otp_challenges enable row level security;
alter table public.standalone_qr_tickets enable row level security;
revoke all on public.standalone_otp_challenges,public.standalone_qr_tickets from public,anon,authenticated;
grant select,insert,update on public.standalone_otp_challenges to service_role;
grant select,insert on public.standalone_qr_tickets to service_role;

create function public.standalone_issue_otp(
 p_id uuid,p_site uuid,p_phone text,p_recipient text,p_code text
) returns boolean language plpgsql security invoker set search_path=public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('site:'||p_site::text,0));
  perform pg_advisory_xact_lock(hashtextextended('recipient:'||p_recipient,0));
  if not exists(select 1 from standalone_ticket_sites where id=p_site and client_whatsapp_e164=p_phone) then return false; end if;
  if exists(select 1 from standalone_otp_challenges where (site_id=p_site or recipient_key=p_recipient) and created_at>now()-interval '45 seconds') then return false; end if;
  if (select count(*) from standalone_otp_challenges where recipient_key=p_recipient and created_at>now()-interval '24 hours')>=10 then return false; end if;
  update standalone_otp_challenges set expires_at=now() where site_id=p_site and expires_at>now() and session_digest is null;
  insert into standalone_otp_challenges(id,site_id,recipient_key,code_digest,expires_at) values(p_id,p_site,p_recipient,p_code,now()+interval '5 minutes');
  return true;
end $$;

create function public.standalone_verify_otp(p_site uuid,p_id uuid,p_recipient text,p_code text,p_session text)
 returns boolean language plpgsql security invoker set search_path=public as $$
declare c standalone_otp_challenges%rowtype;
begin
 select * into c from standalone_otp_challenges where id=p_id and site_id=p_site for update;
 if not found or c.recipient_key<>p_recipient or c.expires_at<=now() or not c.delivery_accepted or c.session_digest is not null or c.attempts>=5 then return false; end if;
 if c.code_digest<>p_code then
   update standalone_otp_challenges set attempts=attempts+1 where id=c.id;
   return false;
 end if;
 update standalone_otp_challenges set session_digest=p_session,verified_until=now()+interval '15 minutes' where id=c.id;
 return true;
end $$;

create function public.standalone_submit_ticket(p_site uuid,p_recipient text,p_session text,p_digest text,p_service text,p_issue text,p_photo text)
 returns text language plpgsql security invoker set search_path=public as $$
declare c standalone_otp_challenges%rowtype; prior standalone_qr_tickets%rowtype; out_ref text;
begin
 select * into c from standalone_otp_challenges where site_id=p_site and session_digest=p_session for update;
 if not found or c.recipient_key<>p_recipient or c.verified_until is null or c.verified_until<=now() then return null; end if;
 if c.consumed_at is not null then
   select * into prior from standalone_qr_tickets where verification_id=c.id;
   if prior.request_digest=p_digest then return prior.reference; end if;
   return null;
 end if;
 if not exists(select 1 from standalone_ticket_sites where id=p_site and p_service=any(services)) then return null; end if;
 insert into standalone_qr_tickets(site_id,verification_id,request_digest,service,issue,photo_jpeg)
   values(p_site,c.id,p_digest,p_service,p_issue,decode(p_photo,'base64')) returning reference into out_ref;
 update standalone_otp_challenges set consumed_at=now() where id=c.id;
 return out_ref;
end $$;

revoke all on function public.standalone_issue_otp(uuid,uuid,text,text,text),public.standalone_verify_otp(uuid,uuid,text,text,text),public.standalone_submit_ticket(uuid,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.standalone_issue_otp(uuid,uuid,text,text,text),public.standalone_verify_otp(uuid,uuid,text,text,text),public.standalone_submit_ticket(uuid,text,text,text,text,text,text) to service_role;
commit;
