// Real independent PostgreSQL sessions; loopback and synthetic records only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeThermographyPostgres } from './helpers/nativeThermographyPostgres.js';
const actor='79cd196c-c6f3-404a-b22a-d4683afefa3f',authority=actor;
const basis='00000000-0000-4000-8000-000000000003',payday='00000000-0000-4000-8000-000000000004';
const migration=readFileSync(new URL('../../supabase/migrations/20261201093000_approved_km_adjustment_ledger.sql',import.meta.url),'utf8');

test('native PostgreSQL: independent adjustment races, rates, recovery overlap, recalculation and settlement locks',
  {skip:process.env.MANUAL_KM_NATIVE_POSTGRES!=='1',timeout:180000},async t=>{
  const pg=await nativeThermographyPostgres();
  const db=pg.admin;
  try {
    await db.query(`create role anon;create role authenticated;create role service_role bypassrls;
      create table profiles(id uuid default 'd40c2b3f-87f1-4c34-8798-cf9b0d9ca784',auth_user_id uuid primary key,employee_code text,role text,is_active boolean,web_access_enabled boolean,status text);
      insert into profiles(auth_user_id,employee_code,role,is_active,web_access_enabled,status) values('${actor}','QPMSADMIN','Admin',true,true,'active');
      create table fo_attendance(id uuid primary key,employee_code text,attendance_date date,rate_per_km numeric,travel_mode text,
        payable_km_allowed boolean,total_approved_km numeric,eligible_km numeric,total_route_km numeric,petrol_amount numeric,logout_time timestamptz,route_sync_status text,metadata jsonb);
      insert into fo_attendance values
        ('${basis}','FO1','2026-10-15',4,'bike',true,100,100,100,400,now(),'saved','{}'),
        ('${payday}','FO1','2026-11-15',4,'bike',true,200,200,200,800,now(),'saved','{}');
      create table fo_monthly_travel_settlements(employee_code text,period_start date,period_end date);
      insert into fo_monthly_travel_settlements values('FO1','2026-10-01','2026-10-31');
      create table fo_october_km_recoveries(employee_code text,status text,attendance_date date,approved_additional_km numeric,additional_amount numeric);
      insert into fo_october_km_recoveries values('FO1','approved','2026-10-15',30,120);
      create table fo_km_incremental_credits(employee_code text,attendance_date date,applied_to_attendance boolean,added_km numeric,amount numeric);
      insert into fo_km_incremental_credits values('FO1','2026-11-15',true,100,400),('FO1','2026-11-15',false,20,80);`);
    await db.query(migration);
    const before=(await db.query(`select to_jsonb(a) doc from fo_attendance a where id='${basis}'`)).rows;
    const connect=async()=>{const c=await pg.connect(true);await c.query("set request.jwt.claim.role='service_role'");return c;};
    const a=await connect(),b=await connect();
    const submit=(c,ref,km=500,payment='2026-11-01')=>c.query(
      'select rpc_submit_approved_km_adjustment($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) doc',
      [actor,'FO1','2026-10-01',payment,km,'Synthetic independently approved correction',ref,authority,basis,null]).then(r=>r.rows[0].doc);
    const total=async month=>(await db.query('select fo_manual_km_month($1,$2) doc',['FO1',month])).rows[0].doc;

    await t.test('receipt and recovery aggregation exclude already-applied credits',async()=>{
      assert.equal((await total('2026-10-01')).payableKm,130);
      assert.equal((await total('2026-11-01')).payableKm,220);
      assert.equal((await total('2026-11-01')).payableAmount,880);
    });
    await t.test('independent simultaneous duplicate requests persist exactly one credit',async()=>{
      const results=await Promise.all([submit(a,'DUPLICATE'),submit(b,'DUPLICATE')]);
      assert.deepEqual(results.map(r=>r.idempotentReplay).sort(),[false,true]);
      assert.equal(results[0].adjustment.id,results[1].adjustment.id);
      assert.equal(results[0].totals.payableKm,720);
      assert.equal(results[0].totals.payableAmount,2880);
      assert.equal(results[0].adjustment.rate_per_km,4);
      assert.equal(results[0].adjustment.approved_by,actor);
      assert.equal(results[0].adjustment.approval_reference,'DUPLICATE');
      assert.equal((await db.query('select count(*)::int n from fo_approved_km_adjustments')).rows[0].n,1);
    });
    await t.test('competing deductions cannot both consume the same payable balance',async()=>{
      const results=await Promise.allSettled([submit(a,'DEBIT-A',-400),submit(b,'DEBIT-B',-400)]);
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      assert.match(results.find(r=>r.status==='rejected').reason.message,/km_deduction_exceeds_payable/);
      assert.equal((await total('2026-11-01')).payableKm,320);
      await submit(a,'DEBIT-C',-220);
      assert.equal((await total('2026-11-01')).payableKm,100);
    });
    await t.test('later recalculation retains ledger and cannot invalidate a deduction',async()=>{
      const ledger=(await db.query('select to_jsonb(a) doc from fo_approved_km_adjustments a order by id')).rows;
      await db.query(`update fo_attendance set total_approved_km=100,eligible_km=100,total_route_km=100,petrol_amount=400,metadata='{"gps_evidence":"synthetic-new"}' where id='${payday}'`);
      assert.equal((await total('2026-11-01')).payableKm,0);
      await assert.rejects(db.query(`update fo_attendance set total_approved_km=99,eligible_km=99,total_route_km=99,petrol_amount=396 where id='${payday}'`),/km_manual_adjustment_baseline_protected/);
      await assert.rejects(db.query(`delete from fo_attendance where id='${payday}'`),/km_manual_adjustment_baseline_protected/);
      assert.deepEqual((await db.query('select to_jsonb(a) doc from fo_approved_km_adjustments a order by id')).rows,ledger);
      assert.deepEqual((await db.query(`select to_jsonb(a) doc from fo_attendance a where id='${basis}'`)).rows,before);
      await assert.rejects(submit(a,'PAID',1,'2026-10-01'),/km_payment_month_settled/);
    });
    await t.test('settlement inserted by another transaction is observed after lock release',async()=>{
      const writer=await pg.connect();
      await writer.query('begin');
      await writer.query("insert into fo_monthly_travel_settlements values('FO1','2026-12-01','2026-12-31')");
      const attempt=submit(a,'SETTLEMENT-RACE',10,'2026-12-01');
      // Consume the rejection immediately, avoiding an unhandled promise during the lock probe.
      const outcome=attempt.then(value=>({value}),error=>({error}));
      const deadline=Date.now()+3000;let waiting=false;
      while(Date.now()<deadline){
        const locks=await db.query("select exists(select 1 from pg_locks where relation='fo_monthly_travel_settlements'::regclass and not granted) waiting");
        if(locks.rows[0].waiting){waiting=true;break;}
        await new Promise(r=>setTimeout(r,20));
      }
      await writer.query('commit');
      assert.ok(waiting,'submission must wait for concurrent settlement transaction');
      assert.match((await outcome).error?.message||'',/km_payment_month_settled/);
    });
    await t.test('independent recalculations cannot jointly overdraw an accepted deduction',async()=>{
      const rate='00000000-0000-4000-8000-000000000005',one='00000000-0000-4000-8000-000000000006',two='00000000-0000-4000-8000-000000000007';
      await db.query(`insert into fo_attendance values
        ('${rate}','FO2','2026-10-15',4,'bike',true,100,100,100,400,now(),'saved','{}'),
        ('${one}','FO2','2026-11-15',4,'bike',true,100,100,100,400,now(),'saved','{}'),
        ('${two}','FO2','2026-11-16',4,'bike',true,100,100,100,400,now(),'saved','{}')`);
      await a.query('select rpc_submit_approved_km_adjustment($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [actor,'FO2','2026-10-01','2026-11-01',-150,'Synthetic deduction','DEDUCT-FO2',authority,rate,null]);
      const first=await pg.connect(),second=await pg.connect();
      await first.query('begin');
      await first.query(`update fo_attendance set total_approved_km=50,eligible_km=50,total_route_km=50,petrol_amount=200 where id='${one}'`);
      const outcome=second.query(`update fo_attendance set total_approved_km=50,eligible_km=50,total_route_km=50,petrol_amount=200 where id='${two}'`).then(value=>({value}),error=>({error}));
      let waiting=false;const deadline=Date.now()+3000;
      while(Date.now()<deadline){
        if((await db.query("select exists(select 1 from pg_locks where locktype='advisory' and not granted) waiting")).rows[0].waiting){waiting=true;break;}
        await new Promise(r=>setTimeout(r,20));
      }
      await first.query('commit');
      assert.ok(waiting,'second recalculation must serialize on financial month');
      assert.match((await outcome).error?.message||'',/km_manual_adjustment_baseline_protected/);
      assert.equal((await db.query("select fo_manual_km_month('FO2','2026-11-01') doc")).rows[0].doc.payableKm,0);
    });

    await t.test('a phantom attendance insert waits for first approval and cannot overdraw its receipt',async()=>{
      const rate='20000000-0000-4000-8000-000000000001',inserted='20000000-0000-4000-8000-000000000002';
      await db.query(`insert into fo_attendance values ('${rate}','SYNTHETIC-RACE','2026-10-15',4,'bike',true,100,100,100,400,now(),'saved','{}')`);
      const holder=await connect(),writer=await pg.connect();
      await holder.query('begin');
      await holder.query('select rpc_submit_approved_km_adjustment($1,$2,$3,$4,10,$5,$6,$1,$7)',[actor,'SYNTHETIC-RACE','2026-10-01','2026-11-01','Synthetic insert race','PHANTOM-FIRST',rate]);
      let completed=false;
      const outcome=writer.query(`insert into fo_attendance values ('${inserted}','SYNTHETIC-RACE','2026-11-15',4,'bike',true,0,0,0,-41,now(),'saved','{}')`).then(value=>{completed=true;return {value};},error=>{completed=true;return {error};});
      await new Promise(r=>setTimeout(r,100));
      const waited=!completed;
      await holder.query('commit');
      const result=await outcome;
      assert.ok(waited,'new row must serialize even when no committed manual receipt existed at INSERT start');
      assert.match(result.error?.message||'',/km_manual_adjustment_baseline_protected/);
      assert.equal((await db.query("select fo_manual_km_month('SYNTHETIC-RACE','2026-11-01') doc")).rows[0].doc.payableAmount,40);
    });
    await t.test('moving an attendance row validates the destination employee and month too',async()=>{
      const incoming='20000000-0000-4000-8000-000000000003';
      await db.query(`insert into fo_attendance values ('${incoming}','SYNTHETIC-OTHER','2026-11-15',4,'bike',true,0,0,0,-41,now(),'saved','{}')`);
      await assert.rejects(db.query("update fo_attendance set employee_code='SYNTHETIC-RACE' where id=$1",[incoming]),/km_manual_adjustment_baseline_protected/);
      assert.equal((await db.query('select employee_code from fo_attendance where id=$1',[incoming])).rows[0].employee_code,'SYNTHETIC-OTHER');
    });
    await t.test('saved rate changes cannot silently underprice a pending baseline below a deduction',async()=>{
      const rate='20000000-0000-4000-8000-000000000004',current='20000000-0000-4000-8000-000000000005';
      await db.query(`insert into fo_attendance values
        ('${rate}','SYNTHETIC-PENDING','2026-10-15',4,'bike',true,100,100,100,400,now(),'saved','{}'),
        ('${current}','SYNTHETIC-PENDING','2026-11-15',4,'bike',true,100,100,100,0,now(),'pending_canonical_end_day_recalculation','{}')`);
      await a.query('select rpc_submit_approved_km_adjustment($1,$2,$3,$4,-90,$5,$6,$1,$7)',[actor,'SYNTHETIC-PENDING','2026-10-01','2026-11-01','Synthetic pending baseline','PENDING-RATE',rate]);
      await assert.rejects(db.query('update fo_attendance set rate_per_km=0.1 where id=$1',[current]),/km_manual_adjustment_baseline_protected/);
      await assert.rejects(db.query(`update fo_attendance set metadata='{"km_recalculation_status":"done"}',route_sync_status='saved' where id=$1`,[current]),/km_manual_adjustment_baseline_protected/);
    });
    await t.test('settlement insert cannot overtake an in-flight approval and prevents subsequent posting',async()=>{
      const holder=await connect(),writer=await pg.connect();
      await holder.query('begin');
      await holder.query('select rpc_submit_approved_km_adjustment($1,$2,$3,$4,1,$5,$6,$1,$7)',[actor,'SYNTHETIC-RACE','2026-10-01','2027-01-01','Synthetic settlement ordering','SETTLEMENT-AFTER','20000000-0000-4000-8000-000000000001']);
      let completed=false;
      const outcome=writer.query("insert into fo_monthly_travel_settlements values('SYNTHETIC-RACE','2027-01-01','2027-01-31')").then(value=>{completed=true;return {value};},error=>{completed=true;return {error};});
      await new Promise(r=>setTimeout(r,100));const waited=!completed;await holder.query('commit');
      assert.ok(waited);assert.ok((await outcome).value);
      await assert.rejects(a.query('select rpc_submit_approved_km_adjustment($1,$2,$3,$4,1,$5,$6,$1,$7)',[actor,'SYNTHETIC-RACE','2026-10-01','2027-01-01','Synthetic paid guard','AFTER-PAID','20000000-0000-4000-8000-000000000001']),/km_payment_month_settled/);
    });

    await t.test('a committed concurrent attendance insert is included once before a competing deduction',async()=>{
      const rate='20000000-0000-4000-8000-000000000006',row='20000000-0000-4000-8000-000000000007';
      await db.query(`insert into fo_attendance values ('${rate}','SYNTHETIC-INSERT-FIRST','2026-10-15',4,'bike',true,100,100,100,400,now(),'saved','{}')`);
      const writer=await pg.connect();await writer.query('begin');
      await writer.query(`insert into fo_attendance values ('${row}','SYNTHETIC-INSERT-FIRST','2026-11-15',4,'bike',true,100,100,100,400,now(),'saved','{}')`);
      let completed=false;
      const outcome=a.query('select rpc_submit_approved_km_adjustment($1,$2,$3,$4,-100,$5,$6,$1,$7) doc',[actor,'SYNTHETIC-INSERT-FIRST','2026-10-01','2026-11-01','Synthetic insert-first deduction','INSERT-FIRST',rate]).then(value=>{completed=true;return {value};},error=>{completed=true;return {error};});
      await new Promise(r=>setTimeout(r,100));const waited=!completed;await writer.query('commit');
      const result=await outcome;assert.ok(waited);assert.equal(result.error,undefined);
      assert.equal(result.value.rows[0].doc.totals.payableKm,0);assert.equal(result.value.rows[0].doc.totals.payableAmount,0);
    });
  } finally {await pg.close();}
});
