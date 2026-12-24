import {test,expect} from '@playwright/test';
import {summarizeAttendance} from '../../backend/shared/retailAttendance.js';
import {summarizeAttendanceExceptions,attendanceTimeSource} from '../../backend/shared/retailAttendanceExceptions.js';

const day='2026-12-20';
const store={id:'tn',store_code:'T01',store_name:'Synthetic TN',state:'TN',status:'Active'};
const row={employee_code:'TEST-EXCEPTION',employee_name:'Synthetic employee',retail_store_id:store.id,store_code_snapshot:store.store_code,class:'HK',attendance_date:day,original_status:'P',time_source:attendanceTimeSource(['In Time','Out Time','Man Hours'],['09:00','','0:00'])};
test('one initial summary; closed Admin panel downloads nothing; exception employee details load on demand',async({page})=>{
 await page.addInitScript(()=>{
  localStorage.setItem('qpms-crm-auth-user',JSON.stringify({id:'synthetic',profileId:'synthetic',name:'Local Test Admin',role:'Admin',rawRole:'Admin',status:'Active',isActive:true,webAccessEnabled:true,is_demo:true,isDemoReadOnly:true,read_only:false}));
  sessionStorage.setItem('qpms-crm-backend-token','synthetic-local-test-token');
 });
 const calls=[];let failDetails=true;
 await page.route('**/api/**',async route=>{
  const u=new URL(route.request().url());
  calls.push([u.pathname,u.searchParams.get('summary_only'),u.searchParams.get('cutoff')]);
  if(u.pathname.endsWith('/attendance/summary')){
   const cutoff=u.searchParams.get('cutoff')||day;
   return route.fulfill({json:{report:{...summarizeAttendance({stores:[store],attendance:[],aop:[],cutoff,view:u.searchParams.get('view')||'mtd'}),requested_cutoff:cutoff,available_states:['TN','KA'],can_upload:true}}});
  }
  if(u.pathname.endsWith('/attendance/exceptions')){
   const cutoff=u.searchParams.get('cutoff')||day;
   const summary=u.searchParams.get('summary_only')==='1';
   if(!summary&&failDetails){failDetails=false;return route.fulfill({status:503,json:{message:'Synthetic details unavailable'}});}
   const report=summarizeAttendanceExceptions([row],{from:cutoff.slice(0,7)+'-01',to:cutoff,includeDetails:!summary});
   return route.fulfill({json:{report:{...report,...(summary?{details_loaded:false}:{}),note:'Synthetic'}}});
  }
  if(u.pathname.endsWith('/unified-master'))return route.fulfill({status:403,json:{message:'Synthetic denied'}});
  return route.fulfill({json:{}});
 });
 const count=(suffix)=>calls.filter(c=>c[0].endsWith(suffix)).length;
 await page.goto('/reliance-retail/attendance');
 const section=page.getByRole('region',{name:'Attendance exceptions',exact:true});
 const missing=section.getByRole('button',{name:/^Missing Checkout/});
 await expect(missing).toBeEnabled();
 await expect(page.getByLabel('Attendance cutoff date')).toHaveValue(day);
 expect(count('/attendance/summary')).toBe(1);
 expect(count('/attendance/exceptions')).toBe(1);
 expect(count('/unified-master')).toBe(0);
 expect(calls.find(c=>c[0].endsWith('/attendance/exceptions'))[1]).toBe('1');
 await missing.click();
 await expect(section.getByRole('alert')).toContainText('Synthetic details unavailable');
 await expect(section.getByRole('button',{name:'Export exception employees'})).toBeDisabled();
 await section.getByRole('button',{name:'Retry employee details'}).click();
 await expect(section.getByRole('cell',{name:'TEST-EXCEPTION',exact:true})).toBeVisible();
 expect(count('/attendance/exceptions')).toBe(3);
 await expect(section.getByRole('button',{name:'Export exception employees'})).toBeEnabled();
 await section.getByRole('button',{name:/Below 9 Work Hours/}).click();
 expect(count('/attendance/exceptions')).toBe(3);
 await page.getByText('Admin · AOP and source reconciliation',{exact:true}).click();
 await expect.poll(()=>count('/unified-master')).toBe(1);
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(missing).toBeEnabled();
 expect(count('/attendance/summary')).toBe(2);
 expect(count('/unified-master')).toBe(1);
 expect(count('/attendance/exceptions')).toBe(4);
});
