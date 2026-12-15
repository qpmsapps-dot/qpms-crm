import {test,expect} from '@playwright/test';
import * as XLSX from 'xlsx';
import fs from 'node:fs/promises';
const base='/api/reliance-retail/mis';
const version='2026-12-15T04:00:00Z';

async function seed(page,{active=true,states=['AP-1'],readOnly=false}={}){
 const calls=[];
 let authActive=active, stage='MEPC', remarks='Before', updated=version;
 await page.addInitScript(({readOnly})=>{
   localStorage.setItem('qpms-crm-auth-user', JSON.stringify({id:'fixture',profileId:'fixture',name:'Synthetic MEPC MIS',role:'MIS_MEPC',rawRole:'MIS_MEPC',state:'AP-2',business:'Reliance Retail',status:'Active',isActive:true,webAccessEnabled:true,authProvider:'demo-fixture',is_demo:true,isDemoReadOnly:true,...(readOnly?{}:{read_only:false})}));
   sessionStorage.setItem('qpms-crm-backend-token','synthetic-token');
 },{readOnly});
 await page.route('**/api/**', async route=>{
   const req=route.request(), url=new URL(req.url());calls.push([req.method(),url.pathname,url.search]);
   if(url.pathname===base+'/access') return route.fulfill({json:{ok:true,result:{active:authActive,role:'MIS_MEPC',states}}});
   if(url.pathname===base+'/report/fault'){
     const stores=[{store_code:'100',state:'AP-1',status:'Active'},{store_code:'200',state:'AP-2',status:'Active'}];
     const rows=stores.map((store,i)=>({...store,id:'fixture-'+i,ticket_no:i===0?'AP1-IN-SCOPE':'AP2-TICKET',store_name:i===0?'Approved Store':'Second State Store',state_code:'TN',stage,remarks,ageing_days:15,can_update:true,is_active:true,updated_at:updated,created_at_source:version}));
     return route.fulfill({json:{ok:true,result:{complete:true,stores,rows,read_only:readOnly,source_snapshots:[{state:'AP-1',original_file_name:'Synthetic scoped IFMS.xlsx',imported_at:version}]}}});
   }
   if(url.pathname===base+'/command/fault'){
     const command=req.postDataJSON();
     calls.push(command);
     stage=command.data.stage;remarks=command.data.remarks;updated='2026-12-15T05:00:00Z';
     return route.fulfill({json:{ok:true,result:{saved:true}}});
   }
   return route.fulfill({status:403,json:{message:'Outside scope'}});
 });
 return {calls,revoke:()=>{authActive=false}};
}

test('MEPC MIS sidebar opens the coordinator layout with AP-1-only export and scoped save',async({page})=>{
 const {calls,revoke}=await seed(page);
 await page.goto('/reliance-retail/mis/stores');
 await page.locator('a[href="/reliance-retail/mis/fault"]').first().click();
 await expect(page).toHaveURL(/\/reliance-retail\/mis\/fault$/);
 await expect(page.getByText('Project Coordinator / MIS View',{exact:true}).first()).toBeVisible();
 await expect(page.getByRole('heading',{name:/IFMS Stage Summary.*Andhra Pradesh - 1/})).toBeVisible();
 await expect(page.getByText(/Synthetic scoped IFMS.xlsx/)).toBeVisible();
 await expect(page.getByText('Only tickets from your assigned states are included.')).toBeVisible();
 await expect(page.locator('input[type=file]')).toHaveCount(0);
 await page.getByRole('button',{name:'Detailed View',exact:true}).click();
 await expect(page.getByRole('button',{name:'AP1-IN-SCOPE'})).toBeVisible();
 await expect(page.getByText('AP2-TICKET')).toHaveCount(0);
 const dl=page.waitForEvent('download');
 await page.getByRole('button',{name:'Export scoped tickets'}).click();
 const book=XLSX.read(await fs.readFile(await (await dl).path()),{type:'buffer'});
 const rows=XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1});
 expect(JSON.stringify(rows)).toContain('AP1-IN-SCOPE');
 expect(JSON.stringify(rows)).not.toContain('AP2-TICKET');
 await page.getByRole('button',{name:'Update',exact:true}).click();
 await expect(page.getByRole('button',{name:'Save',exact:true})).toBeDisabled();
 await page.getByLabel('Update IFMS stage').selectOption('IOT');
 await page.getByLabel('Update remarks').fill('Updated by synthetic MIS');
 await page.getByLabel('Reason for update').fill('Client confirmed');
 await page.getByRole('button',{name:'Save',exact:true}).click();
 await expect(page.getByText('Updated by synthetic MIS',{exact:true})).toBeVisible();
 expect(calls).toContainEqual(['GET',base+'/report/fault','?view=coordinator']);
 expect(calls.find(call=>call.action==='UPDATE')?.data).toMatchObject({id:'fixture-0',stage:'IOT',reason:'Client confirmed',expected_updated_at:version});
 expect(calls.some(call=>Array.isArray(call)&&call[1].startsWith('/api/fault-tracker'))).toBe(false);
 revoke();
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('alert')).toHaveText('Active MEPC MIS assignment required.');
 await expect(page.getByText('AP1-IN-SCOPE')).toHaveCount(0);
});

test('MEPC MIS with multiple assigned states can filter but a read-only report cannot edit',async({page})=>{
 await seed(page,{states:['AP-1','AP-2'],readOnly:true});
 await page.goto('/reliance-retail/mis/fault');
 await page.getByRole('button',{name:'Detailed View',exact:true}).click();
 await expect(page.getByText('AP2-TICKET',{exact:true})).toBeVisible();
 await page.locator('select').filter({has:page.locator('option[value="AP2"]')}).selectOption('AP2');
 await expect(page.getByText('AP1-IN-SCOPE',{exact:true})).toHaveCount(0);
 await expect(page.getByText('AP2-TICKET',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Update',exact:true})).toHaveCount(0);
});

test('inactive MEPC MIS cannot load the ticket report',async({page})=>{
 const {calls}=await seed(page,{active:false});
 await page.goto('/reliance-retail/mis/fault');
 await expect(page.getByRole('alert')).toHaveText('Active MEPC MIS assignment required.');
 expect(calls.some(call=>call[1]===base+'/report/fault')).toBe(false);
});
