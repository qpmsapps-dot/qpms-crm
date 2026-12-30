import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
const db=new PGlite(),id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const profile=id(1),auth=id(101),duty=id(401),store=id(201);
for(const file of ['scope_fixture.sql','training_fixture.sql','training_live_baseline.sql','retail_mis_field_scope_review.sql','retail_mis_training_db_review.sql'])await db.exec(await readFile(new URL(file,import.meta.url),'utf8'));
await db.exec(`alter table public.fo_site_visits add column local_id text unique,add column metadata jsonb,add column check_in_latitude numeric(10,7),add column check_in_longitude numeric(10,7);
alter table public.fo_attendance add column login_time timestamptz DEFAULT(now()-interval '1 hour');
alter table public.training_sessions add column mobile_creation_key text;
alter table public.reliance_retail_store_master add column latitude numeric(10,7),add column longitude numeric(10,7);`);
for(const file of ['retail_mis_checkin_receipt_review.sql','retail_mis_training_receipt_guard_review.sql','training_v4_live_baseline.sql'])await db.exec(await readFile(new URL(file,import.meta.url),'utf8'));
await db.exec(`CREATE TRIGGER fixture_training_session BEFORE INSERT OR UPDATE ON public.training_sessions FOR EACH ROW EXECUTE FUNCTION public.training_session_write_guard();
CREATE TRIGGER fixture_legacy_guard BEFORE INSERT OR UPDATE ON public.fo_activity_submissions FOR EACH ROW EXECUTE FUNCTION public.training_legacy_write_guard();
insert into profiles(id,auth_user_id,role,employee_code,is_active,mobile_access_enabled,status,business,username,state)
 values('${profile}','${auth}','MIS_MEPC','MIS1',true,true,'Active','Reliance Retail','MIS1','TN'),('${id(2)}','${id(102)}','FO','FO1',true,true,'Active','Reliance Retail','FO1','TN');
insert into retail_mis_assignments values('${profile}','${auth}','MIS1','MIS_MEPC',array['TN'],true,1);
update retail_mis_field.control set enabled=true;
insert into retail_mis_field.entitlements values('${profile}','${auth}','MIS1','MIS_MEPC',1,true,'fixture-only');
insert into reliance_retail_store_master values('${store}','S1','TN','Active','Store 1',13.01,80.01);
insert into fo_attendance(id,fo_user_id,employee_code,status,username) values('${duty}','MIS1','MIS1','Active','MIS1'),('${id(402)}','FO1','FO1','Active','FO1');
insert into training_categories values('${id(301)}','hk',true,false,true,'required',false,false,false,8),('${id(302)}','technical_mep',true,false,true,'required',false,false,false,8);
insert into training_types values('${id(310)}','toolbox',true);
insert into access_clients values('369d2d5f-396f-49f9-a47d-bfbc8f7cb922','reliance_retail','Reliance Retail',true);
-- Administrative/legacy fake-checked-in row without private receipt. Native gate must reject.
insert into fo_site_visits(id,fo_user_id,employee_code,attendance_id,retail_store_id,store_code,state,business,check_in_time,metadata)
values('${id(510)}','MIS1','MIS1','${duty}','${store}','S1','TN','Reliance Retail',now(),'{"retail_mis_checkin_receipt_id":"${id(999)}"}'),
('${id(511)}','FO1','FO1','${id(402)}','${store}','S1','TN','Reliance Retail',now(),'{}');`);
async function as(role,actor,run){await db.exec('RESET ROLE; SET ROLE '+role);await db.query("select set_config('request.jwt.claim.sub',$1,false)",[actor||'']);try{return await run()}finally{await db.exec('RESET ROLE');}}
const create=(p,d,v,c,key='fixture-'+v+'-'+c)=>db.query("select public.rpc_create_reliance_training_session_v4($1,$2,$3,$4,$5,current_date,'Synthetic trainer',$6,$7,'fixture-only') id",[p,d,v,c,id(310),store,key]);
test('native Training rejects fabricated check-in, allows existing FO, accepts only consumed exact receipt after actual scoped insert',async()=>{
 await assert.rejects(create(profile,duty,id(510),id(302)),/training_store_scope_forbidden/);
 assert.ok((await create(id(2),id(402),id(511),id(301))).rows[0].id);
 await db.exec(`update fo_site_visits set check_out_time=now(),checkout_time=now() where id='${id(510)}'`);
 const e={actual_latitude:13.01,actual_longitude:80.01,site_latitude:13.01,site_longitude:80.01,accuracy_meters:9.25,gps_timestamp:new Date().toISOString(),radius_outcome:'normal',calculated_distance_meters:0,minimum_plausible_distance_meters:0,warning_category:null};
 const receipt=await as('service_role','',async()=>(await db.query('select public.rpc_retail_mis_issue_checkin($1,$2,$3,$4,$5,$6) receipt',[profile,auth,duty,store,'site-valid',e])).rows[0].receipt);
 await as('authenticated',auth,()=>db.query("insert into fo_site_visits(id,fo_user_id,employee_code,attendance_id,retail_store_id,store_code,state,business,check_in_time,local_id,metadata,check_in_latitude,check_in_longitude) values($1,'MIS1','MIS1',$2,$3,'S1','TN','Reliance Retail',$4,'site-valid',$5,13.01,80.01)",[id(512),duty,store,e.gps_timestamp,{retail_mis_checkin_receipt:receipt,checkin_gps_timestamp:e.gps_timestamp,checkin_accuracy:e.accuracy_meters}]));
 const created=(await create(profile,duty,id(512),id(302))).rows[0].id;assert.ok(created);
 assert.equal((await create(profile,duty,id(512),id(302))).rows[0].id,created);
 await assert.rejects(create(profile,duty,id(512),id(301)),/training_(category|store_scope)/);
 await db.exec(`update fo_site_visits set check_out_time=now(),checkout_time=now() where id='${id(512)}'`);
 await assert.rejects(create(profile,duty,id(512),id(302),'new-key-after-checkout'),/training_site_visit_not_active/);
});
test.after(()=>db.close());
