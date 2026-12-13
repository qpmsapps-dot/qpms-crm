import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import express from 'express';
import {createStandaloneSiteMasterRouter,parseStandaloneSite} from '../routes/standaloneSiteMasterRoutes.js';
const fo='10000000-0000-0000-0000-000000000001',ops='10000000-0000-0000-0000-000000000002',admin='10000000-0000-0000-0000-000000000003';
const valid={name:'Altezza',branch:'Chennai',state:'TN',services:['HK','Security'],client_contact_name:'Test Contact',client_whatsapp_e164:'+919999999999',fo_profile_id:fo,ops_profile_id:ops};
test('validates the Tamil Nadu scope, basic and custom services, exclusions and distinct assignments',()=>{
 assert.deepEqual(parseStandaloneSite({...valid,services:['hk','Security','Events','events']}),{...valid,services:['HK','Security','events']});
 for(const bad of [{services:[]},{state:'KA'},{name:'PVR Marina Mall'},{name:'HDFC'},{name:'Jio'},{name:'Croma'},{fo_profile_id:ops}])assert.equal(parseStandaloneSite({...valid,...bad}),null);
});
test('authenticated site creation checks the active roster again and saves the actual admin ID',async(t)=>{
 let saved,read=0;
 const fixture={
   from(table){
    const chain=Object.fromEntries(['select','eq','ilike','in','not'].map(m=>[m,()=>chain]));
    chain.then=ok=>Promise.resolve(ok({data:[{id:fo,role:'FO'},{id:ops,role:'Operations Manager'}]}));
    chain.insert=row=>{assert.equal(table,'standalone_ticket_sites');saved=row;return chain;};
    chain.single=async()=>({data:saved});
    return chain;
   }
 };
 const app=express();app.use(express.json());app.use((req,_res,next)=>{if(req.headers['x-fixture-admin']==='yes')req.profile={id:admin,is_active:true,status:'Active'};next();});
 app.use('/sites',createStandaloneSiteMasterRouter({getClient:()=>{read++;return fixture;},isAdmin:p=>p.id===admin}));
 const server=app.listen(0,'127.0.0.1');await new Promise(ok=>server.once('listening',ok));t.after(()=>new Promise(ok=>server.close(ok)));
 const post=(data,yes)=>fetch('http://127.0.0.1:'+server.address().port+'/sites',{method:'POST',headers:{'content-type':'application/json',...(yes?{'x-fixture-admin':'yes'}:{})},body:JSON.stringify(data)});
 assert.equal((await post(valid,false)).status,403);assert.equal(read,0);
 assert.equal((await post({...valid,fo_profile_id:admin},true)).status,400);assert.equal(saved,undefined);
 assert.equal((await post({...valid,created_by:ops},true)).status,201);assert.equal(saved.created_by,admin);
});
test('staging SQL uses private writes, rejects duplicate site and enforces profile references',async(t)=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec('create role anon; create role authenticated; create role service_role bypassrls; create table public.profiles (id uuid primary key);');
 await db.query('insert into public.profiles values ($1),($2),($3)',[fo,ops,admin]);
 await db.exec(await readFile(new URL('../sql/standalone_site_master_staging.sql',import.meta.url),'utf8'));
 const insert=(name,foId=fo)=>db.query('insert into public.standalone_ticket_sites(name,state,branch,services,fo_profile_id,ops_profile_id,created_by) values($1,$2,$3,$4,$5,$6,$7)',[name,'TN','Chennai',['HK'],foId,ops,admin]);
 await db.exec('set role service_role;');await insert('Altezza');
 await assert.rejects(insert(' ALTEZZA '),{code:'23505'});
 await assert.rejects(insert('Other','10000000-0000-0000-0000-000000099999'),{code:'23503'});
 await db.exec('reset role; set role authenticated;');
 await assert.rejects(db.query('select * from public.standalone_ticket_sites'),{code:'42501'});
});
