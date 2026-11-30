// Disposable loopback database and synthetic records only; no SDK or environment files.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {nativeThermographyPostgres} from './helpers/nativeThermographyPostgres.js';
const sql=readFileSync(new URL('../../supabase/proposals/retail_dashboard_lightweight_snapshot.sql',import.meta.url),'utf8');
const actor=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const sorted=rows=>rows.map(r=>JSON.stringify(r,Object.keys(r).sort())).sort();

test('native dashboard snapshot: exact scope, aggregation, ACLs and live freshness',{timeout:180000},async t=>{
 const pg=await nativeThermographyPostgres();
 pg.exec=pg.db.exec;pg.query=pg.db.query;
 try{
  await pg.exec(`create role anon;create role authenticated;create role service_role bypassrls;
   create table profiles(id uuid primary key,employee_code text,full_name text,state text,role text,business text,is_active boolean,status text,states text[]);
   create table reliance_retail_store_master(id uuid primary key,store_code text,store_name text,state text,status text);
   create table retail_provisional_rows(source_state text);
   create table retail_provisional_proposals(state text);
   create table reliance_retail_zones(state text);
   create table reliance_retail_management_audit(action text,after_state jsonb);
   create table retail_employee_daily_attendance(retail_store_id uuid,attendance_date date,class text,credit numeric,superseded_at timestamptz);
   create table retail_attendance_aop_versions(retail_store_id uuid,hk_count numeric,mepc_count numeric,effective_from date,effective_to date,superseded_at timestamptz);
   create table client_deep_cleaning_submissions(id uuid,retail_store_id uuid,store_code text,business text,deep_cleaning_date date,status text,final_outcome text);
   create table client_deep_cleaning_uploads(submission_id uuid,upload_type text,upload_status text);
   create table client_deep_cleaning_schedules(id uuid,retail_store_id uuid,scheduled_date date,status text);
   create function retail_unified_access(p_actor uuid,p_state text,p_action text) returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
    select exists(select 1 from public.profiles where id=p_actor and is_active and status='Active' and cardinality(states)>0 and (p_state is null or p_state=any(states))) $$;
   insert into profiles values
    ('${actor(1)}','ADMIN','Synthetic admin','TN','Admin','Reliance Retail',true,'Active',array['TN','PY','AP-1','AP-2','KA','KL','TG']),
    ('${actor(2)}','SOUTH','Synthetic south','TN','South Head','Reliance Retail',true,'Active',array['TN','PY','AP-1','AP-2','KA','KL','TG']),
    ('${actor(3)}','BRANCH','Synthetic TN branch','TN','Branch Head','Reliance Retail',true,'Active',array['TN','PY']),
    ('${actor(4)}','AP','Synthetic AP branch','AP','Branch Head','Reliance Retail',true,'Active',array['AP-1','AP-2']),
    ('${actor(5)}','INACTIVE','Synthetic inactive','TN','Admin','Reliance Retail',false,'Inactive',array['TN']),
    ('${actor(6)}','DENIED','Synthetic denied','TN','Other','Reliance Retail',true,'Active',array[]::text[]),
    ('${actor(7)}','FO','Synthetic FO','KN','FO','Reliance Retail',true,'Active',array[]::text[]);
   insert into reliance_retail_store_master select ('00000000-0000-4000-8000-'||lpad((100+ordinality)::text,12,'0'))::uuid,'S'||ordinality,'Synthetic '||state,state,'Active' from unnest(array['TN','PY','AP-1','AP-2','KA','KL','TG']) with ordinality as geographies(state,ordinality);
   insert into retail_employee_daily_attendance select id,'2026-11-01','HK',1,null from reliance_retail_store_master;
   insert into retail_employee_daily_attendance select id,'2026-11-01','HK',0.5,null from reliance_retail_store_master;
   insert into retail_employee_daily_attendance select id,'2026-11-01','MEPC',0,null from reliance_retail_store_master;
   insert into retail_employee_daily_attendance select id,'2026-11-01','HK',100,now() from reliance_retail_store_master;
   insert into retail_employee_daily_attendance select id,'2026-12-01','HK',100,null from reliance_retail_store_master;
   insert into retail_attendance_aop_versions select id,2,1,'2026-11-01',null,null from reliance_retail_store_master;
   insert into client_deep_cleaning_submissions select id,id,store_code,'Reliance Retail','2026-11-01','submitted','Completed' from reliance_retail_store_master;
   insert into client_deep_cleaning_schedules select id,id,'2026-11-01','Scheduled' from reliance_retail_store_master;
   insert into client_deep_cleaning_uploads select id,'before','uploaded' from reliance_retail_store_master;`);
  await pg.exec(sql);
  const service=await pg.connect(true);
  const snapshot=async id=>(await service.query('select public.rpc_retail_dashboard_snapshot($1,$2,$3) doc',[actor(id),'2026-11-01','2026-11-30'])).rows[0].doc;
  await t.test('full and restricted roles retain exact authorized stores and class credits',async()=>{
   for(const [id,states] of [[1,['TN','PY','AP-1','AP-2','KA','KL','TG']],[2,['TN','PY','AP-1','AP-2','KA','KL','TG']],[3,['TN','PY']],[4,['AP-1','AP-2']]]){
    const doc=await snapshot(id);
    assert.deepEqual(doc.stores.map(s=>s.state).sort(),[...states].sort());
    const ids=new Set(doc.stores.map(s=>s.id));
    for(const key of ['attendance','aop','deep_cleaning','schedules'])assert.ok(doc[key].every(r=>ids.has(r.retail_store_id)),key);
    assert.equal(doc.attendance.length,states.length*2);
    assert.equal(doc.attendance.reduce((sum,r)=>sum+Number(r.credit),0),states.length*1.5);
    assert.ok(doc.attendance.every(r=>r.attendance_date==='2026-11-01'));
    assert.ok(doc.attendance.some(r=>r.class==='MEPC'&&r.credit===0));
   }
  });
  await t.test('database projection matches independently queried baseline records',async()=>{
   const doc=await snapshot(3),ids=doc.stores.map(s=>s.id);
   for(const [key,query] of [
    ['aop','select * from retail_attendance_aop_versions where retail_store_id=any($1) and superseded_at is null'],
    ['deep_cleaning','select * from client_deep_cleaning_submissions where retail_store_id=any($1)'],
    ['schedules','select * from client_deep_cleaning_schedules where retail_store_id=any($1)']
   ]){
    const expected=(await pg.query(`select to_jsonb(x) doc from (${query}) x`,[ids])).rows.map(r=>r.doc);
    assert.deepEqual(sorted(doc[key]),sorted(expected),key);
   }
   const expected=(await pg.query(`select to_jsonb(x) doc from (select retail_store_id,attendance_date,class,sum(credit) credit from retail_employee_daily_attendance where retail_store_id=any($1) and superseded_at is null and attendance_date between '2026-11-01' and '2026-11-30' group by 1,2,3) x`,[ids])).rows.map(r=>r.doc);
   assert.deepEqual(sorted(doc.attendance),sorted(expected));
   assert.equal(doc.images.length,2);
   assert.equal(doc.fos.length,0);
   assert.equal((await snapshot(1)).fos[0].state,'KN');
  });
  await t.test('anonymous, authenticated, inactive, unknown and unassigned actors are denied',async()=>{
   for(const role of ['anon','authenticated']){
    const c=await pg.connect();await c.query('set role '+role);
    await assert.rejects(c.query('select public.rpc_retail_dashboard_snapshot($1,$2,$3)',[actor(1),'2026-11-01','2026-11-30']),{code:'42501'});
   }
   for(const id of [5,6,99])await assert.rejects(snapshot(id),{code:'42501'});
   const row=(await pg.query("select prosecdef,provolatile,proconfig,has_function_privilege('authenticated',oid,'EXECUTE') browser from pg_proc where proname='rpc_retail_dashboard_snapshot'")).rows[0];
   assert.equal(row.prosecdef,true);assert.equal(row.provolatile,'s');assert.equal(row.browser,false);assert.deepEqual(row.proconfig,['search_path=pg_catalog, public']);
  });
  await t.test('new records are immediately visible and invalid reporting ranges fail',async()=>{
   const before=await snapshot(3);
   await pg.exec("insert into retail_employee_daily_attendance select id,'2026-11-02','HK',0.5,null from reliance_retail_store_master where state='TN'");
   assert.equal((await snapshot(3)).attendance.length,before.attendance.length+1);
   await assert.rejects(service.query('select rpc_retail_dashboard_snapshot($1,$2,$3)',[actor(1),'2026-11-30','2026-11-01']));
  });
 }finally{await pg.close();}
});
