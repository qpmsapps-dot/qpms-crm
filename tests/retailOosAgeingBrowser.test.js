import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {chromium,expect} from '@playwright/test';
import {fixture as executiveReportFixture} from './browser/fixtures/retailExecutiveFixture.js';
const root=fileURLToPath(new URL('../',import.meta.url));
test('OOS register retained with workflow actions; main dashboard hides OOS during development',{timeout:120000},async()=>{
 Object.assign(process.env,{VITE_ENABLE_DEMO_AUTH:'true',VITE_APP_MODE:'demo',VITE_SUPABASE_URL:'',VITE_SUPABASE_ANON_KEY:'',VITE_API_URL:'http://127.0.0.1:4999'});
 const server=await createServer({cacheDir:path.join(os.tmpdir(),'qpms-oos-ageing-vite'),server:{host:'127.0.0.1',port:0,watch:{ignored:[path.resolve('tmp').split(path.sep).join('/')+'/**',path.resolve('dist').split(path.sep).join('/')+'/**']}},logLevel:'error'});await server.listen();
 const browser=await chromium.launch({headless:true}),context=await browser.newContext({viewport:{width:1440,height:1000}}),errors=[];
 await context.route('**/*',route=>['127.0.0.1','localhost'].includes(new URL(route.request().url()).hostname)?route.continue():route.abort());
 await context.addInitScript(()=>{localStorage.setItem('qpms-crm-auth-user',JSON.stringify({id:'fixture-auth',profileId:'fixture-profile',employeeCode:'QPMSADMIN',name:'LOCAL SYNTHETIC QA',role:'Admin',rawRole:'Admin',status:'Active',isActive:true,webAccessEnabled:true,is_demo:true,isDemoReadOnly:true,read_only:false}));sessionStorage.setItem('qpms-crm-backend-token','synthetic-local-token');});
 const now='2026-10-01',rows=Array.from({length:31},(_,i)=>({id:'order-'+i,reference:'QA-LOCAL-'+String(i).padStart(3,'0'),workflow_version:1,status:i%2?'PO_RECORDED':'QUOTED',revision:2,rework_count:1,store_ids:['s'+i],mapped_stores:[{id:'s'+i,store_code:'00'+i,store_name:'Synthetic QA store '+i,state:i<20?'TN':'KA'}],original_items:[{total_amount:1500,quotation_header:{quotation_date:now,totals:{total_amount:1500,taxable_amount:'1200.00',total_gst:'216.00',management_fees:'84.00',source_row:99,raw:{secret:'not display'}}}}],original_po_date:i%2?'2026-10-03':null,original_po_number:i%2?'PO-00'+i:null,status_entered_at:'2026-10-04T18:31:00Z',created_at:'2026-10-01T00:00:00Z',updated_at:'2026-11-02T04:00:00Z',details:{items:[{store_id:'s'+i,description:'Synthetic line item',quantity:1,unit_rate:1500,total_amount:1500}]},history:[{id:'e'+i,action:'CREATE_OOS',actor_id:'synthetic-author',created_at:'2026-10-01T00:00:00Z',revision:1,has_workbook:true,evidence:{fields:{confirming_person_name:'QA Confirming Person',confirming_department:'Commercial',confirmation_reference:'OFFLINE-LOCAL'},confirmation_authenticity:'MIS_SUBMITTED_UNVERIFIED'}}]}));
 // Mix legacy history with a genuine 12-stage row: the dashboard must show only V2.
 rows[30]={...rows[30],workflow_version:2,stage:1,status:'OOS12_QUOTATION_SHARED'};
 let registerRequests=0,historyRequests=0,mutations=0,legacyEnabled=false;
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/**',async route=>{const u=new URL(route.request().url());if(route.request().method()!=='GET')mutations++;let result;
  if(u.pathname.endsWith('/mis/access'))result={active:true,role:'MIS_OOS',operator:true,states:['TN','KA','KL','TG','AP-1','AP-2']};
  else if(u.pathname.endsWith('/oos/register')){registerRequests++;result={complete:true,states:['TN','KA'],rows,twelve_stage_enabled:false};}
  else if(u.pathname.endsWith('/oos/capabilities'))result={writes_enabled:legacyEnabled,environment_writes_enabled:legacyEnabled,database_writes_enabled:legacyEnabled,actions:legacyEnabled?{'order-0':['PO_RECORDED']}:{}};
  else if(u.pathname.includes('/oos/history/')){historyRequests++;result=rows.find(r=>u.pathname.endsWith(r.id)).history;}
  else if(u.pathname.endsWith('/module-reports/dashboard'))return route.fulfill({json:{ok:true,report:executiveReportFixture(u.searchParams.get('from'),u.searchParams.get('to'))}});
  else return route.fulfill({status:403,json:{message:'Synthetic unassigned route'}});
  return route.fulfill({json:{ok:true,result}});
 });
 const base='http://127.0.0.1:'+server.httpServer.address().port,shots=path.join(root,'tmp/oos-ui-screenshots');fs.mkdirSync(shots,{recursive:true});
 const mark=()=>page.evaluate(()=>{const b=document.createElement('p');b.textContent='LOCAL SYNTHETIC QA — NOT PRODUCTION DATA';b.style='background:#fff4d2;color:#744b00;padding:10px;font-weight:bold';document.querySelector('.oos-workspace')?.prepend(b);});
 try{
  await page.goto(base+'/reliance-retail/mis/oos');await page.getByText('31 authorized quotations',{exact:true}).waitFor();
  assert.equal(await page.getByRole('table',{name:'Quotation register'}).locator('tbody tr').count(),20);
  await page.getByRole('button',{name:'Next',exact:true}).click();assert.equal(await page.getByRole('table',{name:'Quotation register'}).locator('tbody tr').count(),11);
  await page.getByRole('button',{name:'Quotation Ageing',exact:false}).click();assert.equal(await page.getByRole('table',{name:'Quotation register'}).locator('th[aria-sort="ascending"]').count(),1);
  const d=page.waitForEvent('download');await page.getByRole('button',{name:'Export Register (Excel)',exact:true}).click();const chunks=[];for await(const c of await(await d).createReadStream())chunks.push(c);const {default:ExcelJS}=await import('exceljs'),book=new ExcelJS.Workbook();await book.xlsx.load(Buffer.concat(chunks));assert.equal(book.getWorksheet('Quotation register').rowCount,32);assert.equal(historyRequests,0);
  const readsBeforeFilter=registerRequests;await page.getByLabel('Geographic state').selectOption('TN');await page.getByText('20 authorized quotations',{exact:true}).waitFor();assert.equal(registerRequests,readsBeforeFilter);
  await page.getByLabel('Quotation month').fill('2026-11');await page.getByText('0 authorized quotations',{exact:true}).waitFor();await page.getByLabel('Quotation month').fill('2026-10');await page.getByText('20 authorized quotations',{exact:true}).waitFor();
  await mark();await page.screenshot({path:path.join(shots,'register-desktop.png'),fullPage:true});
  await page.getByRole('button',{name:'QA-LOCAL-000',exact:true}).click();await page.getByLabel('Quotation details').waitFor();assert.equal(await page.getByText('Original quotation amount',{exact:true}).count(),1);assert.equal(await page.getByText('Original workbook retained',{exact:false}).count(),1);
  assert.equal(await page.getByRole('dialog',{name:'Quotation details',exact:true}).count(),1);
  assert.equal(await page.getByLabel('Financial summary').getByText('Taxable amount',{exact:true}).count(),1);
  assert.equal(await page.getByLabel('Financial summary').getByText('Management fees',{exact:true}).count(),1);
  assert.equal(await page.getByLabel('Financial summary').getByText('source row',{exact:true}).count(),0);
  assert.equal(await page.locator('pre').count(),0);
  await page.getByText('QA Confirming Person',{exact:true}).waitFor();
  assert.equal(await page.getByRole('dialog').locator('.oos-stage-timeline li').count(),12);
  assert.equal(await page.getByRole('dialog').locator('.oos-stage-timeline .completed').count(),0);
  await page.getByRole('button',{name:'Expand drawer'}).click();assert.equal(await page.locator('.oos-drawer-expanded').count(),1);
  await page.getByRole('button',{name:'Reduce drawer'}).click();
  await page.getByRole('dialog').screenshot({path:path.join(shots,'detail-drawer-desktop.png')});
  await page.keyboard.press('Escape');assert.equal(await page.getByRole('dialog').count(),0);
  assert.equal(await page.getByRole('button',{name:'QA-LOCAL-000',exact:true}).evaluate(el=>el===document.activeElement),true);
  const region=page.getByRole('region',{name:'Scrollable quotation register'});assert.ok(await region.evaluate(el=>el.scrollWidth>el.clientWidth));
  assert.equal(await page.getByLabel('Geographic state').locator('option').count(),7);
  await page.getByRole('button',{name:'View History',exact:true}).first().click();await page.getByRole('dialog',{name:'Quotation history',exact:true}).waitFor();await page.getByText('QA Confirming Person',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('Financial summary').count(),0);await page.getByRole('button',{name:'Close drawer'}).click();
  await page.getByRole('button',{name:'QA-LOCAL-000',exact:true}).click();
  await page.setViewportSize({width:390,height:844});await page.waitForFunction(()=>{const aside=document.querySelector('aside');return !aside||aside.getBoundingClientRect().right<=1;});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));assert.equal(await page.getByRole('dialog').evaluate(el=>Math.round(el.getBoundingClientRect().top)),0);await page.screenshot({path:path.join(shots,'detail-drawer-mobile.png')});await page.getByRole('button',{name:'Close drawer'}).click();await page.screenshot({path:path.join(shots,'register-mobile.png'),fullPage:true});await page.getByRole('button',{name:'QA-LOCAL-000',exact:true}).click();
  await page.getByRole('button',{name:'Close drawer'}).click();
  await page.setViewportSize({width:1440,height:1000});
  await page.goto(base+'/reliance-retail');
  await page.getByRole('heading',{name:'Reliance Retail Operations Dashboard',level:1,exact:true}).waitFor();
  await expect(page.getByRole('button',{name:'Export report',exact:true})).toBeEnabled();
  assert.equal(await page.getByRole('table',{name:'Twelve-stage OOS state matrix'}).count(),0,
   'OOS must not appear on the main dashboard while under development');
  assert.equal(await page.getByRole('link',{name:'OOS Tracker'}).count(),0,
   'OOS sidebar must not be clickable');
  await page.getByText('Under development',{exact:true}).waitFor();
  const snapshot=page.getByRole('region',{name:'Monthly KPI summary',exact:true});
  assert.deepEqual(await snapshot.getByRole('heading',{level:2}).allTextContents(),['Attendance','Deep Cleaning','Training','CM/PM','Thermography']);
  // The compact card combines CM/PM, but both existing report routes remain.
  assert.deepEqual(await snapshot.getByRole('link').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href'))),['/reliance-retail/attendance','/reliance-retail/deep-cleaning','/reliance-retail/training','/reliance-retail/cmpm','/reliance-retail/cmpm','/reliance-retail/thermography']);
  await page.screenshot({path:path.join(shots,'main-dashboard-no-oos.png'),fullPage:true});
  await page.goto(base+'/reliance-retail/mis/oos');
  await page.getByText('31 authorized quotations',{exact:true}).waitFor();
  assert.equal(mutations,0);
  legacyEnabled=true;await page.goto(base+'/reliance-retail/mis/oos');await page.getByText('31 authorized quotations',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Update Status',exact:true}).first().click();await page.getByRole('dialog',{name:'Update status',exact:true}).waitFor();
  assert.deepEqual(await page.getByLabel('Next action').locator('option').allTextContents(),['Select action','PO Pending Commercial Confirmation']);
  await page.getByLabel('PO Number',{exact:true}).fill('QA-PO');await page.getByLabel('PO Date',{exact:true}).fill('2026-10-02');await page.getByLabel('Reason',{exact:true}).fill('Local synthetic validation');
  await page.getByRole('button',{name:'Review status change',exact:true}).click();await page.getByRole('dialog',{name:'Confirm genuine status change',exact:true}).waitFor();
  await page.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(mutations,0);
  await page.getByRole('button',{name:'Review status change',exact:true}).click();await page.getByRole('button',{name:'Confirm and save',exact:true}).click();
  await page.getByRole('dialog',{name:'Update status',exact:true}).getByRole('alert').waitFor();assert.equal(mutations,1);assert.deepEqual(errors,[]);
 }finally{await context.close();await browser.close();await server.close();}
});
