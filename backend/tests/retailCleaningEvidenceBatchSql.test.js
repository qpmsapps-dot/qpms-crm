import {PGlite} from '@electric-sql/pglite';
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
const original="CREATE OR REPLACE FUNCTION public.rpc_retail_mis_existing_evidence(p_actor uuid, p_module text, p_record uuid, p_evidence uuid)\n RETURNS jsonb\n LANGUAGE plpgsql\n STABLE SECURITY DEFINER\n SET search_path TO 'pg_catalog', 'public'\nAS $function$declare result jsonb;begin\r\n if p_module='cleaning' then\r\n  select jsonb_build_object('bucket',e.storage_bucket,'path',e.storage_path) into result from public.client_deep_cleaning_uploads e join public.client_deep_cleaning_submissions r on r.id=e.submission_id join public.reliance_retail_store_master s on s.id=r.retail_store_id\r\n  where r.id=p_record and e.id=p_evidence and upper(btrim(r.store_code))=upper(btrim(s.store_code)) and r.state=s.state and e.upload_status='uploaded' and e.storage_bucket='client-deep-cleaning-uploads' and starts_with(e.storage_path,'deep-cleaning/reliance-retail/'||regexp_replace(s.store_code,'[^a-zA-Z0-9_-]','-','g')||'/'||r.id::text||'/') and public.retail_mis_allowed(p_actor,p_module,s.state);\r\n elsif p_module in ('training-hk','training-mepc') then\r\n  select jsonb_build_object('bucket',e.storage_bucket,'path',e.storage_path) into result from public.training_evidence e join public.training_sessions r on r.id=e.training_session_id join public.training_categories c on c.id=r.category_id join public.reliance_retail_store_master s on s.id=r.retail_store_id\r\n  where r.id=p_record and e.id=p_evidence and upper(btrim(r.store_code_snapshot))=upper(btrim(s.store_code)) and s.state=case when r.state_snapshot='KN' then 'KA' else r.state_snapshot end and r.access_client_code='reliance_retail' and e.storage_bucket='training-evidence' and starts_with(e.storage_path,'training/'||r.id::text||'/'||e.id::text||'/') and c.code=case when p_module='training-hk' then 'hk' else 'technical_mep' end and public.retail_mis_allowed(p_actor,p_module,s.state);\r\n end if;\r\n if result is null or result->>'path' ~ '(^|/)(\\.\\.?)(/|$)' or position(E'\\\\' in result->>'path')>0 or not exists(select 1 from storage.buckets where id=result->>'bucket' and public is false) or not exists(select 1 from storage.objects where bucket_id=result->>'bucket' and name=result->>'path') then raise exception using errcode='42501',message='Private existing evidence outside assigned module/state';end if;return result;end;$function$\n";
test('Cleaning batch matches existing single evidence metadata and rejects private scope/path failures',async()=>{
 const db=new PGlite();
 try{
 const id=n=>'90000000-0000-4000-8000-'+String(n).padStart(12,'0'),actor=id(1),store=id(2),record=id(3),ids=[id(11),id(12)];
 await db.exec(`create role anon;create role authenticated;create role service_role;create schema storage;
 create table storage.buckets(id text primary key,public boolean);create table storage.objects(bucket_id text,name text);
 create table public.client_deep_cleaning_uploads(id uuid primary key,submission_id uuid,storage_bucket text,storage_path text,upload_status text);
 create table public.client_deep_cleaning_submissions(id uuid primary key,retail_store_id uuid,store_code text,state text);
 create table public.reliance_retail_store_master(id uuid primary key,store_code text,state text);
 create function public.retail_mis_allowed(a uuid,m text,s text) returns boolean language sql stable as $$select a='${actor}' and m='cleaning' and s='TN'$$;
 insert into public.reliance_retail_store_master values('${store}','T001','TN');
 insert into public.client_deep_cleaning_submissions values('${record}','${store}','T001','TN');
 insert into storage.buckets values('client-deep-cleaning-uploads',false);`);
 await db.exec(original);
 await db.exec(readFileSync(new URL('../../supabase/proposals/retail_mis_cleaning_evidence_batch_n1.sql',import.meta.url),'utf8'));
 for(const [i,eid] of ids.entries()){
  const p=`deep-cleaning/reliance-retail/T001/${record}/${i?'after':'before'}/photo.jpg`;
  await db.query('insert into public.client_deep_cleaning_uploads values($1,$2,$3,$4,$5)',[eid,record,'client-deep-cleaning-uploads',p,'uploaded']);
  await db.query('insert into storage.objects values($1,$2)',['client-deep-cleaning-uploads',p]);
 }
 const batch=(a=actor,requested=ids)=>db.query('select public.rpc_retail_mis_cleaning_evidence_batch_v1($1,$2,$3) data',[a,record,requested]);
 const expected=[];for(const eid of ids)expected.push({id:eid,...(await db.query("select public.rpc_retail_mis_existing_evidence($1,'cleaning',$2,$3) data",[actor,record,eid])).rows[0].data});
 assert.deepEqual((await batch()).rows[0].data,expected);
 await assert.rejects(batch(id(99)),{code:'42501'});await assert.rejects(batch(actor,[ids[0],id(99)]),{code:'42501'});
 await db.exec("update storage.buckets set public=true");await assert.rejects(batch(),{code:'42501'});
 await db.exec("update storage.buckets set public=false;update public.client_deep_cleaning_uploads set storage_path=storage_path||'/../secret'");
 await db.exec("insert into storage.objects select storage_bucket,storage_path from public.client_deep_cleaning_uploads");await assert.rejects(batch(),{code:'42501'});
 const acl=await db.query("select has_function_privilege('anon','public.rpc_retail_mis_cleaning_evidence_batch_v1(uuid,uuid,uuid[])','execute') anon,has_function_privilege('authenticated','public.rpc_retail_mis_cleaning_evidence_batch_v1(uuid,uuid,uuid[])','execute') authenticated,has_function_privilege('service_role','public.rpc_retail_mis_cleaning_evidence_batch_v1(uuid,uuid,uuid[])','execute') service");
 assert.deepEqual(acl.rows[0],{anon:false,authenticated:false,service:true});
 }finally{await db.close();}
});
