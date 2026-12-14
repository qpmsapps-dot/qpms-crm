import {test,expect} from '@playwright/test';
const store={id:'store',store_code:'SYN1',store_name:'Synthetic Training Store',state:'TN',status:'Active'};
const rows=[{id:'session',category:{code:'hk'},store,training_class:'HK',state:'TN',training_date:'2026-11-09',submitted_at:'2026-11-09T05:30:00Z',trainer_name:'Synthetic Trainer',attendee_count:null,topic_count:1,evidence_count:2,status:'submitted'}];
async function seed(page,{empty=false,denied=false,missingCounts=false}={}){await page.addInitScript(()=>{localStorage.setItem('qpms-crm-auth-user',JSON.stringify({id:'synthetic',profileId:'synthetic',name:'Synthetic Admin',role:'Admin',rawRole:'Admin',business:'Reliance Retail',status:'Active',isActive:true,webAccessEnabled:true,authProvider:'demo-fixture',is_demo:true,isDemoReadOnly:true}));sessionStorage.setItem('qpms-crm-backend-token','synthetic-token');});await page.route('**/api/**',route=>{const path=new URL(route.request().url()).pathname;if(route.request().method()!=='GET')throw Error('No operational writes allowed');if(path.endsWith('/module-reports/training'))return route.fulfill({json:{report:{rows:empty?[]:missingCounts?rows.map(row=>({...row,evidence_count:null})):rows}}});if(path.endsWith('/api/training/sessions'))return route.fulfill({json:{sessions:[...rows,{id:'unrelated',evidence_count:99}]}});if(path.includes('/view-url'))return route.fulfill(denied?{status:403,json:{message:'Synthetic private evidence denied'}}:{json:{view:{url:'https://evidence.invalid/photo.jpg'}}});if(path.includes('/api/training/sessions/'))return route.fulfill({json:{session:{...rows[0],created_at:'2026-11-09T04:00:00Z'},topics:[{id:'topic',topic:{module_name:'Synthetic topic'},is_covered:true}],attendees:[],evidence:[{id:'photo',evidence_type:'topic_photo',mime_type:'image/jpeg',file_name:'Synthetic photo.jpg'},{id:'proof',evidence_type:'additional_document',mime_type:'application/pdf',file_name:'Completion proof.pdf'}],events:[]}});if(path.includes('/unified-master'))return route.fulfill({json:{snapshot:{stores:[store],zones:[],fos:[],assignments:[],store_zone_history:[],epoch_at:'2026-01-01',permissions:[],aop:[],attendance:[],proposals:[]}}});if(path.includes('/ifms-history'))return route.fulfill({json:{report:{rows:[],total:0}}});return route.fulfill({json:{}});});await page.route('https://evidence.invalid/**',route=>route.fulfill({headers:{'access-control-allow-origin':'*'},contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="lightblue"/></svg>'}));}
test('Training V2 filters, evidence drawer and responsive shell preserve authorization',async({page})=>{await seed(page);await page.goto('/reliance-retail/training');await expect(page.getByRole('heading',{name:'HK & MEPC Training',exact:true})).toBeVisible();await expect(page.locator('.dc-kpi').first().locator('strong')).toHaveText('1');await expect(page.locator('.dc-kpi').nth(1).locator('strong')).toHaveText('N/A');await page.getByLabel('Training Class',{exact:true}).selectOption('MEPC');await expect(page.locator('.dc-kpi').first().locator('strong')).toHaveText('0');await page.getByRole('button',{name:'Reset',exact:true}).click();await page.getByRole('button',{name:'View Training evidence for SYN1'}).click();await expect(page.getByRole('complementary',{name:'Training Details'})).toBeVisible();await page.getByRole('button',{name:'Load photo',exact:true}).click();await page.getByRole('button',{name:'Preview Synthetic photo.jpg'}).click();await expect(page.getByRole('dialog',{name:'Training photo preview'})).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);for(const [width,height]of [[1127,701],[768,1024],[390,844]]){await page.setViewportSize({width,height});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+2);}await page.getByRole('button',{name:'Close Training details',exact:true}).click();await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(392);});
test('Training V2 private evidence denial exposes no image',async({page})=>{await seed(page,{denied:true});await page.goto('/reliance-retail/training');await page.getByRole('button',{name:'View Training evidence for SYN1'}).click();await page.getByRole('button',{name:'Load photo',exact:true}).click();await expect(page.getByText('Synthetic private evidence denied',{exact:true})).toBeVisible();await expect(page.locator('.tv-drawer img')).toHaveCount(0);});

test('Training V2 export retains real columns and unknown attendee counts', async ({page}) => {
  await seed(page);
  await page.goto('/reliance-retail/training');
  await expect(page.locator('.dc-kpi').first().locator('strong')).toHaveText('1');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', {name:'Export Training review',exact:true}).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('Retail_Training_Review.xlsx');
  const {default:ExcelJS} = await import('exceljs');
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(await download.path());
  const sheet = book.getWorksheet('Training');
  expect(sheet.columnCount).toBe(14);
  expect(sheet.getRow(2).getCell(3).value).toBe('SYN1');
  expect(sheet.getRow(2).getCell(9).value).toBeNull();
});


test('Training evidence counts and individual file actions work without replacing report exports',async({page})=>{
 await seed(page,{missingCounts:true});
 await page.goto('/reliance-retail/training');
 await expect(page.locator('td [title="Available"]')).toContainText('2');
 await page.getByRole('button',{name:'View Training evidence for SYN1'}).click();
 await page.getByRole('button',{name:'Load photo',exact:true}).click();
 await page.getByRole('button',{name:'Preview Synthetic photo.jpg'}).click();
 const preview=page.getByRole('dialog',{name:'Training photo preview'});
 await expect(preview.locator('img')).toBeVisible();
 const photo=page.waitForEvent('download');
 await preview.getByRole('button',{name:'Download Synthetic photo.jpg'}).click();
 expect((await photo).suggestedFilename()).toBe('Synthetic photo.jpg');
 await preview.getByRole('button',{name:'Close photo preview'}).click();
 await expect(page.getByRole('heading',{name:'Completion Proof and Supporting Documents'})).toBeVisible();
 await page.getByRole('button',{name:'Get evidence link'}).click();
 await expect(page.getByRole('link',{name:'Preview Completion proof.pdf'})).toBeVisible();
 const proof=page.waitForEvent('download');
 await page.getByRole('button',{name:'Download Completion proof.pdf'}).click();
 expect((await proof).suggestedFilename()).toBe('Completion proof.pdf');
});
