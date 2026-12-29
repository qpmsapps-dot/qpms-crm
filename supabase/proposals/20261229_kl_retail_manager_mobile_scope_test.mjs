// Isolated in-memory synthetic PostgreSQL; never connects to the production database.
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
const d=new PGlite(),a='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',p='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',c='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
await d.exec(`
create role anon;create role authenticated;create role service_role;
create schema fo_login_pilot_private;
create table public.profiles(id uuid primary key,auth_user_id uuid,employee_code text,role text,business text,state text,status text,is_active boolean,mobile_access_enabled boolean);
create table fo_login_pilot_private.admission(id uuid primary key,auth_user_id uuid,profile_id uuid,employee_code text,expires_at timestamptz);
create table public.training_categories(id uuid primary key,code text,is_active boolean);
create table public.synthetic_training_policy(actor uuid,category uuid,allowed boolean);
create function public.training_category_allowed_v4(uuid,uuid) returns boolean language sql stable as
'select coalesce((select allowed from public.synthetic_training_policy where actor=$1 and category=$2),false)';
insert into profiles values ('${p}','${a}','SYNTH','Operations Manager','Reliance Retail','KL','Active',true,true);
insert into training_categories values ('${c}','technical_mep',true);
insert into synthetic_training_policy values ('${p}','${c}',true);
`);
await d.exec(readFileSync(new URL('./20261229_kl_retail_manager_mobile_scope.sql',import.meta.url),'utf8'));
const call=()=>d.query('select public.rpc_mobile_kl_retail_manager_scope_v1($1,$2) as scope',[a,p]).then(r=>r.rows[0].scope);
const get=async()=>{await d.exec('set role service_role');try{return await call()}finally{await d.exec('reset role')}};
const deny=()=>assert.rejects(get(),e=>e.code==='42501');let n=0;
for(const role of ['Operations Manager','KAM']){await d.query('update profiles set role=$1',[role]);let r=await get();assert.equal(r.kind,'kl_retail_manager');assert.equal(r.mepc_training,true);n++;}
await d.exec("update profiles set role='Operations Manager';update synthetic_training_policy set allowed=false");assert.equal((await get()).mepc_training,false);n++;await d.exec("update synthetic_training_policy set allowed=true");
await d.exec("update training_categories set is_active=false");assert.equal((await get()).mepc_training,false);n++;await d.exec("update training_categories set is_active=true");
for(const [column,bad,good] of [['role',"'FO'","'Operations Manager'"],['role',"'Branch Head'","'Operations Manager'"],['role',"'MIS_HK'","'Operations Manager'"],['role',"'MIS_MEPC'","'Operations Manager'"],['role',"'South Head'","'Operations Manager'"],['business',"'Standalone'","'Reliance Retail'"],['state',"'TN'","'KL'"],['state',"'AP'","'KL'"],['is_active','false','true'],['mobile_access_enabled','false','true'],['status',"'Inactive'","'Active'"]]){
 await d.exec(`update profiles set ${column}=${bad}`);await deny();n++;await d.exec(`update profiles set ${column}=${good}`);
}
await d.exec(`insert into profiles values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','${a}','OTHER','Operations Manager','Reliance Retail','KL','Active',true,true)`);await deny();n++;await d.exec("delete from profiles where employee_code='OTHER'");
await d.exec(`insert into profiles values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','ffffffff-ffff-4fff-8fff-ffffffffffff',' synth ','Operations Manager','Reliance Retail','KL','Active',true,true)`);await deny();n++;await d.exec("delete from profiles where id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'");
for(const expiry of ["now()-interval '1 day'","now()+interval '1 day'"]){
 await d.exec(`insert into fo_login_pilot_private.admission values ('${c}','${a}','${p}','SYNTH',${expiry})`);
 assert.deepEqual(await get(),{kind:'pilot'});n++;await d.exec('delete from fo_login_pilot_private.admission');
}
for(const role of ['anon','authenticated']){await d.exec('set role '+role);try{await assert.rejects(call(),e=>e.code==='42501');n++;}finally{await d.exec('reset role');}}
console.log(n,'isolated PostgreSQL scope checks passed');await d.close();
