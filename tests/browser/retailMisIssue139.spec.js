import {test,expect} from '@playwright/test';
import ExcelJS from 'exceljs';

// Real React routes, synthetic GET responses only. No production sessions/data.
async function seed(page,role='MIS_HK'){
 const calls=[];
 await page.clock.install({time:new Date('2026-12-02T08:00:00Z')});
 await page.addInitScript(role=>{
  localStorage.setItem('qpms-crm-auth-user',JSON.stringify({id:'synthetic',profileId:'synthetic-profile',name:'Synthetic MIS',role,rawRole:role,business:'Reliance Retail',status:'Active',isActive:true,webAccessEnabled:true,authProvider:'demo-fixture',is_demo:true,isDemoReadOnly:true,read_only:false}));
  sessionStorage.setItem('qpms-crm-backend-token','synthetic-local-only');
 },role);
 await page.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(!['127.0.0.1','localhost'].includes(url.hostname))return route.abort();
  if(!url.pathname.startsWith('/api/'))return route.continue();
  const req=route.request();calls.push({path:url.pathname,from:url.searchParams.get('from'),to:url.searchParams.get('to'),state:url.searchParams.get('state'),method:req.method()});
  if(req.method()!=='GET')throw Error('Unexpected mutation in isolated reporting test');
  const states=['AP-1','AP-2'];
  if(url.pathname.endsWith('/mis/access'))return route.fulfill({json:{result:{role,active:true,states,modules:role==='MIS_HK'?['dashboard','operations','attendance-hk','training-hk','cleaning']:['attendance-mepc','stores','fault','maintenance','thermography','training-mepc']}}});
  const state=url.searchParams.get('state')||'AP-1';
  if(!states.includes(state))return route.fulfill({status:403,json:{message:'Outside assigned state'}});
  if(url.pathname.endsWith('/mis/hk-operations'))return route.fulfill({json:{result:{date:'2026-12-02',states:[state],read_only:true,officers:[{employee_code:'SYNTHETIC-'+state,name:'Synthetic '+state+' FO',state,day_status:'Not Started',visits:[],visited_count:0}]}}});
  if(/\/mis\/report\/attendance-(hk|mepc)$/.test(url.pathname)){
   const to=url.searchParams.get('to'),november=to?.startsWith('2026-11'),hk=role==='MIS_HK';
   const store={id:'s-'+state,store_code:state+'-001',store_name:'Synthetic '+state,state,status:'Active'};
   const row={state,hk_aop:hk?2:0,mepc_aop:hk?0:2,total_aop:2,hk_actual:hk&&november?3:0,mepc_actual:!hk&&november?7:0,total_actual:november?(hk?3:7):0,hk_target:6,mepc_target:14,total_target:hk?6:14,hk_pct:november&&hk?50:null,mepc_pct:november&&!hk?50:null,overall_pct:november?50:null,missing_aop:[],missing_dates:[],complete:november};
   const cutoff=november?'2026-11-29':to;
   return route.fulfill({json:{result:{from:url.searchParams.get('from'),to:cutoff,requested_cutoff:to,attendance_cutoff:november?cutoff:null,
    stores:[store],rows:november?[{retail_store_id:store.id,attendance_date:cutoff,class:hk?'HK':'MEPC',credit:hk?3:7}]:[],aop:[],trend:[],
    summary:{cutoff,requested_cutoff:to,attendance_cutoff:november?cutoff:null,states:[row],total:{...row,state:'Total'},stores:[{...row,...store}]}}}});
  }
  if(url.pathname.endsWith('/mis/report/training-hk'))return route.fulfill({json:{result:{counts:{completed_sessions:0},rows:[]}}});
  return route.fulfill({json:{result:{rows:[],stores:[],evidence:[]}}});
 });
 return calls;
}

for(const module of ['dashboard','attendance-hk'])test('HK '+module+' November month selection updates actual request and cutoff',async({page})=>{
 const calls=await seed(page);
 await page.goto('/reliance-retail/mis/'+module);
 await expect(page.getByLabel('From month')).toHaveValue('2026-12');
 await page.getByLabel('From month').fill('2026-11');
 await expect(page.getByLabel('Cutoff date')).toHaveValue('2026-11-30');
 await expect.poll(()=>calls.filter(c=>c.path.endsWith('/report/attendance-hk')).at(-1)).toMatchObject({from:'2026-11-01',to:'2026-11-30',state:'AP-1'});
 if(module==='attendance-hk'){
  await expect(page.getByText(/Attendance updated through: 2026-11-29/)).toBeVisible();
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'Excel',exact:true}).click();
  const book=new ExcelJS.Workbook();await book.xlsx.readFile(await (await download).path());
  expect(book.getWorksheet('Attendance summary').getSheetValues().flat().join('|')).toContain('2026-11-30');
 }
 await page.getByLabel('Cutoff date').fill('2026-12-02');
 await expect(page.getByLabel('From month')).toHaveValue('2026-12');
 await expect.poll(()=>calls.filter(c=>c.path.endsWith('/report/attendance-hk')).at(-1)).toMatchObject({from:'2026-12-01',to:'2026-12-02'});
 expect(calls.every(c=>c.method==='GET')).toBe(true);
});
test('Operations sends selected AP region and updates its employee view',async({page})=>{
 const calls=await seed(page);await page.goto('/reliance-retail/mis/operations');
 await expect(page.getByText('Synthetic AP-1 FO').first()).toBeVisible();
 await page.getByLabel('Authorized State').selectOption('AP-2');
 await expect(page.getByText('Synthetic AP-2 FO').first()).toBeVisible();
 await expect(page.getByText('Synthetic AP-1 FO')).toHaveCount(0);
 expect(calls.filter(c=>c.path.endsWith('/hk-operations')).map(c=>c.state)).toEqual(['AP-1','AP-2']);
});
test('MEPC attendance month change remains a single month and exported summary matches',async({page})=>{
 const calls=await seed(page,'MIS_MEPC');await page.goto('/reliance-retail/mis/attendance-mepc');
 await expect(page.getByLabel('Report from')).toHaveValue('2026-12-01');
 await page.getByLabel('Report from').fill('2026-11-01');
 await expect(page.getByLabel('Report to')).toHaveValue('2026-11-30');
 await expect.poll(()=>calls.filter(c=>c.path.endsWith('/report/attendance-mepc')).at(-1)).toMatchObject({from:'2026-11-01',to:'2026-11-30'});
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export Excel',exact:true}).click();
 const book=new ExcelJS.Workbook();await book.xlsx.readFile(await (await download).path());
 const values=book.getWorksheet('Attendance summary').getSheetValues().flat().join('|');
 expect(values).toContain('2026-11-30');expect(values).toContain('2026-11-29');
});

test('HK switching from a wider activity range cannot silently retain a different attendance month',async({page})=>{
 const calls=await seed(page);await page.goto('/reliance-retail/mis/cleaning');
 await page.getByLabel('From month').fill('2026-11');
 await expect(page.getByLabel('Cutoff date')).toHaveValue('2026-12-02');
 await page.locator('aside nav').getByRole('link',{name:'Attendance',exact:true}).click();
 await expect(page.getByLabel('From month')).toHaveValue('2026-12');
 await expect.poll(()=>calls.filter(c=>c.path.endsWith('/report/attendance-hk')).at(-1)).toMatchObject({from:'2026-12-01',to:'2026-12-02'});
 await expect(page.getByText(/No uploads for the selected month/)).toBeVisible();
});
