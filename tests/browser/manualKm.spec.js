import {test,expect} from '@playwright/test';
const id='00000000-0000-4000-8000-000000000003',authority='79cd196c-c6f3-404a-b22a-d4683afefa3f';
const employee={id,employee_code:'SYNTHETIC-FO',full_name:'Synthetic KM Employee',role:'FO',state:'TN',business:'Operations',status:'Active',is_active:true};
const attendance={id,employee_code:employee.employee_code,fo_user_id:id,attendance_date:'2026-12-01',login_time:'2026-12-01T03:30:00Z',logout_time:'2026-12-01T12:30:00Z',
  status:'Completed',travel_mode:'bike',rate_per_km:4,payable_km_allowed:true,total_approved_km:200,eligible_km:200,total_route_km:200,petrol_amount:800,metadata:{}};
async function seed(page,{role='QPMSADMIN',fail=false}={}){
  const posts=[],errors=[],headers=[];let adjustment=0;
  page.on('pageerror',e=>errors.push(e.message));
  await page.clock.install({time:new Date('2026-12-01T08:00:00Z')});
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(!['127.0.0.1','localhost'].includes(url.hostname))return route.abort();
    if(url.port==='4199')return route.continue();
    if(url.pathname.includes('/api/'))headers.push(request.headers().authorization);
    if(url.pathname.endsWith('/dashboard'))return route.fulfill({json:{ok:true,profiles:[employee],attendances:[attendance],site_visits:[],live_status:[]}});
    if(url.pathname.endsWith('/employee-range'))return route.fulfill({json:{ok:true,employee,period:{from_date:'2026-12-01',to_date:'2026-12-31'},attendance_days:[attendance],site_visits:[],daily_summary:[],expense_claims:[],period_summary:{canonical_payable_km:200+adjustment,canonical_petrol_amount:800+adjustment*4,kilometer:200+adjustment,total_amount:800+adjustment*4}}});
    if(url.pathname.endsWith('/employee-drilldown'))return route.fulfill({json:{ok:true,attendance_rows:[attendance],attendances:[attendance],site_visits:[],activity_submissions:[],activity_uploads:[]}});
    if(url.pathname.endsWith('/context'))return route.fulfill({json:{ok:true,enabled:true,rates:[{id,attendance_date:'2026-10-15',travel_mode:'bike',rate_per_km:4}],authorities:[{id:authority,name:'Synthetic approval authority'}],totals:{payableKm:200,payableAmount:800}}});
    if(url.pathname.endsWith('/submit')){
      posts.push(request.postDataJSON());
      if(fail)return route.fulfill({status:409,json:{ok:false,message:'Approval reference conflict'}});
      adjustment+=posts.at(-1).adjustmentKm;
      await new Promise(r=>setTimeout(r,100));
      return route.fulfill({json:{ok:true,totals:{payableKm:200+adjustment,payableAmount:800+adjustment*4}}});
    }
    if(url.pathname.endsWith('/audit'))return route.fulfill({json:{ok:true,rows:[{id,created_at:'2026-12-01',claim_month:'2026-10-01',payment_month:'2026-12-01',adjustment_km:500,financial_impact:2000,approval_reference:'SYNTHETIC-REF',reason:'Private approval reason',created_by:'synthetic-admin',approved_by:'synthetic-admin'}],nextCursor:null}});
    if(url.pathname.endsWith('/excel'))return route.fulfill({contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',headers:{'Content-Disposition':'attachment; filename="synthetic-reimbursement.xlsx"'},body:Buffer.from('synthetic-download-transport-only')});
    if(url.pathname.endsWith('/pdf'))return route.fulfill({contentType:'application/pdf',headers:{'Content-Disposition':'attachment; filename="synthetic-reimbursement.pdf"'},body:Buffer.from('%PDF-synthetic-download-transport-only')});
    return route.fulfill({json:{ok:true,rows:[],profiles:[],attendances:[],site_visits:[],live_status:[],summary:{},payable_km:200,petrol_amount:800}});
  });
  await page.goto('/tests/browser/fixtures/manual-km.html?role='+role);
  return {posts,errors,headers};
}
async function detail(page){
  await page.getByRole('button',{name:/Synthetic KM Employee/}).first().click();
  await page.getByRole('button',{name:'Detailed View',exact:true}).click();
}
async function fill(page,value='+500'){
  const context=page.waitForResponse(r=>r.url().includes('/context?')&&r.url().includes('claimMonth=2026-10-01'));
  await page.getByLabel('Source month').fill('2026-10');
  await context;
  await page.getByLabel('Signed KM adjustment').fill(value);
  await page.getByLabel('Approved rate source').selectOption(id);
  await page.getByLabel('Approval authority').selectOption(authority);
  await page.getByLabel('Approval reference').fill('SYNTHETIC-REF');
  await page.getByLabel('Internal reason').fill('Private approval reason');
  await expect(page.getByRole('button',{name:'Submit',exact:true})).toBeEnabled();
}
test('actual employee detail submits signed KM with authenticated transport and refreshes payable receipt',async({page})=>{
  const f=await seed(page);await detail(page);await fill(page);
  await page.getByRole('button',{name:'Submit',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('700.00');
  await expect(page.getByRole('status')).toContainText('2800.00');
  expect(f.posts).toHaveLength(1);expect(f.posts[0].adjustmentKm).toBe(500);
  expect(f.posts[0].claimMonth).toBe('2026-10-01');expect(f.posts[0].paymentMonth).toBe('2026-12-01');
  await page.getByRole('button',{name:'Internal adjustment audit'}).click();
  await expect(page.getByRole('table').filter({hasText:'SYNTHETIC-REF'})).toContainText('Private approval reason');
  expect(f.headers.every(h=>h==='Bearer synthetic-local-only-token')).toBeTruthy();
  expect(f.errors).toEqual([]);
});
test('negative input stays signed and duplicate/conflict response preserves approval reference',async({page})=>{
  const f=await seed(page,{fail:true});await detail(page);await fill(page,'-120');
  await page.getByRole('button',{name:'Submit',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Approval reference conflict');
  expect(f.posts[0].adjustmentKm).toBe(-120);
  await expect(page.getByLabel('Approval reference')).toHaveValue('SYNTHETIC-REF');
});
test('non-admin employee detail does not expose manual submission or restricted audit controls',async({page})=>{
  await seed(page,{role:'Branch Head'});await detail(page);
  await expect(page.getByRole('heading',{name:'Verified Manual KM Adjustment'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Internal adjustment audit'})).toHaveCount(0);
});
test('standard reimbursement Excel and PDF buttons download through authenticated endpoints',async({page})=>{
  const f=await seed(page);
  for(const [name,extension] of [['Export Reimbursement Excel','.xlsx'],['Export Travel Claim PDF','.pdf']]){
    const downloading=page.waitForEvent('download');await page.getByRole('button',{name,exact:true}).click();
    expect((await downloading).suggestedFilename().endsWith(extension)).toBeTruthy();
  }
  expect(f.headers.every(h=>h==='Bearer synthetic-local-only-token')).toBeTruthy();expect(f.errors).toEqual([]);
});
