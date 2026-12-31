import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'vite';
import {chromium} from '@playwright/test';
import XLSX from 'xlsx';
import {indiaToday} from '../backend/shared/retailAttendance.js';
import {maintenanceReport} from '../backend/shared/retailOperations.js';

test('Admin previews client report, confirms, sees counts and Excel matches',{timeout:120000},async()=>{
 Object.assign(process.env,{VITE_ENABLE_DEMO_AUTH:'true',VITE_APP_MODE:'demo',VITE_SUPABASE_URL:'',VITE_SUPABASE_ANON_KEY:'',VITE_API_URL:'http://127.0.0.1:4999'});
 const server=await createServer({cacheDir:path.join(os.tmpdir(),'qpms-client-maintenance-test-vite'),server:{host:'127.0.0.1',port:0},logLevel:'error'});await server.listen();
 let browser;try{browser=await chromium.launch({headless:true,...(process.env.QPMS_CHROMIUM_PATH?{executablePath:process.env.QPMS_CHROMIUM_PATH}:{})});}catch(e){await server.close();throw e;}
 const context=await browser.newContext(),page=await context.newPage();
 const today=indiaToday(),month=today.slice(0,7),ref={reporting_state:'KL',kind:'CM',reported_on:today,reported_percentage:90,completed_tasks:9,pending_tasks:1,total_tasks:10,distinct_stores:3,source_label:'Client Excel · QPMS task rows'};
 const source={today,stores:[{id:'00000000-0000-0000-0000-000000000001',store_code:'TEST01',store_name:'Test store',state:'KL',status:'Active',can_save:true}],calls:[],thermography:[],events:[]};
 let confirmed=false,previewed=false;
 await context.addInitScript(()=>{localStorage.setItem('qpms-crm-auth-user',JSON.stringify({id:'test-admin',profileId:'test-profile',employeeCode:'QPMSADMIN',role:'Admin',rawRole:'Admin',name:'Local test',status:'Active',isActive:true,webAccessEnabled:true,is_demo:true,isDemoReadOnly:true,read_only:false}));sessionStorage.setItem('qpms-crm-backend-token','synthetic-local-test-token');});
 await page.route('https://**',r=>r.abort());
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.pathname.endsWith('/client-report/preview')){previewed=true;assert.ok(req.postDataBuffer()?.length);return route.fulfill({json:{result:{sha256:'a'.repeat(64),matched:10,other_vendors:1,excluded_states:[],repeated_ids:1,rows:[ref],current:[{reporting_state:'KL',kind:'CM',previous:null}]}}});}
  if(url.pathname.endsWith('/client-report/confirm')){assert.equal(req.headers()['x-preview-sha256'],'a'.repeat(64));confirmed=true;return route.fulfill({json:{result:{receipt:{duplicate:false}}}});}
  if(url.pathname.endsWith('/module-reports/dashboard'))return route.fulfill({json:{report:{from:url.searchParams.get('from'),to:url.searchParams.get('to'),reported_maintenance:confirmed?[ref]:[],stores:source.stores,modules:{}}}});
  if(url.pathname.endsWith('/operations/maintenance'))return route.fulfill({json:{result:{...maintenanceReport(source,month,Object.fromEntries(url.searchParams)),client_report_from:month+'-01',client_report_through:url.searchParams.get('client_report_through'),reported_maintenance:confirmed?[ref]:[]}}});
  return route.fulfill({json:{}});
 });
 try{
  await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/reliance-retail/cmpm',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Import client Excel',exact:true}).click();
  const workbook=XLSX.utils.book_new();XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet([['Vendor'],['QPMS']]),'Ticket Details');
  await page.getByLabel('Excel file').setInputFiles({name:'client.xlsb',mimeType:'application/octet-stream',buffer:XLSX.write(workbook,{type:'buffer',bookType:'xlsb'})});
  await page.getByRole('button',{name:'Preview counts',exact:true}).click();
  await page.getByRole('button',{name:'Confirm and save counts',exact:true}).waitFor();
  assert.equal(previewed,true);assert.equal(confirmed,false);
  await page.getByRole('button',{name:'Confirm and save counts',exact:true}).click();
  await page.getByText('Client counts saved. Refreshing report.').waitFor();
  await page.getByLabel('Maintenance kind').selectOption('CM');
  const table=page.getByRole('region',{name:'CM — state-wise performance table'});
  const kl=table.getByRole('row').filter({hasText:'Client-reported tasks'});
  await kl.waitFor();assert.match(await kl.textContent(),/KL.*10.*9.*1.*90%/);
  assert.equal(confirmed,true);
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export Excel',exact:true}).click();
  const chunks=[];for await(const chunk of await (await download).createReadStream())chunks.push(chunk);
  const {default:ExcelJS}=await import('exceljs'),book=new ExcelJS.Workbook();await book.xlsx.load(Buffer.concat(chunks));
  const rows=book.getWorksheet('State summary').getRows(3,6).map(r=>r.values);
  const klrow=rows.find(r=>r[1]==='KL');assert.deepEqual(klrow.slice(2,5),[10,9,1]);
  assert.ok(book.getWorksheet('Recorded state summary'));
 }finally{await browser.close();await server.close();}
});
