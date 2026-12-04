// Native PostgreSQL 17, loopback fixtures only. No production writes, SDK or dotenv.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {nativeThermographyPostgres} from './helpers/nativeThermographyPostgres.js';

const read = file => readFileSync(new URL(file,import.meta.url),'utf8').replaceAll('\r\n','\n');
const reviewed = read('./fixtures/cleaningPlanHkCanonicalBaseline.sql');
const proposal = read('../../supabase/proposals/retail_hk_mis_schedule_import_20261203.sql');
const rollback = read('../../supabase/proposals/retail_hk_mis_schedule_import_recovery_20261203.sql');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;

async function seed(pg) {
  await pg.db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema qpms_cleaning_plan; create schema qpms_release;
    create table qpms_release.test_admission (allowed boolean not null); insert into qpms_release.test_admission values(true);
    create function qpms_release.assert_mutation() returns void language plpgsql as $$begin
      if not (select allowed from qpms_release.test_admission) then raise exception using errcode='55000',message='Synthetic mutation fence closed'; end if;
    end$$;
    create function qpms_cleaning_plan.state(v text) returns text language sql immutable as $$select upper(trim(v))$$;
    create function public.retail_operations_today() returns date language sql as $$select date '2026-12-03'$$;
    create function public.retail_mis_cleaning_access(uuid,text,text) returns boolean language sql as $$select false$$;
    create function qpms_cleaning_plan.monthly_admin_access_v1(uuid) returns boolean language sql as $$select false$$;
    create function qpms_cleaning_plan.state_writer_access(uuid,text) returns boolean language sql as $$select false$$;
    create function public.retail_unified_owner(uuid,timestamptz) returns jsonb language sql as $$select '{}'::jsonb$$;
    create table public.profiles (id uuid primary key,auth_user_id uuid unique,employee_code text unique,role text,
      status text,is_active boolean,web_access_enabled boolean,business text,state text,metadata jsonb);
    create table public.retail_mis_assignments(profile_id uuid primary key,auth_user_id uuid unique,employee_code text,
      role text,states text[],active boolean);
    create table public.reliance_retail_store_master(id uuid primary key,store_code text,state text,status text,store_name text);
    create table public.client_deep_cleaning_schedules(id uuid primary key default gen_random_uuid(),
      retail_store_id uuid not null, scheduled_date date not null, assigned_fo_profile_id uuid,status text,
      source_type text,source_reference text,created_by_profile_id uuid,metadata jsonb,not_done_reason text,updated_at timestamptz,
      unique(retail_store_id,scheduled_date));
    create table public.client_deep_cleaning_submissions(id uuid primary key,schedule_id uuid);
    create table public.reliance_retail_management_audit(action text,entity_type text,entity_id uuid,actor_profile_id uuid,
      before_state jsonb,after_state jsonb,created_at timestamptz default now());
    insert into profiles values
      ('${id(1)}','${id(11)}','HK-AP','MIS_HK','ACTIVE',true,true,'Reliance Retail','TN','{}'),
      ('${id(2)}','${id(22)}','HK-AP1','MIS_HK','ACTIVE',true,true,'Reliance Retail','KL','{}'),
      ('${id(3)}','${id(33)}','MEPC','MIS_MEPC','ACTIVE',true,true,'Reliance Retail','AP-1','{}'),
      ('${id(4)}','${id(44)}','HK-TN','MIS_HK','ACTIVE',true,true,'Reliance Retail','TN','{}');
    insert into retail_mis_assignments values
      ('${id(1)}','${id(11)}','HK-AP','MIS_HK','{AP-1,AP-2}',true),
      ('${id(2)}','${id(22)}','HK-AP1','MIS_HK','{AP-1}',true),
      ('${id(3)}','${id(33)}','MEPC','MIS_MEPC','{AP-1,AP-2}',true),
      ('${id(4)}','${id(44)}','HK-TN','MIS_HK','{TN}',true);
    insert into reliance_retail_store_master values
      ('${id(10)}','0012','AP-1','Active','AP One'),
      ('${id(20)}','0034','AP-2','Active','AP Two'),
      ('${id(30)}','0056','KL','Active','Kerala'),
      ('${id(40)}','0078','PY','Active','Puducherry'),
      ('${id(50)}','0090','TN','Active','Tamil Nadu');
  `);
  await pg.db.exec(reviewed);
  await pg.db.exec('revoke all on function public.rpc_retail_cleaning_plan_v1(uuid,uuid,text,jsonb) from public; grant execute on function public.rpc_retail_cleaning_plan_v1(uuid,uuid,text,jsonb) to service_role');
}
const row = (STATE, STORE_CODE, SCHEDULE_DATE = '2026-12-07', extra={}) => ({STATE,STORE_CODE,SCHEDULE_DATE,REMARKS:'',...extra});
const ap1 = row('AP-1','0012'), ap2 = row('AP-2','0034');
const cap = async (s,a=1,b=11) => (await s.query('select public.rpc_retail_hk_mis_schedule_access_v1($1,$2) v',[id(a),id(b)])).rows[0].v;
const cmd = async (s,action,rows,opts={}) => (await s.query('select public.rpc_retail_hk_mis_cleaning_plan_v1($1,$2,$3,$4) v',[
  id(opts.actor ?? 1),id(opts.auth ?? 11),action,{month:'2026-12',request_id:id(opts.key ?? 100),rows},
])).rows[0].v;

test('native PostgreSQL HK schedule lane is atomic, scoped, replay-safe, isolated and reversible', {skip:process.env.RUN_HK_SCHEDULE_POSTGRES!=='true'}, async () => {
  const pg = await nativeThermographyPostgres();
  try {
    await seed(pg);
    assert.equal(Math.floor(Number((await pg.db.query("select current_setting('server_version_num') n")).rows[0].n)/10000),17);
    const snapshot = async () => (await pg.db.query(`select proname,proacl::text acl,md5(pg_get_functiondef(oid)) hash
      from pg_proc where oid in ('qpms_cleaning_plan.validate_row(uuid,jsonb)'::regprocedure,
      'public.rpc_retail_cleaning_plan_v1(uuid,uuid,text,jsonb)'::regprocedure) order by proname`)).rows;
    const before = await snapshot();
    await pg.db.exec(proposal);
    await pg.db.exec(proposal);
    assert.deepEqual(await snapshot(),before,'The existing canonical contract is deliberately untouched');
    const a=await pg.connect(true), b=await pg.connect(true);
    assert.equal(await cap(a),true);
    assert.equal(await cap(a,1,99),false);
    assert.equal(await cap(a,3,33),false);
    await assert.rejects(cmd(a,'preview',[ap1],{actor:3,auth:33}),/assigned HK MIS required/);
    await assert.rejects(cmd(a,'preview',[ap1],{auth:99}),/assigned HK MIS required/);
    for(const operation of ['correct','list','history','approve',null])await assert.rejects(cmd(a,operation,[ap1]),/Only HK monthly preview and import/);
    assert.equal((await cmd(a,'preview',[ap1,ap2])).valid,2);

    const onlyAp1={actor:2,auth:22,key:102};
    const limited=await cmd(a,'preview',[ap1,ap2,row('KL','0056'),row('KL','unknown')],onlyAp1);
    assert.equal(limited.valid,1);
    assert.deepEqual(limited.rows.slice(1).map(r=>r.errors),Array.from({length:3},()=>['UNKNOWN_OR_OUT_OF_SCOPE_STORE_CODE']));
    await assert.rejects(cmd(a,'import',[ap1,ap2],onlyAp1),/no rows imported/);
    assert.equal((await pg.db.query('select count(*)::int n from client_deep_cleaning_schedules')).rows[0].n,0);
    const validation=await cmd(a,'preview',[row('AP-1','0034'),row('AP-1','0012','2026-12-08',{FO_EMPLOYEE_CODE:'fake-fo'}),ap1,ap1]);
    assert.deepEqual(validation.rows.map(r=>r.errors),[['STATE_MISMATCH'],['HK_IMPORT_FO_ASSIGNMENT_NOT_AUTHORIZED'],[],['DUPLICATE_IN_FILE']]);
    assert.equal((await cmd(a,'preview',[row('PY','0078'),row('PY','0090')],{actor:4,auth:44})).valid,0);

    await pg.db.exec('update qpms_release.test_admission set allowed=false');
    assert.equal((await cmd(a,'preview',[ap1])).valid,1);
    await assert.rejects(cmd(a,'import',[ap1,ap2]),/mutation fence closed/);
    await pg.db.exec('update qpms_release.test_admission set allowed=true');

    const receipts = await Promise.all([cmd(a,'import',[ap1,ap2]),cmd(b,'import',[ap1,ap2])]);
    assert.deepEqual(receipts.map(r=>r.replayed).sort(),[false,true]);
    assert.equal(receipts[0].receipts.length,2);
    assert.equal(receipts[0].receipts[0].fo_profile_id,null);
    assert.deepEqual((await pg.db.query("select action,count(*)::int n from reliance_retail_management_audit group by action order by action")).rows,
      [{action:'CLEANING_MONTHLY_IMPORT',n:1},{action:'CLEANING_MONTHLY_ROW',n:2}]);
    await assert.rejects(cmd(a,'import',[ap1,row('AP-2','0034','2026-12-08')]),/identity reused/);
    await pg.db.query("update retail_mis_assignments set states='{AP-1}' where profile_id=$1",[id(1)]);
    await assert.rejects(cmd(a,'import',[ap1,ap2]),/receipt scope denied/);
    await pg.db.query('update retail_mis_assignments set active=false where profile_id=$1',[id(1)]);
    assert.equal(await cap(a),false);
    await assert.rejects(cmd(a,'import',[ap1]),/assigned HK MIS required/);
    await pg.db.query("update profiles set metadata='{\"read_only\":true}' where id=$1",[id(2)]);
    assert.equal(await cap(a,2,22),false);

    const acl=(await pg.db.query(`select has_function_privilege('anon','public.rpc_retail_hk_mis_cleaning_plan_v1(uuid,uuid,text,jsonb)','execute') anon,
      has_function_privilege('authenticated','public.rpc_retail_hk_mis_schedule_access_v1(uuid,uuid)','execute') authenticated,
      has_function_privilege('service_role','qpms_cleaning_plan.validate_hk_import_row(uuid,uuid,jsonb)','execute') private,
      has_function_privilege('service_role','public.rpc_retail_hk_mis_cleaning_plan_v1(uuid,uuid,text,jsonb)','execute') svc`)).rows[0];
    assert.deepEqual(acl,{anon:false,authenticated:false,private:false,svc:true});
    await pg.db.exec(rollback); await pg.db.exec(rollback);
    assert.deepEqual(await snapshot(),before);
    assert.equal((await pg.db.query('select count(*)::int n from client_deep_cleaning_schedules')).rows[0].n,2);
    const drift=reviewed.replace("message='Unknown action'","message='Drifted action'");
    assert.notEqual(drift,reviewed);
    await pg.db.exec(drift);
    await assert.rejects(pg.db.exec(proposal),/reviewed canonical monthly plan RPC/);
    await pg.db.exec('ROLLBACK');
    assert.equal((await pg.db.query("select to_regprocedure('public.rpc_retail_hk_mis_schedule_access_v1(uuid,uuid)') p")).rows[0].p,null);
  } finally {
    await pg.close();
  }
});
