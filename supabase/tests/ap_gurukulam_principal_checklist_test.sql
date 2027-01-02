do $$ begin
 if has_function_privilege('anon','public.gurukulam_principal_checklist(uuid,text,jsonb)','execute') or
 has_function_privilege('authenticated','public.gurukulam_principal_checklist(uuid,text,jsonb)','execute') or
 has_table_privilege('authenticated','gurukulam.principal_daily_checklists','select') or
 has_table_privilege('service_role','gurukulam.principal_daily_checklists','update') then raise exception 'ACL invalid'; end if;
end $$;
set role service_role;
do $$
declare
 a uuid:='00000000-0000-4000-8000-000000000001';
 b uuid:='00000000-0000-4000-8000-000000000002';
 demo uuid:='00000000-0000-4000-8000-000000000003';
 req uuid:='50000000-0000-4000-8000-000000000001';
 r jsonb;
 payload jsonb;
 answers jsonb;
 ticket uuid;
begin
 r:=public.gurukulam_principal_checklist(a,'list','{}');
 if (r->>'submitted')::boolean or (r->>'satisfied')::int<>0 or jsonb_array_length(r->'points')<>20 or jsonb_array_length(r->'periodic')<>4 then raise exception 'Initial checklist incorrect %',r;end if;
 begin perform public.gurukulam_principal_checklist(a,'submit',jsonb_build_object('request_id',req,'answers','[true]'::jsonb));raise exception 'Incomplete accepted';exception when sqlstate 'PT400' then null;end;
 select jsonb_agg(i not in (1,7) order by i) into answers from generate_series(1,20) i;
 payload:=jsonb_build_object('request_id',req,'answers',answers);
 r:=public.gurukulam_principal_checklist(a,'submit',payload);
 if not (r->>'submitted')::boolean or (r->>'satisfied')::int<>18 or (select count(*) from gurukulam.tickets where school_code='A')<>2 or (select count(*) from gurukulam.assignment_alerts)<>2 then raise exception 'Atomic linked tickets missing %',r;end if;
 r:=public.gurukulam_principal_checklist(a,'submit',payload);
 if (select count(*) from gurukulam.tickets where school_code='A')<>2 then raise exception 'Retry duplicate tickets';end if;
 begin perform public.gurukulam_principal_checklist(a,'submit',payload||jsonb_build_object('answers',answers||'true'::jsonb));raise exception 'Invalid checklist accepted';exception when sqlstate 'PT400' then null;end;
 begin perform public.gurukulam_principal_checklist(a,'submit',payload||jsonb_build_object('request_id','50000000-0000-4000-8000-000000000002'));raise exception 'Overwrote checklist';exception when sqlstate 'PT409' then null;end;
 ticket:=(r->'points'->0->>'ticket_id')::uuid;
 begin perform public.gurukulam_principal_checklist(a,'confirm',jsonb_build_object('ticket_id',ticket));raise exception 'Early confirmation accepted';exception when sqlstate 'PT409' then null;end;
 update gurukulam.tickets set status='closed',after_photo=decode('aa','hex'),closed_at=now() where id=ticket;
 begin perform public.gurukulam_principal_checklist(b,'confirm',jsonb_build_object('ticket_id',ticket));raise exception 'Cross-school verification accepted';exception when sqlstate 'PT409' then null;end;
 r:=public.gurukulam_principal_checklist(a,'list','{}');
 if (r->>'satisfied')::int<>18 then raise exception 'FO closure counted before Principal review';end if;
 r:=public.gurukulam_principal_checklist(a,'confirm',jsonb_build_object('ticket_id',ticket));
 if (r->>'satisfied')::int<>19 or r->'points'->0->'original_answer'<>'false'::jsonb then raise exception 'Verification or original answer invalid %',r;end if;
 r:=public.gurukulam_principal_checklist(b,'list','{}');
 if (r->>'submitted')::boolean or (r->>'satisfied')::int<>0 or r->'points'->0->'ticket_id'<>'null'::jsonb then raise exception 'School isolation failed';end if;
 r:=public.gurukulam_principal_checklist(b,'submit',payload);
 if (select count(*) from gurukulam.tickets where school_code='B' and routing_issue='missing_fo' and assignee_id is null)<>2 or (select count(*) from gurukulam.assignment_alerts)<>2 then raise exception 'Unassigned exception routing wrong';end if;
 r:=public.gurukulam_principal_checklist(a,'periodic','{"request_id":"60000000-0000-4000-8000-000000000001","code":"garden"}');
 r:=public.gurukulam_principal_checklist(a,'periodic','{"request_id":"60000000-0000-4000-8000-000000000001","code":"garden"}');
 if (select count(*) from gurukulam.principal_periodic_events)<>1 or not exists(select 1 from jsonb_array_elements(r->'periodic') p where p->>'code'='garden' and p->>'next_due' is not null) then raise exception 'Periodic date or retry invalid';end if;
 begin perform public.gurukulam_principal_checklist(demo,'list','{}');raise exception 'Demo accepted';exception when sqlstate 'PT403' then null;end;
 begin perform public.gurukulam_principal_checklist(a,'list','{"school_code":"B"}');raise exception 'Caller scope accepted';exception when sqlstate 'PT400' then null;end;
end $$;
reset role;
