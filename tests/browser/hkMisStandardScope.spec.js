import {test,expect} from '@playwright/test';
import {indiaToday} from '../../backend/shared/retailAttendance.js';

const allowed=['AP-1','AP-2'];
const today=indiaToday();
const stores=allowed.map((state,i)=>({id:'00000000-0000-4000-8000-00000000000'+(i+1),state,store_code:'AP00'+(i+1),store_name:'Fixture '+state,status:'Active'}));
test('standard HK MIS routes keep both AP scopes and use only verified MIS APIs',async({page})=>{
 const calls=[], faults=[];
 const captures = process.env.OPS_STITCH_CAPTURE_DIR;
 if (captures) await page.setViewportSize({width:1440,height:950});
 page.on('pageerror', e=>faults.push(e.message));
 await page.addInitScript(()=>{
  localStorage.setItem('qpms-crm-auth-user',JSON.stringify({id:'synthetic-hk',profileId:'synthetic-hk',name:'Synthetic HK MIS',role:'MIS_HK',rawRole:'MIS_HK',business:'Reliance Retail',status:'Active',isActive:true,webAccessEnabled:true,authProvider:'demo-fixture',is_demo:true,isDemoReadOnly:true,read_only:false}));
  sessionStorage.setItem('qpms-crm-backend-token','fixture-token');
 });
 await page.route('**/api/**',route=>{
  const req=route.request(), url=new URL(req.url()), path=url.pathname, state=url.searchParams.get('state');
  const from=url.searchParams.get('from'),to=url.searchParams.get('to');
  const combined=url.searchParams.get('map_scope')==='ap-combined';
  calls.push({method:req.method(),path,state,combined});
  const send=(body)=>route.fulfill({json:{ok:true,...body}});
  if(!path.includes('/mis/'))return send({});
  if(path.endsWith('/access'))return send({result:{active:true,role:'MIS_HK',states:allowed,hk_schedule_import:true,hk_store_maker:false,modules:['dashboard','attendance-hk','training-hk','operations','cleaning']}});
  if(path.endsWith('/hk-standard/dashboard'))return send({result:{from,to,stores,authorized_states:allowed,scope:'hk-mis',modules:{}}});
  if(path.endsWith('/hk-standard/attendance'))return send({result:{available_states:allowed,scope:'hk-mis',cutoff:today,can_upload:false,total:{complete:true},states:[],stores:[],trend:[]}});
  if(path.endsWith('/hk-standard/cleaning'))return send({report:{from,to,stores,submissions:[],schedules:null}});
  if(path.endsWith('/report/training-hk'))return send({result:{from,to,stores,category:'hk',read_only:true,counts:{completed_sessions:0},rows:[],evidence:[]}});
  if(path.endsWith('/hk-standard/operations/route'))return send({result:{
   employee_code:url.searchParams.get('employee_code'),state:combined?null:state,map_scope:combined?'ap-combined':null,date:today,
   route_segments:url.searchParams.get('employee_code')==='live-ap'?[[[13.083,80.271],[13.085,80.283]]]:[],
   site_pins:url.searchParams.get('employee_code')==='live-ap'?[
    {stop:1,site_name:'First verified check-in',site_code:'TN-201',coordinates:[13.0833,80.2723],check_in_time:today+'T03:30:00.000Z',status:'Checked Out'},
    {stop:2,site_name:'Second verified check-in',site_code:'TN-202',coordinates:[13.0863,80.2813],check_in_time:today+'T05:30:00.000Z',status:'Checked In'}
   ]:[]
  }});
  if(path.endsWith('/hk-standard/operations/history'))return send({result:{
   employee_code:url.searchParams.get('employee_code'),state:combined?null:state,map_scope:combined?'ap-combined':null,from,to,
   days:[{date:from,actual_travel_km:16.5,payable_km:14,rate_per_km:4,petrol_amount:56,visits:[{site_name:'Verified history store',site_code:'TN-HIST',status:'Checked Out',check_in_time:from+'T03:30:00.000Z',check_out_time:from+'T05:15:00.000Z'}]}]
  }});
  if(path.endsWith('/hk-standard/operations'))return send({result:{date:today,states:combined?allowed:[state],...(combined?{map_scope:'ap-combined'}:{}),officers:[
   ...(combined?[{employee_code:'live-ap',name:'AP Live Officer',state:'AP-1 / AP-2',day_status:'Active Today',active_today:true,online:true,current_site:null,pin_kind:'live_gps',latitude:13.083,longitude:80.271,actual_travel_km:12.5,payable_km:11.25,rate_per_km:4,petrol_amount:45,travel_mode:'bike',verified_visits_today:2,verified_sites_today:[{site_name:'Verified store outside AP',site_code:'TN-200',status:'Checked Out'}]},
    {employee_code:'verified-ap',name:'AP Checked In Officer',state:'AP-2',day_status:'Active Today',active_today:true,online:true,current_site:'Verified Visakhapatnam Store',current_site_code:'VSK-100',pin_kind:'verified_site',latitude:17.687,longitude:83.219,actual_travel_km:7.25,verified_visits_today:1},
    {employee_code:'last-known-ap',name:'AP Last Known Officer',state:'AP-1 / AP-2',day_status:'Not Started',active_today:false,online:false,current_site:null,pin_kind:'last_known_gps',pin_observed_at:'2026-12-02T10:00:00.000Z',latitude:16.506,longitude:80.648,actual_travel_km:null,verified_visits_today:0},
    {employee_code:'no-gps-ap',name:'AP Offline Officer',state:'AP-1',day_status:'Active Today',active_today:true,online:false,current_site:null,pin_kind:null,latitude:null,longitude:null,actual_travel_km:null,verified_visits_today:0}]:[]),
   {employee_code:'fixture-'+state,name:state+' Field Officer',state,day_status:'Active Today',active_today:true,online:true,current_site:'Fixture '+state+' Site',current_site_code:'STORE-'+state,latitude:15.1,longitude:80.2},
   {employee_code:'wrong',name:'Outside scope officer',state:'TN',current_site:'Outside scope site',online:true,latitude:13.1,longitude:80.1}
  ],read_only:true,presence_only:true}});
  if(path.endsWith('/stores'))return send({result:stores.filter(s=>s.state===state)});
  return send({result:{}});
 });
 await page.goto('/reliance-retail/mis/attendance-hk');
 await expect(page).toHaveURL(/\/reliance-retail\/attendance$/);
 await expect(page.getByRole('heading',{name:'Reliance Retail Attendance',exact:true,level:1})).toBeVisible();
 const filter=page.getByLabel('State filter');
 await expect(filter.locator('option')).toHaveText(['All authorized states',...allowed]);
 await filter.selectOption('AP-2');
 await expect.poll(()=>calls.some(x=>x.path.endsWith('/hk-standard/attendance')&&x.state==='AP-2')).toBe(true);
 await expect(page.getByRole('button',{name:'Upload Day Attendance'})).toHaveCount(0);
 await page.locator('aside nav').getByRole('link',{name:'Operations',exact:true}).click();
 await expect(page).toHaveURL(/\/reliance-retail\/operations$/);
 await expect(page.getByRole('heading',{name:'Operations Command Center',exact:true,level:1})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Field Operations Map',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Operations Directory',exact:true})).toBeVisible();
 await expect(page.locator('.ops-map .fo-map-light')).toBeVisible();
 await page.getByRole('button',{name:'Switch to dark mode'}).click();
 await expect(page.locator('.ops-map .fo-map-dark')).toBeVisible();
 await page.getByRole('button',{name:'Switch to light mode'}).click();
 await expect(page.locator('.ops-map .fo-map-light')).toBeVisible();
 const stateFilter=page.getByLabel('Operations state');
 await expect(stateFilter.locator('option')).toHaveText(['AP Combined',...allowed]);
 await expect(stateFilter).toHaveValue('ap-combined');
 await expect.poll(()=>calls.some(x=>x.path.endsWith('/hk-standard/operations')&&x.combined)).toBe(true);
 await expect(page.getByText('AP Live Officer',{exact:true})).toBeVisible();
 await expect(page.locator('.leaflet-marker-pane .leaflet-marker-icon')).toHaveCount(3);
 await expect(page.locator('.ops-map .ops-map-marker')).toHaveCount(3);
 await expect(page.locator('.ops-map .fo-bike-pulse')).toHaveCount(0);
 if (captures) await page.screenshot({path:`${captures}/operations-overview-light.png`,fullPage:false});

 await expect(page.getByText('AP Actual Travel Today',{exact:true})).toBeVisible();
 await expect(page.getByText('19.75 km',{exact:true})).toBeVisible();
 await expect(page.getByText('2 of 4 officers measured',{exact:true})).toBeVisible();
 await page.getByRole('complementary',{name:'Operations Directory'}).getByRole('button',{name:/^AP Last Known Officer/}).click();
 await expect(page.getByRole('region',{name:'Selected field officer'}).getByText('Last known location',{exact:true})).toBeVisible();
 await expect(page.getByRole('complementary',{name:'Operations Directory'})).toHaveCount(0);
 await page.getByRole('button',{name:'Back to Directory'}).click();
 await expect(page.getByRole('complementary',{name:'Operations Directory'})).toBeVisible();

 const live=page.getByRole('complementary',{name:'Operations Directory'}).getByRole('button',{name:/^AP Live Officer/});
 await live.click();
 const details=page.getByRole('region',{name:'Selected field officer'});
 await expect(details.getByText('12.5 km',{exact:true})).toBeVisible();
 await expect(details.getByText('Shown on map')).toBeVisible();
 await expect(details.getByRole('region',{name:'Sites visited today'}).getByText('Verified store outside AP')).toBeVisible();
 await expect(details.getByText('Payable KM',{exact:true})).toBeVisible();
 await expect(details.getByText('11.25 km',{exact:true})).toBeVisible();
 await expect.poll(()=>calls.some(x=>x.path.endsWith('/hk-standard/operations/route')&&x.combined)).toBe(true);
 await expect(page.locator('.leaflet-overlay-pane path').first()).toBeVisible();
 await expect(page.getByRole('complementary',{name:'Selected Officer Details'})).toBeVisible();
 if (captures) {
  await page.screenshot({path:`${captures}/operations-selected-light.png`,fullPage:false});
  await page.getByRole('button',{name:'Switch to dark mode'}).click();
  await expect(page.locator('.ops-map .fo-map-dark')).toBeVisible();
  await page.screenshot({path:`${captures}/operations-selected-dark.png`,fullPage:false});
  await page.getByRole('button',{name:'Switch to light mode'}).click();
 }

 const firstStop=page.getByTitle('Stop 1: First verified check-in', {exact:true});
 const secondStop=page.getByTitle('Stop 2: Second verified check-in', {exact:true});
 await expect(firstStop).toBeVisible();
 await expect(secondStop).toBeVisible();
 await firstStop.click();
 await expect(page.locator('.leaflet-popup').getByText('Store Code: TN-201')).toBeVisible();

 await details.getByRole('button',{name:'Detailed View',exact:true}).click();
 const fullView=page.getByRole('region',{name:'Field officer detailed view'});
 await expect(fullView.getByRole('heading',{name:'AP Live Officer',exact:true,level:1})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Operations Directory'})).toHaveCount(0);
 const history=fullView.getByRole('region',{name:'Field officer history'});
 await expect(history.getByText('Verified history store')).toBeVisible();
 const yesterday=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
 await history.getByLabel('From').fill(yesterday);
 await history.getByRole('button',{name:'Apply dates'}).click();
 await expect(history.getByText(yesterday,{exact:true})).toBeVisible();
 await history.getByRole('button',{name:'Travel Report'}).click();
 await expect(history.getByText('Recorded actual travel: 16.5 km')).toBeVisible();
 await expect(history.getByRole('columnheader',{name:'Payable KM'})).toBeVisible();
 await expect(history.getByText('14 km',{exact:true})).toBeVisible();
 await expect(history.getByRole('button',{name:/Approve|Edit|Save|Export|Review/})).toHaveCount(0);
 await fullView.getByRole('button',{name:'Back to Operations'}).click();
 await expect(fullView).toHaveCount(0);
 await expect(firstStop).toHaveCount(0);
 await expect(secondStop).toHaveCount(0);
 await expect.poll(()=>page.locator('.leaflet-tile-pane img[src*="/15/"]').count()).toBe(0);
 await expect(page.locator('.leaflet-overlay-pane path')).toHaveCount(0);
 await page.getByRole('button',{name:'Detailed View: AP Offline Officer',exact:true}).click();
 await expect(fullView.getByRole('heading',{name:'AP Offline Officer',exact:true,level:1})).toBeVisible();
 await expect(fullView.getByText('No current GPS pin; visit history is still available')).toBeVisible();
 await expect(fullView.getByRole('region',{name:'Field officer history'}).getByText('Verified history store')).toBeVisible();
 await fullView.getByRole('button',{name:'Back to Operations'}).click();
 await stateFilter.selectOption('AP-1');
 await expect(page.getByText('AP Live Officer',{exact:true})).toHaveCount(0);
 await expect(page.getByText('Fixture AP-1 Site',{exact:true})).toBeVisible();
 await expect(page.getByText('Store code: STORE-AP-1',{exact:true})).toBeVisible();
 await stateFilter.selectOption('AP-2');
 await expect.poll(()=>calls.some(x=>x.path.endsWith('/hk-standard/operations')&&x.state==='AP-2')).toBe(true);
 await expect(page.getByText('Fixture AP-2 Site',{exact:true})).toBeVisible();
 await expect(page.getByText('Fixture AP-1 Site',{exact:true})).toHaveCount(0);
 await expect(page.getByText('Store code: STORE-AP-1',{exact:true})).toHaveCount(0);
 await expect(page.getByText('Store code: STORE-AP-2',{exact:true})).toBeVisible();
 await expect(page.getByText('Outside scope officer')).toHaveCount(0);
 await expect(page.getByText(/Today.s site visits|Payable KM|Petrol Amount|Travel Mode/)).toHaveCount(0);
 await expect(page.getByRole('button',{name:/Excel|Detailed View|Support Actions|Route Trail|Travel Claim/})).toHaveCount(0);
 await page.getByRole('button',{name:'Full Screen Map'}).click();
 await expect(page.getByRole('dialog',{name:'Full Screen Map'})).toBeVisible();
 await page.getByRole('button',{name:'Close map'}).click();
 await expect(page.getByRole('dialog',{name:'Full Screen Map'})).toHaveCount(0);
 const nav=page.locator('aside nav');
 for(const [label,path] of [['Dashboard','dashboard'],['Training','training-hk'],['Deep Cleaning','cleaning']]){
   await expect(nav.getByRole('link',{name:label,exact:true})).toHaveAttribute('href','/reliance-retail/mis/'+path);
 }
 // Phase 2 authorizes the narrow Store Master route, not the administrative consoles.
 await expect(nav.getByRole('link',{name:'Store Master',exact:true})).toHaveAttribute('href','/reliance-retail/mis/stores');
 await expect(nav.locator('a[href="/reliance-retail/store-master"], a[href="/store-master"]')).toHaveCount(0);
 expect(calls.filter(x=>x.path.includes('reliance-retail')).every(x=>x.path.includes('/mis/')&&x.method==='GET')).toBe(true);
 expect(calls.filter(x=>/fo-activities|fo-dashboard|travel-claim|route-logs|fo-support/.test(x.path))).toEqual([]);
 expect(faults).toEqual([]);
});

// Frontend admission isn't a data grant. These tests use mocked responses;
// server role and geographic scope are verified separately.
const commandCenterRoles = [
 'Admin','QPMS Admin','Developer','IT Admin','Management','MD','COO',
 'Executive Assistant','GM','Top Management','Business Head','South Head','Branch Head',
];
const rolesWithoutCommandCenter = ['FO','KAM','Operations Manager','MIS_MEPC','CENTRAL_MIS','MIS_OOS'];

async function seedOperationsRole(page,role,summaryRequests=[],dashboardFixture){
 await page.addInitScript((testRole)=>{
  localStorage.setItem('qpms-crm-auth-user',JSON.stringify({id:'synthetic-role',profileId:'synthetic-role',name:'Synthetic Operations',role:testRole,rawRole:testRole,state:'TN',business:'Reliance Retail',status:'Active',isActive:true,webAccessEnabled:true,is_demo:true,isDemoReadOnly:true,read_only:false}));
  sessionStorage.setItem('qpms-crm-backend-token','fixture-token');
 },role);
 await page.route('https://**',route=>route.abort());
 await page.route('**/api/**',route=>{
  const url=new URL(route.request().url());
  if(dashboardFixture&&url.pathname.endsWith('/fo/operations/dashboard'))return route.fulfill({json:{ok:true,...dashboardFixture}});
  if(url.pathname.endsWith('/fo/operations/summary')){
   summaryRequests.push(Object.fromEntries(url.searchParams));
   return route.fulfill({json:{ok:true,payable_km:42.5,petrol_amount:170,matching_attendance_count:3,matching_employee_count:2}});
  }
  return route.fulfill({json:{ok:true}});
 });
}

for(const role of commandCenterRoles){
 test(`approved frontend role reaches Operations layout: ${role}`,async({page})=>{
  await seedOperationsRole(page,role);
  await page.goto('/fo-activities');
  await expect(page.locator('.ops-command').getByRole('heading',{name:'Operations Command Center'})).toBeVisible();
  await expect(page.locator('.ops-map')).toBeVisible();
 });
}

for(const role of rolesWithoutCommandCenter){
 test(`existing role remains outside Command Center: ${role}`,async({page})=>{
  const requests=[];
  await seedOperationsRole(page,role,requests);
  await page.goto('/fo-activities');
  await expect(page).not.toHaveURL(/\/fo-activities$/);
  await expect(page.locator('.ops-command')).toHaveCount(0);
  expect(requests).toEqual([]);
 });
}

for (const role of ['Admin', 'Branch Head']) {
 test(`Operations layout works for ${role} in light and dark`, async ({page}) => {
  const summaryRequests=[];
  await seedOperationsRole(page,role,summaryRequests);
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/fo-activities');
  const workspace=page.locator('.ops-command');
  const map=workspace.locator('.ops-map');
  const directory=workspace.locator('.ops-directory');
  await expect(workspace.getByRole('heading',{name:'Operations Command Center'})).toBeVisible();
  await expect(map).toBeVisible();
  await expect(workspace.getByRole('heading',{name:'Operations Directory', exact:true})).toBeVisible();
  await expect(workspace.locator('.ops-kpi').filter({hasText:'Payable KM'})).toContainText('42.5');
  const yesterday=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  await workspace.getByLabel('From Date').fill(yesterday);
  await workspace.getByLabel('To Date').fill(yesterday);
  await workspace.getByRole('button',{name:'Apply',exact:true}).click();
  await expect.poll(()=>summaryRequests.some(q=>q.date_from===yesterday&&q.date_to===yesterday)).toBe(true);

  expect((await map.boundingBox()).width).toBeGreaterThan((await directory.boundingBox()).width*2);
  const expand=page.getByRole('button',{name:'Expand sidebar'});
  const rail=page.locator('#qpms-sidebar-nav');
  await expect(expand).toHaveAttribute('aria-expanded','false');
  expect((await rail.boundingBox()).width).toBeLessThan(70);
  await expand.click();
  await expect(page.getByRole('button',{name:'Collapse sidebar'})).toHaveAttribute('aria-expanded','true');
  expect((await rail.boundingBox()).width).toBeGreaterThan(220);
  await page.getByRole('button',{name:'Collapse sidebar'}).click();
  await page.getByRole('button',{name:'Switch to dark mode'}).click();
  await expect(map.locator('.fo-map-dark')).toBeVisible();
  await expect(workspace.locator('.ops-kpi').first()).toHaveCSS('background-color','rgb(17, 24, 39)');
  await page.getByRole('button',{name:'Switch to light mode'}).click();
  await expect(map.locator('.fo-map-light')).toBeVisible();
  await page.setViewportSize({width:390,height:844});
  expect((await map.boundingBox()).y).toBeLessThan((await directory.boundingBox()).y);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
 });
}

test('overview prioritizes officer pins and long directory cards fit',async({page})=>{
 const employee='TESTOPS00000000000000000000000000042',now=new Date().toISOString();
 const officer='Synthetic Officer With An Extraordinarily Long Display Name';
 const coords={latitude:13.0827,longitude:80.2707};
 const attend={id:'shift-a',employee_code:employee,attendance_date:today,login_time:now,status:'Started'};
 const marker={fo_user_id:employee,attendance_id:attend.id,last_seen_at:now,gps_updated_at:now,is_online:true,...coords};
 const visit={id:'visit-a',fo_user_id:employee,employee_code:employee,attendance_id:attend.id,site_code:'TEST01',site_name:'Synthetic store',check_in_time:now,check_in_latitude:coords.latitude,check_in_longitude:coords.longitude,check_out_time:now,status:'Checked Out'};
 await seedOperationsRole(page,'Admin',[],{
  profiles:[{id:'test-profile',employee_code:employee,full_name:officer,role:'Field Officer',state:'TN',business:'Reliance Retail',is_active:true,status:'Active'}],
  attendances:[attend],live_status:[marker],site_visits:[visit],
 });
 await page.setViewportSize({width:1440,height:900});
 await page.goto('/fo-activities');
 const workspace=page.locator('.ops-command');
 const map=workspace.locator('.ops-map');
 const employeePin=map.locator('.ops-map-marker-host');
 const sitePin=map.locator('.fo-site-marker').locator('..');
 const directory=workspace.locator('.ops-officer-list');
 const card=directory.locator('.ops-officer').filter({hasText:officer});
 const chip=card.locator('.ops-officer-status');
 await expect(card).toBeVisible();
 await expect(employeePin).toHaveCount(1);
 await expect(sitePin).toHaveCount(0);
 const toggle=workspace.getByRole('button',{name:'Show Site Markers'});
 await expect(toggle).toHaveAttribute('aria-pressed','false');
 await toggle.click();
 await expect(sitePin).toHaveCount(1);
 expect(await employeePin.evaluate(el=>Number(getComputedStyle(el).zIndex))).toBeGreaterThan(await sitePin.evaluate(el=>Number(getComputedStyle(el).zIndex)));
 await toggle.click();
 await expect(sitePin).toHaveCount(0);
 for(const width of [1920,1440,1024,390,320]){
  await page.setViewportSize({width,height:900});
  expect(await directory.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  const bounds=await card.boundingBox();
  const badge=await chip.boundingBox();
  expect(badge.x+badge.width).toBeLessThanOrEqual(bounds.x+bounds.width);
 }
});

test('Central MIS uses the shared executive and Operations UI, with Retail-only role filters',async({page})=>{
 const states=['AP-1','AP-2','KA','KL','TG','TN','PY'], requests=[],errors=[];
 page.on('pageerror',err=>errors.push(err.message));
 await page.addInitScript(()=>{
  localStorage.setItem('qpms-crm-auth-user',JSON.stringify({id:'fixture-central',profileId:'fixture-central',name:'Synthetic Central',role:'CENTRAL_MIS',rawRole:'CENTRAL_MIS',business:'Reliance Retail',status:'Active',isActive:true,webAccessEnabled:true,authProvider:'demo-fixture',is_demo:true,isDemoReadOnly:true,read_only:false}));
  sessionStorage.setItem('qpms-crm-backend-token','fixture-token');
 });
 await page.route('https://**',route=>route.abort());
 await page.route('**/api/**',route=>{
  const u=new URL(route.request().url()),p=u.pathname;requests.push({path:p,scope:u.searchParams.get('map_scope')});
  const send=result=>route.fulfill({json:{ok:true,result}});
  if(p.endsWith('/mis/access'))return send({active:true,role:'CENTRAL_MIS',states,modules:['dashboard','operations','attendance-hk','attendance-mepc','imports','cleaning','training-hk','training-mepc']});
  if(p.endsWith('/central-standard/dashboard'))return send({from:u.searchParams.get('from'),to:u.searchParams.get('to'),stores:[{id:'fixture-retail',store_code:'FIXTURE',store_name:'Fixture Retail',state:'TN'}],modules:{}});
  if(p.endsWith('/hk-standard/operations'))return send({read_only:true,presence_only:true,map_scope:'all',states,officers:['FO','Operations Manager','Branch Head'].map((role,i)=>({employee_code:'FIXTURE'+i,name:role+' Fixture',role,state:'TN',day_status:'Not Started',viewer_details_allowed:true,active_today:false,online:false}))});
  return send({});
 });
 await page.goto('/reliance-retail/mis/dashboard');
 await expect(page.getByRole('heading',{name:'Reliance Retail Operations Dashboard'})).toBeVisible();
 await expect(page.getByLabel('Global reporting state')).toBeVisible();
 await expect(page.getByRole('link',{name:'Operations',exact:true})).toBeVisible();
 await page.getByRole('link',{name:'Operations',exact:true}).click();
 await expect(page).toHaveURL(/\/reliance-retail\/mis\/operations$/);
 await expect(page.getByLabel('Operations state')).toHaveValue('all');
 await expect(page.getByText('Operations Manager Fixture',{exact:true})).toBeVisible();
 await expect(page.getByText('Branch Head Fixture',{exact:true})).toBeVisible();
 await page.getByLabel('Operations role').selectOption('Branch Head');
 await expect(page.getByText('Operations Manager Fixture',{exact:true})).toHaveCount(0);
 await expect(page.getByText('Branch Head Fixture',{exact:true})).toBeVisible();
 expect(requests.some(r=>r.path.endsWith('/hk-standard/operations')&&r.scope==='all')).toBe(true);
 expect(requests.filter(r=>/\/api\/fo\/operations/.test(r.path))).toEqual([]);
 expect(errors).toEqual([]);
});
