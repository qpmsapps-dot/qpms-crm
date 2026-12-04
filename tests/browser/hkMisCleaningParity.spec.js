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
