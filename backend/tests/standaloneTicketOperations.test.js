import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import express from 'express';
import sharp from 'sharp';
import {createStandaloneTicketOperationsRouter} from '../routes/standaloneTicketOperationsRoutes.js';

const id=n=>'10000000-0000-0000-0000-'+String(n).padStart(12,'0');
const fo=id(1),ops=id(2),unassigned=id(3),inactive=id(4),foreign=id(5),site=id(10),ticket=id(21),ticket2=id(22);
const profile=(actor,role='FO',is_active=true,business='Standalone')=>({id:actor,role,is_active,status:'active',state:'TN',business});
const users={fo:profile(fo),ops:profile(ops,'Operations Manager'),unassigned:profile(unassigned),inactive:profile(inactive,'FO',false),foreign:profile(foreign,'FO',true,'Retail')};

test('disposable PostgreSQL and HTTP: assignment, protected photo, atomic closure, retry',async(t)=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
 create table public.profiles(id uuid primary key,role text,is_active boolean,status text,state text,business text,auth_user_id uuid);
 grant select on public.profiles to service_role;`);
 for(const u of Object.values(users))await db.query('insert into public.profiles values($1,$2,$3,$4,$5,$6,$7)',[u.id,u.role,u.is_active,u.status,u.state,u.business,u.id]);
 for(const name of ['standalone_site_master_staging.sql','standalone_qr_tickets_staging.sql','standalone_ticket_operations_staging.sql'])
   await db.exec(await readFile(new URL('../sql/'+name,import.meta.url),'utf8'));
 await db.query("insert into public.standalone_ticket_sites(id,name,state,branch,services,fo_profile_id,ops_profile_id,created_by) values($1,'Pilot fixture','TN','Chennai',array['HK'],$2,$3,$2)",[site,fo,ops]);
 const original=await sharp({create:{width:12,height:12,channels:3,background:'navy'}}).jpeg().toBuffer();
 for (const [n,tid] of [[31,ticket],[32,ticket2]]) {
  await db.query("insert into public.standalone_otp_challenges(id,site_id,recipient_key,code_digest,expires_at) values($1,$2,'fixture','fixture',now())",[id(n),site]);
  await db.query("insert into public.standalone_qr_tickets(id,site_id,verification_id,request_digest,service,issue,photo_jpeg) values($1,$2,$3,'fixture','HK','Test issue',decode($4,'base64'))",[tid,site,id(n),original.toString('base64')]);
 }
 await db.exec('set role authenticated');
 await assert.rejects(db.query('select public.standalone_assigned_ticket_photo($1,$2,false)',[fo,ticket]),{code:'42501'});
 await assert.rejects(db.query('select public.standalone_transition_ticket($1,$2,$3,null,null,null)',[fo,ticket,'accept']),{code:'42501'});
 await db.exec('reset role; set role service_role');
 await assert.rejects(db.query("update public.standalone_qr_tickets set status='Closed'"),{code:'42501'});
 const rpc=async(name,params)=>{
   const args=Object.values(params);try{
    const q='public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')';
    const list=name==='standalone_list_assigned_tickets';
    const rows=(await db.query(list?'select * from '+q:'select '+q+' as value',args)).rows;
    return {data:list?rows:rows[0].value};
   }catch(error){return {error};}
 };
 const app=express();app.use(express.json());app.use('/tickets',(req,_res,next)=>{req.profile=users[req.get('x-fixture-actor')];next();},createStandaloneTicketOperationsRouter({getClient:()=>({rpc})}));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});t.after(()=>server.close());
 const call=async(actor,path,body)=>fetch('http://127.0.0.1:'+server.address().port+'/tickets'+path,{method:body?'POST':'GET',headers:{'x-fixture-actor':actor,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
 assert.equal((await call('inactive','')).status,403);
 assert.equal((await call('foreign','')).status,403);
 assert.deepEqual((await (await call('unassigned','')).json()).tickets,[]);
 assert.equal((await call('unassigned','/'+ticket+'/photo/before')).status,404);
 assert.equal((await call('unassigned','/'+ticket+'/accept',{p_actor:fo})).status,404);
 const overview=await (await call('ops','?status=Open')).json();
 assert.equal(overview.tickets.length,2);
 assert.equal(overview.tickets[0].can_update,false);
 assert.equal('photo_jpeg' in overview.tickets[0],false);
 assert.equal('client_whatsapp_e164' in overview.tickets[0],false);
 const cursor=new URLSearchParams({before_at:overview.tickets[0].created_at,before_id:overview.tickets[0].id});
 const pageTwo=(await (await call('ops','?'+cursor)).json()).tickets;
 assert.deepEqual(pageTwo.map(t=>t.id),[overview.tickets[1].id]);
 assert.equal((await call('ops','?status=Injected')).status,400);
 const before=await call('ops','/'+ticket+'/photo/before');
 assert.equal(before.headers.get('content-type'),'image/jpeg');
 assert.deepEqual(Buffer.from(await before.arrayBuffer()),original);
 assert.equal((await call('ops','/'+ticket+'/accept',{})).status,403);
 assert.equal((await call('fo','/'+ticket+'/close',{resolution:'Done',photo:'not an image'})).status,409);
 assert.equal((await (await call('fo','/'+ticket+'/accept',{})).json()).status,'In Progress');
 assert.equal((await (await call('fo','/'+ticket+'/accept',{})).json()).status,'In Progress');
 assert.equal((await call('fo','/'+ticket+'/close',{resolution:'Done'})).status,413);
 assert.equal((await call('fo','/'+ticket+'/photo/after')).status,404);
 const close={resolution:'  Done  ',photo:'data:image/jpeg;base64,'+original.toString('base64')};
 const reactions=await Promise.all([call('fo','/'+ticket+'/close',close),call('fo','/'+ticket+'/close',close)]);
 for(const result of reactions)assert.equal((await result.json()).status,'Closed');
 assert.equal((await call('fo','/'+ticket+'/close',{...close,resolution:'Different'})).status,409);
 assert.equal((await call('ops','/'+ticket+'/photo/after')).status,200);
 const closed=(await (await call('ops','?status=Closed')).json()).tickets[0];
 assert.equal(closed.resolution,'Done');
 assert.equal(closed.has_after_photo,true);
 assert.ok(closed.accepted_at&&closed.closed_at);
 await db.exec('reset role');
 await db.query('update public.standalone_ticket_sites set fo_profile_id=$1 where id=$2',[unassigned,site]);
 await db.exec('set role service_role');
 assert.equal((await call('fo','/'+ticket+'/photo/before')).status,404);
 assert.equal((await call('fo','/'+ticket2+'/accept',{})).status,404);
 assert.equal((await (await call('unassigned','/'+ticket2+'/accept',{})).json()).status,'In Progress');
});
