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
  {id:'other',site_id:anotherSite,reference:'OTHER',created_at,status:'Open'},
 ];
 let p=actor, reads=0, cursorFilter;
 const c={from(table){
  assert.ok(['standalone_ticket_sites','standalone_qr_tickets'].includes(table));
  if(table==='standalone_qr_tickets')reads++;
  let rows=table==='standalone_ticket_sites'?sites:tickets;
  return {select(columns){assert.doesNotMatch(columns,/photo|whatsapp/);return this;},
   eq(key,value){rows=rows.filter(row=>row[key]===value);return this;},
   order(){return this;},or(value){cursorFilter=value;return this;},
   async maybeSingle(){return {data:rows[0]??null};},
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
  assert.equal((await fetch(url+'?status=Closed')).status,200);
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
  assert.equal((await fetch(url+'/'+cursor+'/photo/before')).status,404);
  routerEnv.STANDALONE_GUEST_PILOT_SITE_ID=anotherSite;
  assert.equal((await fetch(url)).status,403);
  routerEnv.STANDALONE_GUEST_PILOT_SITE_ID=activeSite;
  routerEnv.STANDALONE_QR_TICKETS_ENABLED='false';
  assert.equal((await fetch(url)).status,403);
  assert.equal(reads,previous);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
