// Independent acceptance oracle: real SQL + HTTP + signed local JWTs, not mocks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createLocalKmStaging, stagingId } from './helpers/approvedKmLocalStaging.js';
import { buildConsolidatedTravelClaimReport } from '../services/operationsSummaryService.js';
import { previewApprovedKmAdjustments } from '../services/approvedKmAdjustmentMath.js';
import * as XLSX from 'xlsx';
import { PDFParse } from 'pdf-parse';
import express from 'express';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { chromium, expect } from '@playwright/test';
const migration=readFileSync(new URL('../../supabase/migrations/20261201093000_approved_km_adjustment_ledger.sql',import.meta.url),'utf8');
const query='date_from=2026-12-01&date_to=2026-12-31&status=All+Status';
// Integer hundredths are an independent expected-value oracle, not SUT math.
const roundedImpact=(kmHundredths,rateHundredths)=>{
  const product=BigInt(kmHundredths)*BigInt(rateHundredths),sign=product<0n?-1n:1n;
  return Number(sign*((sign*product+50n)/100n));
};

test('fresh financial acceptance, native permissions, recovery and measured lock contention',
  {skip:process.env.MANUAL_KM_NATIVE_POSTGRES!=='1',timeout:180000},async t=>{
  const oldFlag=process.env.KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED;
  process.env.KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED='true';
  const s=await createLocalKmStaging(),db=s.pg.admin;
  const timings={};
  const actor=(await db.query('select * from profiles where auth_user_id=$1',[stagingId(1)])).rows[0];
  const headers={Authorization:'Bearer '+s.token(),'Content-Type':'application/json'};
  const input=(code,km,ref)=>({employeeCode:code,claimMonth:'2026-11-01',paymentMonth:'2026-12-01',adjustmentKm:km,
    reason:'SYNTHETIC FINANCE ACCEPTANCE ONLY',approvalReference:ref,approvalAuthority:stagingId(1),rateAttendanceId:stagingId(code==='TEST-POS'?11:21)});
  const post=async(body,authorization=headers.Authorization)=>{
    const start=performance.now();const response=await fetch(s.origin+'/api/approved-km-adjustments/submit',{method:'POST',headers:{...headers,Authorization:authorization},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json(),ms:performance.now()-start};
  };
  const snapshot=async()=>(await db.query("select jsonb_build_object('attendance',(select jsonb_agg(to_jsonb(a) order by id) from fo_attendance a),'settlements',(select jsonb_agg(to_jsonb(a) order by id) from fo_monthly_travel_settlements a)) doc")).rows[0].doc;
  try {
    const original=await snapshot();
    await t.test('failed migration rolls back atomically, then clean migration succeeds',async()=>{
      await assert.rejects(db.query(migration.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'INJECTED_STAGING_MIGRATION_FAILURE'; end $$;commit;")),/INJECTED_STAGING/);
      await db.query('rollback');
      assert.equal((await db.query("select to_regclass('public.fo_approved_km_adjustments') ledger")).rows[0].ledger,null);
      await db.query(migration);assert.deepEqual(await snapshot(),original);
    });
    await t.test('production-like default ACLs leave service SELECT only and browsers no ledger access',async()=>{
      for(const role of ['anon','authenticated','service_role'])for(const privilege of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']){
        const actual=(await db.query('select has_table_privilege($1,$2,$3) allowed',[role,'fo_approved_km_adjustments',privilege])).rows[0].allowed;
        assert.equal(actual,role==='service_role'&&privilege==='SELECT',role+':'+privilege);
      }
    });
    let positive;
    await t.test('940 + 500 = 1440 and 940 - 120 = 820 use database rates, without GPS verification',async()=>{
      positive=await post({...input('TEST-POS',500,'TEST-POSITIVE-500'),ratePerKm:999,actor:'forged'});assert.equal(positive.status,200);
      assert.equal(positive.body.totals.payableKm,1440);assert.equal(positive.body.totals.payableAmount,5760);
      const negative=await post(input('TEST-NEG',-120,'TEST-NEGATIVE-120'));assert.equal(negative.status,200);
      assert.equal(negative.body.totals.payableKm,820);assert.equal(negative.body.totals.payableAmount,6560);
      for(const receipt of [positive,negative]){
        const row=receipt.body.adjustment;
        const sourceRate=Number((await db.query('select rate_per_km from fo_attendance where id=$1',[row.rate_attendance_id])).rows[0].rate_per_km);
        assert.equal(Number(row.rate_per_km),sourceRate);
        const expected=roundedImpact(Math.round(Number(row.adjustment_km)*100),Math.round(Number(row.rate_per_km)*100));
        assert.equal(Math.round(Number(row.financial_impact)*100),expected);
        assert.equal(row.approved_by,stagingId(1));assert.equal(row.approval_authority,stagingId(1));
        assert.equal(row.claim_month,'2026-11-01');assert.equal(row.payment_month,'2026-12-01');
      }
      assert.deepEqual(await snapshot(),original);
      timings.firstSubmitMs=positive.ms;
      for(const rate of [4,8])for(const km of [500,-120,0.01,-0.01,499.99,-499.99]){
        const expected=(94000*rate+roundedImpact(Math.round(km*100),rate*100))/100;
        assert.equal(previewApprovedKmAdjustments({eligibleKm:940,baseAmount:940*rate,adjustments:[{id:'ORACLE',status:'approved',adjustment_km:km,rate_per_km:rate}]}).payableAmount,expected);
      }
    });
    await t.test('signed JWT authorization, approval reference and conflicting replay are enforced',async()=>{
      assert.equal((await post(input('TEST-POS',1,'UNAUTHORIZED'),'Bearer '+s.token(stagingId(3)))).status,403);
      assert.equal((await post(input('TEST-POS',1,'FORGED'),'Bearer forged')).status,401);
      for(const role of ['Admin','QPMS Admin','Super Admin']) {
        await db.query('update profiles set role=$1 where auth_user_id=$2',[role,stagingId(2)]);
        assert.equal((await post({...input('TEST-POS',1,'DELEGATED-'+role),approvalAuthority:stagingId(2)},'Bearer '+s.token(stagingId(2)))).status,403);
        const denied=await s.client.rpc('rpc_submit_approved_km_adjustment',{p_actor:stagingId(2),p_employee:'TEST-POS',p_claim_month:'2026-11-01',p_payment_month:'2026-12-01',p_km:1,p_reason:'Synthetic denial',p_reference:'DIRECT-DELEGATED-'+role,p_authority:stagingId(2),p_rate_attendance:stagingId(11)});
        assert.match(denied.error?.message||'',/km_adjustment_forbidden/);
      }
      assert.equal((await post(input('TEST-POS',1,''))).status,400);
      assert.equal((await post(input('TEST-POS',501,'TEST-POSITIVE-500'))).status,409);
      assert.equal((await post({...input('TEST-POS',1,'PAID'),paymentMonth:'2026-11-01'})).status,409);
      await db.query('update profiles set is_active=false where auth_user_id=$1',[stagingId(1)]);
      try{assert.equal((await post(input('TEST-POS',1,'INACTIVE-ADMIN'))).status,403);}
      finally{await db.query('update profiles set is_active=true where auth_user_id=$1',[stagingId(1)]);}
    });
    await t.test('pending saved reimbursement baseline matches the existing report policy',async()=>{
      await db.query("update fo_attendance set petrol_amount=0,route_sync_status='pending_canonical_end_day_recalculation',metadata=metadata||'{\"canonical_recalculation_pending\":true}'::jsonb where id=$1",[stagingId(12)]);
      const month=(await db.query("select fo_manual_km_month('TEST-POS','2026-12-01') doc")).rows[0].doc;
      const report=await buildConsolidatedTravelClaimReport(s.client,actor,{date_from:'2026-12-01',date_to:'2026-12-31'},'2026-12-01');
      assert.equal(month.payableAmount,5760);
      assert.equal(report.rows.find(r=>r.employee_code==='TEST-POS').distance_reimbursement,month.payableAmount);
      await db.query("update fo_attendance set petrol_amount=3760,route_sync_status='saved',metadata=metadata-'canonical_recalculation_pending' where id=$1",[stagingId(12)]);
    });
    await t.test('unapplied recovery is added once while already-credited recovery stays in saved KM',async()=>{
      const id=(await db.query("insert into fo_km_incremental_credits(employee_code,attendance_date,applied_to_attendance,added_km,amount,rate,evidence) values('TEST-POS','2026-12-01',false,2,8,4,'{}') returning id")).rows[0].id;
      try{
        const totals=(await db.query("select fo_manual_km_month('TEST-POS','2026-12-01') doc")).rows[0].doc;
        assert.equal(totals.payableKm,1442);assert.equal(totals.payableAmount,5768);
        const report=await buildConsolidatedTravelClaimReport(s.client,actor,{date_from:'2026-12-01',date_to:'2026-12-31'},'2026-12-01');
        const row=report.rows.find(row=>row.employee_code==='TEST-POS');assert.equal(row.final_payable_km,1442);assert.equal(row.distance_reimbursement,5768);
      }finally{
        // Remove only this synthetic setup row in the disposable database.
        await db.query('delete from fo_km_incremental_credits where id=$1',[id]);
      }
    });
    await t.test('independent concurrent HTTP submissions create one receipt and one replay',async()=>{
      const results=await Promise.all([post(input('TEST-POS',10,'TEST-RACE')),post(input('TEST-POS',10,'TEST-RACE'))]);
      assert.ok(results.every(r=>r.status===200));assert.deepEqual(results.map(r=>r.body.idempotentReplay).sort(),[false,true]);
      assert.equal(results[0].body.adjustment.id,results[1].body.adjustment.id);
      const reverse=await post({...input('TEST-POS',-10,'TEST-RACE-REVERSAL'),reversalOf:results[0].body.adjustment.id});
      assert.equal(reverse.status,200);assert.equal(reverse.body.totals.payableKm,1440);
      assert.equal((await post({...input('TEST-POS',-10,'TEST-RACE-REVERSAL-AGAIN'),reversalOf:results[0].body.adjustment.id})).status,400);
      assert.deepEqual(await snapshot(),original);
    });
    await t.test('state, consolidated, employee totals and real workbook/PDF exports reconcile',async()=>{
      const report=await buildConsolidatedTravelClaimReport(s.client,actor,{date_from:'2026-12-01',date_to:'2026-12-31'},'2026-12-01');
      assert.equal(report.totals.total_km_travelled,2260);assert.equal(report.totals.final_payable,12320);
      assert.equal(report.state_sections.reduce((sum,state)=>sum+state.totals.final_payable,0),12320);
      for(const [format,content] of [['excel','spreadsheetml'],['pdf','application/pdf']]){
        const response=await fetch(s.origin+'/api/fo/reports/consolidated-travel-claims/'+format+'?'+query,{headers});
        assert.equal(response.status,200);assert.ok(response.headers.get('content-type').includes(content));
        const buffer=Buffer.from(await response.arrayBuffer());
        if(format==='excel'){
          const workbook=XLSX.read(buffer,{type:'buffer'}),rows=XLSX.utils.sheet_to_json(workbook.Sheets.Consolidated);
          assert.equal(rows.reduce((sum,row)=>sum+row['Final Reimbursement'],0),12320);
          assert.equal(JSON.stringify(rows).includes('TEST-POSITIVE-500'),false);
        }else{const parser=new PDFParse({data:buffer});try{const {text}=await parser.getText();assert.match(text,/12,320\.00/);assert.equal(text.includes('TEST-POSITIVE-500'),false);}finally{await parser.destroy();}}
      }
      for(const params of ['date_from=2026-12-02&date_to=2026-12-31','date_from=2026-12-01&date_to=2026-12-31&status=Active']){
        assert.equal((await fetch(s.origin+'/api/fo/reports/consolidated-travel-claims/excel?'+params,{headers})).status,409);
      }
      const audit=await fetch(s.origin+'/api/approved-km-adjustments/audit?employeeCode=TEST-POS',{headers});
      assert.ok((await audit.json()).rows.some(row=>row.id===positive.body.adjustment.id&&row.approval_reference==='TEST-POSITIVE-500'));
    });
    await t.test('actual employee browser saves 500, +500 and -120 through JWT-authenticated PostgreSQL endpoints',async()=>{
      const outDir=resolve(s.pg.runtime,'browser-bundle');
      await build({configFile:false,envFile:false,envPrefix:'ISOLATED_FINANCE_UNUSED_',plugins:[react(),tailwindcss()],logLevel:'error',
        define:{'import.meta.env.VITE_SUPABASE_URL':JSON.stringify(s.origin),'import.meta.env.VITE_SUPABASE_ANON_KEY':JSON.stringify('isolated-test-key'),
          'import.meta.env.VITE_API_URL':JSON.stringify(s.origin),'import.meta.env.VITE_GOOGLE_MAPS_API_KEY':JSON.stringify('')},
        build:{outDir,emptyOutDir:false,rollupOptions:{input:resolve('tests/browser/fixtures/manual-km.html')}}});
      s.app.use(express.static(outDir));
      const browser=await chromium.launch({headless:true});
      const open=async(jwt,role='QPMSADMIN')=>{
        const context=await browser.newContext({acceptDownloads:true});const page=await context.newPage();
        await context.addInitScript(token=>sessionStorage.setItem('manual-km-isolated-jwt',token),jwt);
        await page.clock.setFixedTime(new Date('2026-12-01T08:00:00Z'));
        await page.route('**/*',route=>new URL(route.request().url()).origin===s.origin?route.continue():route.abort());
        await page.goto(s.origin+'/tests/browser/fixtures/manual-km.html?role='+encodeURIComponent(role));
        await page.locator('input[type=date]').nth(1).fill('2026-12-31');
        await page.getByRole('button',{name:'Apply',exact:true}).click();
        return {context,page};
      };
      try{
        assert.equal((await post({...input('TEST-POS',-500,'TEST-BROWSER-RESET'),reversalOf:positive.body.adjustment.id})).status,200);
        const {context,page}=await open(s.token());
        const errors=[];page.on('pageerror',error=>errors.push(error.message));
        await page.getByRole('button',{name:/Synthetic Positive Employee/}).first().click();
        await page.getByRole('button',{name:'Detailed View',exact:true}).click();
        await expect(page.getByRole('heading',{name:'Verified Manual KM Adjustment'})).toBeVisible();
        for(const [value,km,amount] of [['500',1440,5760],['+500',1440,5760],['-120',820,3280]]){
          const reference='TEST-UI-'+value;
          const source=page.getByLabel('Source month');
          if(await source.inputValue()!=='2026-11'){
            const ready=page.waitForResponse(response=>response.url().includes('/context?')&&response.url().includes('claimMonth=2026-11-01'));
            await source.fill('2026-11');await ready;
          }
          await page.getByLabel('Signed KM adjustment').fill(value);
          await page.getByLabel('Approved rate source').selectOption(stagingId(11));
          await page.getByLabel('Approval authority').selectOption(stagingId(1));
          await page.getByLabel('Approval reference').fill(reference);
          await page.getByLabel('Internal reason').fill('SYNTHETIC BROWSER ACCEPTANCE ONLY');
          const saved=page.waitForResponse(response=>response.url().endsWith('/submit')&&response.request().method()==='POST');
          await page.getByRole('button',{name:'Submit',exact:true}).click();
          const response=await saved;assert.equal(response.status(),200);
          const receipt=await response.json();assert.equal(receipt.totals.payableKm,km);assert.equal(receipt.totals.payableAmount,amount);
          await expect(page.getByRole('status')).toContainText(km.toFixed(2));
          await expect(page.getByRole('status')).toContainText(amount.toFixed(2));
          if(value!=='-120'){
            const reverse=await post({...input('TEST-POS',-500,'TEST-UI-REVERSE-'+value),reversalOf:receipt.adjustment.id});
            assert.equal(reverse.status,200);assert.equal(reverse.body.totals.payableKm,940);
          }
        }
        await page.getByRole('button',{name:'Internal adjustment audit'}).click();
        await expect(page.getByRole('table').filter({hasText:'TEST-UI--120'})).toContainText('SYNTHETIC BROWSER ACCEPTANCE ONLY');
        await page.getByRole('button',{name:'Back to Employees',exact:true}).click();
        for(const name of ['Export Reimbursement Excel','Export Travel Claim PDF']){
          const downloading=page.waitForEvent('download');await page.getByRole('button',{name,exact:true}).click();
          const file=await downloading;assert.equal(await file.failure(),null);const data=readFileSync(await file.path());
          if(name.includes('Excel')){const workbook=XLSX.read(data,{type:'buffer'});assert.equal(XLSX.utils.sheet_to_json(workbook.Sheets['Grand Total'])[0]['Final Reimbursement'],9840);}
          else{const parser=new PDFParse({data});try{assert.match((await parser.getText()).text,/9,840\.00/);}finally{await parser.destroy();}}
        }
        assert.deepEqual(errors,[]);await context.close();
        const denied=await open(s.token(stagingId(3)),'Branch Head');
        await denied.page.getByRole('button',{name:/Synthetic Positive Employee/}).first().click();await denied.page.getByRole('button',{name:'Detailed View',exact:true}).click();
        await expect(denied.page.getByRole('heading',{name:'Verified Manual KM Adjustment'})).toHaveCount(0);
        const status=await denied.page.evaluate(async body=>(await fetch('/api/approved-km-adjustments/submit',{method:'POST',headers:{Authorization:'Bearer '+sessionStorage.getItem('qpms-crm-backend-token'),'Content-Type':'application/json'},body:JSON.stringify(body)})).status,input('TEST-POS',10,'TEST-BROWSER-FORBIDDEN'));
        assert.equal(status,403);await denied.context.close();assert.deepEqual(await snapshot(),original);
      }finally{await browser.close();}
    });
    await t.test('measure scoped RPC latency and unrelated financial attendance progress',async()=>{
      const samples=[];
      for(let n=0;n<20;n++)samples.push((await post(input('TEST-POS',500,'TEST-POSITIVE-500'))).ms);
      samples.sort((a,b)=>a-b);timings.replayP50Ms=(samples[9]+samples[10])/2;timings.replayP95Ms=samples[18];
      const direct=await s.pg.connect(true);await direct.query("set request.jwt.claim.role='service_role'");
      const sqlSamples=[];
      for(let n=0;n<20;n++){
        const start=performance.now();
        await direct.query('select rpc_submit_approved_km_adjustment($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
          [stagingId(1),'TEST-POS','2026-11-01','2026-12-01',500,'SYNTHETIC FINANCE ACCEPTANCE ONLY','TEST-POSITIVE-500',stagingId(1),stagingId(11),null]);
        sqlSamples.push(performance.now()-start);
      }
      sqlSamples.sort((a,b)=>a-b);timings.databaseRpcP50Ms=(sqlSamples[9]+sqlSamples[10])/2;timings.databaseRpcP95Ms=sqlSamples[18];
      const fresh=[];
      for(let n=0;n<20;n++){
        const start=performance.now();
        await direct.query('select rpc_submit_approved_km_adjustment($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
          [stagingId(1),'TEST-POS','2026-11-01','2026-12-01',n%2===0?0.01:-0.01,'SYNTHETIC LATENCY ONLY','TEST-LATENCY-NEW-'+n,stagingId(1),stagingId(11),null]);
        fresh.push(performance.now()-start);
      }
      fresh.sort((a,b)=>a-b);timings.newAdjustmentDatabaseP50Ms=(fresh[9]+fresh[10])/2;timings.newAdjustmentDatabaseP95Ms=fresh[18];
      const balanceSql="select fo_manual_km_month('TEST-POS','2026-12-01') doc";
      const before=(await db.query(balanceSql)).rows[0].doc;
      const burst=await Promise.all(Array.from({length:10},(_,n)=>post(input('TEST-POS',0.01,'TEST-BURST-'+n))));
      assert.ok(burst.every(result=>result.status===200));
      const after=(await db.query(balanceSql)).rows[0].doc;
      assert.equal(Math.round(after.payableKm*100)-Math.round(before.payableKm*100),10);
      assert.equal(Math.round(after.payableAmount*100)-Math.round(before.payableAmount*100),40);
      timings.concurrentTenSubmitMaxMs=Math.max(...burst.map(result=>result.ms));
      assert.equal((await post(input('TEST-POS',-0.1,'TEST-BURST-BALANCE'))).status,200);
      const holder=await s.pg.connect(true);await holder.query("set request.jwt.claim.role='service_role';begin");
      const args={p_actor:stagingId(1),p_employee:'TEST-POS',p_claim_month:'2026-11-01',p_payment_month:'2026-12-01',p_km:1,p_reason:'SYNTHETIC LOCK TEST',p_reference:'TEST-ROLLBACK',p_authority:stagingId(1),p_rate_attendance:stagingId(11)};
      await holder.query('select rpc_submit_approved_km_adjustment($1,$2,$3,$4,$5,$6,$7,$8,$9)',Object.values(args));
      const writer=await s.pg.connect();const start=performance.now();
      const pending=writer.query("update fo_attendance set total_approved_km=total_approved_km+1,eligible_km=eligible_km+1,total_route_km=total_route_km+1,petrol_amount=petrol_amount+8,metadata=metadata||'{\"synthetic_latency_probe\":true}'::jsonb where id=$1",[stagingId(22)]);
      const outcome=pending.then(()=>performance.now()-start);
      await new Promise(resolve=>setTimeout(resolve,250));
      assert.equal((await db.query("select exists(select 1 from pg_locks where relation='fo_attendance'::regclass and not granted) waiting")).rows[0].waiting,false, 'unrelated writer must not wait for a table-wide lock');
      await holder.query('rollback');timings.unrelatedAttendanceWaitMs=await outcome;
      assert.ok(timings.unrelatedAttendanceWaitMs<250,'unrelated attendance update should finish before approval rollback');
      await db.query("update fo_attendance set total_approved_km=total_approved_km-1,eligible_km=eligible_km-1,total_route_km=total_route_km-1,petrol_amount=petrol_amount-8,metadata=metadata-'synthetic_latency_probe' where id=$1",[stagingId(22)]);
      assert.equal((await db.query("select count(*)::int n from fo_approved_km_adjustments where approval_reference='TEST-ROLLBACK'")).rows[0].n,0);
      assert.deepEqual(await snapshot(),original);
    });
    await t.test('isolated backup/restore retains the ledger and immutable financial history',async sub=>{
      const parameters=db.connectionParameters;
      const tools=process.env.THERMOGRAPHY_TEST_TOOLS_DIR||'D:/QPMS_CRM/tmp/retail-mis-test-tools';
      const bin=process.env.THERMOGRAPHY_TEST_PG_BIN||resolve(tools,'node_modules/@embedded-postgres/windows-x64/native/bin');
      const executable=name=>resolve(bin,name+(process.platform==='win32'?'.exe':''));
      if(process.platform==='win32'&&!existsSync(executable('pg_dump'))){sub.skip('Portable Windows server package lacks pg_dump/pg_restore; mandatory Linux CI executes this rehearsal.');return;}
      const backup=resolve(s.pg.runtime,'synthetic-finance.dump');
      const env={SystemRoot:process.env.SystemRoot||'C:/Windows',PATH:bin,PGPASSFILE:resolve(s.pg.runtime,'no-password-file'),LANG:'C'};
      const run=(name,args)=>{const result=spawnSync(executable(name),args,{env,encoding:'utf8',windowsHide:true,timeout:30000});assert.equal(result.status,0,result.stderr||result.error?.message);};
      const common=['--host=127.0.0.1','--port='+parameters.port,'--username=postgres','--no-password'];
      const start=performance.now();run('pg_dump',[...common,'--format=custom','--file='+backup,'postgres']);timings.backupMs=performance.now()-start;
      await db.query('create database pr138_restored');
      const restoreStart=performance.now();run('pg_restore',[...common,'--no-owner','--dbname=pr138_restored',backup]);timings.restoreMs=performance.now()-restoreStart;
      const restored=new db.constructor({host:'127.0.0.1',port:parameters.port,user:'postgres',database:'pr138_restored',password:'',ssl:false});
      try{await restored.connect();const sql='select jsonb_agg(to_jsonb(a) order by id) doc from fo_approved_km_adjustments a';
        assert.deepEqual((await restored.query(sql)).rows,(await db.query(sql)).rows);
        const restoredSnapshot=(await restored.query("select jsonb_build_object('attendance',(select jsonb_agg(to_jsonb(a) order by id) from fo_attendance a),'settlements',(select jsonb_agg(to_jsonb(a) order by id) from fo_monthly_travel_settlements a)) doc")).rows[0].doc;
        assert.deepEqual(restoredSnapshot,original);
        assert.equal((await restored.query("select has_table_privilege('service_role','fo_approved_km_adjustments','TRIGGER') allowed")).rows[0].allowed,false);
        await assert.rejects(restored.query("update fo_approved_km_adjustments set reason='tampered'"),/append_only/);
      }finally{await restored.end();}
    });
    writeFileSync(resolve(s.pg.runtime,'independent-finance-measurements.json'),JSON.stringify(timings,null,2));
    console.log('ISOLATED_FINANCE_MEASUREMENTS',JSON.stringify(timings));
  }finally{await s.close();if(oldFlag===undefined)delete process.env.KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED;else process.env.KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED=oldFlag;}
});
