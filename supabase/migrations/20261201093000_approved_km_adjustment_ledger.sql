-- Approved KM adjustment ledger. Migration only; no reimbursement is posted.
begin;
create table if not exists public.fo_approved_km_adjustments (
  id uuid primary key default gen_random_uuid(),
  employee_code text not null check (length(trim(employee_code)) > 0),
  claim_month date not null,
  payment_month date not null,
  adjustment_km numeric(12,2) not null check (adjustment_km <> 0),
  input_source text not null default 'approved_manual_km'
    check (input_source = 'approved_manual_km'),
  rate_per_km numeric(12,2) not null check (rate_per_km >= 0),
  reason text not null check (length(trim(reason)) > 0),
  approval_reference text not null check (length(trim(approval_reference)) > 0),
  approved_by text,
  approved_at timestamptz,
  created_by text not null,
  created_at timestamptz not null default now(),
  status text not null default 'pending'
    check (status in ('pending','approved','rejected','reversed')),
  reversed_at timestamptz,
  reversed_by text,
  constraint fo_approved_km_month_start check (
    extract(day from claim_month) = 1 and extract(day from payment_month) = 1),
  constraint fo_approved_km_approval_state check (
    (status = 'approved' and approved_by is not null and approved_at is not null and reversed_at is null)
    or (status = 'reversed' and approved_by is not null and approved_at is not null and reversed_at is not null and reversed_by is not null)
    or (status in ('pending','rejected') and approved_at is null and reversed_at is null)),
  constraint fo_approved_km_unique_reference unique (employee_code, approval_reference)
);
create index if not exists fo_approved_km_payment_lookup
  on public.fo_approved_km_adjustments (employee_code, payment_month, status);
alter table public.fo_approved_km_adjustments enable row level security;
-- No browser policies. Access only via a separately reviewed, authorized backend.
revoke all on public.fo_approved_km_adjustments from public, anon, authenticated;
-- Supabase default ACLs can include TRIGGER, REFERENCES and MAINTAIN too.
revoke all on public.fo_approved_km_adjustments from service_role;
grant select on public.fo_approved_km_adjustments to service_role;
comment on table public.fo_approved_km_adjustments is
  'Approved manual KM is a valid financial input, separate from GPS measurements. Only approved rows contribute to payable totals; no direct browser access.';

alter table public.fo_approved_km_adjustments
  add column if not exists approval_authority uuid,
  add column if not exists rate_attendance_id uuid references public.fo_attendance(id),
  add column if not exists financial_impact numeric(14,2),
  add column if not exists reversal_of uuid unique references public.fo_approved_km_adjustments(id),
  add column if not exists before_state jsonb,
  add column if not exists after_state jsonb;
revoke insert, update, delete, truncate on public.fo_approved_km_adjustments from service_role;

create function public.fo_manual_km_immutable() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  raise exception using errcode='55000', message='km_adjustment_append_only';
end $$;
create trigger fo_manual_km_immutable before update or delete
on public.fo_approved_km_adjustments for each row execute function public.fo_manual_km_immutable();

-- Saved financial inputs only, never GPS estimates or a browser-supplied rate.
create function public.fo_manual_km_month(p_employee text, p_month date)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with saved as (
    select *,not(payable_km_allowed is false and not (
      coalesce(route_sync_status,'')='canonical_v2_incremental_persisted' and
      coalesce(metadata->>'shared_km_last_receipt','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')) is_payable,
      greatest(coalesce(total_approved_km,eligible_km,total_route_km,0),0) km
    from public.fo_attendance where upper(btrim(employee_code))=p_employee
      and attendance_date >= p_month and attendance_date < p_month + interval '1 month'
  ), base as (
    select coalesce(sum(case when is_payable then km else 0 end),0) km,
      coalesce(sum(case when not is_payable then 0
        -- Match the existing report policy using saved payable KM and rate.
        -- No GPS calculation or GPS verification is required for manual KM.
        when payable_km_allowed is true and km>0 and lower(travel_mode) in ('bike','own_vehicle','car')
          and coalesce(petrol_amount,0)<=0 and (
            lower(btrim(route_sync_status))='pending_canonical_end_day_recalculation'
            or metadata->'canonical_recalculation_pending'='true'::jsonb
            or lower(btrim(metadata->>'km_recalculation_status'))='pending')
        then round(km*(case when rate_per_km>0 then rate_per_km when lower(travel_mode)='car' then 8 else 4 end),2)
        else coalesce(petrol_amount,0) end),0) amount
    from saved
  ), recovery as (
    -- Applied incremental credits already live in attendance: never add twice.
    select coalesce(sum(km),0) km,coalesce(sum(amount),0) amount from (
      select approved_additional_km km,additional_amount amount from public.fo_october_km_recoveries
      where employee_code=p_employee and status='approved' and attendance_date>=p_month
        and attendance_date<p_month+interval '1 month'
      union all
      select added_km,amount from public.fo_km_incremental_credits
      where employee_code=p_employee and not applied_to_attendance and attendance_date>=p_month
        and attendance_date<p_month+interval '1 month'
    ) credits
  ), manual as (
    select coalesce(sum(adjustment_km),0) km, coalesce(sum(financial_impact),0) amount
    from public.fo_approved_km_adjustments where employee_code=p_employee
      and payment_month=p_month and status='approved'
  ) select jsonb_build_object('existingPayableKm',round(base.km+recovery.km,2),
    'approvedAdjustmentKm',round(manual.km,2),'payableKm',round(base.km+recovery.km+manual.km,2),
    'baseAmount',round(base.amount+recovery.amount,2),'adjustmentAmount',round(manual.amount,2),
    'payableAmount',round(base.amount+recovery.amount+manual.amount,2)) from base,recovery,manual;
$$;
revoke all on function public.fo_manual_km_month(text,date) from public,anon,authenticated;
grant execute on function public.fo_manual_km_month(text,date) to service_role;

create function public.rpc_submit_approved_km_adjustment(
  p_actor uuid, p_employee text, p_claim_month date, p_payment_month date,
  p_km numeric, p_reason text, p_reference text, p_authority uuid,
  p_rate_attendance uuid, p_reversal_of uuid default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  actor public.profiles%rowtype;
  authority public.profiles%rowtype;
  basis public.fo_attendance%rowtype;
  prior public.fo_approved_km_adjustments%rowtype;
  original public.fo_approved_km_adjustments%rowtype;
  result public.fo_approved_km_adjustments%rowtype;
  before_value jsonb;
  after_value jsonb;
  impact numeric;
  rate numeric;
  code text := upper(btrim(p_employee));
  reference text := btrim(p_reference);
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role',true),''),
    nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role','') <> 'service_role' then
    raise exception using errcode='42501',message='km_service_role_required';
  end if;
  select * into strict actor from public.profiles where auth_user_id=p_actor;
  select * into strict authority from public.profiles where auth_user_id=p_authority;
  -- Final approval is restricted to QPMSADMIN; delegated Retail admins are excluded.
  if actor.id is distinct from 'd40c2b3f-87f1-4c34-8798-cf9b0d9ca784'::uuid
    or actor.auth_user_id is distinct from '79cd196c-c6f3-404a-b22a-d4683afefa3f'::uuid
    or actor.employee_code is distinct from 'QPMSADMIN'
    or p_authority is distinct from p_actor
    or actor.is_active is not true or actor.web_access_enabled is false
    or lower(coalesce(actor.status,'')) in ('inactive','disabled','deactivated')
    or regexp_replace(upper(coalesce(actor.role,'')),'[^A-Z0-9]','','g') not in ('ADMIN','QPMSADMIN')
    or authority.is_active is not true or authority.web_access_enabled is false
    or lower(coalesce(authority.status,'')) in ('inactive','disabled','deactivated')
    or regexp_replace(upper(coalesce(authority.role,'')),'[^A-Z0-9]','','g') not in ('ADMIN','QPMSADMIN')
    or nullif(code,'') is null or code in (upper(btrim(actor.employee_code)),upper(btrim(authority.employee_code)))
    or exists(select 1 from public.profiles where upper(btrim(employee_code))=code
       and auth_user_id in (p_actor,p_authority)) then
    raise exception using errcode='42501',message='km_adjustment_forbidden';
  end if;
  if p_claim_month is null or p_payment_month is null or extract(day from p_claim_month)<>1
    or extract(day from p_payment_month)<>1 or p_claim_month>p_payment_month
    or p_km is null or p_km::text in ('NaN','Infinity','-Infinity') or p_km=0
    or abs(p_km)>9999999999 or p_km<>round(p_km,2)
    or nullif(btrim(p_reason),'') is null or length(p_reason)>2000
    or nullif(reference,'') is null or length(reference)>200 then
    raise exception using errcode='22023',message='km_adjustment_invalid';
  end if;
  -- Serialize approvals for this employee/payment month without locking
  -- unrelated attendance rows. Lock employee rows before the advisory lock
  -- to match the attendance UPDATE -> preservation-trigger lock order.
  -- The AFTER attendance guard serializes new rows on this month key too,
  -- then checks the committed ledger before allowing their transaction.
  perform 1 from public.fo_attendance
    where upper(btrim(employee_code))=code
      and attendance_date>=p_payment_month
      and attendance_date<p_payment_month+interval '1 month'
    order by id for share;
  perform pg_advisory_xact_lock(hashtextextended(code||':'||p_payment_month::text,0));
  -- Serialize with settlement writers, including inserts for an empty month.
  lock table public.fo_monthly_travel_settlements in share row exclusive mode;
  select * into prior from public.fo_approved_km_adjustments
    where employee_code=code and approval_reference=reference;
  if found then
    if prior.claim_month is distinct from p_claim_month or prior.payment_month is distinct from p_payment_month
      or prior.adjustment_km is distinct from p_km or prior.reason is distinct from btrim(p_reason)
      or prior.approval_authority is distinct from p_authority or prior.created_by is distinct from p_actor::text
      or prior.rate_attendance_id is distinct from p_rate_attendance or prior.reversal_of is distinct from p_reversal_of then
      raise exception using errcode='23505',message='km_adjustment_reference_conflict';
    end if;
    return jsonb_build_object('ok',true,'idempotentReplay',true,'adjustment',to_jsonb(prior),'totals',prior.after_state);
  end if;
  if exists(select 1 from public.fo_monthly_travel_settlements where upper(btrim(employee_code))=code
      and period_start < (p_payment_month+interval '1 month')::date and period_end>=p_payment_month) then
    raise exception using errcode='55000',message='km_payment_month_settled';
  end if;
  select * into strict basis from public.fo_attendance where id=p_rate_attendance for share;
  if upper(btrim(basis.employee_code)) is distinct from code
    or basis.attendance_date<p_claim_month or basis.attendance_date>=p_claim_month+interval '1 month'
    or basis.payable_km_allowed is not true or lower(basis.travel_mode) not in ('bike','own_vehicle','car')
    or basis.rate_per_km is null or basis.rate_per_km<=0 or basis.rate_per_km::text in ('NaN','Infinity','-Infinity')
    or basis.rate_per_km<>round(basis.rate_per_km,2) or basis.logout_time is null then
    raise exception using errcode='22023',message='km_approved_rate_unavailable';
  end if;
  rate := basis.rate_per_km;
  perform 1 from public.fo_attendance where upper(btrim(employee_code))=code
    and attendance_date>=p_payment_month and attendance_date<p_payment_month+interval '1 month' for share;
  if exists(select 1 from public.fo_attendance where upper(btrim(employee_code))=code
    and attendance_date>=p_payment_month and attendance_date<p_payment_month+interval '1 month'
    and payable_km_allowed is distinct from false and (petrol_amount is null or petrol_amount<0)) then
    raise exception using errcode='55000',message='km_saved_financial_baseline_unavailable';
  end if;
  before_value := public.fo_manual_km_month(code,p_payment_month);
  impact := round(p_km*rate,2);
  if p_reversal_of is not null then
    select * into strict original from public.fo_approved_km_adjustments where id=p_reversal_of for share;
    if original.employee_code<>code or original.status<>'approved' or original.reversal_of is not null
      or original.claim_month<>p_claim_month or original.adjustment_km<>-p_km
      or original.rate_attendance_id<>p_rate_attendance
      or exists(select 1 from public.fo_approved_km_adjustments where reversal_of=p_reversal_of) then
      raise exception using errcode='22023',message='km_reversal_invalid';
    end if;
    rate := original.rate_per_km;
    impact := -original.financial_impact;
  end if;
  if (before_value->>'payableKm')::numeric+p_km<0
    or (before_value->>'payableAmount')::numeric+impact<0 then
    raise exception using errcode='22023',message='km_deduction_exceeds_payable';
  end if;
  after_value := before_value || jsonb_build_object(
    'approvedAdjustmentKm',(before_value->>'approvedAdjustmentKm')::numeric+p_km,
    'adjustmentAmount',(before_value->>'adjustmentAmount')::numeric+impact,
    'payableKm',(before_value->>'payableKm')::numeric+p_km,
    'payableAmount',(before_value->>'payableAmount')::numeric+impact);
  insert into public.fo_approved_km_adjustments(employee_code,claim_month,payment_month,
    adjustment_km,rate_per_km,reason,approval_reference,approved_by,approved_at,created_by,status,
    approval_authority,rate_attendance_id,financial_impact,reversal_of,before_state,after_state)
    values(code,p_claim_month,p_payment_month,p_km,rate,btrim(p_reason),reference,
      p_actor::text,now(),p_actor::text,'approved',p_authority,p_rate_attendance,impact,
      p_reversal_of,before_value,after_value) returning * into result;
  return jsonb_build_object('ok',true,'idempotentReplay',false,'adjustment',to_jsonb(result),'totals',after_value);
end $$;
revoke all on function public.rpc_submit_approved_km_adjustment(uuid,text,date,date,numeric,text,text,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.rpc_submit_approved_km_adjustment(uuid,text,date,date,numeric,text,text,uuid,uuid,uuid) to service_role;
revoke all on function public.fo_manual_km_immutable() from public,anon,authenticated;

-- The ledger is separate from canonical GPS calculation. Allow ordinary GPS
-- evidence updates; reject only a financial change that would overdraw a month.
create function public.fo_manual_km_preserve_payable() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  old_code text; old_month date; new_code text; new_month date;
  affected record; totals jsonb;
begin
  -- GPS-only evidence changes do not change the saved financial baseline.
  if tg_op='UPDATE' and
    (new.employee_code,new.attendance_date,new.total_approved_km,new.eligible_km,new.total_route_km,
     new.petrol_amount,new.payable_km_allowed,new.rate_per_km,new.travel_mode,new.route_sync_status,
     new.metadata->>'shared_km_last_receipt',new.metadata->'canonical_recalculation_pending',new.metadata->>'km_recalculation_status')
    is not distinct from
    (old.employee_code,old.attendance_date,old.total_approved_km,old.eligible_km,old.total_route_km,
     old.petrol_amount,old.payable_km_allowed,old.rate_per_km,old.travel_mode,old.route_sync_status,
     old.metadata->>'shared_km_last_receipt',old.metadata->'canonical_recalculation_pending',old.metadata->>'km_recalculation_status') then
    return new;
  end if;
  if tg_op<>'INSERT' then
    old_code:=upper(btrim(old.employee_code)); old_month:=date_trunc('month',old.attendance_date)::date;
  end if;
  if tg_op<>'DELETE' then
    new_code:=upper(btrim(new.employee_code)); new_month:=date_trunc('month',new.attendance_date)::date;
  end if;
  for affected in
    select distinct v.code,v.month from (values(old_code,old_month),(new_code,new_month)) v(code,month)
    where v.code is not null and v.month is not null order by v.code,v.month
  loop
    -- Lock before checking for receipts: a first approval may still be uncommitted.
    -- Only this employee/month key is held, never the attendance table.
    perform pg_advisory_xact_lock(hashtextextended(affected.code||':'||affected.month::text,0));
    if exists(select 1 from public.fo_approved_km_adjustments where employee_code=affected.code
      and payment_month=affected.month and status='approved') then
      totals:=public.fo_manual_km_month(affected.code,affected.month);
      if (totals->>'payableKm')::numeric<0 or (totals->>'payableAmount')::numeric<0 then
        raise exception using errcode='55000',message='km_manual_adjustment_baseline_protected';
      end if;
    end if;
  end loop;
  return case when tg_op='DELETE' then old else new end;
end $$;
create trigger zz_manual_km_preserve_payable after insert or update or delete on public.fo_attendance
for each row execute function public.fo_manual_km_preserve_payable();
revoke all on function public.fo_manual_km_preserve_payable() from public,anon,authenticated;
commit;
