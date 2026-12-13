-- Staging proposal. Apply after standalone_qr_tickets_staging.sql.
begin;
alter table public.standalone_qr_tickets
 add column accepted_at timestamptz,
 add column accepted_by uuid references public.profiles(id),
 add column closed_at timestamptz,
 add column closed_by uuid references public.profiles(id),
 add column resolution text check(length(btrim(resolution)) between 1 and 500),
 add column after_photo_jpeg bytea check(octet_length(after_photo_jpeg) between 1 and 1500000),
 add column close_digest text;
alter table public.standalone_qr_tickets
 add constraint standalone_ticket_transition_fields check (
   (status='Open' and accepted_at is null and accepted_by is null and closed_at is null and closed_by is null and resolution is null and after_photo_jpeg is null and close_digest is null)
   or (status='In Progress' and accepted_at is not null and accepted_by is not null and closed_at is null and closed_by is null and resolution is null and after_photo_jpeg is null and close_digest is null)
   or (status='Closed' and accepted_at is not null and accepted_by is not null and closed_at is not null and closed_by is not null and resolution is not null and after_photo_jpeg is not null and close_digest ~ '^[0-9a-f]{64}$' and close_digest is not null)
 );
create index standalone_qr_tickets_site_recency on public.standalone_qr_tickets(site_id, created_at desc, id desc);
create index standalone_ticket_sites_fo on public.standalone_ticket_sites(fo_profile_id);
create index standalone_ticket_sites_ops on public.standalone_ticket_sites(ops_profile_id);

create function public.standalone_actor_sites(p_actor uuid)
 returns table(site_id uuid,site_name text,branch text,can_update boolean)
 language sql stable security invoker set search_path='' as $$
 select s.id,s.name,s.branch,p.role='FO'
 from public.profiles p join public.standalone_ticket_sites s
 on ((p.role='FO' and s.fo_profile_id=p.id) or (p.role='Operations Manager' and s.ops_profile_id=p.id))
 where p.id=p_actor and p.auth_user_id is not null and p.is_active and lower(btrim(p.status))='active'
   and p.business='Standalone' and p.state='TN' and s.state=p.state
$$;

create function public.standalone_list_assigned_tickets(p_actor uuid,p_status text,p_limit int,p_before_at timestamptz,p_before_id uuid)
 returns table(id uuid,reference text,site_id uuid,site_name text,branch text,service text,issue text,status text,
 created_at timestamptz,accepted_at timestamptz,closed_at timestamptz,resolution text,has_after_photo boolean,can_update boolean)
 language sql stable security invoker set search_path='' as $$
 select t.id,t.reference,t.site_id,s.site_name,s.branch,t.service,t.issue,t.status,t.created_at,t.accepted_at,t.closed_at,
 t.resolution,t.after_photo_jpeg is not null,s.can_update
 from public.standalone_actor_sites(p_actor) s join public.standalone_qr_tickets t on t.site_id=s.site_id
 where (p_status is null or t.status=p_status)
   and ((p_before_at is null and p_before_id is null) or (t.created_at,t.id)<(p_before_at,p_before_id))
 order by t.created_at desc,t.id desc
 limit greatest(1,least(coalesce(p_limit,25),50))
$$;

create function public.standalone_assigned_ticket_photo(p_actor uuid,p_ticket uuid,p_after boolean)
 returns text language sql stable security invoker set search_path='' as $$
 select encode(case when p_after then t.after_photo_jpeg else t.photo_jpeg end,'base64')
 from public.standalone_actor_sites(p_actor) s join public.standalone_qr_tickets t on t.site_id=s.site_id where t.id=p_ticket
$$;

create function public.standalone_assigned_ticket_state(p_actor uuid,p_ticket uuid)
 returns text language sql stable security invoker set search_path='' as $$
 select t.status from public.standalone_actor_sites(p_actor) s
 join public.standalone_qr_tickets t on t.site_id=s.site_id where t.id=p_ticket and s.can_update
$$;

create function public.standalone_transition_ticket(p_actor uuid,p_ticket uuid,p_action text,p_resolution text,p_photo text,p_digest text)
 returns text language plpgsql security definer set search_path='' as $$
 declare curr text; old_digest text;
 begin
  -- Lock the current assignment and the ticket together so an assignment change
  -- cannot race the transition. Operations Managers have read-only access.
  select t.status,t.close_digest into curr,old_digest
   from public.standalone_qr_tickets t
   join public.standalone_ticket_sites s on s.id=t.site_id
   join public.profiles p on p.id=s.fo_profile_id
   where t.id=p_ticket and p.id=p_actor and p.auth_user_id is not null and p.is_active
    and lower(btrim(p.status))='active' and p.business='Standalone' and p.state='TN' and s.state=p.state and p.role='FO'
   for update of t for share of s,p;
  if not found then return null; end if;
  if p_action='accept' then
    if curr='In Progress' then return curr; end if;
    if curr<>'Open' then return 'conflict'; end if;
    update public.standalone_qr_tickets set status='In Progress',accepted_at=now(),accepted_by=p_actor where id=p_ticket;
    return 'In Progress';
  elsif p_action='close' then
    if curr='Closed' and old_digest=p_digest then return 'Closed'; end if;
    if curr<>'In Progress' then return 'conflict'; end if;
    if p_resolution is null or length(btrim(p_resolution)) not between 1 and 500
      or p_photo is null or length(p_photo) not between 4 and 2000000
      or p_digest is null or p_digest !~ '^[0-9a-f]{64}$' then return 'invalid'; end if;
    update public.standalone_qr_tickets set status='Closed',closed_at=now(),closed_by=p_actor,
      resolution=btrim(p_resolution),after_photo_jpeg=decode(p_photo,'base64'),close_digest=p_digest where id=p_ticket;
    return 'Closed';
  end if;
  return 'invalid';
 end
$$;

-- The transition function is the only write path; service_role is not granted direct updates.
revoke all on function public.standalone_actor_sites(uuid),
 public.standalone_list_assigned_tickets(uuid,text,int,timestamptz,uuid), public.standalone_assigned_ticket_photo(uuid,uuid,boolean), public.standalone_assigned_ticket_state(uuid,uuid),
 public.standalone_transition_ticket(uuid,uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.standalone_actor_sites(uuid),
 public.standalone_list_assigned_tickets(uuid,text,int,timestamptz,uuid), public.standalone_assigned_ticket_photo(uuid,uuid,boolean), public.standalone_assigned_ticket_state(uuid,uuid),
 public.standalone_transition_ticket(uuid,uuid,text,text,text,text) to service_role;
commit;
