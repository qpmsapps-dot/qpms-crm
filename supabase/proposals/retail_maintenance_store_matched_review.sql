begin;
create table public.retail_maintenance_store_matched_status (
 reporting_state text not null check(reporting_state in ('TN','KN','KL','AP-1','AP-2','TG')),
 kind text not null default 'PM' check(kind='PM'),
 reported_on date not null,
 received_on date not null check(received_on>=reported_on),
 completed_tasks integer not null check(completed_tasks>=0),
 pending_tasks integer not null check(pending_tasks>=0),
 total_tasks integer not null check(total_tasks>0 and total_tasks=completed_tasks+pending_tasks),
 distinct_stores integer not null check(distinct_stores between 1 and total_tasks),
 reported_percentage numeric(5,2) not null check(reported_percentage=round(100.0*completed_tasks/total_tasks,2)),
 source_label text not null default 'Store-code matched PM · vendor unverified · not for billing' check(source_label='Store-code matched PM · vendor unverified · not for billing'),
 source_sha256 text not null check(source_sha256 ~ '^[a-f0-9]{64}$'),
 source_filename text not null check(length(source_filename) between 1 and 240),
 evidence jsonb not null,
 recorded_at timestamptz not null default now(),
 primary key(reporting_state,kind,reported_on)
);
alter table public.retail_maintenance_store_matched_status enable row level security;
revoke all on public.retail_maintenance_store_matched_status from public,anon,authenticated,service_role;
grant select on public.retail_maintenance_store_matched_status to service_role;
commit;