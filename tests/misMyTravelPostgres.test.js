import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const sql = await readFile(new URL('../supabase/proposals/mis_my_travel_v1_20261204.sql',import.meta.url), 'utf8');
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const roles = [[1,'MIS_HK',true,true],[2,'MIS_MEPC',true,true],[3,'FO',true,true],
  [4,'MIS_HK',false,true],[5,'MIS_MEPC',true,false],[6,'MIS_HK',true,true]];
async function fixture(t) {
  const db=new PGlite();t.after(()=>db.close());
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
    create table public.profiles(id uuid primary key,auth_user_id uuid unique,employee_code text,role text,
      business text,is_active boolean,mobile_access_enabled boolean,status text);
    create table public.retail_mis_assignments(profile_id uuid primary key,auth_user_id uuid,employee_code text,role text,active boolean,states text[]);
    create table public.fo_attendance (id int primary key);
    create table public.fo_location_logs (id int primary key);
    create table public.fo_travel_expense_claims (id int primary key);
    insert into public.fo_attendance values (7);
    insert into public.fo_location_logs values (8);
    insert into public.fo_travel_expense_claims values (9);
  `);
  await db.exec(sql);
  for (const [n,role,active,mobile] of roles) {
    await db.query("insert into public.profiles values ($1,$2,$3,$4,'Reliance Retail',$5,$6,'Active')",
      [id(n),id(n+100),'SYN-'+n,role,active,mobile]);
    if(n!==6) await db.query("insert into public.retail_mis_assignments values ($1,$2,$3,$4,true,array['AP-1'])",[id(n),id(n+100),'SYN-'+n,role]);
  }
  const role=async n=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[n ? id(n+100) : '']);await db.exec('set role authenticated')};
  const rpc=async (action,{day=null,key=null,points=null}={})=>(await db.query('select public.rpc_mis_my_travel_v1($1,$2,$3,$4) result',
    [action,day,key,points===null ? null : JSON.stringify(points)])).rows[0].result;
  const grant=async (...ns)=>{await db.exec('reset role');for(const n of ns)await db.query("insert into qpms_mis_travel.entitlements values ($1,true,'synthetic pilot')",[id(n)])};
  return {db,role,rpc,grant};
}

test('Default-off pilot; requires authenticated, active assigned MIS with mobile permission and no raw table grants',async t=>{
  const {db,role,rpc,grant}=await fixture(t);
  await role(1);assert.deepEqual(await rpc('status'),{enabled:false});
  await assert.rejects(rpc('start',{key:id(501)}),{code:'42501'});
  await grant(1,2,3,4,5,6);
  for(const n of [1,2]){await role(n);assert.equal((await rpc('status')).enabled,true)}
  for(const n of [3,4,5,6]){await role(n);assert.deepEqual(await rpc('status'),{enabled:false})}
  await role(1);
  await assert.rejects(db.query('select * from qpms_mis_travel.points'),{code:'42501'});
  await assert.rejects(db.query('update qpms_mis_travel.days set measured_m=1'),{code:'42501'});
  await role(null);await assert.rejects(rpc('status'),{code:'42501'});
  await db.exec('set role anon');await assert.rejects(rpc('status'),{code:'42501'});
});

test('Own-trip start/append/end, GPS gaps, atomic invalid batch, retries, cross-account isolation and revocation',async t=>{
  const {db,role,rpc,grant}=await fixture(t);
  await grant(1,2);await role(1);
  const first=await rpc('start',{key:id(501)});
  assert.equal((await rpc('start',{key:id(501)})).day_id,first.day_id);
  await assert.rejects(rpc('start',{key:id(502)}),{code:'23505'});
  assert.equal(first.km,null);assert.equal(first.coverage,'insufficient_gps');
  await role(2);assert.deepEqual(await rpc('history'),[]);
  await assert.rejects(rpc('end',{day:first.day_id}),{code:'42501'});
  await assert.rejects(rpc('append',{day:first.day_id,points:[{}]}),{code:'42501'});
  await db.exec('reset role');
  // Use a deterministic completed prior work date, without injecting a production clock.
  const seeded=(await db.query(`update qpms_mis_travel.days set work_date=current_date-1,
    started_at=((current_date-1)::timestamp+time '09:00') at time zone 'Asia/Kolkata' where id=$1 returning started_at`,[first.day_id])).rows[0];
  const at=(ms)=>new Date(new Date(seeded.started_at).valueOf()+ms).toISOString();
  const pt=(n,ms,lat,accuracy=5)=>({id:id(n),recorded_at:at(ms),lat,lon:80,accuracy_m:accuracy});
  const a=pt(801,1000,13), b=pt(802,21000,13.001), c=pt(803,45000,13.0015,90);
  await role(1);
  const recorded=await rpc('append',{day:first.day_id,points:[a,b]});
  assert.equal(recorded.km,0.111);assert.equal(recorded.coverage,'recorded');
  assert.deepEqual(await rpc('append',{day:first.day_id,points:[a,b]}),recorded);
  await assert.rejects(rpc('append',{day:first.day_id,points:[{...a,lat:14}]}),{code:'23505'});
  await assert.rejects(rpc('append',{day:first.day_id,points:[c,{...pt(804,55000,13),lat:99}]}),{code:'22023'});
  assert.deepEqual((await rpc('history'))[0],recorded);
  const ended=await rpc('end',{day:first.day_id,points:[b,c]});
  assert.equal(ended.km,0.111);assert.equal(ended.end_source,'last_known');assert.equal(ended.coverage,'partial');
  assert.equal(new Date(ended.ended_at).toISOString(),b.recorded_at);
  assert.deepEqual(await rpc('end',{day:first.day_id,points:[b,c]}),ended);
  await assert.rejects(rpc('append',{day:first.day_id,points:[pt(805,60000,13.002)]}),{code:'22023'});
  assert.equal(Object.hasOwn(ended,'anchor_lat'),false);
  await db.exec('reset role');
  assert.deepEqual((await db.query(
    'select anchor_lat, anchor_lon, anchor_at from qpms_mis_travel.days where id=$1',[first.day_id]
  )).rows,[{anchor_lat:null,anchor_lon:null,anchor_at:null}]);
  for(const [tbl,n] of [['fo_attendance',7],['fo_location_logs',8],['fo_travel_expense_claims',9]])
    assert.deepEqual((await db.query('select id from public.'+tbl)).rows,[{id:n}]);
  await db.query('update qpms_mis_travel.entitlements set enabled=false where profile_id=$1',[id(1)]);
  await role(1);assert.deepEqual(await rpc('status'),{enabled:false});
  await assert.rejects(rpc('history'),{code:'42501'});
});

test('Verified geographic assignment is required at login and after revocation',async t=>{
  const {db,role,rpc,grant}=await fixture(t);
  await grant(2);
  await role(2);
  const first=await rpc('start',{key:id(701)});
  for(const states of [[],['AP'],['AP-1',null],null]){
    await db.exec('reset role');
    await db.query('update public.retail_mis_assignments set states=$1 where profile_id=$2',[states,id(2)]);
    await role(2);
    assert.deepEqual(await rpc('status'),{enabled:false});
    await assert.rejects(rpc('end',{day:first.day_id}),{code:'42501'});
  }
  await db.exec('reset role');
  await db.query('update public.retail_mis_assignments set states=$1, active=false where profile_id=$2',[['AP-1'],id(2)]);
  await role(2);
  assert.deepEqual(await rpc('status'),{enabled:false});
});
