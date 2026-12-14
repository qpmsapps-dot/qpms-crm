import assert from 'node:assert/strict';
import express from 'express';
import {createHmac,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import sharp from 'sharp';
import {sanitizeTicketPhoto,sendStandaloneOtp,createStandaloneQrPublicRouter} from '../routes/standaloneQrTicketRoutes.js';

const a='10000000-0000-0000-0000-000000000001',b='10000000-0000-0000-0000-000000000002',c='10000000-0000-0000-0000-000000000003';
const q='10000000-0000-0000-0000-000000000004',r='10000000-0000-0000-0000-000000000005',sid='10000000-0000-0000-0000-000000000010';
const phone='+919999999999';
// Synthetic fixture only; the application always generates a random OTP.
const officeTestCode='101010';
const digestCode=(id,code)=>createHmac('sha256','isolated-test-fixture-key').update(`otp:${id}:${code}`).digest('hex');

test('staging DB: contact, cooldown, delivery, OTP binding, and transactional receipt',async(t)=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec('create role anon; create role authenticated; create role service_role bypassrls; create table public.profiles (id uuid primary key);');
 await db.query('insert into public.profiles values($1),($2),($3)',[a,b,c]);
 for(const name of ['standalone_site_master_staging.sql','standalone_qr_tickets_staging.sql'])await db.exec(await readFile(new URL('../sql/'+name,import.meta.url),'utf8'));
 await db.query('insert into public.standalone_ticket_sites (id,name,state,branch,services,fo_profile_id,ops_profile_id,created_by,client_contact_name,client_whatsapp_e164) values ($1,\'Altezza Test\',\'TN\',\'Chennai\',array[\'HK\'],$2,$3,$4,\'Test Contact\',$5)',[sid,a,b,c,phone]);
 await db.exec('set role anon;');
 await assert.rejects(db.query('select * from public.standalone_otp_challenges'),{code:'42501'});
 await assert.rejects(db.query('select public.standalone_issue_otp($1,$2,$3,$4,$5)',[q,sid,phone,'recipient','digest']),{code:'42501'});
 await db.exec('reset role; set role service_role;');
 const call=async(name,args)=>(await db.query('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as v',args)).rows[0].v;
 const issue=(id=q)=>call('standalone_issue_otp',[id,sid,phone,'recipient',digestCode(id,officeTestCode)]);
 const verify=(id=q,code=officeTestCode,recipient='recipient')=>call('standalone_verify_otp',[sid,id,recipient,digestCode(id,code),'session']);
 assert.equal(await issue(),true);
 assert.equal(await issue(r),false);
 assert.equal(await verify(),false,'provider acceptance is required');
 await db.query("update public.standalone_otp_challenges set delivery_accepted=true, expires_at=now()-interval '1 second' where id=$1",[q]);
 assert.equal(await verify(),false,'expired code cannot verify');
 await db.query("update public.standalone_otp_challenges set expires_at=now()+interval '5 minutes' where id=$1",[q]);
 await db.query('update public.standalone_otp_challenges set delivery_accepted=true where id=$1',[q]);
 assert.equal(await verify(q,'101011'),false);
 assert.equal(await verify(q,officeTestCode,'wrong-recipient'),false);
 assert.equal(await verify(),true);
 assert.equal(await verify(),false);
 const submit=(service='HK',digest='same-payload',photo='/9j/2Q==')=>call('standalone_submit_ticket',[sid,'recipient','session',digest,service,'Issue details',photo]);
 assert.equal(await submit('Security'),null);
 await assert.rejects(submit('HK','same-payload',''),{code:'23514'});
 const receipt=await submit();
 assert.match(receipt,/^ST-/);
 assert.equal(await submit(),receipt);
 assert.equal(await submit('HK','changed-payload'),null);
 assert.equal((await db.query('select count(*)::int as n from public.standalone_qr_tickets')).rows[0].n,1);
});

test('photo boundary decodes real images and rejects bogus bytes',async()=>{
 const p=await sharp({create:{width:45,height:30,channels:3,background:'blue'}}).png().toBuffer();
 const jpeg=await sanitizeTicketPhoto('data:image/png;base64,'+p.toString('base64'));
 assert.equal((await sharp(jpeg).metadata()).format,'jpeg');
 await assert.rejects(sanitizeTicketPhoto('data:image/png;base64,YQ=='),{status:400});
});

test('Meta sender sends a copy-code template to configured recipient using a stubbed provider',async()=>{
 let body;
 await sendStandaloneOtp({env:{STANDALONE_WA_PHONE_ID:'9999999',STANDALONE_WA_TOKEN:'test-only',STANDALONE_WA_API_VERSION:'v27.0',STANDALONE_WA_OTP_TEMPLATE:'pilot_otp'},phone,code:officeTestCode,fetcher:async(_url,request)=>{
  body=JSON.parse(request.body);return {ok:true,json:async()=>({messages:[{id:'synthetic'}]})};
 }});
 assert.equal(body.to,phone.slice(1));
 assert.equal(body.template.components[0].parameters[0].text,officeTestCode);
});

test('signed one-site guest QR: no OTP, protected storage, idempotent submit and quota',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec('create role anon; create role authenticated; create role service_role bypassrls; create table public.profiles(id uuid primary key);');
 await db.query('insert into public.profiles values($1),($2),($3)',[a,b,c]);
 for(const name of ['standalone_site_master_staging.sql','standalone_qr_tickets_staging.sql','standalone_guest_pilot.sql'])
  await db.exec(await readFile(new URL('../sql/'+name,import.meta.url),'utf8'));
 const other=randomUUID();
 for(const [id,name] of [[sid,'Pilot site'],[other,'Other site']])
  await db.query("insert into public.standalone_ticket_sites(id,name,state,branch,services,fo_profile_id,ops_profile_id,created_by) values($1,$2,'TN','Chennai',array['HK'],$3,$4,$5)",[id,name,a,b,c]);
 await db.exec('set role anon');
 await assert.rejects(db.query('select * from public.standalone_qr_tickets'),{code:'42501'});
 await assert.rejects(db.query("select public.standalone_submit_guest_ticket($1,$2,'x','HK','issue','x')",[sid,q]),{code:'42501'});
 await db.exec('reset role; set role service_role');
 const client={from:()=>({select:()=>({eq:(_key,id)=>({maybeSingle:async()=>({data:(await db.query('select id,name,services,client_whatsapp_e164 from public.standalone_ticket_sites where id=$1',[id])).rows[0]})})})}),
  async rpc(name,params){try{const a=Object.values(params);return {data:(await db.query('select public.'+name+'('+a.map((_,i)=>'$'+(i+1)).join(',')+') v',a)).rows[0].v};}catch(error){return {error};}}
 };
 const origin='https://pilot.example',secret='test-fixture-only'.repeat(4);
 const env={STANDALONE_PUBLIC_ORIGIN:origin,STANDALONE_QR_SECRET:secret,STANDALONE_GUEST_PILOT_SITE_ID:sid};
 const app=express();app.use(express.json());app.use('/',createStandaloneQrPublicRouter({getClient:()=>client,env,send:()=>{throw Error('Must not send OTP');}}));
 const server=await new Promise(ok=>{const s=app.listen(0,'127.0.0.1',()=>ok(s));});t.after(()=>server.close());
 const token=id=>id+'.'+createHmac('sha256',secret).update('qr:'+id).digest('hex');
 const call=(id,path='',body,where=origin)=>fetch('http://127.0.0.1:'+server.address().port+'/'+token(id)+path,{method:body?'POST':'GET',headers:{origin:where,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
 assert.deepEqual(await (await call(sid)).json(),{name:'Pilot site',services:['HK'],guest:true});
 assert.equal((await call(other)).status,404);
 assert.equal((await call(sid,'/request',{})).status,404);
 const photo=await sharp({create:{width:20,height:20,channels:3,background:'blue'}}).png().toBuffer();
 const body={request_id:q,service:'HK',issue:'Pilot issue',photo:'data:image/png;base64,'+photo.toString('base64')};
 assert.equal((await call(sid,'/guest-ticket',body,'https://wrong.example')).status,403);
 const first=await call(sid,'/guest-ticket',body);
 assert.equal(first.status,200);
 const receipt=(await first.json()).ticket;
 assert.match(receipt,/^ST-/);
 assert.equal((await (await call(sid,'/guest-ticket',body)).json()).ticket,receipt);
 assert.equal((await call(sid,'/guest-ticket',{...body,issue:'changed'})).status,409);
 for(let i=0;i<4;i++)assert.equal((await call(sid,'/guest-ticket',{...body,request_id:randomUUID()})).status,200);
 assert.equal((await call(sid,'/guest-ticket',{...body,request_id:randomUUID()})).status,429);
 assert.equal((await db.query('select count(*)::int as n from public.standalone_qr_tickets where verification_id is null')).rows[0].n,5);
 assert.equal((await db.query('select count(*)::int as n from public.standalone_otp_challenges')).rows[0].n,0);
 delete env.STANDALONE_GUEST_PILOT_SITE_ID;
 assert.equal((await call(sid,'/guest-ticket',body)).status,404);
});
