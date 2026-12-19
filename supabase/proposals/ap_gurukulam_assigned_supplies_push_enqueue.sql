-- Apply after the legacy monthly supplies and client review functions exist.
-- Only fresh, assigned, real-school shortages enqueue an alert in the same
-- transaction as ticket insertion. No backfill, demo push, or change to photo tickets.
do $supplies_push$
declare
  s regprocedure;
  d text;
  anchor text := $insert_end$      ) returning id into linked_ticket;$insert_end$;
  enqueue text;
  rule text;
begin
  foreach s in array array[
    'public.gurukulam_client_review(text,text,text,text,text,jsonb)'::regprocedure,
    'public.gurukulam_requester_supplies(text,text,text,date,text)'::regprocedure
  ] loop
    d := pg_get_functiondef(s);
    rule := case when s = 'public.gurukulam_client_review(text,text,text,text,text,jsonb)'::regprocedure
      then $rule$NOT v_demo AND v_school <> 'MAPLE-GROVE-DEMO'$rule$
      else $rule$pilot_school <> 'MAPLE-GROVE-DEMO'$rule$ end;
    enqueue := chr(10) || format($enqueue$      IF %s AND route.assignee_id IS NOT NULL THEN
        INSERT INTO gurukulam.assignment_alerts (ticket_id, profile_id)
        VALUES (linked_ticket, route.assignee_id);
      END IF;$enqueue$, rule);
    if strpos(d, anchor || enqueue) > 0 then continue; end if;
    if length(d) - length(replace(d, anchor, '')) <> length(anchor)
      or strpos(d, $shortage$if decision = 'not_received' and linked_ticket is null then$shortage$) = 0
      or strpos(d, 'gurukulam.assignment_alerts') > 0 then
      raise exception 'Unexpected supplies function definition: %', s;
    end if;
    execute replace(d, anchor, anchor || enqueue);
  end loop;
end
$supplies_push$;
