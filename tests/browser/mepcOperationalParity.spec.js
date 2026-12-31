import {test,expect} from '@playwright/test';
import {authorizedAttendanceSummary,authorizedAttendanceTrend} from '../../backend/shared/retailAttendanceReporting.js';
import {maintenanceReport} from '../../backend/shared/retailOperations.js';

test('MEPC MIS uses the matching Retail screens, only assigned MEPC data and same-page training image controls',async({page})=>{
 test.setTimeout(120000);
 await page.clock.setFixedTime(new Date('2026-12-23T04:00:00Z'));
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.addInitScript(()=>{localStorage.setItem('qpms-crm-auth-user',JSON.stringify({id:'fixture',profileId:'fixture',name:'MEPC MIS • Demo',role:'MIS_MEPC',rawRole:'MIS_MEPC',state:'AP-1',business:'Reliance Retail',status:'Active',isActive:true,webAccessEnabled:true,authProvider:'demo-fixture',is_demo:true,isDemoReadOnly:true,read_only:false}));sessionStorage.setItem('qpms-crm-backend-token','synthetic-token');});
const today='2026-12-23',month='2026-12';
const stores=[['s1','DEMO-100','Demo Smart Bazaar'],['s2','DEMO-200','Demo Digital'],['s3','DEMO-300','Demo Fashion Factory']].map(([id,store_code,store_name])=>({id,store_code,store_name,state:'AP-1',status:'Active',can_save:true,store_format:'Demo',city:'Demo city'}));
const att=stores.flatMap((s,j)=>Array.from({length:23},(_,i)=>({retail_store_id:s.id,attendance_date:'2026-12-'+String(i+1).padStart(2,'0'),class:'MEPC',credit:2+(i+j)%2})));
const aop=stores.map(s=>({retail_store_id:s.id,mepc_count:3,hk_count:null,aop_class:'MEPC',effective_from:month+'-01',mepc_cycle_anchor:month+'-01'}));
const opts={stores,attendance:att,aop,cutoff:today,view:'mtd',classes:['MEPC'],authorizedStates:['AP-1'],catalogStores:stores};
const attendance={...authorizedAttendanceSummary(opts),scope:'mepc-mis',can_upload:true,trend:authorizedAttendanceTrend(opts),available_states:['AP-1'],attendance_cutoff:today,requested_cutoff:today,latest_imported_date:today};
const maintenance={...maintenanceReport({today,stores,calls:[{id:'c1',retail_store_id:'s1',kind:'PM',completed_on:'2026-12-21',completed_at:'2026-12-21T10:00:00Z'}],events:[]},month),available_states:['AP-1'],client_report_from:month+'-01',client_report_through:today,reported_maintenance:[{reporting_state:'AP-1',kind:'PM',reported_on:today,reported_percentage:90,completed_tasks:9,pending_tasks:1,total_tasks:10,distinct_stores:3,source_label:'Client Excel · QPMS task rows'}]};
for(const kind of ['cm','pm'])maintenance.modules[kind].rows=maintenance.modules[kind].rows.filter(r=>r.state==='AP-1');
const trainingRows=[{id:'tr1',source_kind:'existing_fo_training',training_class:'MEPC',status:'submitted',training_date:'2026-12-21',retail_store_id:'s1',store_code:'DEMO-100',state:'AP-1',topic_names:['Electrical Safety','Preventive Maintenance'],trainer_name_snapshot:'Demo field officer'}];
const trainingManual={complete:true,can_create:true,stores,rows:[{id:'draft1',store_code:'DEMO-200',store_name:'Demo Digital',activity_date:'2026-12-23',state:'AP-1',topic_id:'topic1',topic_name:'Electrical Safety',trainer_name:'Demo MIS trainer',attendee_count:6,remarks:'Electrical panel safety and tool inspection.',revision:1,status:'draft',can_edit:true}],evidence:[{id:'e1',record_id:'draft1',status:'uploaded'}]};
const thermo={contract:'thermography.v2',scope_digest:'synthetic',today,month,stores,rows:[{id:'thermal1',retail_store_id:'s1',store_code:'DEMO-100',store_name:'Demo Smart Bazaar',state:'AP-1',scheduled_date:'2026-12-21',pdf_verified:true,status:'Completed',filename:'demo-inspection.pdf',file_size:1240000,can_upload:false,can_replace:true,can_write:true,can_approve:false},{id:'thermal2',retail_store_id:'s2',store_code:'DEMO-200',store_name:'Demo Digital',state:'AP-1',scheduled_date:'2026-12-23',pdf_verified:false,status:'Scheduled',can_upload:true,can_write:true}],chart:[{state:'AP-1',scheduled:2,completed:1}],kpi_from:'2026-12-01',kpi_to:today,summary:{scheduled:2,completed:1,percentage:50},monthly:{total:2,completed:1,scheduled:1},total:2,page:0,limit:25,max_bytes:10000000,can_upload:true,can_schedule:true};
const fault={complete:true,stores,rows:stores.map((s,i)=>({...s,id:'f'+i,ticket_no:'DEMO-TICKET-'+(i+1),state_code:'AP1',stage:['MEPC','IOT','Work Completed - Documents Pending'][i],remarks:'Synthetic review record',category:'Technical',category_group:'OTHER',ageing_days:15+i,can_update:true,is_active:true,updated_at:'2026-12-21T04:00:00Z',created_at_source:'2026-12-15T04:00:00Z'})),source_snapshots:[{state:'AP-1',original_file_name:'DEMO AP-1 IFMS.xlsx',imported_at:'2026-12-23T04:00:00Z'}]};
await page.route('**/*',async route=>{const url=new URL(route.request().url());if(url.hostname!=='127.0.0.1'&&url.hostname!=='localhost')return route.abort();return route.continue()});
await page.route('**/api/**',async route=>{
 const req=route.request(),u=new URL(req.url()),p=u.pathname;let result;
 if(req.method()!=='GET')return route.fulfill({status:403,json:{message:'Visual review only; no live writes'}});
 if(p.endsWith('/mis/access'))result={role:'MIS_MEPC',active:true,states:['AP-1'],mepc_training_writes_enabled:true,mepc_fault_import_enabled:true,modules:['attendance-mepc','training-mepc','maintenance','thermography','fault','stores']};
 else if(p.endsWith('/mepc-standard/attendance'))result=attendance;
 else if(p.endsWith('/mepc-standard/attendance/exceptions'))return route.fulfill({json:{ok:true,result:{missing_checkout:3,below_9_hours:2,flagged_records:0,categories:{MEPC:{missing_checkout:3,below_9_hours:2,missing_dates:[],missing_unavailable:0,below_unavailable:0}},details:[],note:'Synthetic review counts'}}});
 else if(p.endsWith('/mepc-standard/maintenance'))result=maintenance;
 else if(p.endsWith('/report/training-mepc'))result=u.searchParams.get('view')==='mis-records'?trainingManual:{category:'technical_mep',read_only:true,from:u.searchParams.get('from'),to:u.searchParams.get('to'),stores,rows:trainingRows,evidence:[],counts:{completed_sessions:trainingRows.length}};
 else if(p.endsWith('/mepc-training/topics'))result=[{id:'topic1',module_name:'Electrical Safety',sort_order:1},{id:'topic2',module_name:'Electrical Systems',sort_order:2},{id:'topic3',module_name:'Preventive Maintenance',sort_order:3}];
 else if(p.endsWith('/thermography/dashboard'))result=thermo;
 else if(p.endsWith('/report/fault'))result=fault;
 else return route.fulfill({status:403,json:{message:'Preview-only scope'}});
 return route.fulfill({json:{ok:true,result}});
});

 for(const [module,title] of [['attendance-mepc','Reliance Retail Attendance'],['training-mepc','MEPC Training'],['maintenance','CM / PM Calls'],['thermography','Thermography'],['fault','Project Coordinator / MIS View']]){
  await page.goto('/reliance-retail/mis/'+module);
  await expect(page.getByText(title,{exact:true}).first()).toBeVisible();
  if(module==='attendance-mepc'){
   await expect(page.getByText('MEPC Attendance',{exact:true})).toBeVisible();
   await expect(page.getByText('HK Attendance',{exact:true})).toHaveCount(0);
   await expect(page.getByRole('button',{name:'Upload Day Attendance'})).toBeVisible();
  }
  if(module==='training-mepc'){
   await page.getByRole('button',{name:'Upload Training Photos'}).click();
   await expect(page.getByRole('heading',{name:'MIS-uploaded MEPC Training'})).toBeVisible();
   await page.getByLabel('MEPC topic').selectOption('topic1');
   await page.getByLabel('Store code',{exact:true}).selectOption('DEMO-100');
   await page.getByLabel('Trainer',{exact:true}).fill('Demo MIS trainer');
   await expect(page.locator('input[type=file]').first()).toBeAttached();
   await expect(page.getByText('HK Training',{exact:true})).toHaveCount(0);
  }
  if(module==='maintenance'){
   await expect(page.getByLabel('CM / PM Calls entry Store Code')).toBeVisible();
   await page.getByLabel('Maintenance kind').selectOption('PM');
   await expect(page.getByRole('region',{name:'PM — state-wise performance table'}).getByRole('row').filter({hasText:'Client-reported tasks'})).toContainText('90%');
   await expect(page.getByRole('button',{name:'Import client Excel',exact:true})).toHaveCount(0);
   const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export Excel',exact:true}).click();
   const chunks=[];for await(const chunk of await (await download).createReadStream())chunks.push(chunk);
   const {default:ExcelJS}=await import('exceljs'),book=new ExcelJS.Workbook();await book.xlsx.load(Buffer.concat(chunks));
   const row=book.getWorksheet('State summary').getRow(3).values;
   expect([row[1],row[5],row[6],row[7]]).toEqual(['AP-1',10,9,1]);
   expect(book.getWorksheet('State summary').rowCount).toBe(3);
  }
  if(module==='thermography')await expect(page.getByRole('button',{name:'Upload Schedule (Excel)'})).toBeVisible();
  if(module==='fault')await expect(page.getByText('Import Excel',{exact:true})).toBeVisible();
 }
 expect(errors).toEqual([]);
});
