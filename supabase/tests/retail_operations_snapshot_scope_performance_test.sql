do $$ declare b record;
begin
 for b in select * from public.snapshot_baseline loop
  if b.result is distinct from public.rpc_retail_operations_snapshot(b.id,b.month)
  then raise exception 'Snapshot data differs for actor % month %',b.id,b.month;end if;
 end loop;
 -- Non-admitted COO and invalid report month remain denied.
 begin perform public.rpc_retail_operations_snapshot('20000000-0000-4000-8000-000000000004','2026-12-01');
 raise exception 'Unexpected unassigned COO access';exception when insufficient_privilege then null;end;
 begin perform public.rpc_retail_operations_snapshot('20000000-0000-4000-8000-000000000002','2026-12-08');
 raise exception 'Unexpected invalid month access';exception when invalid_parameter_value then null;end;
 if has_function_privilege('anon','public.rpc_retail_operations_snapshot(uuid,date)','execute')
 or has_function_privilege('authenticated','public.rpc_retail_operations_snapshot(uuid,date)','execute')
 or not has_function_privilege('service_role','public.rpc_retail_operations_snapshot(uuid,date)','execute')
 then raise exception 'Snapshot ACL regression';end if;
end $$;
