import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from './native_fixture_adapter.mjs';
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const order=['retail_mis_field_scope_review.sql','retail_mis_training_db_review.sql','retail_mis_checkin_receipt_review.sql','retail_mis_training_receipt_guard_review.sql','retail_mis_deep_cleaning_independent_review.sql','retail_mis_central_login_review.sql','retail_mis_direct_field_integration_review.sql','retail_mis_field_transition_integrity_review.sql'];
const original=['training_live_baseline.sql','training_v4_live_baseline.sql','rpc_client_cleaning_store_lock_v1_baseline.sql','rpc_client_cleaning_phase1b_v1_baseline.sql','rpc_resolve_mobile_login_profile_baseline.sql'];
const fns="'training_retail_actor_v4','training_category_allowed_v4','training_retail_store_allowed','training_assert_active_context','training_session_write_guard','rpc_create_reliance_training_session_v3','rpc_client_cleaning_store_lock_v1','rpc_client_cleaning_phase1b_v1','rpc_resolve_mobile_login_profile'";
const nativeId=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const profiles=['FO','MIS_HK','MIS_MEPC'];
async function as(db,code,fn){db.auth=nativeId(code);db.role='authenticated';try{return await fn()}finally{db.role='postgres';db.auth='';}}
const scalar=async(db,sql)=>(await db.query(sql)).rows[0]?.value;
function countPlan(plan){return {timeMs:plan['Execution Time'],plan:plan.Plan};}
async function benchmark(db,condition=''){
 const samples=[];
 for(let i=0;i<3;i++){
  const raw=await db.raw('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT count(*) FROM public.fo_attendance '+condition+';');
  samples.push(countPlan(JSON.parse(raw)[0]));
 }
 const median=samples.map(s=>s.timeMs).sort((a,b)=>a-b)[1];
 return {medianMs:median,samplesMs:samples.map(s=>s.timeMs),plan:samples[1].plan};
}
test('native 17 catalog-shaped install of all eight proposals, authorization and reversible default-OFF release', {timeout:180000},async()=>{
 const db=new PGlite();
 try{
  await db.exec(read('native_catalog_shape.sql'));
  for(const f of original)await db.exec(read(f));
  // Capture actual-style ACLs before replacing any function. Trigger helper is
  // owner-only; mobile phone resolution retains legacy public permission.
  await db.exec(`DO $$ DECLARE f record; BEGIN FOR f IN SELECT p.oid::regprocedure AS signature,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN (${fns}) LOOP
  IF f.proname<>'rpc_resolve_mobile_login_profile' THEN EXECUTE 'REVOKE ALL ON FUNCTION '||f.signature||' FROM PUBLIC,anon,authenticated,service_role'; IF f.proname<>'training_session_write_guard' THEN EXECUTE 'GRANT EXECUTE ON FUNCTION '||f.signature||' TO service_role'; END IF; ELSE EXECUTE 'GRANT EXECUTE ON FUNCTION '||f.signature||' TO anon,authenticated'; END IF;
  END LOOP; END $$;`);
  const fingerprintSql=`select jsonb_object_agg(p.proname,jsonb_build_object('definition',pg_get_functiondef(p.oid),'acl',p.proacl)) value from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in (${fns})`;
  const before=await scalar(db,fingerprintSql);assert.equal(Object.keys(before).length,9);
  await db.exec(`ALTER TABLE public.fo_attendance ENABLE ROW LEVEL SECURITY;
  GRANT SELECT,INSERT,UPDATE ON public.fo_attendance TO authenticated;
  CREATE POLICY fixture_dashboard_read ON public.fo_attendance FOR SELECT TO authenticated USING(true);
  CREATE POLICY fixture_own_write ON public.fo_attendance FOR INSERT TO authenticated WITH CHECK(true);
  CREATE POLICY fixture_own_update ON public.fo_attendance FOR UPDATE TO authenticated USING(true) WITH CHECK(true);`);
  for(let i=0;i<profiles.length;i++)await db.exec(`insert into profiles(id,auth_user_id,role,employee_code,is_active,mobile_access_enabled,status,business) values('${nativeId(i+1)}','${nativeId(i+101)}','${profiles[i]}','P${i}',true,true,'Active','Reliance Retail');`);
  await db.exec(`insert into retail_mis_assignments(profile_id,auth_user_id,employee_code,role,states,active,revision) values('${nativeId(2)}','${nativeId(102)}','P1','MIS_HK',ARRAY['TN'],true,1);
  insert into fo_attendance(id,employee_code,fo_user_id,status,attendance_date,login_time) select gen_random_uuid(),'OTHER','OTHER','active',current_date,now() from generate_series(1,25000);
  insert into fo_attendance(id,employee_code,fo_user_id,status,attendance_date,login_time) values('${nativeId(201)}','P1','P1','active',current_date,now());
  create index catalog_fixture_owner on fo_attendance(employee_code);analyze fo_attendance;`);
  const baseline=await as(db,101,()=>benchmark(db));
  // Same order, but remove standalone transaction wrappers to prove one
  // atomic migration rather than eight independently committed partial steps.
  const combined='BEGIN;\n'+order.map(f=>read(f).replace(/^\s*BEGIN;\s*$/gm,'').replace(/^\s*COMMIT;\s*$/gm,'')).join('\n')+'\nCOMMIT;';
  await db.exec(combined);
  assert.equal(await scalar(db,'select enabled value from retail_mis_field.control'),false);
  assert.equal(await scalar(db,'select count(*)::int value from retail_mis_field.entitlements'),0);
  for(const role of ['anon','authenticated']){const result=await scalar(db,`select has_function_privilege('${role}','public.rpc_retail_mis_field_access(uuid,uuid)','EXECUTE') value`);assert.equal(result,false);}
  const after=await scalar(db,fingerprintSql);
  for(const name of Object.keys(before))assert.deepEqual(after[name].acl,before[name].acl,name+' ACL remained unchanged');
  assert.equal(await as(db,101,()=>scalar(db,'select count(*)::int value from fo_attendance')),25001);
  assert.equal(await as(db,102,()=>scalar(db,'select count(*)::int value from fo_attendance')),25001);
  assert.equal(await as(db,103,()=>scalar(db,'select count(*)::int value from fo_attendance')),25001);
  await as(db,101,()=>db.exec(`insert into fo_attendance(id,employee_code,fo_user_id,status,attendance_date,login_time) values('${nativeId(202)}','P0','P0','active',current_date,now())`));
  // Benchmark the actual release proposal's scalar actor predicate. Native
  // prior run demonstrated a ~44x unhoisted default-off dashboard penalty.
  const hoisted=await as(db,101,()=>benchmark(db));
  assert.match(JSON.stringify(hoisted.plan),/InitPlan/);
  // Reproduce prior unhoisted alternative ONLY in disposable database.
  await db.exec('ALTER POLICY retail_mis_field_attendance_read ON public.fo_attendance USING (NOT retail_mis_field.is_mis() OR retail_mis_field.owns(fo_user_id,employee_code));');
  const currentPredicate=await as(db,101,()=>benchmark(db));
  await db.exec('ALTER POLICY retail_mis_field_attendance_read ON public.fo_attendance USING (NOT (SELECT retail_mis_field.is_mis()) OR retail_mis_field.owns(fo_user_id,employee_code));');
  assert.equal(await as(db,101,()=>scalar(db,'select count(*)::int value from fo_attendance')),25002);
  await db.exec("update retail_mis_field.control set enabled=true; insert into retail_mis_field.entitlements select profile_id,auth_user_id,employee_code,role,revision,true,'synthetic-only' from retail_mis_assignments;");
  assert.equal(await as(db,102,()=>scalar(db,'select count(*)::int value from fo_attendance')),1);
  assert.equal(await as(db,103,()=>scalar(db,'select count(*)::int value from fo_attendance')),25002);
  const ownHoisted=await as(db,102,()=>benchmark(db,"WHERE employee_code='P1'"));
  await db.exec('ALTER POLICY retail_mis_field_attendance_read ON public.fo_attendance USING (NOT retail_mis_field.is_mis() OR retail_mis_field.owns(fo_user_id,employee_code));');
  const ownOriginal=await as(db,102,()=>benchmark(db,"WHERE employee_code='P1'"));
  await db.exec('ALTER POLICY retail_mis_field_attendance_read ON public.fo_attendance USING (NOT (SELECT retail_mis_field.is_mis()) OR retail_mis_field.owns(fo_user_id,employee_code));');
  assert.equal(await as(db,102,()=>scalar(db,'select count(*)::int value from fo_attendance')),1);
  await db.exec('UPDATE retail_mis_field.control SET enabled=false;');
  assert.equal(await as(db,102,()=>scalar(db,'select count(*)::int value from fo_attendance')),0);
  assert.equal(await as(db,101,()=>scalar(db,'select count(*)::int value from fo_attendance')),25002);
  console.log(JSON.stringify({nativeVersion:await scalar(db,"select current_setting('server_version') value"),syntheticRows:25002,baseline,currentPredicate,hoisted,ownOriginal,ownHoisted},null,2));
  // Rollback of a never-activated production change: simulate by deleting
  // synthetic test entitlement only here; real configured identities must
  // never be deleted to roll back until separately reviewed/drained.
  await db.exec('DELETE FROM retail_mis_field.entitlements;');
  for(const f of original)await db.exec(read(f));
  await db.exec('DROP FUNCTION public.rpc_retail_mis_field_access(uuid,uuid),public.rpc_retail_mis_field_configured(uuid,uuid),public.rpc_retail_mis_issue_checkin(uuid,uuid,uuid,uuid,text,jsonb); DROP SCHEMA retail_mis_field CASCADE;');
  const restored=await scalar(db,fingerprintSql);assert.deepEqual(restored,before);
  assert.equal(await as(db,101,()=>scalar(db,'select count(*)::int value from fo_attendance')),25002);
  assert.equal(await as(db,102,()=>scalar(db,'select count(*)::int value from fo_attendance')),25002);
  console.log('Rollback restored all nine original function definitions and ACLs, original dashboard rows, no business records changed by proposal rollback.');
 }finally{await db.close();}
});
