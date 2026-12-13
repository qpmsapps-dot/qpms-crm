-- Staging proposal only. Do not apply to production without approval.
begin;
create table if not exists public.standalone_ticket_sites (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 100),
  state text not null check (state = 'TN'),
  branch text not null check (length(btrim(branch)) between 1 and 80),
  services text[] not null check (cardinality(services) between 1 and 12),
  fo_profile_id uuid not null references public.profiles(id),
  ops_profile_id uuid not null references public.profiles(id),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  check (fo_profile_id <> ops_profile_id)
);
create unique index if not exists standalone_ticket_sites_location_unique
  on public.standalone_ticket_sites (state, lower(btrim(branch)), lower(btrim(name)));
alter table public.standalone_ticket_sites enable row level security;
revoke all on public.standalone_ticket_sites from public, anon, authenticated;
grant select,insert on public.standalone_ticket_sites to service_role;
commit;
