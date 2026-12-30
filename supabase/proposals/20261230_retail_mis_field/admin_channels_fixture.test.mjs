import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
const db=new PGlite();
const file=p=>readFile(new URL('./'+p,import.meta.url),'utf8');
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const lit=n=>"'"+id(n)+"'";
const q=sql=>db.query(sql);
await db.exec(await file('scope_fixture.sql'));
await db.exec(await file('admin_channels_fixture.sql'));
await db.exec(await file('retail_mis_field_scope_review.sql'));
await db.exec(await file('retail_mis_field_transition_integrity_review.sql'));
await db.exec(await file('retail_mis_user_channels_review.sql'));
await db.exec(`insert into auth.users values(${lit(101)}),(${lit(102)}),(${lit(190)}),(${lit(103)});
 insert into public.profiles(id,auth_user_id,role,employee_code,is_active,mobile_access_enabled,status,business,web_access_enabled)
 values(${lit(90)},${lit(190)},'Admin','TESTADMIN',true,false,'Active','Reliance Retail',true),
 (${lit(1)},${lit(101)},'MIS_HK','HK',true,true,'Active','Reliance Retail',true),
 (${lit(2)},${lit(102)},'MIS_MEPC','MEPC',true,false,'Active','Reliance Retail',true);
 insert into public.retail_mis_assignments(profile_id,auth_user_id,employee_code,role,states,active,revision,previous_profile)
 values(${lit(1)},${lit(101)},'HK','MIS_HK',ARRAY['KL'],true,1,'{}'),
 (${lit(2)},${lit(102)},'MEPC','MIS_MEPC',ARRAY['TN'],true,1,'{}');`);
const save=({n=1,auth=n+100,code=n===1?'HK':'MEPC',role=n===1?'MIS_HK':'MIS_MEPC',states=n===1?['KL']:['TN'],rev,patch={},change=null,actor=90})=>
 db.query('select public.rpc_retail_mis_user_save_channels_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) a',
 [id(actor),id(n),id(auth),code,role,states,'Synthetic admin decision',rev,patch,change]);
const rows=async()=>(await q(`select public.rpc_retail_mis_assignments_channels_v1(${lit(90)}) a`)).rows[0].a;
const row=async n=>(await rows()).find(x=>x.profile_id===id(n));
const field=async n=>(await q(`select public.rpc_retail_mis_field_access(${lit(n)},${lit(n+100)}) a`)).rows[0].a;
const flags=async n=>(await q(`select mobile_access_enabled,web_access_enabled from public.profiles where id=${lit(n)}`)).rows[0];
test('default OFF, old raw flags do not enrol and the assignment remains unchanged on denied grant',async()=>{
 const a=await row(1);assert.equal(a.retail_mis_mobile_access_configured,false);assert.equal(a.retail_mis_mobile_access_enabled,false);assert.equal(a.retail_mis_mobile_access_effective,false);assert.equal(a.retail_mis_mobile_access_ready,false);
 await assert.rejects(save({rev:1,change:true}),/not yet available/);
 assert.equal((await row(1)).revision,1);assert.deepEqual(await field(1),{});
 await save({rev:1,patch:{web_access_enabled:false,mobile_access_enabled:false}});
 assert.deepEqual(await flags(1),{mobile_access_enabled:true,web_access_enabled:false});
 assert.equal((await row(1)).retail_mis_mobile_access_configured,false);
});
test('explicit Mobile Access independently enables exact role; Web-only edits preserve ongoing duty and revision',async()=>{
 await db.exec('update retail_mis_field.control set enabled=true');
 await save({rev:2,change:true});
 assert.deepEqual(await flags(1),{mobile_access_enabled:true,web_access_enabled:false});
 assert.equal((await field(1)).role,'MIS_HK');
 assert.equal((await row(1)).retail_mis_mobile_access_effective,true);
 await db.exec(`insert into public.fo_attendance values(${lit(501)},'HK','HK','active',null)`);
 await save({rev:3,patch:{web_access_enabled:true}});
 assert.equal((await field(1)).revision,4);assert.deepEqual(await flags(1),{mobile_access_enabled:true,web_access_enabled:true});
 await assert.rejects(save({rev:4,change:false}),/Finish and sync/);
 await assert.rejects(save({rev:4,states:['TN']}),/Finish and sync/);
 assert.equal((await field(1)).revision,4);
 await db.exec(`update public.fo_attendance set logout_time=now(),status='completed' where id=${lit(501)}`);
});
test('revocation retains configured row and cannot fall back; scope changes do not silently re-enrol',async()=>{
 await save({rev:4,change:false});
 assert.equal((await row(1)).retail_mis_mobile_access_configured,true);
 assert.deepEqual(await field(1),{});assert.deepEqual(await flags(1),{mobile_access_enabled:false,web_access_enabled:true});
 assert.equal((await q(`select public.rpc_retail_mis_field_configured(${lit(1)},${lit(101)}) a`)).rows[0].a,true);
 await save({rev:5,patch:{web_access_enabled:false,mobile_access_enabled:true}});
 assert.equal((await row(1)).retail_mis_mobile_access_enabled,false);
 assert.deepEqual(await flags(1),{mobile_access_enabled:false,web_access_enabled:false});
 await save({rev:6,change:true});assert.equal((await field(1)).role,'MIS_HK');
 await save({rev:7,states:['TN'],role:'MIS_MEPC'});
 assert.equal((await row(1)).retail_mis_mobile_access_enabled,false);
 assert.deepEqual(await field(1),{});
 await save({rev:8,states:['TN'],role:'MIS_MEPC',change:true});
 assert.equal((await field(1)).role,'MIS_MEPC');
 assert.deepEqual((await field(1)).states,['TN']);
});
test('unrelated MIS and unauthorized admin/authenticated callers cannot grant; legacy open duty blocks enrolment',async()=>{
 assert.equal((await row(2)).retail_mis_mobile_access_configured,false);
 await assert.rejects(save({n:2,rev:1,actor:1,change:true}),/Super Admin/);
 await db.exec(`insert into qpms_mis_travel.days values(${lit(2)},null)`);
 await assert.rejects(save({n:2,rev:1,change:true}),/Finish and sync/);
 await db.exec('update qpms_mis_travel.days set ended_at=now()');
 await db.exec('RESET ROLE; SET ROLE authenticated');
 try{
  await assert.rejects(save({n:2,rev:1,change:true}),/permission denied/);
  await assert.rejects(rows(),/permission denied/);
 }finally{await db.exec('RESET ROLE');}
 await save({n:2,rev:1,change:true});
 assert.equal((await field(2)).role,'MIS_MEPC');
 await assert.rejects(save({n:2,rev:1,change:false}),/Assignment changed/);
 await db.exec(`update public.profiles set auth_user_id=${lit(103)} where id=${lit(2)}`);
 await assert.rejects(save({n:2,auth:103,rev:2,change:true}),/Mobile identity changed/);
 assert.deepEqual(await field(2),{});
});
test.after(async()=>db.close());
