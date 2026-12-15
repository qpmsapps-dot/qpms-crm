import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {retailOperationsReport} from '../services/retailOperationsService.js';

const admin={id:'11111111-1111-1111-1111-111111111111',role:'Admin',is_active:true,status:'Active'};
const first='22222222-2222-2222-2222-222222222222', second='33333333-3333-3333-3333-333333333333', excluded='44444444-4444-4444-4444-444444444444';
const stores=[{id:first,state:'TN',status:'Active'},{id:second,state:'KA',status:'Active'}];
const payload={stores,today:'2026-12-15',calls:[{id:'recorded-existing',kind:'CM',retail_store_id:second,completed_on:'2026-12-10'}],events:[],thermography:[]};
const confirmations=[first,second,excluded].map(retail_store_id=>({retail_store_id,confirmed_as_of:'2026-12-15'}));
function client(source=payload,fail=false){
 let reads=0;
 return {reads:()=>reads,rpc:async(name,args)=>{
  assert.equal(name,'rpc_retail_operations_snapshot');assert.equal(args.p_actor,admin.id);
  return {data:source};
 },from:(table)=>({select:s=>({limit:async n=>{
  assert.equal(table,'retail_december_2026_cm_team_confirmations');
  assert.equal(s,'retail_store_id,confirmed_as_of');assert.equal(n,1000);reads++;
  return fail?{error:{code:'42P01'}}:{data:confirmations};
 }})})};
}
test('December CM confirmation is a scoped annotation and never counts as a call',async()=>{
 const c=client();
 const full=await retailOperationsReport(c,admin,'maintenance',{month:'2026-12'});
 assert.deepEqual(full.modules.cm.total,{eligible:2,completed:1,remaining:1,call_logs:1,team_confirmed:2});
 const pending=full.modules.cm.stores.find(s=>s.id===first);
 assert.equal(pending.team_confirmed_as_of,'2026-12-15');
 assert.equal(pending.completed,false);
 assert.equal(pending.completed_on,null);
 assert.equal(full.modules.cm.stores.find(s=>s.id===second).completed_on,'2026-12-10');
 assert.equal(full.modules.cm.stores.some(s=>s.id===excluded),false);
 assert.equal(Object.hasOwn(full.modules.pm,'team_confirmation_available'),false);
 const tn=await retailOperationsReport(c,admin,'maintenance',{month:'2026-12',state:'TN'});
 assert.equal(tn.modules.cm.total.team_confirmed,1);
 assert.equal(tn.modules.cm.total.completed,0);
 assert.equal(tn.modules.cm.rows.find(s=>s.state==='TN').team_confirmed,1);
 const before=c.reads();
 await retailOperationsReport(c,admin,'maintenance',{month:'2027-01'});
 await retailOperationsReport(c,admin,'thermography',{month:'2026-12'});
 await assert.rejects(retailOperationsReport(c,admin,'maintenance',{month:'2026-12',store:excluded}),{statusCode:403});
 assert.equal(c.reads(),before);
 const unavailable=await retailOperationsReport(client(payload,true),admin,'maintenance',{month:'2026-12'});
 assert.equal(unavailable.modules.cm.team_confirmation_available,false);
 assert.equal(unavailable.modules.cm.total.completed,1);
});

test('confirmation storage has no anonymous/user access, no update rights and one dated row per store',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
 create table public.reliance_retail_store_master(id uuid primary key);
 insert into public.reliance_retail_store_master values ('${first}'), ('${second}');`);
 const ddl=await readFile(new URL('../sql/retail_december_2026_cm_team_confirmations.sql',import.meta.url),'utf8');
 await db.exec(ddl);
 const table='public.retail_december_2026_cm_team_confirmations',hash='a'.repeat(64);
 await db.exec('set role service_role');
 await db.query(`insert into ${table}(retail_store_id,confirmed_as_of,source_sha256) values ($1,'2026-12-15',$2)`,[first,hash]);
 await assert.rejects(db.query(`insert into ${table}(retail_store_id,confirmed_as_of,source_sha256) values ($1,'2026-12-15',$2)`,[first,hash]),{code:'23505'});
 await assert.rejects(db.query(`insert into ${table}(retail_store_id,confirmed_as_of,source_sha256) values ($1,'2027-01-01',$2)`,[second,hash]),{code:'23514'});
 await assert.rejects(db.query(`delete from ${table}`),{code:'42501'});
 for(const role of ['anon','authenticated']){
  await db.exec('reset role; set role '+role);
  await assert.rejects(db.query(`select * from ${table}`),{code:'42501'});
 }
});
