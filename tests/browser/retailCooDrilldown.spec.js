import {test,expect} from '@playwright/test';
import {seedCombined} from './fixtures/retailCombinedFixture.js';
test('COO Retail dashboard opens six reports and returns without module sidebar',async({page})=>{
 await seedCombined(page,{role:'COO',business:null,profileId:'163511d6-932b-49cc-91d5-de94d0095655',employeeCode:'QPMSTN16278'});
 await page.route('**/api/reliance-retail/mis/thermography/dashboard*',route=>route.fulfill({json:{result:{contract:'thermography.v2',scope_digest:'synthetic',today:'2026-11-09',month:'2026-11',from:'2026-11-01',to:'2026-11-30',kpi_from:'2026-11-01',kpi_to:'2026-11-09',summary:{scheduled:0,completed:0,percentage:0},monthly:{total:0,completed:0,scheduled:0},stores:[],rows:[],chart:[],total:0,page:0,limit:25,max_bytes:10000000,can_upload:false,can_schedule:false}}}));
 await page.route('**/api/reliance-retail/module-reports/deep-cleaning*',route=>route.fulfill({json:{report:{stores:[],schedules:[],submissions:[],exceptions:[],totals:{scheduled:0,completed:0,pending:0,not_completed:0}}}}));
 await page.route('**/api/fault-tracker/tickets*',route=>route.fulfill({json:{tickets:[]}}));
 await page.goto('/reliance-retail');
 await expect(page.getByRole('heading',{name:'Reliance Retail Operations Dashboard'})).toBeVisible();
 await expect(page.locator('aside:has(nav)')).toHaveCount(0);
 for(const [name,path] of [['Attendance','attendance'],['Deep Cleaning','deep-cleaning'],['Training','training'],['CM/PM','cmpm'],['Thermography','thermography'],['Fault Tracker','fault-tracker']]){
  await page.getByRole('region',{name:'Retail report drill-downs'}).getByRole('link',{name,exact:true}).click();
  await expect(page).toHaveURL(new RegExp('/reliance-retail/'+path+'$'));
  await expect(page.getByRole('link',{name:'Back to Retail Dashboard'})).toBeVisible();
  await expect(page.locator('aside:has(nav)')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Upload Day Attendance'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Record CM/PM Call'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Upload Schedule (Excel)'})).toHaveCount(0);
  await page.getByRole('link',{name:'Back to Retail Dashboard'}).click();
  await expect(page.getByRole('heading',{name:'Reliance Retail Operations Dashboard'})).toBeVisible();
 }
});
