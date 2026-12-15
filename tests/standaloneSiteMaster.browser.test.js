import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from '@playwright/test';
import {createServer} from 'vite';

test('Stitch Site Master: separate scoped navigation, saved sites, staff search, submit retry and QR download', {timeout:90000}, async()=>{
 const flags=['VITE_STANDALONE_SITE_MASTER_ENABLED','VITE_STANDALONE_TICKET_OPERATIONS_ENABLED','VITE_STANDALONE_QR_TICKETS_ENABLED'];
 const previous=Object.fromEntries([...flags,'VITE_API_URL'].map(key=>[key,process.env[key]]));
 flags.forEach(key=>{process.env[key]='true';});
 process.env.VITE_API_URL='http://127.0.0.1:4999';
 const fixture=`import React from 'react';import{createRoot}from'react-dom/client';import{BrowserRouter,Routes,Route}from'react-router-dom';import{AuthContext}from'/src/context/auth-context.js';import Sidebar from'/src/components/Sidebar.jsx';import SiteMaster from'/src/pages/settings/StandaloneSiteMaster.jsx';import Queue from'/src/pages/StandaloneTickets.jsx';import'/src/index.css';
 const p=new URLSearchParams(location.search);const role=p.get('role')||'Admin';const user={id:'fixture-'+role,profileId:'profile-'+role,authProvider:'supabase',isActive:true,status:'Active',webAccessEnabled:true,rawRole:role,business:'Standalone',state:'TN'};
 const e=React.createElement;createRoot(document.getElementById('root')).render(e(AuthContext.Provider,{value:{user}},e(BrowserRouter,null,e('div',{className:'flex min-h-screen bg-[#e6ecf4]'},e(Sidebar,{isOpen:true}),e('main',{className:'min-w-0 flex-1 px-8 py-8'},e(Routes,null,e(Route,{path:'/standalone/site-master',element:e(SiteMaster)}),e(Route,{path:'/standalone/qpms-test-tickets',element:e(Queue,{pilotAdmin:true})}),e(Route,{path:'/standalone/tickets',element:e(Queue)}),e(Route,{path:'*',element:e('p',null,'Fixture Home')})))))));`;
 const server=await createServer({cacheDir:'/tmp/qpms-stitch-site-master-browser',plugins:[{name:'qpms-stitch-site-master-fixture',resolveId(x){if(x==='virtual:qsm')return '\0qsm';},load(x){if(x==='\0qsm')return fixture;},configureServer(s){s.middlewares.use(async(req,res,next)=>{if(!/^\/(?:__site_master|standalone\/(?:site-master|tickets|qpms-test-tickets))(?:\?|$)/.test(req.url))return next();res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml(req.url,'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@id/__x00__qsm"></script></body></html>'));});}}],server:{host:'127.0.0.1',port:0},logLevel:'error'});
 let browser;
 try{
  await server.listen();
  browser=await chromium.launch({headless:true,...(process.env.STANDALONE_CHROMIUM_PATH?{executablePath:process.env.STANDALONE_CHROMIUM_PATH,args:['--no-sandbox']}:{} )});
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(8500);
  page.on('pageerror',e=>console.error('Browser fixture:',e.message));
  await page.addInitScript(()=>sessionStorage.setItem('qpms-crm-backend-token','synthetic-local-token'));
  const site={id:'fixture-site',name:'QPMS',branch:'Chennai',state:'TN',services:['HK','Security','Technical'],fo_profile_id:'fo1',ops_profile_id:'ops1',client_contact_name:'Fixture Client',client_whatsapp_last4:'1234',can_review_pilot:true};
  const staff=[{id:'fo1',role:'FO',name:'Fixture Field Officer'},{id:'fo2',role:'FO',name:'Alternate FO'},{id:'ops1',role:'Operations Manager',name:'Fixture Ops Manager'}];
  const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII=';
  let allowAdmin=true,saves=0,savedBody,qrRequests=[],navReads=0;
  await page.route('**/api/standalone/site-master**',r=>{
   const req=r.request(), url=new URL(req.url());
   if(url.pathname.endsWith('/pilot-tickets')){
    if(req.method()==='HEAD'){navReads++;return r.fulfill({status:allowAdmin?200:403,body:''});}
    return r.fulfill({json:{tickets:[],next:null}});
   }
   if(url.pathname.endsWith('/qr')){qrRequests.push(url.pathname);if(qrRequests.length===1)return r.fulfill({status:503,json:{message:'Try QR again.'}});return r.fulfill({json:{qr_png_data_url:png}});}
   if(req.method()==='POST'){
    savedBody=req.postDataJSON();if(++saves===1)return r.fulfill({status:409,json:{message:'That site already exists.'}});
    return r.fulfill({status:201,json:{site:{...site,id:'saved-fixture',name:savedBody.name,client_contact_name:null,client_whatsapp_last4:null}}});
   }
   return r.fulfill({json:{sites:[site],staff}});
  });
  await page.route('**/api/standalone/tickets**',r=>r.fulfill({json:{tickets:[],next:null}}));
  await page.goto(origin+'/standalone/site-master');
  const nav=page.locator('nav#qpms-sidebar-nav');
  const group=nav.locator('div').filter({has:page.getByText('Standalone',{exact:true})}).first();
  await group.getByRole('link',{name:'Tickets',exact:true}).waitFor();
  assert.equal(await group.getByRole('link',{name:'Tickets',exact:true}).getAttribute('href'),'/standalone/qpms-test-tickets');
  const siblingLinks=await nav.getByRole('link').evaluateAll(links=>links.map(link=>link.getAttribute('href')));
  assert.equal(siblingLinks.indexOf('/standalone/qpms-test-tickets'),siblingLinks.indexOf('/standalone/site-master')+1);
  assert.equal(navReads,1);
  await page.getByRole('heading',{name:'Saved Sites',exact:true}).waitFor();
  assert.deepEqual(await page.getByRole('columnheader').allTextContents(),['Site Name','Branch','Services','Assigned Staff','Client Contact','Action']);
  await page.getByText('••••1234').waitFor();
  await page.getByRole('button',{name:'View QR'}).click();
  const popup=page.getByRole('dialog');
  await popup.getByRole('button',{name:'Generate QR'}).click();
  await popup.getByRole('alert').getByText('Try QR again.').waitFor();
  await popup.getByRole('button',{name:'Generate QR'}).click();
  await popup.getByAltText('Ticket QR for QPMS').waitFor();
  assert.deepEqual(qrRequests,['/api/standalone/site-master/fixture-site/qr','/api/standalone/site-master/fixture-site/qr']);
  assert.equal(await popup.getByRole('link',{name:'Download PNG'}).getAttribute('href'),png);
  await popup.getByRole('button',{name:'Done'}).click();
  await page.getByRole('button',{name:'Add Site',exact:true}).click();
  await popup.getByRole('heading',{name:'Add Site',exact:true}).waitFor();
  assert.equal(await popup.getByLabel('State',{exact:true}).inputValue(),'TN');
  await popup.getByLabel('Site Name').fill('Office site two');
  await popup.getByLabel('Branch').fill('Chennai');
  await popup.getByText('HK',{exact:true}).click();
  const fo=popup.getByRole('combobox',{name:'Assigned FO',exact:true});
  await fo.fill('field');
  await fo.press('ArrowDown');
  await fo.press('Enter');
  const ops=popup.getByRole('combobox',{name:'Assigned Ops Manager',exact:true});
  await ops.fill('ops');
  await popup.getByRole('option',{name:/Fixture Ops Manager/}).click();
  await popup.getByRole('button',{name:'Save Site'}).click();
  await popup.getByRole('alert').getByText('That site already exists.').waitFor();
  assert.equal(await popup.getByLabel('Site Name').inputValue(),'Office site two');
  assert.equal(await fo.inputValue(),'Fixture Field Officer');
  await popup.getByRole('button',{name:'Save Site'}).click();
  await popup.getByRole('heading',{name:'Site saved'}).waitFor();
  assert.equal(qrRequests.length,2);
  assert.deepEqual(savedBody,{name:'Office site two',state:'TN',branch:'Chennai',services:['HK'],fo_profile_id:'fo1',ops_profile_id:'ops1',client_contact_name:'',client_whatsapp_e164:''});
  await popup.getByRole('button',{name:'Done'}).click();
  await page.getByRole('cell',{name:'Office site two',exact:true}).waitFor();
  await group.getByRole('link',{name:'Tickets',exact:true}).click();
  await page.getByText('Submitted tickets for the QPMS test site. This view is read-only.').waitFor();
  assert.equal(new URL(page.url()).pathname,'/standalone/qpms-test-tickets');
  allowAdmin=false;
  const denied=page.waitForResponse(r=>r.request().method()==='HEAD'&&r.url().endsWith('/pilot-tickets'));
  await page.goto(origin+'/standalone/site-master');
  assert.equal((await denied).status(),403);
  await page.getByRole('heading',{name:'Saved Sites',exact:true}).waitFor();
  assert.equal(await nav.locator('a[href="/standalone/qpms-test-tickets"]').count(),0);
  const before=navReads;
  await page.goto(origin+'/__site_master?role=FO');
  await nav.locator('a[href="/standalone/tickets"]').waitFor();
  assert.equal(await nav.locator('a[href="/standalone/site-master"]').count(),0);
  assert.equal(navReads,before);
 }finally{
  await browser?.close();await server.close();
  for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
 }
});
