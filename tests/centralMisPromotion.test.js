import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {retailMisApiAllowed,retailMisCan} from '../backend/shared/retailMisAccess.js';
import {canAccessRoute} from '../src/utils/authRoles.js';
const capability=fs.readFileSync(new URL('../supabase/proposals/retail_central_mis_capability.sql',import.meta.url),'utf8');
const activation=`-- Execute only after verified application release and explicit owner authorization.
BEGIN;
set local lock_timeout='5s';
DO $activate$
DECLARE target public.profiles%rowtype; assignment public.retail_mis_assignments%rowtype; receipt jsonb;
BEGIN
 SELECT * INTO target FROM public.profiles WHERE id='00000000-0000-4000-8000-000000000002'::uuid FOR UPDATE;
 SELECT * INTO assignment FROM public.retail_mis_assignments WHERE profile_id=target.id FOR UPDATE;
 IF target.auth_user_id IS DISTINCT FROM '00000000-0000-4000-8000-000000000003'::uuid OR target.employee_code IS DISTINCT FROM 'FIXTURE_CENTRAL_CANDIDATE' OR target.role IS DISTINCT FROM 'MIS_HK' OR target.is_active IS NOT TRUE OR target.web_access_enabled IS NOT TRUE OR target.business IS DISTINCT FROM 'Reliance Retail' OR assignment.role IS DISTINCT FROM 'MIS_HK' OR assignment.active IS NOT TRUE OR assignment.revision IS DISTINCT FROM 1 OR assignment.states IS DISTINCT FROM array['TN']::text[] THEN
  RAISE EXCEPTION 'Verified identity or assignment changed; stop and re-review';
 END IF;
 INSERT INTO public.retail_central_mis_promotion_authorizations(profile_id,auth_user_id,employee_code,prior_role,expected_revision,approved_by,reason,expires_at) VALUES(target.id,target.auth_user_id,target.employee_code,target.role,assignment.revision,'00000000-0000-4000-8000-000000000004'::uuid,'Synthetic confirmed Central MIS operational promotion',clock_timestamp()+interval '5 minutes');
 receipt:=public.rpc_retail_mis_assign('00000000-0000-4000-8000-000000000004'::uuid,target.id,target.auth_user_id,target.employee_code,'CENTRAL_MIS','{}','Synthetic confirmed Central MIS operational promotion',assignment.revision);
 IF receipt->>'role' IS DISTINCT FROM 'CENTRAL_MIS' THEN RAISE EXCEPTION 'Promotion not confirmed';END IF;
 UPDATE auth.users SET raw_user_meta_data=jsonb_set(coalesce(raw_user_meta_data,'{}'::jsonb),'{role}','"CENTRAL_MIS"'::jsonb,true) WHERE id=target.auth_user_id AND raw_user_meta_data->>'role'='MIS_HK';
END $activate$;
COMMIT;

`;
const target='00000000-0000-4000-8000-000000000002',auth='00000000-0000-4000-8000-000000000003',admin='00000000-0000-4000-8000-000000000004',other='00000000-0000-4000-8000-000000000001';
test('Central MIS scoped UI: all seven states, only Retail paths, explicit upload endpoint, no admin escape',()=>{
 const role='CENTRAL_MIS',access={active:true,role,states:['AP-1','AP-2','TN','PY','KA','KL','TG']},user={role,rawRole:role};
 for(const module of ['dashboard','operations','attendance-hk','attendance-mepc','cleaning','training-hk','training-mepc','maintenance','thermography','fault','stores']){
  assert.equal(canAccessRoute(user,'/reliance-retail/mis/'+module),true);
  for(const state of access.states)assert.equal(retailMisCan(access,module,state),true);
  assert.equal(retailMisCan(access,module,'MH'),false);
 }
 assert.equal(canAccessRoute(user,'/reliance-retail/mis/manpower'),true);
 for(const path of ['/reliance-retail','/reliance-retail/operations','/reliance-retail/attendance','/reliance-retail/training','/reliance-retail/cmpm']) assert.equal(canAccessRoute(user,path),true);
 assert.equal(canAccessRoute(user,'/fo-activities'),false);
 assert.equal(canAccessRoute({role:'MIS_HK'},'/reliance-retail/mis/manpower'),false);
 for(const path of ['/settings/user-management','/employees','/approvals','/hospital-ticketing','/dashboard'])assert.equal(canAccessRoute(user,path),false);
 assert.equal(retailMisApiAllowed(user,'/api/fault-tracker/import'),true);
 for(const path of ['/api/fault-tracker/tickets','/api/fault-tracker/imports','/api/admin/users','/api/fo/activities','/api/reliance-retail/unified-master'])assert.equal(retailMisApiAllowed(user,path),false);
 for(const role of ['MIS_HK','MIS_MEPC','MIS_OOS'])assert.equal(retailMisApiAllowed({role},'/api/fault-tracker/import'),false);
});
test('Exact promotion, preserved account, all-state store and thermography permissions',async()=>{
 const db=new PGlite();
 try{
 await db.exec(`
 create role anon;create role authenticated;create role service_role;
 create schema auth;
 create table auth.users(id uuid primary key,raw_user_meta_data jsonb,encrypted_password text);
 create table public.profiles(id uuid primary key,auth_user_id uuid,employee_code text,role text,business text,designation text,state text,full_name text,display_name text,email text,is_active boolean,status text,web_access_enabled boolean,mobile_access_enabled boolean);
 create table public.retail_mis_assignments(profile_id uuid primary key,auth_user_id uuid,employee_code text,role text,states text[],previous_profile jsonb,changed_by uuid,revision int,active boolean default true,changed_at timestamptz);
 create table public.retail_mis_audit(actor_id uuid,action text,target_id uuid,reason text,before_value jsonb,after_value jsonb);
 create table public.fault_tracker_import_batches(id uuid default gen_random_uuid(),uploaded_by_auth_user_id uuid,uploaded_by_employee_code text,uploaded_by_name text,uploaded_by_role text,source_name text,original_file_name text,sheet_name text,ticket_count int,metadata jsonb,imported_at timestamptz);
 create table public.fault_tracker_tickets(import_batch_id uuid,ticket_no text,created_at_source timestamptz,updated_at_source timestamptz,store_code text,store_name text,city text,state_code text,state_label text,category text,category_group text,stage text,stage_group text,ageing_days numeric,ageing_bucket text,supervisor_name text,supervisor_employee_code text,supervisor_mobile text,supervisor_email text,vendor_name text,vendor_code text,remarks text,raw_row jsonb,metadata jsonb,is_active boolean);
 create function public.retail_mis_super(p uuid) returns boolean language sql as $$select p='00000000-0000-4000-8000-000000000004'::uuid$$;
 create function public.retail_operations_access(p uuid,s text,w boolean) returns boolean language sql as $$select false$$;
 create table public.retail_oos_operator_access(profile_id uuid,states text[]);
 create function public.retail_oos_operator_allowed(p uuid,s text) returns boolean language sql as $$select false$$;
 create function public.retail_oos_state(s text) returns text language sql as $$select case when s='PY' then 'TN' else s end$$;
CREATE OR REPLACE FUNCTION public.retail_mis_allowed(p_actor uuid, p_module text, p_state text, p_write boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 select (p_module='oos' and public.retail_oos_operator_allowed(p_actor,(case when p_module='oos' then public.retail_oos_state(p_state) else p_state end))) or exists(select 1 from public.retail_mis_assignments a join public.profiles p on p.id=a.profile_id
 where a.profile_id=p_actor and a.active and p.is_active is true and upper(coalesce(p.status,'Active'))='ACTIVE'
 and p.auth_user_id=a.auth_user_id and p.employee_code=a.employee_code and p.role=a.role
 and ((case when p_module='oos' then public.retail_oos_state(p_state) else p_state end) is null or ((case when p_module='oos' then public.retail_oos_state(p_state) else p_state end) in ('AP-1','AP-2','KA','KL','TG','TN','PY') and (a.role='CENTRAL_MIS' or (case when p_module='oos' then public.retail_oos_state(p_state) else p_state end)=any(a.states))))
 and case a.role when 'CENTRAL_MIS' then p_module=any(array['dashboard','stores','attendance-hk','attendance-mepc','cleaning','pest','training-hk','training-mepc','fault','maintenance','thermography','oos','imports'])
 when 'MIS_HK' then not p_write and p_module=any(array['stores','attendance-hk','cleaning','training-hk'])
 when 'MIS_MEPC' then p_module=any(array['stores','attendance-mepc','fault','maintenance','thermography']) when 'MIS_OOS' then p_module='oos' else false end);
$function$
;
CREATE OR REPLACE FUNCTION public.rpc_retail_mis_access(p_actor uuid, p_auth uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 select coalesce((select jsonb_build_object('profile_id',a.profile_id,'role',a.role,'states',case when a.role='CENTRAL_MIS' then array['AP-1','AP-2','KA','KL','TG','TN','PY'] else a.states end,'active',a.active and p.is_active and p.role=a.role and p.auth_user_id=a.auth_user_id and p.employee_code=a.employee_code and upper(coalesce(p.status,'Active'))='ACTIVE','revision',a.revision)
 from public.retail_mis_assignments a join public.profiles p on p.id=a.profile_id where a.profile_id=p_actor and a.auth_user_id=p_auth and p.auth_user_id=p_auth),case when public.retail_oos_operator_allowed(p_actor,null) and exists(select 1 from public.profiles where id=p_actor and auth_user_id=p_auth) then jsonb_build_object('profile_id',p_actor,'role','MIS_OOS','active',true,'operator',true,'states',(select states from public.retail_oos_operator_access where profile_id=p_actor)) else '{}'::jsonb end);
$function$
;
 insert into auth.users values('00000000-0000-4000-8000-000000000003','{"role":"MIS_HK","other":"retained"}','fixture-hash'),('00000000-0000-4000-8000-000000000001','{"role":"MIS_HK"}','other-hash');
 insert into profiles values('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003','FIXTURE_CENTRAL_CANDIDATE','MIS_HK','Reliance Retail','HK-MIS','TN','Synthetic Candidate',null,null,true,'Active',true,true),('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','FIXTURE_OTHER','MIS_HK','Reliance Retail','HK-MIS','TN','Fixture Other',null,null,true,'Active',true,true);
 insert into retail_mis_assignments(profile_id,auth_user_id,employee_code,role,states,previous_profile,revision,active) values('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003','FIXTURE_CENTRAL_CANDIDATE','MIS_HK',array['TN'],'{"role":"MIS_HK"}',1,true),('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','FIXTURE_OTHER','MIS_HK',array['TN'],'{"role":"MIS_HK"}',1,true);
 `);
 const expected=[...capability.matchAll(/\$expected\$([\s\S]*?)\$expected\$/g)].map(m=>m[1]);
 assert.equal(expected.length,4);
 await db.exec(expected.join(';\n')+';');
 await db.exec(capability);
 await assert.rejects(db.query("select rpc_retail_mis_assign($1,$2,$2,'FIXTURE_OTHER','CENTRAL_MIS','{}','fixture reason',1)",[admin,other]));
 await assert.rejects(db.query("select rpc_retail_mis_assign($1,$2,$3,'FIXTURE_CENTRAL_CANDIDATE','CENTRAL_MIS','{}','fixture reason',1)",[other,target,auth]));
 await assert.rejects(db.query("select rpc_retail_mis_assign($1,$2,$3,'FIXTURE_CENTRAL_CANDIDATE','CENTRAL_MIS','{}','fixture reason',1)",[admin,target,auth]));
 await db.exec(activation);
 assert.equal((await db.query('select count(*)::int n from retail_central_mis_promotion_authorizations where consumed_at is not null')).rows[0].n,1);
 const {rows:[p]}=await db.query('select role,designation,state,mobile_access_enabled,web_access_enabled from profiles where id=$1',[target]);
 assert.deepEqual(p,{role:'CENTRAL_MIS',designation:'Central MIS',state:'TN',mobile_access_enabled:true,web_access_enabled:true});
 const {rows:[a]}=await db.query('select role,states,revision from retail_mis_assignments where profile_id=$1',[target]);
 assert.deepEqual(a,{role:'CENTRAL_MIS',states:[],revision:2});
 const {rows:[u]}=await db.query('select encrypted_password,raw_user_meta_data from auth.users where id=$1',[auth]);
 assert.equal(u.encrypted_password,'fixture-hash');assert.deepEqual(u.raw_user_meta_data,{role:'CENTRAL_MIS',other:'retained'});
 assert.equal((await db.query('select count(*)::int n from retail_mis_audit where target_id=$1',[target])).rows[0].n,1);
 assert.equal((await db.query('select role from profiles where id=$1',[other])).rows[0].role,'MIS_HK');
 assert.equal((await db.query('select cardinality(retail_hk_store_states_v2($1,$2)) n',[target,auth])).rows[0].n,7);
 const scope=(await db.query('select rpc_retail_mis_access($1,$2) access',[target,auth])).rows[0].access;
 assert.equal(scope.active,true);assert.equal(scope.role,'CENTRAL_MIS');assert.deepEqual(scope.states,['AP-1','AP-2','KA','KL','TG','TN','PY']);
 for(const state of scope.states){
  for(const module of ['attendance-hk','attendance-mepc','cleaning','maintenance','thermography','fault','stores'])assert.equal((await db.query('select retail_mis_allowed($1,$2,$3,true) allowed',[target,module,state])).rows[0].allowed,true);
 }
 assert.equal((await db.query("select retail_mis_allowed($1,'fault','MH',true) allowed",[target])).rows[0].allowed,false);
 assert.equal((await db.query("select retail_mis_allowed($1,'fault','TN',true) allowed",[other])).rows[0].allowed,false);

 assert.deepEqual((await db.query('select retail_hk_store_states_v2($1,$1) states',[other])).rows[0].states,['TN']);
 assert.equal((await db.query("select thermo_report_access($1,'AP-2','write') allowed",[target])).rows[0].allowed,true);
 assert.equal((await db.query("select thermo_report_access($1,'AP-2','super') allowed",[target])).rows[0].allowed,false);
 await assert.rejects(db.query("select rpc_fault_tracker_import($1,$2,'fixture.xlsx','Pending Tickets','{}')",[other,JSON.stringify([{ticket_no:'FIXTURE'}])]));
 await db.query("select rpc_fault_tracker_import($1,$2,'fixture.xlsx','Pending Tickets','{}')",[target,JSON.stringify([{ticket_no:'FIXTURE'}])]);
 assert.equal((await db.query("select count(*)::int n from fault_tracker_tickets")).rows[0].n,1);
 await assert.rejects(db.exec(activation));
 await db.exec('rollback');
 }finally{await db.close();}
});
