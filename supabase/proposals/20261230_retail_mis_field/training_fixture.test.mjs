import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
const db=new PGlite();
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'), l=n=>"'"+id(n)+"'";
const q=s=>db.query(s);
for(const file of ['scope_fixture.sql','training_fixture.sql','training_live_baseline.sql','retail_mis_field_scope_review.sql','retail_mis_training_db_review.sql']) await db.exec(await readFile(new URL(file,import.meta.url),'utf8'));
await db.exec(`CREATE TRIGGER fixture_training_session BEFORE INSERT OR UPDATE ON public.training_sessions FOR EACH ROW EXECUTE FUNCTION public.training_session_write_guard();
CREATE TRIGGER fixture_legacy_guard BEFORE INSERT OR UPDATE ON public.fo_activity_submissions FOR EACH ROW EXECUTE FUNCTION public.training_legacy_write_guard();`);
for(const [n,role,code,states,state] of [[1,'MIS_MEPC','MEPC',['AP-1'],'AP-1'],[2,'MIS_HK','HK',['TN','PY'],'TN'],[3,'MIS_OOS','OOS',['KL'],'KL'],[4,'CENTRAL_MIS','CENTRAL',[],'TN'],[5,'FO','FO',[],'AP-1'],[6,'MIS_MEPC','DISABLED',['AP-1'],'AP-1']]){
 await db.query("insert into public.profiles(id,auth_user_id,role,employee_code,is_active,mobile_access_enabled,status,business,username,state) values($1,$2,$3,$4,true,$5,'Active','Reliance Retail',$4,$6)",[id(n),id(n+100),role,code,n!==6,state]);
 if(role!=='FO') await db.query('insert into public.retail_mis_assignments values($1,$2,$3,$4,$5,true,1)',[id(n),id(n+100),code,role,states]);
}
await db.exec(`insert into public.reliance_retail_store_master values(${l(201)},'AP1','AP-1','Active','AP1'),(${l(202)},'AP2','AP-2','Active','AP2'),(${l(203)},'AP1B','AP-1','Active','AP1B'),(${l(204)},'TN','TN','Active','TN'),(${l(205)},'KL','KL','Active','KL');
insert into public.training_categories values(${l(301)},'hk',true,false,true,'required',false,false,false,8),(${l(302)},'technical_mep',true,false,true,'required',false,false,false,8),(${l(303)},'pest_control',true,false,true,'required',false,false,false,8);
insert into public.training_types values(${l(310)},'toolbox',true);
insert into public.access_clients values('369d2d5f-396f-49f9-a47d-bfbc8f7cb922','reliance_retail','Reliance Retail',true);
insert into public.fo_attendance(id,fo_user_id,employee_code,status,username) values(${l(401)},'MEPC','MEPC','active','MEPC'),(${l(402)},'HK','HK','active','HK'),(${l(403)},'OOS','OOS','active','OOS'),(${l(404)},'CENTRAL','CENTRAL','active','CENTRAL'),(${l(405)},'FO','FO','active','FO');
insert into public.fo_site_visits values
(${l(501)},'MEPC','MEPC',${l(401)},${l(201)},'AP1','AP-1','Reliance Retail',null,now(),null,null),
(${l(502)},'HK','HK',${l(402)},${l(204)},'TN','TN','Reliance Retail',null,now(),null,null),
(${l(503)},'OOS','OOS',${l(403)},${l(205)},'KL','KL','Reliance Retail',null,now(),null,null),
(${l(504)},'CENTRAL','CENTRAL',${l(404)},${l(202)},'AP2','AP-2','Reliance Retail',null,now(),null,null),
(${l(505)},'FO','FO',${l(405)},${l(201)},'AP1','AP-1','Reliance Retail',null,now(),null,null),
(${l(506)},'MEPC','MEPC',${l(401)},${l(202)},'AP2','AP-2','Reliance Retail',null,now(),null,null),
(${l(507)},'MEPC','MEPC',${l(401)},${l(201)},'AP1','AP-1','Reliance Retail',null,null,null,null);
`);
const category=async(person,cat)=>(await q(`select public.training_category_allowed_v4(${l(person)},${l(cat)}) ok`)).rows[0].ok;
const create=(p,a,v,c,s)=>q(`select public.rpc_create_reliance_training_session_v3(${l(p)},${l(a)},${l(v)},${l(c)},${l(310)},current_date,'Synthetic trainer',${l(s)},'test-only') id`);
test('default OFF; existing FO HK path remains available',async()=>{
 assert.equal(await category(1,302),false);
 const r=await create(5,405,505,301,201);assert.ok(r.rows[0].id);
 await db.exec('update retail_mis_field.control set enabled=true');
 await db.exec("insert into retail_mis_field.entitlements(profile_id,auth_user_id,employee_code,role,assignment_revision,enabled,approval_reference) select profile_id,auth_user_id,employee_code,role,revision,true,'fixture-only' from public.retail_mis_assignments");
});
test('exact role categories and Central both, no pest/no disabled',async()=>{
 for(const [n,hk,mep] of [[1,false,true],[2,true,false],[3,false,true],[4,true,true],[5,true,false],[6,false,false]]){
 assert.equal(await category(n,301),hk);
 assert.equal(await category(n,302),mep);
 assert.equal(await category(n,303),false);
 }
});
test('same-person same-duty active visit AND exact same canonical store',async()=>{
 for(const args of [[1,401,501,301,201],[1,401,506,302,202],[1,401,501,302,202],[1,401,501,302,203],[1,401,502,302,201],[1,401,507,302,201],[2,402,502,302,204]]) await assert.rejects(create(...args),/training_(category|store_scope|site_visit)/);
 const r=await create(1,401,501,302,201);assert.ok(r.rows[0].id);
 const hk=await create(2,402,502,301,204);assert.ok(hk.rows[0].id);
 const oos=await create(3,403,503,302,205);assert.ok(oos.rows[0].id);
 const central=await create(4,404,504,302,202);assert.ok(central.rows[0].id);
 assert.equal((await q('select count(*)::int n from public.training_sessions')).rows[0].n,5);
});
test('post-checkout or assignment revocation denies new drafts; no partial envelope',async()=>{
 await db.exec(`update public.fo_site_visits set checkout_time=now() where id=${l(501)}`);
 await assert.rejects(create(1,401,501,302,201),/training_site_visit_not_active/);
 await db.exec(`update public.retail_mis_assignments set active=false where profile_id=${l(3)}`);
 await assert.rejects(create(3,403,503,302,205),/training_mutation_forbidden/);
 assert.equal((await q('select count(*)::int n from public.fo_activity_submissions')).rows[0].n,5);
});
test.after(async()=>db.close());
