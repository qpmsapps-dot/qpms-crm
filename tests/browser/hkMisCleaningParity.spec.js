import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import JSZip from 'jszip';

const routePath='/api/reliance-retail/mis/cleaning/report';
const store={id:'ap1',state:'AP-1',store_code:'0012',store_name:'Scoped Synthetic Store'};
const row={id:'cleaning-1',retail_store_id:store.id,store,status:'submitted',final_outcome:'Completed',deep_cleaning_date:'2026-11-14',before_count:1,after_count:1};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0L0AAAAASUVORK5CYII=','base64');
test('HK MIS Deep Cleaning uses the full app entry and downloads scoped monthly photo PowerPoint',async({page})=>{
  const calls=[];
  await page.addInitScript(()=>{
    localStorage.setItem('qpms-crm-auth-user',JSON.stringify({id:'synthetic-hk',profileId:'synthetic-hk',name:'Synthetic HK MIS',role:'MIS_HK',rawRole:'MIS_HK',business:'Reliance Retail',status:'Active',isActive:true,webAccessEnabled:true,authProvider:'demo-fixture',is_demo:true,isDemoReadOnly:true,read_only:false}));
    sessionStorage.setItem('qpms-crm-backend-token','fixture-token');
  });
  await page.route('https://example.invalid/photo*',route=>route.fulfill({body:png,contentType:'image/png',headers:{'access-control-allow-origin':'*'}}));
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    calls.push([url.pathname,url.searchParams.get('state')]);
    const fill=json=>route.fulfill({json:{ok:true,...json}});
    if(url.pathname.endsWith('/mis/access'))return fill({result:{role:'MIS_HK',active:true,states:['AP-1'],modules:['cleaning'],hk_monthly_cleaning_import:true}});
    if(url.pathname===routePath)return fill({report:{complete:true,from:url.searchParams.get('from'),to:url.searchParams.get('to'),stores:[store],submissions:[row],schedules:[],totals:{scheduled:0,completed:1,pending:0,not_completed:0},exceptions:[]}});
    if(url.pathname===routePath+'/cleaning-1/evidence')return fill({uploads:['before','after'].map((type,i)=>({type,id:'photo-'+i,name:type+'.png',mime_type:'image/png',url:'https://example.invalid/photo?token=DO_NOT_RETAIN'}))});
    if(url.pathname.includes('/module-reports/deep-cleaning'))return route.fulfill({status:403,json:{message:'Admin route forbidden for HK MIS'}});
    return fill({result:{}});
  });

  await page.goto('/reliance-retail/mis/cleaning');
  await expect(page.getByRole('heading',{name:'Deep Cleaning',exact:true})).toBeVisible();
  await expect(page.getByLabel('Cleaning state').locator('option')).toHaveText(['All authorized states','Andhra Pradesh - 1']);
  await page.getByLabel('Cleaning state').selectOption('AP-1');
  await page.getByLabel('Cleaning reporting month').fill('2026-11');
  await expect(page.getByRole('button',{name:'Download Excel template'})).toBeVisible();
  await page.getByRole('tab',{name:/Submitted Work & Evidence/}).click();
  await page.getByRole('button',{name:'View evidence for 0012'}).click();
  await expect(page.getByRole('button',{name:'Preview before.png'})).toBeVisible();
  await page.getByRole('button',{name:'Close evidence details'}).click();
  await page.getByLabel('More Deep Cleaning export options').click();
  const pending=page.waitForEvent('download');
  await page.getByRole('button',{name:'Export PowerPoint — Monthly'}).click();
  const download=await pending;
  expect(download.suggestedFilename()).toMatch(/2026-11\.pptx$/);
  const zip=await JSZip.loadAsync(await readFile(await download.path()));
  expect(Object.keys(zip.files).some(path=>path.startsWith('ppt/media/')&&!zip.files[path].dir)).toBe(true);
  const relationships=await Promise.all(Object.keys(zip.files).filter(path=>path.endsWith('.rels')).map(path=>zip.files[path].async('string')));
  expect(relationships.join('')).not.toContain('DO_NOT_RETAIN');
  expect(calls).toContainEqual([routePath+'/cleaning-1/evidence','AP-1']);
  expect(calls.some(([path])=>path.includes('/module-reports/deep-cleaning'))).toBe(false);
});

test('HK MIS Dashboard uses the standard layout and assigned-region report downloads', async ({page}) => {
  await page.addInitScript(() => {
    localStorage.setItem('qpms-crm-auth-user',JSON.stringify({id:'synthetic-hk',profileId:'synthetic-hk',name:'Synthetic HK MIS',role:'MIS_HK',rawRole:'MIS_HK',business:'Reliance Retail',status:'Active',isActive:true,webAccessEnabled:true,authProvider:'demo-fixture',is_demo:true,isDemoReadOnly:true,read_only:false}));
    sessionStorage.setItem('qpms-crm-backend-token','fixture-token');
  });
  await page.emulateMedia({reducedMotion:'reduce'});
  let releaseReports;
  const pendingReports = new Promise(resolve => { releaseReports = resolve; });
  const requests=[];
  const inventory=[store,{id:'ap2',state:'AP-2',store_code:'0013',store_name:'AP-2 Store'}];
  await page.route('**/api/**', async route => {
    const url=new URL(route.request().url()), path=url.pathname;
    requests.push([path,route.request().method()]);
    const fill=json=>route.fulfill({json:{ok:true,...json}});
    const range={from:url.searchParams.get('from'),to:url.searchParams.get('to')};
    if(path.endsWith('/mis/access'))return fill({result:{active:true,role:'MIS_HK',states:['AP-1','AP-2'],modules:['dashboard','cleaning','training-hk','attendance-hk']}});
    if(path.endsWith('/mis/hk-standard/attendance')){
      await pendingReports;
      const cutoff=url.searchParams.get('cutoff'), counters={hk_actual:8,hk_target:10,complete:true};
      return fill({result:{scope:'hk-mis',requested_cutoff:cutoff,attendance_cutoff:cutoff,
        stores:inventory.map(s=>({...s,source_state:s.state,...counters})),states:inventory.map(s=>({state:s.state,...counters})),
        trend:[{date:cutoff,hk_pct:80,complete:true}]}});
    }
    if(path.endsWith('/mis/cleaning/report'))return fill({report:{...range,complete:true,stores:inventory,summary:{
      rows:[{state:'AP-1',scheduled:2,completed:1,not_completed:0,pending:1}],stores:[],schedule_available:true
    },schedules:[],submissions:[],totals:{scheduled:2,completed:1,pending:1},exceptions:[]}});
    if(path.endsWith('/mis/report/training-hk'))return fill({result:{...range,category:'hk',read_only:true,stores:inventory,rows:[],evidence:[],counts:{completed_sessions:0}}});
    return fill({result:{}});
  });
  await page.goto('/reliance-retail/mis/dashboard');
  await expect(page.getByRole('heading',{name:'Reliance Retail Operations Dashboard',exact:true})).toBeVisible();
  const loading = page.getByRole('status').filter({hasText:'Loading authorized reports'});
  try {
    await expect(loading).toHaveClass('retail-load-backdrop');
    await expect(loading).toHaveCSS('backdrop-filter','blur(7px)');
    await expect(loading.locator('.retail-load-spinner')).toHaveCSS('animation-name','none');
    await expect(loading).toHaveCSS('pointer-events','none');
  } finally {
    releaseReports();
  }
  await expect(loading).toHaveCount(0);
  await expect(page.getByLabel('Global reporting state').locator('option')).toHaveText(['All authorized states','AP-1','AP-2']);
  await expect(page.getByRole('region',{name:'Monthly KPI summary'}).getByRole('heading')).toHaveText(['HK Attendance','Deep Cleaning','HK Training']);
  await expect(page.getByRole('tab',{name:'Thermography'})).toHaveCount(0);
  await page.getByLabel('Global reporting state').selectOption('AP-2');
  await expect(page.getByLabel('Reporting store').locator('option')).toHaveText(['All authorized stores','0013 - AP-2 Store']);
  await page.getByLabel('Reporting store').selectOption('ap2');
  await expect(page.getByRole('row',{name:/AP-2 total/})).toContainText('80%');
  const pending=page.waitForEvent('download');
  await page.getByRole('button',{name:'Export report'}).click();
  const download=await pending;
  expect(download.suggestedFilename()).toBe('Retail_HK_MIS_Dashboard.xlsx');
  const zip=await JSZip.loadAsync(await readFile(await download.path()));
  const strings=await zip.file('xl/sharedStrings.xml').async('string');
  expect(strings).toContain('AP-2');
  expect(strings).not.toMatch(/AP-1|MEPC|Thermography/);
  await page.getByRole('region',{name:'Monthly KPI summary'}).getByRole('article').filter({hasText:'Deep Cleaning'}).getByRole('link',{name:'View report'}).click();
  await expect(page.getByLabel('Cleaning state')).toHaveValue('AP-2');
  expect(requests.some(([path,method])=>path.includes('/module-reports/')||path.endsWith('/attendance/summary')||method!=='GET')).toBe(false);
});
