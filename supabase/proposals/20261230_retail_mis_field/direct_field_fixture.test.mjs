import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
const db=new PGlite(),id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
for(const file of ['scope_fixture.sql','direct_field_fixture.sql','retail_mis_field_scope_review.sql','retail_mis_checkin_receipt_review.sql','rpc_resolve_mobile_login_profile_baseline.sql','retail_mis_central_login_review.sql','retail_mis_direct_field_integration_review.sql','retail_mis_field_transition_integrity_review.sql'])await db.exec(await readFile(new URL(file,import.meta.url),'utf8'));
const central=id(1),auth=id(101),duty=id(401),store=id(201),visit=id(501),inspection=id(601);
for(const [n,role,code,states,state] of [[1,'CENTRAL_MIS','CENTRAL',[],'TN'],[2,'MIS_MEPC','MEPC',['TN'],'TN'],[3,'FO','FO1',[],'TN'],[4,'MIS_HK','HK',['AP-1'],'AP-1'],[5,'MIS_MEPC','MEPC2',['TN'],'TN']]){
 await db.query("insert into profiles(id,auth_user_id,role,employee_code,is_active,mobile_access_enabled,status,business,state,mobile,email) values($1,$2,$3,$4,true,true,'Active','Reliance Retail',$5,$6,$7)",[id(n),id(n+100),role,code,state,'900000000'+n,code+'@fixture.invalid']);
 if(role!=='FO')await db.query('insert into retail_mis_assignments values($1,$2,$3,$4,$5,true,1)',[id(n),id(n+100),code,role,states]);
}
await db.exec(`insert into reliance_retail_store_master(id,store_code,state,status,store_name,latitude,longitude) values('${store}','S1','TN','Active','TN Store',13.01,80.01),('${id(202)}','S2','AP-1','Active','AP1 Store',13.02,80.02);
insert into fault_tracker_tickets values('${id(999)}');
insert into fo_attendance(id,fo_user_id,employee_code,status) values('${id(402)}','FO1','FO1','active'),('${id(403)}','MEPC','MEPC','active');`);
async function as(role,actor,fn){await db.exec('RESET ROLE; SET ROLE '+role);await db.query("select set_config('request.jwt.claim.sub',$1,false)",[actor||'']);try{return await fn()}finally{await db.exec('RESET ROLE');}}
const currentDate=(await db.query("select ((now() at time zone 'Asia/Kolkata')::date)::text d")).rows[0].d;
const objectPath='CENTRAL/'+currentDate+'/inspection/'+inspection+'/photo.jpg';
const orphanPath='CENTRAL/'+currentDate+'/inspection/'+inspection+'/orphan.jpg';
const claimPath='CENTRAL/'+duty+'/claim.pdf';
const object=(bucket,path,owner=auth,mime='image/jpeg')=>db.query('insert into storage.objects values($1,$2,$3,$4,$5)',[bucket,path,owner,owner,{size:4,mimetype:mime}]);
const deny=async f=>assert.rejects(f,/row-level security|permission denied|retail_mis_/);
test('Central login default off, scoped activation, unique phone and existing FO unchanged',async()=>{
 const lookup=mobile=>as('anon','',async()=>(await db.query('select public.rpc_resolve_mobile_login_profile($1) r',[mobile])).rows[0].r);
 assert.equal((await lookup('9000000001')).status,'role_not_allowed');assert.equal((await lookup('9000000003')).status,'ok');
 await db.exec("update retail_mis_field.control set enabled=true;insert into retail_mis_field.entitlements select profile_id,auth_user_id,employee_code,role,revision,true,'fixture' from retail_mis_assignments");
 assert.equal((await lookup('9000000001')).status,'ok');
 assert.equal((await db.query('select public.rpc_retail_mis_field_configured($1,$2) v',[central,auth])).rows[0].v,true);
 await assert.rejects(db.query('insert into qpms_mis_travel.days(profile_id,ended_at) values($1,null)',[central]),/legacy_travel_start_disabled/);

 await db.exec("update profiles set mobile='9000000001' where role='FO'");
 assert.equal((await lookup('9000000001')).status==='ok'&&(await lookup('9000000001')).email==='CENTRAL@fixture.invalid',false);
 await db.exec("update profiles set mobile='9000000003' where role='FO'");
});
test('Central direct attendance, GPS, legs and live status work without old FO helper; no foreign or null actor',async()=>{
 await as('authenticated',auth,async()=>{
  const started=await db.query('insert into fo_attendance(id,fo_user_id,employee_code,status) values($1,$2,$2,\'active\') returning route_sync_status',[duty,'CENTRAL']);
  assert.equal(started.rows[0].route_sync_status,'pending');
  assert.equal((await db.query('select count(*)::int n from fo_attendance')).rows[0].n,1);
  await deny(db.query("insert into fo_attendance(id,fo_user_id,employee_code,status) values($1,'CENTRAL','CENTRAL','active')",[id(409)]));
  await deny(db.query("update fo_attendance set login_time=login_time-interval '1 hour' where id=$1",[duty]));
  const spoof=await db.query("update fo_attendance set route_sync_status='canonical_v2_incremental_persisted',metadata=$2 where id=$1 returning metadata,route_sync_status",[duty,{shared_km_last_receipt:'fake',km_input_digest:'fake'}]);
  assert.equal(spoof.rows[0].route_sync_status,'pending');assert.equal(spoof.rows[0].metadata.shared_km_last_receipt,undefined);
  await db.query("update fo_attendance set status='Completed',logout_time=now() where id=$1",[duty]);
  await deny(db.query("insert into fo_attendance(id,fo_user_id,employee_code,status) values($1,'CENTRAL','CENTRAL','active')",[id(409)]));
  assert.equal((await db.query("update fo_attendance set status='Active',logout_time=null where id=$1 returning id",[duty])).rows[0].id,duty);

  await deny(db.query("insert into fo_attendance(id,fo_user_id,employee_code,status) values($1,'FO1','FO1','active')",[id(410)]));
  await deny(db.query("insert into fo_attendance(id,fo_user_id,employee_code,status) values($1,'CENTRAL',null,'active')",[id(411)]));
  await db.query("insert into fo_location_logs values($1,'CENTRAL','CENTRAL',$2,null)",[id(701),duty]);
  await deny(db.query("insert into fo_location_logs values($1,'CENTRAL','CENTRAL',$2,null)",[id(702),id(402)]));
  await db.query("insert into fo_travel_legs values($1,'CENTRAL','CENTRAL',$2)",[id(711),duty]);
  await db.query("insert into fo_live_status values($1,'CENTRAL',$2,null)",[id(721),duty]);
  assert.equal((await db.query('delete from fo_attendance where id=$1 returning id',[duty])).rows.length,0);
  assert.equal((await db.query('select count(*)::int n from fault_tracker_tickets')).rows[0].n,0);
 });
});
test('MEPC Start Day preserves NOT NULL pending status even if client supplies a confirmed value',async()=>{
 await as('authenticated',id(105),async()=>{
  const run=await db.query("insert into fo_attendance(id,fo_user_id,employee_code,status,route_sync_status) values($1,'MEPC2','MEPC2','active','canonical_v2_incremental_persisted') returning route_sync_status",[id(412)]);
  assert.equal(run.rows[0].route_sync_status,'pending');
 });
});
test('consumed scoped receipt enables own visit but direct inspection/legacy activity denied',async()=>{
 const e={actual_latitude:13.01,actual_longitude:80.01,site_latitude:13.01,site_longitude:80.01,accuracy_meters:5,gps_timestamp:new Date().toISOString(),radius_outcome:'normal',calculated_distance_meters:0,minimum_plausible_distance_meters:0,warning_category:null};
 const receipt=await as('service_role','',async()=>(await db.query('select public.rpc_retail_mis_issue_checkin($1,$2,$3,$4,$5,$6) receipt',[central,auth,duty,store,'site-valid',e])).rows[0].receipt);
 await as('authenticated',auth,async()=>{
  await db.query("insert into fo_site_visits(id,fo_user_id,employee_code,attendance_id,retail_store_id,store_code,state,business,check_in_time,local_id,metadata,check_in_latitude,check_in_longitude) values($1,'CENTRAL','CENTRAL',$2,$3,'S1','TN','Reliance Retail',$4,'site-valid',$5,13.01,80.01)",[visit,duty,store,e.gps_timestamp,{retail_mis_checkin_receipt:receipt,checkin_gps_timestamp:e.gps_timestamp,checkin_accuracy:e.accuracy_meters}]);
  const create=(n,type,code)=>db.query("insert into fo_activity_submissions(id,fo_user_id,employee_code,attendance_id,site_visit_id,retail_store_id,activity_type,store_code,status,metadata) values($1,'CENTRAL','CENTRAL',$2,$3,$4,$5,$6,'submitted','{\"state\":\"FORGED\"}') returning metadata",[n,duty,visit,store,type,code]);
  await deny(create(id(602),'training','S1'));await deny(create(id(602),'deep_cleaning','S1'));await deny(create(id(602),'inspection','S2'));
  await deny(create(inspection,'inspection','S1'));
  assert.equal((await db.query('select count(*)::int n from fo_activity_submissions')).rows[0].n,0);
 });
});
test('MIS direct inspection storage, even own path, remains denied',async()=>{
 await as('authenticated',auth,async()=>{
  await deny(object('fo-activity-uploads',objectPath));
  await deny(object('fo-activity-uploads',orphanPath));
  await deny(object('training-evidence','CENTRAL/test.jpg'));
  await deny(object('client-deep-cleaning-uploads','CENTRAL/test.jpg'));
 });
});
test('proof bound to own duty and existing object, no status escalation or update/delete, revocation fails closed',async()=>{
 await as('authenticated',auth,async()=>{
  await deny(object('travel-claim-proofs','CENTRAL/'+id(402)+'/claim.pdf',auth,'application/pdf'));
  await object('travel-claim-proofs',claimPath,auth,'application/pdf');
  const claim=(n,path,status)=>db.query("insert into fo_travel_expense_claims(id,fo_user_id,employee_code,attendance_id,status,storage_bucket,proof_file_url,fare_amount) values($1,'CENTRAL','CENTRAL',$2,$3,'travel-claim-proofs',$4,30)",[n,duty,status,path]);
  await deny(claim(id(901),claimPath,'approved'));await deny(claim(id(901),'CENTRAL/'+duty+'/missing.pdf','submitted'));
  await claim(id(901),claimPath,'submitted');
  assert.equal((await db.query("update fo_travel_expense_claims set status='approved' where id=$1 returning id",[id(901)])).rows.length,0);
  assert.equal((await db.query("delete from storage.objects where name=$1 returning name",[claimPath])).rows.length,0);
 });
 await db.exec("update retail_mis_assignments set revision=2 where role='CENTRAL_MIS'");
 await as('authenticated',auth,async()=>{
  assert.equal((await db.query('select count(*)::int n from fo_attendance')).rows[0].n,0);
  assert.equal((await db.query('select count(*)::int n from storage.objects')).rows[0].n,0);
 });
});
test.after(()=>db.close());
