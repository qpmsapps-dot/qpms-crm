import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {readFileSync,mkdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import ExcelJS from 'exceljs';
import {isolatedKmPostgres} from '../../backend/tests/helpers/isolatedKmPostgres.js';
import {createRetailHkStoreMasterRouter} from '../../backend/routes/retailHkStoreMasterRoutes.js';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
const express=createRequire(new URL('../../backend/package.json',import.meta.url))('express');
const output='outputs/hk-store-master-v2-20261203';
let pg,server,actor,auth,states;
const call=(action,data={})=>pg.json(`select rpc_retail_hk_store_master_v2('${actor}','${auth}',${pg.q(action)},${pg.q(JSON.stringify(data))}::jsonb)`,true);
test.beforeAll(async()=>{
 pg=isolatedKmPostgres();await pg.ready();pg.sql(read('backend/tests/fixtures/retailHkStoreMasterV2.sql'));pg.sql(read('supabase/proposals/retail_identity_only/ownership_constraint.sql'));pg.sql(read('supabase/migrations/20261203120129_retail_hk_store_master_v2.sql'));pg.sql(read('supabase/proposals/retail_store_alternate_codes.sql').split('-- Preserve deployed security')[0]+'commit;');pg.sql(read('supabase/proposals/retail_mis_store_code_correction.sql'));
 actor=randomUUID();auth=randomUUID();states=['AP-1','AP-2','KL','TN','PY'];
 pg.sql(`insert into profiles(id,auth_user_id,employee_code,full_name,role,state,business) values('${actor}','${auth}','SYNTHETIC-HK','Synthetic HK MIS','MIS_HK','KL','Reliance Retail');insert into retail_mis_assignments(profile_id,auth_user_id,employee_code,role,states,active) values('${actor}','${auth}','SYNTHETIC-HK','MIS_HK',array['AP-1','AP-2','KL','TN','PY'],true)`);
 for(const [i,state]of states.entries())call('save',{mode:'create',request_id:randomUUID(),store_code:'000'+(i+1),store_name:'Synthetic '+state+' Store',state,store_format:'Trends',hk_aop:i===0?0:2.1234,mepc_aop:i===0?null:0.5,reason:'Synthetic browser fixture initial allocation'});
 const app=express();app.use((r,s,n)=>{s.set('Access-Control-Allow-Origin','http://127.0.0.1:4174');s.set('Access-Control-Allow-Headers','authorization,content-type');if(r.method==='OPTIONS')return s.sendStatus(204);if(r.get('authorization')!=='Bearer fixture-token')return s.sendStatus(401);r.profile={id:actor,auth_user_id:auth,role:'MIS_HK'};r.authUser={id:auth};n();});
 app.get('/api/reliance-retail/mis/access',(r,s)=>s.json({ok:true,result:{active:true,role:'MIS_HK',states,modules:['stores','attendance-hk','cleaning','operations','training-hk']}}));
 app.use('/api/reliance-retail/mis/store-master',createRetailHkStoreMasterRouter({getClient:()=>pg.client,environment:{RETAIL_HK_STORE_MASTER_WRITES_ENABLED:'true'}}));
 app.get('/api/profile/me',(r,s)=>s.json({ok:true,profile:{id:actor,auth_user_id:auth,role:'MIS_HK'}}));
 server=app.listen(4999,'127.0.0.1');await new Promise(r=>server.once('listening',r));mkdirSync(output,{recursive:true});
});
test.afterAll(async()=>{if(server)await new Promise(r=>server.close(r));if(pg)pg.close();});
async function open(page,scope){states=scope;pg.sql(`update retail_mis_assignments set states=array[${scope.map(pg.q).join(',')}] where profile_id='${actor}'`);
 await page.addInitScript(()=>{localStorage.setItem('qpms-crm-auth-user',JSON.stringify({id:'synthetic-auth',profileId:'synthetic-hk',name:'Synthetic HK MIS',role:'MIS_HK',rawRole:'MIS_HK',business:'Reliance Retail',status:'Active',isActive:true,webAccessEnabled:true,authProvider:'demo-fixture',is_demo:true,isDemoReadOnly:true,read_only:false}));sessionStorage.setItem('qpms-crm-backend-token','fixture-token');});
 await page.goto('/reliance-retail/mis/stores');await expect(page.getByRole('heading',{name:'Store Master',exact:true})).toBeVisible();await expect(page.getByRole('status',{name:''}).filter({hasText:'Loading authorized stores'})).toHaveCount(0);
 await expect(page.getByRole('table',{name:'Authorized stores'}).locator('tbody tr')).toHaveCount(scope.length);
}
test('standard-state view and tablet layout use only authorized records',async({page})=>{
 const inventoryRequests=[];page.on('request',r=>{if(new URL(r.url()).pathname==='/api/reliance-retail/mis/store-master')inventoryRequests.push(r.url());});
 await open(page,['KL']);await expect(page.locator('aside nav').getByRole('link',{name:'Store Master',exact:true})).toBeVisible();await expect(page.getByText('Synthetic AP-1 Store',{exact:true})).toHaveCount(0);await page.screenshot({path:output+'/standard-state.png',fullPage:true});
 await page.waitForTimeout(350);expect(inventoryRequests).toHaveLength(1);
 await page.setViewportSize({width:820,height:1180});await expect.poll(()=>page.locator('aside').evaluate(el=>el.getBoundingClientRect().right)).toBeLessThanOrEqual(1);await page.screenshot({path:output+'/tablet.png',fullPage:true});
});
test('AP filters, direct creation/edit/NULL clear, lifecycle, history and all-matching Excel',async({page})=>{
 await open(page,['AP-1','AP-2']);await expect(page.getByRole('table',{name:'AP regional AOP'})).toBeVisible();await page.screenshot({path:output+'/ap-all.png',fullPage:true});
 await page.getByLabel('Region',{exact:true}).selectOption('AP-1');await expect(page.getByRole('table',{name:'Authorized stores'}).locator('tbody tr')).toHaveCount(1);await page.screenshot({path:output+'/ap-1.png',fullPage:true});
 await page.getByLabel('Region',{exact:true}).selectOption('AP-2');await expect(page.getByText('Synthetic AP-1 Store',{exact:true})).toHaveCount(0);await page.screenshot({path:output+'/ap-2.png',fullPage:true});
 await page.getByRole('button',{name:'Clear filters',exact:true}).click();await page.getByRole('button',{name:'Add Store',exact:true}).click();let dialog=page.getByRole('dialog',{name:'Add Store'});
 await dialog.getByLabel('Store Code',{exact:true}).fill('0099');await dialog.getByLabel('Store Name',{exact:true}).fill('Synthetic Added Store');await dialog.getByLabel('State or Region').selectOption('AP-1');await dialog.getByLabel('HK AOP',{exact:true}).fill('2.1234');await dialog.getByLabel('MEPC AOP',{exact:true}).fill('0');await dialog.getByLabel('Reason for Change').fill('Synthetic authorized browser creation');await dialog.locator('.hk-store-drawer-body').evaluate(el=>{el.scrollTop=0;});await page.screenshot({path:output+'/add-store.png',fullPage:false});
 await dialog.getByRole('button',{name:'Save Store',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(page.getByText('Synthetic Added Store',{exact:true})).toBeVisible();
 let row=page.getByRole('table',{name:'Authorized stores'}).locator('tbody tr').filter({hasText:'Synthetic Added Store'});await row.getByRole('button',{name:'Edit Store',exact:true}).click();dialog=page.getByRole('dialog',{name:'Edit Store'});await expect(dialog.getByLabel('Store Code',{exact:true})).toHaveAttribute('readonly','');await expect(dialog.getByLabel('State or Region')).toBeDisabled();await dialog.getByLabel('HK AOP',{exact:true}).fill('');await dialog.getByLabel('Reason for Change').fill('Synthetic explicit HK clear');await dialog.locator('.hk-store-drawer-body').evaluate(el=>{el.scrollTop=0;});await page.screenshot({path:output+'/edit-store.png',fullPage:false});await dialog.getByRole('button',{name:'Save Store',exact:true}).click();await expect(dialog).toHaveCount(0);
 await row.getByRole('button',{name:'Deactivate',exact:true}).click();dialog=page.getByRole('dialog',{name:'Deactivate Store'});await dialog.getByLabel('Reason for Deactivation').fill('Synthetic temporary closure');await page.screenshot({path:output+'/deactivate.png',fullPage:false});await dialog.getByRole('button',{name:'Deactivate Store',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(row.getByText('Inactive',{exact:true})).toBeVisible();
 await row.getByRole('button',{name:'Reactivate',exact:true}).click();dialog=page.getByRole('dialog',{name:'Reactivate Store'});await expect(dialog.getByText(/Last deactivation/)).toBeVisible();await dialog.getByLabel('Reason for Reactivation').fill('Synthetic reopening');await page.screenshot({path:output+'/reactivate.png',fullPage:false});await dialog.getByRole('button',{name:'Reactivate Store',exact:true}).click();await expect(dialog).toHaveCount(0);
 await row.getByRole('button',{name:'View Details',exact:true}).click();dialog=page.getByRole('dialog',{name:'Store Details'});await expect(dialog.getByText('AOP History',{exact:true})).toBeVisible();await expect(dialog.getByText('Synthetic explicit HK clear',{exact:true})).toBeVisible();await page.screenshot({path:output+'/details.png',fullPage:false});await expect.poll(()=>dialog.evaluate(el=>Math.round(el.getBoundingClientRect().top))).toBe(0);await dialog.getByText('AOP History',{exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:output+'/details-history.png',fullPage:false});await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
 await row.getByRole('button',{name:'Edit Store',exact:true}).click();dialog=page.getByRole('dialog',{name:'Edit Store'});await dialog.getByLabel('Corrected Store Code',{exact:true}).fill('NEW-0099');await dialog.getByLabel('Reason for Change').fill('Synthetic store code correction');await dialog.getByRole('button',{name:'Save Store',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(row.getByText('NEW-0099',{exact:true})).toBeVisible();await expect(row.getByText('Registered: 0099',{exact:true})).toBeVisible();
 await page.getByLabel('Search Store Code or Name').fill('NEW-0099');await expect(page.getByRole('table',{name:'Authorized stores'}).locator('tbody tr')).toHaveCount(1);await page.getByRole('button',{name:'Clear filters',exact:true}).click();await expect(page.getByRole('table',{name:'Authorized stores'}).locator('tbody tr')).toHaveCount(3);
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export Excel',exact:true}).click();const exported=await download;expect(exported.suggestedFilename()).toBe('Reliance-Retail-Store-Master.xlsx');const book=new ExcelJS.Workbook();await book.xlsx.readFile(await exported.path());expect(book.getWorksheet('Store Master').rowCount).toBe(4);
 await page.getByLabel('Search Store Code or Name').fill('0099');await expect(page.getByRole('table',{name:'Authorized stores'}).locator('tbody tr')).toHaveCount(1);
});
test('TN and PY remain distinct, unauthorized region is denied by the actual API',async({page,request})=>{
 await open(page,['TN','PY']);await page.getByLabel('Region',{exact:true}).selectOption('PY');await expect(page.getByText('Synthetic PY Store',{exact:true})).toBeVisible();await expect(page.getByText('Synthetic TN Store',{exact:true})).toHaveCount(0);
 const denied=await request.get('http://127.0.0.1:4999/api/reliance-retail/mis/store-master?state=KL',{headers:{Authorization:'Bearer fixture-token'}});expect(denied.status()).toBe(403);
});
