-- Approved KM adjustment ledger. Migration only; no reimbursement is posted.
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
grant select, insert, update on public.fo_approved_km_adjustments to service_role;
comment on table public.fo_approved_km_adjustments is
  'Approved manual KM is a valid financial input, separate from GPS measurements. Only approved rows contribute to payable totals; no direct browser access.';
