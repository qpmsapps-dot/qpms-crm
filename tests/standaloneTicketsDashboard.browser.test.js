import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from '@playwright/test';
import {createServer} from 'vite';
import {canAccessNavRoute,canAccessRoute,canSeeStandaloneTickets} from '../src/utils/authRoles.js';

const user={profileId:'fixture',authProvider:'supabase',isActive:true,status:'Active',webAccessEnabled:true,rawRole:'FO',business:'Standalone',state:'TN'};
test('Standalone dashboard navigation adds no permissions',()=>{
 assert.equal(canSeeStandaloneTickets(user,true),true);
 assert.equal(canSeeStandaloneTickets({...user,rawRole:'Operations Manager'},true),true);
 for(const diff of [{rawRole:'Branch Head'},{rawRole:'Platform Admin'},{state:'KL'},{business:'Reliance Retail'},{isActive:false},{is_demo:true},{read_only:true},{webAccessEnabled:false},{profileId:''}]){
  assert.equal(canSeeStandaloneTickets({...user,...diff},true),false);
 }
 assert.equal(canSeeStandaloneTickets(user,false),false);
 assert.equal(canAccessRoute(user,'/standalone/tickets'),false);
 assert.equal(canAccessNavRoute(user,'/standalone/tickets'),false);
});

test('live flags: only the relevant Standalone links are visible for each role',async()=>{
 const flags=['VITE_STANDALONE_SITE_MASTER_ENABLED','VITE_STANDALONE_TICKET_OPERATIONS_ENABLED','VITE_STANDALONE_QR_TICKETS_ENABLED'];
 const original=flags.map(key=>process.env[key]);
 for(const key of flags)process.env[key]='true';
 let server;
 try {
  server=await createServer({optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,ws:false},logLevel:'error'});
  const {canAccessNavRoute:canNavigate}=await server.ssrLoadModule('/src/utils/authRoles.js');
  const admin={...user,rawRole:'QPMS Admin'};
  assert.equal(canNavigate(admin,'/standalone/site-master'),true);
  assert.equal(canNavigate(admin,'/standalone/tickets'),false);
  assert.equal(canNavigate(admin,'/standalone/qpms-test-tickets'),true);
  assert.equal(canNavigate(user,'/standalone/qpms-test-tickets'),false);
  assert.equal(canNavigate(user,'/standalone/site-master'),false);
  assert.equal(canNavigate(user,'/standalone/tickets'),true);
  assert.equal(canNavigate({...user,rawRole:'Operations Manager'},'/standalone/tickets'),true);
  assert.equal(canNavigate({...user,business:'Reliance Retail'},'/standalone/tickets'),false);
 } finally {
  await server?.close();
  flags.forEach((key,index)=>{if(original[index]===undefined)delete process.env[key];else process.env[key]=original[index];});
 }
});

test('dashboard browser: filters, FO accepts and closes with photo, Ops Manager stays read-only',{timeout:90000},async()=>{
 process.env.VITE_API_URL='http://127.0.0.1:4999';
 const entry=`import React from 'react'; import {createRoot} from 'react-dom/client'; import Page from '/src/pages/StandaloneTickets.jsx'; import {AuthContext} from '/src/context/auth-context.js'; import '/src/index.css'; const role=new URLSearchParams(location.search).get('role')||'FO'; createRoot(document.getElementById('root')).render(React.createElement(AuthContext.Provider,{value:{user:{profileId:role,rawRole:role}}},React.createElement(Page,{pilotAdmin:role==='Admin'})));`;
 const server=await createServer({cacheDir:'/tmp/qpms-standalone-tickets-browser',plugins:[{name:'standalone-dashboard-fixture',resolveId(x){if(x==='virtual:standalone-dashboard-fixture')return '\0standalone-dashboard-fixture';},load(x){if(x==='\0standalone-dashboard-fixture')return entry;},configureServer(s){s.middlewares.use('/__standalone_dashboard_fixture',async(_req,res)=>{res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/__standalone_dashboard_fixture','<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@id/__x00__standalone-dashboard-fixture"></script></body></html>'));});}}],server:{host:'127.0.0.1',port:0},logLevel:'error'});
 await server.listen();
 let browser;
 try{
  browser=await chromium.launch({headless:true,...(process.env.STANDALONE_CHROMIUM_PATH?{executablePath:process.env.STANDALONE_CHROMIUM_PATH,args:['--no-sandbox']}:{} )});
  const page=await browser.newPage({viewport:{width:420,height:880}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>sessionStorage.setItem('qpms-crm-backend-token','synthetic-local-token'));
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII=','base64');
  const ticket={id:'10000000-0000-0000-0000-000000000001',reference:'ST-FIXTURE',site_name:'Altezza',branch:'Chennai',service:'HK',issue:'Sample issue',status:'Open',created_at:'2026-12-13T04:30:00Z',can_update:true};
  let closeBody,accepts=0,reads=0,closes=0;
  await page.route('**/api/standalone/tickets**',r=>{
   const u=new URL(r.request().url());
   if(u.pathname.endsWith('/accept')){accepts++;ticket.status='In Progress';return r.fulfill({json:{id:ticket.id,status:ticket.status}});}
   if(u.pathname.endsWith('/close')){closeBody=r.request().postDataJSON();if(++closes===1)return r.fulfill({status:503,json:{message:'Could not save ticket closure'}});ticket.status='Closed';ticket.resolution=closeBody.resolution;ticket.has_after_photo=true;return r.fulfill({json:{id:ticket.id,status:ticket.status}});}
   if(u.pathname.includes('/photo/')){reads++;return r.fulfill({body:png,contentType:'image/jpeg'});}
   return r.fulfill({json:{tickets:!u.searchParams.get('status')||u.searchParams.get('status')===ticket.status?[ticket]:[],next:null}});
  });
  const url='http://127.0.0.1:'+server.httpServer.address().port+'/__standalone_dashboard_fixture';
  await page.goto(url);
  await page.getByRole('heading',{name:'Standalone Tickets'}).waitFor();
  await page.getByRole('button',{name:'Closed',exact:true}).click();
  await page.getByText('No assigned tickets match this status.').waitFor();
  await page.getByRole('button',{name:'Open',exact:true}).click();
  await page.getByRole('button',{name:/ST-FIXTURE/}).click();
  await page.getByAltText('Reported photo on ticket').waitFor();
  await page.getByRole('heading',{name:'ST-FIXTURE'}).waitFor();
  assert.equal(await page.getByRole('region',{name:'Ticket queue'}).count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.getByRole('button',{name:'Accept ticket'}).click();
  await page.getByRole('textbox',{name:'Resolution note'}).fill('Cleanup done');
  assert.equal(await page.getByRole('button',{name:'Close Ticket',exact:true}).isDisabled(),true);
  await page.getByLabel('After photo file').setInputFiles({name:'after.png',mimeType:'image/png',buffer:png});
  await page.getByRole('button',{name:'Close Ticket',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'Could not save ticket closure'}).waitFor();
  assert.equal(await page.getByRole('textbox',{name:'Resolution note'}).inputValue(),'Cleanup done');
  await page.getByAltText('Selected After photo').waitFor();
  await page.getByRole('button',{name:'Close Ticket',exact:true}).click();
  await page.getByText('Ticket closed. No WhatsApp message was sent.').waitFor();
  await page.getByAltText('After photo on ticket').waitFor();
  assert.equal(accepts,1);
  assert.equal(closeBody.resolution,'Cleanup done');
  assert.match(closeBody.photo,/^data:image\/png;base64,/);
  assert.ok(reads>=2);
  await page.getByRole('button',{name:'Back to queue'}).click();
  await page.getByText('No assigned tickets match this status.').waitFor();
  await page.getByRole('button',{name:'Closed',exact:true}).click();
  await page.getByRole('button',{name:/ST-FIXTURE/}).waitFor();
  await page.setViewportSize({width:1440,height:900});
  await page.goto(url+'?role=Operations+Manager');
  await page.getByText(/This view is read-only/).waitFor();
  await page.getByText('Date & Time (IST)',{exact:true}).waitFor();
  assert.equal(await page.getByRole('table').count(),1);
  assert.equal(await page.getByRole('columnheader').count(),6);
  assert.equal(await page.locator('.st-filters').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(237, 242, 248)');
  await page.evaluate(()=>document.fonts.ready);
  assert.equal(await page.evaluate(()=>document.fonts.check('700 24px Ticket Archivo')),true);
  await page.getByRole('button',{name:/ST-FIXTURE/}).click();
  await page.getByText('Sample issue').waitFor();
  await page.getByText('Read-only · Operations Manager').waitFor();
  await page.getByAltText('After photo on ticket').waitFor();
  await page.getByText('Cleanup done').waitFor();
  assert.equal(await page.getByRole('button',{name:'Accept ticket'}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Close Ticket'}).count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  let pilotReads=0, pilotPhotos=0;
  await page.route('**/api/standalone/site-master/pilot-tickets**',r=>{
   assert.equal(r.request().method(),'GET');
   if(r.request().url().includes('/photo/')){
    pilotPhotos++;
    return r.fulfill({body:png,contentType:'image/jpeg'});
   }
   pilotReads++;
   return r.fulfill({json:{tickets:[{...ticket,site_name:'QPMS'}],next:null}});
  });
  await page.goto(url+'?role=Admin');
  await page.getByRole('heading',{name:'Standalone Tickets'}).waitFor();
  await page.getByRole('button',{name:/ST-FIXTURE/}).click();
  await page.getByText('Read-only · QPMS test site').waitFor();
  await page.getByText('Cleanup done').waitFor();
  assert.equal(pilotReads,1);
  assert.equal(await page.getByRole('button',{name:'Accept ticket'}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Close Ticket'}).count(),0);
  await page.getByAltText('Reported photo on ticket').waitFor();
  await page.getByAltText('After photo on ticket').waitFor();
  assert.equal(pilotPhotos,2);
  assert.deepEqual(errors,[]);
 }finally{await browser?.close();await server.close();}
});
