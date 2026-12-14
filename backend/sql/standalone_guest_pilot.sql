begin;
alter table public.standalone_qr_tickets alter column verification_id drop not null,
 add column guest_request_id uuid,
 add constraint standalone_intake_source_check check (num_nonnulls(verification_id,guest_request_id)=1),
 add constraint standalone_guest_request_unique unique (site_id,guest_request_id);
create function public.standalone_submit_guest_ticket(p_site uuid,p_request uuid,p_digest text,p_service text,p_issue text,p_photo text)
 returns text language plpgsql security invoker set search_path='' as $$
declare prior public.standalone_qr_tickets%rowtype; out_ref text;
begin
 perform pg_advisory_xact_lock(hashtextextended('standalone_guest:'||p_site::text,0));
 select * into prior from public.standalone_qr_tickets where site_id=p_site and guest_request_id=p_request;
 if found then
   if prior.request_digest=p_digest then return prior.reference; else return 'conflict'; end if;
 end if;
 if not exists (select 1 from public.standalone_ticket_sites where id=p_site and p_service=any(services)) then return 'invalid'; end if;
 if (select count(*) from public.standalone_qr_tickets where site_id=p_site and guest_request_id is not null and created_at>now()-interval '1 minute')>=5
 or (select count(*) from public.standalone_qr_tickets where site_id=p_site and guest_request_id is not null and created_at>now()-interval '24 hours')>=50
 then return 'rate_limited'; end if;
 insert into public.standalone_qr_tickets(site_id,guest_request_id,request_digest,service,issue,photo_jpeg)
 values(p_site,p_request,p_digest,p_service,p_issue,decode(p_photo,'base64')) returning reference into out_ref;
 return out_ref;
end $$;
revoke all on function public.standalone_submit_guest_ticket(uuid,uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.standalone_submit_guest_ticket(uuid,uuid,text,text,text,text) to service_role;
commit;
