// In-memory, synthetic-only PostgreSQL exercise. Never connects to a server.
const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
const a='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', p='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', c='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
await db.exec(`
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA fo_login_pilot_private;
CREATE TABLE public.profiles(id uuid primary key,auth_user_id uuid,employee_code text,role text,business text,state text,status text,is_active boolean,mobile_access_enabled boolean);
CREATE TABLE fo_login_pilot_private.admission(id uuid primary key,auth_user_id uuid,profile_id uuid,employee_code text,expires_at timestamptz);
CREATE TABLE public.training_categories(id uuid primary key,code text,is_active boolean);
CREATE TABLE public.synthetic_training_policy(actor uuid,category uuid,allowed boolean);
CREATE FUNCTION public.training_category_allowed_v4(uuid,uuid) RETURNS boolean LANGUAGE sql STABLE AS
'select coalesce((select allowed from public.synthetic_training_policy where actor=$1 and category=$2),false)';
INSERT INTO public.profiles VALUES ('${p}','${a}','SYNTHETIC-FO','FO','Reliance Retail','TN','Active',true,true);
INSERT INTO public.training_categories VALUES ('${c}','hk',true);
INSERT INTO public.synthetic_training_policy VALUES ('${p}','${c}',true);
`);
await db.exec(readFileSync(new URL('./20261229_ordinary_fo_mobile_scope.sql',import.meta.url),'utf8'));
const resolve=()=>db.query('SELECT public.rpc_mobile_ordinary_fo_scope_v1($1,$2) AS scope',[a,p]).then(x=>x.rows[0].scope);
const get=async()=>{await db.exec('SET ROLE service_role'); try{return await resolve();}finally{await db.exec('RESET ROLE');}};
const deny=async()=>{await assert.rejects(get(),e=>e.code==='42501');};
assert.deepEqual(await get(),{kind:'ordinary_fo',auth_user_id:a,profile_id:p,employee_code:'SYNTHETIC-FO',state:'TN',hk_training:true});
let passed=1;
await db.exec("UPDATE public.synthetic_training_policy SET allowed=false");assert.equal((await get()).hk_training,false);passed++;
await db.exec("UPDATE public.synthetic_training_policy SET allowed=true; UPDATE public.training_categories SET is_active=false");assert.equal((await get()).hk_training,false);passed++;
await db.exec("UPDATE public.training_categories SET is_active=true");
for(const [field,bad,good] of [
 ['is_active','false','true'],['mobile_access_enabled','false','true'],
 ['status',"'Inactive'","'Active'"],['role',"'Operations Manager'","'FO'"],['business',"'Gurukulam'","'Reliance Retail'"],['state',"'AP'","'TN'"],['employee_code',"' '","'SYNTHETIC-FO'"],
]){
 await db.exec(`UPDATE public.profiles SET ${field}=${bad}`);await deny();await db.exec(`UPDATE public.profiles SET ${field}=${good}`);passed++;
}
await db.exec(`INSERT INTO public.profiles VALUES ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','${a}','OTHER','FO','Reliance Retail','TN','Active',true,true)`);
await deny();passed++;await db.exec("DELETE FROM public.profiles WHERE employee_code='OTHER'");
await db.exec(`INSERT INTO public.profiles VALUES ('dddddddd-dddd-4ddd-8ddd-dddddddddddd','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',' synthetic-fo ','FO','Reliance Retail','TN','Active',true,true)`);
await deny();passed++;await db.exec("DELETE FROM public.profiles WHERE id='dddddddd-dddd-4ddd-8ddd-dddddddddddd'");
for(const expires of ["now()-interval '1 day'","now()+interval '1 day'"]){
 await db.exec(`INSERT INTO fo_login_pilot_private.admission VALUES ('${c}','${a}','${p}','SYNTHETIC-FO',${expires})`);
 assert.deepEqual(await get(),{kind:'pilot'});passed++;await db.exec('DELETE FROM fo_login_pilot_private.admission');
}
for(const role of ['anon','authenticated']){
 await db.exec('SET ROLE '+role);try{await assert.rejects(resolve(),e=>e.code==='42501');passed++;}finally{await db.exec('RESET ROLE')}
}
await db.exec("SET ROLE service_role");try{await assert.rejects(db.query('SELECT public.rpc_mobile_ordinary_fo_scope_v1($1,$2)',[a,c]),e=>e.code==='42501');passed++;}finally{await db.exec('RESET ROLE')}
console.log(passed,'isolated PostgreSQL scope checks passed');await db.close();
