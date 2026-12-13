import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import sharp from 'sharp';
import {sanitizeTicketPhoto,sendStandaloneOtp} from '../routes/standaloneQrTicketRoutes.js';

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
