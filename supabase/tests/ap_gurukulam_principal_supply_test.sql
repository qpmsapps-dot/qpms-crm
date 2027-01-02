-- Run after the exact additive proposal against the disposable fixture.
insert into gurukulam.principal_app_access(auth_user_id,school_code,registered_mobile,active,activated_at) values
 ('00000000-0000-4000-8000-000000000001','A','+919876000001',true,now()),
 ('00000000-0000-4000-8000-000000000002','B','+919876000002',true,now()),
 ('00000000-0000-4000-8000-000000000003','MAPLE-GROVE-DEMO','+919876000003',true,now());
insert into gurukulam.principal_supply_requirements(school_code,category,month,item_code,item_name,unit,catalog_code,required_qty)
select 'A','consumable',date_trunc('month',statement_timestamp() at time zone 'Asia/Kolkata')::date,
 code,name,unit,code,10 from gurukulam.principal_consumable_catalog;
insert into gurukulam.principal_supply_requirements(id,school_code,category,item_code,item_name,unit,required_qty)
 values('10000000-0000-4000-8000-000000000001','B','one_time','synthetic','Synthetic item','pc',2);
insert into gurukulam.principal_manpower_requirements(school_code,month,required) values
 ('A',date_trunc('month',statement_timestamp() at time zone 'Asia/Kolkata')::date,5);

-- No direct reads/execute by less-trusted roles and no direct requirement/binding writes by service.
do $$
begin
 if has_table_privilege('anon','gurukulam.principal_supply_receipts','select') or
    has_table_privilege('authenticated','gurukulam.principal_supply_requirements','select') or
    has_function_privilege('authenticated','public.gurukulam_principal_supply(uuid,text,jsonb)','execute') or
    has_function_privilege('anon','gurukulam.principal_app_school(uuid)','execute') or
    has_table_privilege('service_role','gurukulam.principal_app_access','update') or
    has_table_privilege('service_role','gurukulam.principal_supply_requirements','insert') then raise exception 'ACL regression'; end if;
end $$;
set role service_role;
do $$
declare
 a uuid := '00000000-0000-4000-8000-000000000001';
 b uuid := '00000000-0000-4000-8000-000000000002';
 demo uuid := '00000000-0000-4000-8000-000000000003';
 r jsonb;
 q uuid;
 req uuid := '20000000-0000-4000-8000-000000000001';
 old_month text := to_char((statement_timestamp() at time zone 'Asia/Kolkata') - interval '1 month','YYYY-MM');
 payload jsonb;
begin
 r:=public.gurukulam_principal_supply(a,'list','{}');
 if (r->>'consumables_configured')::int<>15 or (r->>'consumables_score')::numeric<>0 or r->'one_time_required'<>'null'::jsonb
    or r->'manpower'->'deployed'<>'null'::jsonb then raise exception 'Initial scope or missing data invalid: %',r; end if;
 r:=public.gurukulam_principal_supply(b,'list','{}');
 if r->>'school_code'<>'B' or (r->>'one_time_required')::int<>1 or r->'consumables_score'<>'null'::jsonb or
    r->'manpower'<>'null'::jsonb then raise exception 'School isolation invalid: %',r; end if;
 q:=(select (i->>'id')::uuid from jsonb_array_elements(public.gurukulam_principal_supply(a,'list','{}')->'items') i where i->>'item_code'='bathroom_cleaner');
 payload:=jsonb_build_object('requirement_id',q,'request_id',req,'quantity',5);
 r:=public.gurukulam_principal_supply(a,'receive',payload);
 if (r->>'consumables_score')::numeric<>0.5 then raise exception 'Half supply score invalid: %',r; end if;
 r:=public.gurukulam_principal_supply(a,'receive',payload);
 if (r->>'consumables_score')::numeric<>0.5 then raise exception 'Retry double counted'; end if;
 begin perform public.gurukulam_principal_supply(a,'receive',payload||'{"quantity":6}'); raise exception 'Conflicting retry accepted'; exception when sqlstate 'PT409' then null; end;
 begin perform public.gurukulam_principal_supply(b,'receive',payload); raise exception 'Cross-school receipt accepted'; exception when sqlstate 'PT404' then null; end;
 begin perform public.gurukulam_principal_supply(a,'list','{"school_code":"B"}'); raise exception 'Caller supplied school accepted'; exception when sqlstate 'PT400' then null; end;
 r:=public.gurukulam_principal_supply(a,'receive',payload||'{"request_id":"20000000-0000-4000-8000-000000000002","quantity":10}');
 if (r->>'consumables_score')::numeric<>1 then raise exception 'Normalized score not capped'; end if;
 if not exists(select 1 from jsonb_array_elements(r->'items') i where i->>'item_code'='bathroom_cleaner' and (i->>'provided')::numeric=15 and (i->>'balance')::numeric=0 and jsonb_array_length(i->'history')=2)
 then raise exception 'Receipt history or oversupply invalid'; end if;
 r:=public.gurukulam_principal_supply(a,'manpower','{"request_id":"30000000-0000-4000-8000-000000000001","deployed":4}');
 if (r->'manpower'->>'vacancy')::int<>1 then raise exception 'Vacancy incorrect'; end if;
 r:=public.gurukulam_principal_supply(a,'manpower','{"request_id":"30000000-0000-4000-8000-000000000002","deployed":5}');
 if (r->'manpower'->>'vacancy')::int<>0 or jsonb_array_length(r->'manpower'->'history')<>2 then raise exception 'Replacement snapshot incorrect'; end if;
 r:=public.gurukulam_principal_supply(a,'manpower','{"request_id":"30000000-0000-4000-8000-000000000001","deployed":4}');
 if (r->'manpower'->>'deployed')::int<>5 then raise exception 'Historical retry overwrote newer count'; end if;
 begin perform public.gurukulam_principal_supply(a,'manpower',jsonb_build_object('month',old_month,'request_id',req,'deployed',4)); raise exception 'Past month mutation accepted'; exception when sqlstate 'PT409' then null; end;
 begin perform public.gurukulam_principal_supply(demo,'list','{}'); raise exception 'Demo accepted in production app'; exception when sqlstate 'PT403' then null; end;
 begin perform public.gurukulam_principal_supply(null,'list','{}'); raise exception 'Missing identity accepted'; exception when sqlstate 'PT403' then null; end;
 r:=public.gurukulam_principal_supply(a,'list',jsonb_build_object('month',old_month));
 if r->'consumables_score'<>'null'::jsonb or r->'manpower'<>'null'::jsonb then raise exception 'Prior month mixed with current'; end if;
end $$;
reset role;
insert into public.profiles values ('40000000-0000-4000-8000-000000000001',null,'9876000001');
set role service_role;
do $$ begin
 begin perform public.gurukulam_principal_supply('00000000-0000-4000-8000-000000000001','list','{}'); raise exception 'Staff overlap not denied'; exception when sqlstate 'PT403' then null; end;
end $$;
reset role;
