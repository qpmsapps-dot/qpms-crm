// Synthetic in-memory PostgreSQL test: no external database connection.
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const d=new PGlite();
const a='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',p='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',c='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
await d.exec(`
create role anon;create role authenticated;create role service_role;
create schema fo_login_pilot_private;
create table public.profiles(id uuid primary key,auth_user_id uuid,employee_code text,role text,business text,state text,status text,is_active boolean,mobile_access_enabled boolean);
create table fo_login_pilot_private.admission(id uuid primary key,auth_user_id uuid,profile_id uuid,employee_code text,expires_at timestamptz,approval_reference text);
create table public.training_categories(id uuid primary key,code text,is_active boolean);
create table public.synthetic_pilot_access(response jsonb);
create function public.rpc_mobile_effective_access_v1(uuid) returns jsonb language sql stable as 'select response from public.synthetic_pilot_access limit 1';
create function public.training_category_allowed_v4(uuid,uuid) returns boolean language sql stable as 'select true';
insert into public.profiles values ('${p}','${a}','SYNTH','FO','Reliance Retail','TN','Active',true,true);
insert into public.training_categories values ('${c}','hk',true);
`);
await d.exec(readFileSync(new URL('./20261229_ordinary_fo_mobile_scope_v2.sql',import.meta.url),'utf8'));
const call=(allow=false)=>d.query('select public.rpc_mobile_ordinary_fo_scope_v2($1,$2,$3) as scope',[a,p,allow]).then(r=>r.rows[0].scope);
const get=async(allow=false)=>{await d.exec('set role service_role');try{return await call(allow)}finally{await d.exec('reset role')}};
const deny=async(allow=false)=>assert.rejects(get(allow),e=>e.code==='42501');
let n=0;
for(const s of ['TN','KA','KL','TG','AP','AP-1','AP-2','Andhra Pradesh']){
 await d.query('update profiles set state=$1',[s]);const r=await get();assert.equal(r.kind,'ordinary_fo');assert.equal(r.state,s);assert.equal(r.hk_training,true);n++;
}
await d.exec("update profiles set state='TN'");
await deny(true);n++;
for(const [column,bad,good] of [['role',"'MIS_HK'","'FO'"],['role',"'Operations Manager'","'FO'"],['business',"'Standalone'","'Reliance Retail'"],['state',"'All States'","'TN'"],['is_active','false','true'],['mobile_access_enabled','false','true'],['status',"'Inactive'","'Active'"]]){
 await d.exec(`update profiles set ${column}=${bad}`);await deny();n++;await d.exec(`update profiles set ${column}=${good}`);
}
await d.exec(`insert into profiles values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','${a}','OTHER','FO','Reliance Retail','TN','Active',true,true)`);await deny();n++;await d.exec("delete from profiles where employee_code='OTHER'");
await d.exec(`insert into profiles values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','ffffffff-ffff-4fff-8fff-ffffffffffff',' synth ','FO','Reliance Retail','TN','Active',true,true)`);await deny();n++;await d.exec("delete from profiles where id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'");
await d.exec(`insert into fo_login_pilot_private.admission values ('${c}','${a}','${p}','SYNTH',now()+interval '1 day','fo-owner-ongoing-login-approved-20261210')`);
assert.deepEqual(await get(),{kind:'pilot'});n++;
// Valid pilot row alone cannot grant transition without a fresh positive legacy resolver.
await deny(true);n++;
const grant={identity:{auth_user_id:a,profile_id:p,employee_code:'SYNTH'},permissions:['mobile.login'],admission_enabled:true,account:{active:true,mobile_access_enabled:true},expires_at:new Date(Date.now()+60000).toISOString()};
const setGrant=async value=>{await d.exec('delete from public.synthetic_pilot_access');await d.query('insert into public.synthetic_pilot_access values ($1::jsonb)',[JSON.stringify(value)])};
await setGrant(grant);assert.equal((await get(true)).kind,'ordinary_fo');n++;
await setGrant({...grant,permissions:[]});await deny(true);n++;
await setGrant({...grant,identity:{...grant.identity,profile_id:c}});await deny(true);n++;
await setGrant({...grant,expires_at:'2000-01-01T00:00:00Z'});await deny(true);n++;
await setGrant(grant);
await d.exec("update fo_login_pilot_private.admission set expires_at=now()-interval '1 day'");assert.deepEqual(await get(),{kind:'pilot'});await deny(true);n++;
await d.exec("update fo_login_pilot_private.admission set expires_at=now()+interval '1 day',approval_reference='other'");await deny(true);n++;
for(const role of ['anon','authenticated']){await d.exec('set role '+role);try{await assert.rejects(call(),e=>e.code==='42501');n++;}finally{await d.exec('reset role')}}
console.log(n,'isolated PostgreSQL scope checks passed');await d.close();
