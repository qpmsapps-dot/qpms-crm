import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
const db=new PGlite(),id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
for(const file of ['scope_fixture.sql','cleaning_fixture.sql','retail_mis_field_scope_review.sql','rpc_client_cleaning_store_lock_v1_baseline.sql','rpc_client_cleaning_phase1b_v1_baseline.sql','retail_mis_deep_cleaning_independent_review.sql'])
 await db.exec(await readFile(new URL(file,import.meta.url),'utf8'));
await db.exec(`REVOKE ALL ON FUNCTION public.rpc_client_cleaning_phase1b_v1(uuid,uuid,text,jsonb),public.rpc_client_cleaning_store_lock_v1(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
 GRANT EXECUTE ON FUNCTION public.rpc_client_cleaning_phase1b_v1(uuid,uuid,text,jsonb),public.rpc_client_cleaning_store_lock_v1(uuid,uuid,uuid,text) TO service_role;`);
for(const [n,role,code,states,state] of [[1,'MIS_HK','HK',['TN'],'TN'],[2,'MIS_MEPC','MEPC',['TN'],'TN'],[3,'MIS_OOS','OOS',['TN'],'TN'],[4,'CENTRAL_MIS','CENTRAL',[],'TN'],[5,'FO','FO',[],'TN']]){
 await db.query("insert into profiles(id,auth_user_id,role,employee_code,is_active,mobile_access_enabled,status,business,state) values($1,$2,$3,$4,true,true,'Active','Reliance Retail',$5)",[id(n),id(n+100),role,code,state]);
 if(role!=='FO')await db.query('insert into retail_mis_assignments values($1,$2,$3,$4,$5,true,1)',[id(n),id(n+100),code,role,states]);
}
await db.exec(`insert into reliance_retail_store_master(id,store_code,state,status,store_name) values
('${id(201)}','DUP','TN','Active','TN Store'),('${id(202)}','DUP','AP-1','Active','AP1 Store'),('${id(203)}','OLD','TN','Inactive','Inactive Store');`);
const payload=(req,store=id(201),code='DUP')=>({request_id:id(req),retail_store_id:store,store_code:code,deep_cleaning_date:'2026-12-27',evidence_format:'paired_v1'});
async function cmd(n,action,body,role='service_role',auth=id(n+100)){
 await db.exec('RESET ROLE; SET ROLE '+role);
 try{return (await db.query('select public.rpc_client_cleaning_phase1b_v1($1,$2,$3,$4) r',[id(n),auth,action,body])).rows[0].r.record}
 finally{await db.exec('RESET ROLE');}
}
let draft,central,fo;
test('default-off denies field; normal FO uses old contract; exact ACL prevents direct employee call',async()=>{
 await assert.rejects(cmd(1,'begin',payload(601)),/Verified Retail HK\/Central MIS/);
 await assert.rejects(cmd(1,'begin',payload(601),'authenticated'),/permission denied/);
 fo=await cmd(5,'begin',payload(605));assert.equal(fo.status,'draft');
 await db.exec("update retail_mis_field.control set enabled=true; insert into retail_mis_field.entitlements select profile_id,auth_user_id,employee_code,role,revision,true,'fixture' from retail_mis_assignments;");
});
test('HK scoped exact store; Central explicit canonical duplicate code; MEPC/OOS excluded',async()=>{
 draft=await cmd(1,'begin',payload(601));assert.equal(draft.retail_store_id,id(201));assert.equal(draft.submitted_by_employee_code,'HK');
 const replay=await cmd(1,'begin',payload(601));assert.equal(replay.id,draft.id);
 await assert.rejects(cmd(1,'begin',payload(602,id(202))),/Authorized (active|unique active)/);
 await assert.rejects(cmd(1,'begin',payload(602,id(203),'OLD')),/Authorized active/);
 await assert.rejects(cmd(1,'begin',payload(602,id(201),'WRONG')),/Authorized active/);
 await assert.rejects(cmd(2,'begin',payload(603)),/Active authenticated Retail FO/);
 await assert.rejects(cmd(3,'begin',payload(604)),/Active authenticated Retail FO/);
 central=await cmd(4,'begin',payload(606,id(202)));assert.equal(central.retail_store_id,id(202));
 await assert.rejects(cmd(4,'begin',{...payload(607,id(202)),schedule_id:id(999)}),/Schedule\/outcome/);
 await assert.rejects(cmd(4,'update',{submission_id:draft.id,remarks:'forged'}),/Owned submission required/);
});
test('native evidence paths, object receipt, paired completion and exact idempotent finalize',async()=>{
 const prefix='deep-cleaning/reliance-retail/DUP/'+draft.id+'/';
 await assert.rejects(cmd(1,'finalize',{submission_id:draft.id}),/Complete pairs/);
 const pair=id(700);
 const make=(n,type,mime,path)=>({submission_id:draft.id,request_id:id(n),upload_type:type,mime_type:mime,file_size:4,original_filename:type,storage_path:path,...(type==='before'||type==='after'?{pair_id:pair,pair_order:1}:{})});
 await assert.rejects(cmd(1,'intent',make(711,'before','image/jpeg','foreign/path.jpg')),/Server-issued object path/);
 for(const [n,type,mime,ext,folder] of [[711,'before','image/jpeg','jpg','before'],[712,'after','image/jpeg','jpg','after'],[713,'document','application/pdf','pdf','documents']]){
  const path=prefix+folder+'/'+id(n)+'.'+ext,b=make(n,type,mime,path);
  const u=await cmd(1,'intent',b);const same=await cmd(1,'intent',b);assert.equal(u.id,same.id);
  const completion={submission_id:draft.id,upload_id:u.id,upload_type:type,mime_type:mime,file_size:4,storage_bucket:'client-deep-cleaning-uploads',storage_path:path};
  await assert.rejects(cmd(1,'complete',completion),/Storage object missing/);
  await db.query('insert into storage.objects values($1,$2,$3)',['client-deep-cleaning-uploads',path,{size:4,mimetype:mime}]);
  assert.equal((await cmd(1,'complete',completion)).upload_status,'uploaded');
 }
 const saved=await cmd(1,'finalize',{submission_id:draft.id});assert.equal(saved.status,'submitted');assert.equal(saved.deep_cleaning_date,'2026-12-27');
 assert.equal((await cmd(1,'finalize',{submission_id:draft.id})).submitted_at,saved.submitted_at);
 await assert.rejects(cmd(1,'update',{submission_id:draft.id,remarks:'changed'}),/Submitted evidence is immutable/);
});
test('revoked assignment and cross-state historical row fail closed; FO unchanged',async()=>{
 await db.exec("update retail_mis_assignments set revision=2 where role='MIS_HK'");
 await assert.rejects(cmd(1,'finalize',{submission_id:draft.id}),/Verified Retail HK\/Central MIS/);
 await db.exec("update reliance_retail_store_master set state='AP-2' where id='"+id(202)+"'");
 await assert.rejects(cmd(4,'update',{submission_id:central.id,remarks:'changed'}),/Owned submission required/);
 assert.equal((await cmd(5,'update',{submission_id:fo.id,remarks:'FO intact'})).remarks,'FO intact');
});
test.after(()=>db.close());
