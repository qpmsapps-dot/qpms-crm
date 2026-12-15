import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createStandaloneSiteMasterRouter } from '../routes/standaloneSiteMasterRoutes.js';
import { isPlatformAdmin } from '../shared/platformAdmin.js';

const owner='11111111-1111-1111-1111-111111111111';
const nonOwner='22222222-2222-2222-2222-222222222222';
const activeSite='33333333-3333-3333-3333-333333333333';
const anotherSite='44444444-4444-4444-4444-444444444444';
const cursor='55555555-5555-5555-5555-555555555555';
const mediaId='66666666-6666-6666-6666-666666666666';
const foreignId='77777777-7777-7777-7777-777777777777';
const openId='88888888-8888-8888-8888-888888888888';
const hex=String.raw`\xffd8ffe0ffd9`;
const created_at='2026-12-15T08:19:21.012345+00:00';
const actor={id:owner,role:'Admin',status:'Active',is_active:true,web_access_enabled:true};
const env={STANDALONE_QR_TICKETS_ENABLED:'true',STANDALONE_TICKET_OPERATIONS_ENABLED:'true',STANDALONE_GUEST_PILOT_SITE_ID:activeSite};
const path='/pilot-tickets';

test('QPMS pilot Admin list is private, read-only, creator-only and fixed to the configured site',async()=>{
 const sites=[
  {id:activeSite,name:'QPMS',state:'TN',branch:'Chennai',created_by:owner},
  {id:anotherSite,name:'Another site',state:'TN',branch:'Chennai',created_by:owner},
 ];
 const tickets=[
  ...Array.from({length:26},(_,i)=>({id:i===24?cursor:String(i),site_id:activeSite,reference:'QPMS-'+i,created_at,status:'Open',
   service:'HK',issue:'Test',client_whatsapp_e164:'private',photo_jpeg:'private'})),
  {id:foreignId,site_id:anotherSite,reference:'OTHER',created_at,status:'Open',photo_jpeg:hex},
  {id:mediaId,site_id:activeSite,reference:'CLOSED',created_at,status:'Closed',photo_jpeg:hex,after_photo_jpeg:hex},
  {id:openId,site_id:activeSite,reference:'OPEN',created_at,status:'Open',photo_jpeg:hex,after_photo_jpeg:hex},
 ];
 let p=actor, reads=0, cursorFilter;
 const mediaQueries=[];
 const c={from(table){
  assert.ok(['standalone_ticket_sites','standalone_qr_tickets'].includes(table));
  if(table==='standalone_qr_tickets')reads++;
  let rows=table==='standalone_ticket_sites'?sites:tickets;
  let photo=false,filters={};
  return {select(columns){photo=columns==='photo_jpeg'||columns==='after_photo_jpeg';if(!photo)assert.doesNotMatch(columns,/photo|whatsapp/);return this;},
   eq(key,value){filters[key]=value;rows=rows.filter(row=>row[key]===value);return this;},
   order(){return this;},or(value){cursorFilter=value;return this;},
   async maybeSingle(){if(photo){assert.equal(filters.site_id,activeSite);assert.ok(filters.id);mediaQueries.push(filters);}return {data:rows[0]??null};},
   async limit(n){return {data:rows.slice(0,n)};},
  };
 }};
 const routerEnv={...env};
 const app=express();
 app.use((req,_res,next)=>{req.profile=p;next();});
 app.use(createStandaloneSiteMasterRouter({getClient:()=>c,isAdmin:isPlatformAdmin,env:routerEnv}));
 const server=app.listen(0,'127.0.0.1'); await new Promise(resolve=>server.once('listening',resolve));
 const url='http://127.0.0.1:'+server.address().port+path;
 try{
  const result=await fetch(url); assert.equal(result.status,200);
  assert.equal(result.headers.get('cache-control'),'private, no-store');
  const data=await result.json();
  assert.equal(data.tickets.length,25);
  assert.equal(data.next.before_id,cursor);
  assert.ok(data.tickets.every(t=>t.site_name==='QPMS'&&t.can_update===false&&t.reference!=='OTHER'&&
   !('photo_jpeg' in t)&&!('client_whatsapp_e164' in t)));
  const cur=new URLSearchParams({before_at:created_at,before_id:cursor});
  assert.equal((await fetch(url+'?'+cur)).status,200);
  assert.match(cursorFilter,/\.012345\+00:00/);
  const closed=await fetch(url+'?status=Closed');
  assert.equal(closed.status,200);
  assert.equal((await closed.json()).tickets[0].has_after_photo,true);
  const check=await fetch(url,{method:'HEAD'});
  assert.equal(check.status,200);
  assert.equal(await check.text(),'');
  const previous=reads;
  for(const q of ['?site_id='+anotherSite,'?status=unknown','?before_id='+cursor,
   '?before_at=2026-12-15T08%3A19%3A21.012345%2B00%3A00%2Cfoo&before_id='+cursor]){
   assert.equal((await fetch(url+q)).status,400);
  }
  for(p of [null,{...actor,id:nonOwner},{...actor,role:'FO'},{...actor,is_active:false},{...actor,read_only:true},{...actor,web_access_enabled:false}]){
   assert.equal((await fetch(url)).status,403);
  }
  p={...actor,id:nonOwner};
  assert.equal((await fetch(url,{method:'HEAD'})).status,403);
  p=actor;
  assert.equal((await fetch(url,{method:'POST'})).status,404);
  assert.equal((await fetch(url+'/'+cursor+'/accept',{method:'POST'})).status,404);
  routerEnv.STANDALONE_GUEST_PILOT_SITE_ID=anotherSite;
  assert.equal((await fetch(url)).status,403);
  routerEnv.STANDALONE_GUEST_PILOT_SITE_ID=activeSite;
  routerEnv.STANDALONE_QR_TICKETS_ENABLED='false';
  assert.equal((await fetch(url)).status,403);
  assert.equal(reads,previous);
  routerEnv.STANDALONE_QR_TICKETS_ENABLED='true';
  const photo=(id,kind)=>fetch(url+'/'+id+'/photo/'+kind);
  for(const kind of ['before','after']){
   const r=await photo(mediaId,kind);
   assert.equal(r.status,200);
   assert.equal(r.headers.get('content-type'),'image/jpeg');
   assert.equal(r.headers.get('cache-control'),'private, no-store');
   assert.equal(Buffer.from(await r.arrayBuffer()).toString('hex'),'ffd8ffe0ffd9');
  }
  assert.equal((await photo(foreignId,'before')).status,404);
  assert.equal((await photo(openId,'after')).status,404);
  assert.equal((await photo(mediaId,'unknown')).status,404);
  const queries=mediaQueries.length;
  for(p of [null,{...actor,id:nonOwner},{...actor,role:'FO'},{...actor,is_active:false},{...actor,read_only:true}]){
   assert.equal((await photo(mediaId,'before')).status,403);
  }
  assert.equal(mediaQueries.length,queries);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
