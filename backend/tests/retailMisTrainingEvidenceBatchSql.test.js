import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const original="CREATE OR REPLACE FUNCTION public.rpc_retail_mis_training_evidence_v4(p_actor uuid, p_auth uuid, p_category text, p_session uuid, p_evidence uuid)\n RETURNS jsonb\n LANGUAGE plpgsql\n STABLE SECURITY DEFINER\n SET search_path TO 'pg_catalog', 'public', 'qpms_training_reports'\nAS $function$\r\ndeclare meta jsonb;\r\nbegin\r\n select jsonb_build_object('bucket',e.storage_bucket,'path',e.storage_path) into meta\r\n from public.training_evidence e join public.training_sessions t on t.id=e.training_session_id\r\n join public.training_categories c on c.id=t.category_id\r\n join public.reliance_retail_store_master m on (t.retail_store_id=m.id or (t.retail_store_id is null and upper(btrim(t.store_code_snapshot))=upper(btrim(m.store_code))))\r\n where e.id=p_evidence and t.id=p_session and c.code=p_category and t.access_client_code='reliance_retail'\r\n and t.status in ('submitted','completed') and e.metadata->>'upload_status'='uploaded'\r\n and upper(btrim(t.store_code_snapshot))=upper(btrim(m.store_code))\r\n and (t.state_snapshot is null or (case upper(t.state_snapshot) when 'KN' then 'KA' else upper(t.state_snapshot) end)=m.state)\r\n and (select count(*) from public.reliance_retail_store_master x where upper(btrim(x.store_code))=upper(btrim(m.store_code)))=1\r\n and qpms_training_reports.allowed(p_actor,p_auth,p_category,m.state)\r\n and e.storage_bucket='training-evidence' and e.storage_path like 'training/'||t.id::text||'/'||e.id::text||'/%'\r\n and exists(select 1 from storage.buckets b where b.id='training-evidence' and b.public=false)\r\n and exists(select 1 from storage.objects o where o.bucket_id=e.storage_bucket and o.name=e.storage_path);\r\n if meta is null then raise exception using errcode='42501',message='Private Training evidence outside verified scope';end if;\r\n return meta;\r\nend $function$\n";

test('set-based MIS signing proposal matches current v4 for valid, missing, wrong scope, and ambiguous store',async()=>{
 const db=new PGlite();
 try{
 const actor='10000000-0000-4000-8000-000000000001',auth='10000000-0000-4000-8000-000000000002',session='10000000-0000-4000-8000-000000000003',store='10000000-0000-4000-8000-000000000004',category='10000000-0000-4000-8000-000000000005';
 const ids=Array.from({length:5},(_,i)=>'20000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create schema storage;create schema qpms_training_reports;
 create table public.training_categories(id uuid primary key,code text);
 create table public.training_sessions(id uuid primary key,category_id uuid,retail_store_id uuid,store_code_snapshot text,state_snapshot text,access_client_code text,status text);
 create table public.training_evidence(id uuid primary key,training_session_id uuid,metadata jsonb,storage_bucket text,storage_path text);
 create table public.reliance_retail_store_master(id uuid primary key,store_code text,state text);
 create table storage.buckets(id text primary key,public boolean);create table storage.objects(bucket_id text,name text);
 create function qpms_training_reports.allowed(a uuid,b uuid,c text,d text) returns boolean language sql stable as $$select a='${actor}' and b='${auth}' and c='hk' and d='TN'$$;
 insert into public.training_categories values('${category}','hk');
 insert into public.reliance_retail_store_master values('${store}','T001','TN');
 insert into public.training_sessions values('${session}','${category}','${store}','T001','TN','reliance_retail','submitted');
 insert into storage.buckets values('training-evidence',false);`);
 await db.exec(original);
 await db.exec(readFileSync(new URL('../../supabase/proposals/retail_mis_training_evidence_batch_n1.sql',import.meta.url),'utf8'));
 for(let i=0;i<4;i++){
  const path=`training/${session}/${ids[i]}/photo.jpg`;
  await db.query('insert into public.training_evidence values($1,$2,$3,$4,$5)',[ids[i],session,JSON.stringify({upload_status:i===1?'pending':'uploaded'}),'training-evidence',path]);
  if(i!==2)await db.query('insert into storage.objects values($1,$2)',['training-evidence',path]);
 }
 const batch=(a=actor,b=auth,c='hk')=>db.query('select public.rpc_retail_mis_training_evidence_batch_v1($1,$2,$3,$4,$5) as data',[a,b,c,session,ids]);
 const baseline=[];
 for(const id of ids){try{const row=await db.query('select public.rpc_retail_mis_training_evidence_v4($1,$2,$3,$4,$5) as data',[actor,auth,'hk',session,id]);baseline.push({id,...row.rows[0].data});}catch(e){assert.equal(e.code,'42501');}}
 assert.deepEqual((await batch()).rows[0].data,baseline);assert.equal(baseline.length,2);
 assert.deepEqual((await batch(auth,actor)).rows[0].data,[]);
 assert.deepEqual((await batch(actor,auth,'technical_mep')).rows[0].data,[]);
 await db.exec("update storage.buckets set public=true");
 assert.deepEqual((await batch()).rows[0].data,[]);
 await db.exec("update storage.buckets set public=false;update public.reliance_retail_store_master set state='KL'");
 assert.deepEqual((await batch()).rows[0].data,[]);
 await db.exec("update public.reliance_retail_store_master set state='TN';insert into public.reliance_retail_store_master values('30000000-0000-4000-8000-000000000001',' T001 ','TN')");
 assert.deepEqual((await batch()).rows[0].data,[]);
 const acl=await db.query("select has_function_privilege('anon','public.rpc_retail_mis_training_evidence_batch_v1(uuid,uuid,text,uuid,uuid[])','execute') anon,has_function_privilege('authenticated','public.rpc_retail_mis_training_evidence_batch_v1(uuid,uuid,text,uuid,uuid[])','execute') authenticated,has_function_privilege('service_role','public.rpc_retail_mis_training_evidence_batch_v1(uuid,uuid,text,uuid,uuid[])','execute') service");
 assert.deepEqual(acl.rows[0],{anon:false,authenticated:false,service:true});
 }finally{await db.close();}
});
