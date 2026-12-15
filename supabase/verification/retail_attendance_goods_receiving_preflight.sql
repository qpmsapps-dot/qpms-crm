-- Read-only. All four matches must be true on the target before applying the proposal.
with expected(signature, fingerprint) as (values
 ('public.rpc_commit_retail_attendance_upload(uuid,uuid,boolean,text,text)', '4fd7c98e98d611c06766e2d3ef91647d'),
 ('public.rpc_retail_attendance_report_source(uuid[],date,date)', 'd20e97bba10867442f406f899a34269a'),
 ('public.rpc_retail_mis_attendance_commit(uuid,uuid,boolean,text,text)', '4af37d79aff6ca4ca6fa62af4ec74511'),
 ('public.rpc_retail_mis_report(uuid,text,date,date,text)', 'b2bfc436d86bf4718640d20c026943a3')
)
select signature, md5(pg_get_functiondef(to_regprocedure(signature))) is not distinct from fingerprint as matches
from expected;
