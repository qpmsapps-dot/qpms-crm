-- One-month bounded historical review through the existing ordinary worker.
-- Installation does not enqueue anything or change eligibility, pay or control flags.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
create function public.fo_queue_december_full_duty_reconciliation(p_attendances uuid[], p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare target uuid; a public.fo_attendance%rowtype; j public.fo_km_reconciliation_jobs%rowtype;
  c public.fo_km_automatic_control%rowtype; queued jsonb:='[]';
begin
  if session_user <> 'postgres' then raise exception 'km_full_queue_owner_required' using errcode='42501'; end if;
  if p_attendances is null or cardinality(p_attendances) not between 1 and 10
    or cardinality(p_attendances) <> (select count(distinct x) from unnest(p_attendances) x)
    or nullif(btrim(p_reason),'') is null or length(p_reason)>200
  then raise exception 'km_full_queue_bounded_distinct_batch_required'; end if;
  select * into strict c from public.fo_km_automatic_control where control_key='canonical_end_day' for share;
  perform 1 from public.fo_km_financial_control where control_key='canonical_v2' and not financial_writes_enabled for share;
  if not found or not c.enabled or c.canary is not null then raise exception 'km_full_queue_controls_held'; end if;
  for target in select x from unnest(p_attendances) x order by x loop
    perform pg_advisory_xact_lock(hashtextextended(target::text,0));
    select * into strict a from public.fo_attendance where id=target for update;
    if a.attendance_date not between date '2026-12-01' and date '2026-12-31'
      or a.attendance_date<c.effective_from or a.logout_time is null
      or not public.fo_km_automatic_eligible(a)
      or (a.payable_km_allowed is distinct from true and not exists(
        select 1 from public.fo_travel_legs l where l.attendance_id=a.id and l.travel_mode in('bike','car','own_vehicle')
          and l.payable_km_allowed is true and l.rate_per_km>0 and lower(l.status)='completed'
          and l.started_at>=a.login_time and l.ended_at<=a.logout_time and l.ended_at>l.started_at))
    then raise exception 'km_full_queue_date_or_eligibility'; end if;
    select * into j from public.fo_km_reconciliation_jobs where attendance_id=target for update;
    if found and (j.state not in ('posted','unchanged','failed') or (j.lease is not null and j.lease_until>clock_timestamp()))
    then raise exception 'km_full_queue_conflicting_job'; end if;
    if exists(select 1 from public.fo_km_policy_audit h cross join lateral jsonb_array_elements(h.detail->'queued') e
      where h.event='bounded_december_full_duty_reconciliation' and h.detail->>'reason'=btrim(p_reason)
        and e->>'attendance_id'=target::text)
    then raise exception 'km_full_queue_already_reviewed'; end if;
    insert into public.fo_km_reconciliation_jobs(attendance_id,trigger_source,not_before,final_leg_only)
      values(target,'manual_end_day',clock_timestamp()+interval '30 seconds',false)
    on conflict(attendance_id) do update set generation=fo_km_reconciliation_jobs.generation+1,
      trigger_source='manual_end_day',state='pending',attempts=0,not_before=excluded.not_before,
      lease=null,lease_until=null,claimed_generation=null,claimed_evidence_digest=null,last_error=null,
      final_leg_only=false,updated_at=clock_timestamp() returning * into j;
    insert into public.fo_km_job_provenance(attendance_id,generation,trigger_source,source_table,source_id)
      values(target,j.generation,'manual_end_day','fo_attendance',target)
    on conflict(attendance_id) do update set generation=excluded.generation,trigger_source=excluded.trigger_source,
      source_table=excluded.source_table,source_id=excluded.source_id,created_at=clock_timestamp();
    queued:=queued||jsonb_build_array(jsonb_build_object('attendance_id',target,'generation',j.generation));
  end loop;
  insert into public.fo_km_policy_audit(event,detail) values('bounded_december_full_duty_reconciliation',
    jsonb_build_object('reason',btrim(p_reason),'queued',queued,'session_user',session_user));
  return queued;
end $$;
revoke all on function public.fo_queue_december_full_duty_reconciliation(uuid[],text) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
