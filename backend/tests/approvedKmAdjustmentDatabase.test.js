import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
const actor='79cd196c-c6f3-404a-b22a-d4683afefa3f';
const authority=actor;
const basis='00000000-0000-4000-8000-000000000003';
const other='00000000-0000-4000-8000-000000000004';
const migration = readFileSync(new URL('../../supabase/migrations/20261201093000_approved_km_adjustment_ledger.sql', import.meta.url), 'utf8');

test('isolated PostgreSQL: signed ledger, access, idempotency, settlements, history and reversal', async t => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create table profiles(id uuid default 'd40c2b3f-87f1-4c34-8798-cf9b0d9ca784',auth_user_id uuid unique,employee_code text,role text,is_active boolean,web_access_enabled boolean,status text);
      insert into profiles(auth_user_id,employee_code,role,is_active,web_access_enabled,status) values
        ('${actor}','QPMSADMIN','Admin',true,true,'active'),('${other}','VIEWER','FO',true,true,'active');
      create table fo_attendance(id uuid primary key,employee_code text,attendance_date date,rate_per_km numeric,
        travel_mode text,payable_km_allowed boolean,total_approved_km numeric,eligible_km numeric,total_route_km numeric,
        petrol_amount numeric,logout_time timestamptz,route_sync_status text,metadata jsonb);
      insert into fo_attendance values('${basis}','FO1','2026-10-15',4,'bike',true,100,100,100,400,now(),null,'{}');
      create table fo_monthly_travel_settlements(employee_code text,period_start date,period_end date);
      create table fo_october_km_recoveries(employee_code text,status text,attendance_date date,approved_additional_km numeric,additional_amount numeric);
      create table fo_km_incremental_credits(employee_code text,attendance_date date,applied_to_attendance boolean,added_km numeric,amount numeric);
      insert into fo_monthly_travel_settlements values('FO1','2026-10-01','2026-10-31');`);
    await db.exec(migration);
    const before=(await db.query('select to_jsonb(a) snapshot from fo_attendance a')).rows;
    const call = async (changes={}) => {
      const p={actor,code:'FO1',claim:'2026-10-01',payment:'2026-11-01',km:500,reason:'Synthetic verified approval',ref:'TEST-001',authority,basis,reversal:null,...changes};
      return (await db.query('select rpc_submit_approved_km_adjustment($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result',Object.values(p))).rows[0].result;
    };
    await t.test('RLS and grants restrict browsers and deny service direct mutations', async () => {
      for (const role of ['anon','authenticated']) {
        const result=(await db.query(`select has_table_privilege('${role}','fo_approved_km_adjustments','SELECT') s,
          has_function_privilege('${role}','rpc_submit_approved_km_adjustment(uuid,text,date,date,numeric,text,text,uuid,uuid,uuid)','EXECUTE') e`)).rows[0];
        assert.deepEqual(result,{s:false,e:false});
      }
      assert.equal((await db.query("select relrowsecurity from pg_class where oid='fo_approved_km_adjustments'::regclass")).rows[0].relrowsecurity,true);
      for (const action of ['INSERT','UPDATE','DELETE','TRUNCATE']) assert.equal((await db.query(`select has_table_privilege('service_role','fo_approved_km_adjustments','${action}') allowed`)).rows[0].allowed,false);
      await assert.rejects(call(),/km_service_role_required/);
    });
    await db.exec(`set request.jwt.claim.role='service_role'`);
    let credit;
    await t.test('prior-month credit uses saved rate, leaves paid October unchanged', async () => {
      credit=await call(); assert.equal(credit.totals.payableKm,500); assert.equal(credit.totals.payableAmount,2000);
      assert.equal(credit.adjustment.status,'approved');assert.equal(credit.adjustment.approved_by,actor);
      assert.equal(credit.adjustment.approval_authority,authority);
      await assert.rejects(call({ref:'PAID',payment:'2026-10-01'}),/km_payment_month_settled/);
    });
    await t.test('concurrent duplicate submissions replay exactly one entry', async () => {
      const results=await Promise.all([call(),call()]);assert.ok(results.every(r=>r.idempotentReplay));
      assert.equal((await db.query('select count(*)::integer n from fo_approved_km_adjustments')).rows[0].n,1);
      await assert.rejects(call({km:501}),/km_adjustment_reference_conflict/);
    });
    await t.test('negative correction and underflow are atomic', async () => {
      const debit=await call({ref:'DEBIT',km:-120});assert.equal(debit.totals.payableKm,380);assert.equal(debit.totals.payableAmount,1520);
      await assert.rejects(call({ref:'TOO-LOW',km:-381}),/km_deduction_exceeds_payable/);
      assert.equal((await db.query('select count(*)::integer n from fo_approved_km_adjustments')).rows[0].n,2);
    });
    await t.test('unauthorized, self approval, invalid rates and precision rejected', async () => {
      await assert.rejects(call({actor:other,ref:'UNAUTHORIZED'}),/km_adjustment_forbidden/);
      for(const role of ['Admin','QPMS Admin','Super Admin']) {
        await db.query('update profiles set role=$1 where auth_user_id=$2',[role,other]);
        await assert.rejects(call({actor:other,authority:other,ref:'DELEGATED-'+role}),/km_adjustment_forbidden/);
      }
      await db.query("update profiles set role='FO' where auth_user_id=$1",[other]);
      await assert.rejects(call({authority:other,ref:'BAD-AUTHORITY'}),/km_adjustment_forbidden/);
      await assert.rejects(call({code:'QPMSADMIN',ref:'SELF'}),/km_adjustment_forbidden/);
      await assert.rejects(call({km:0.001,ref:'PRECISION'}),/km_adjustment_invalid/);
      await assert.rejects(call({ref:''}),/km_adjustment_invalid/);
      await db.exec(`update fo_attendance set rate_per_km=0 where id='${basis}'`);
      await assert.rejects(call({ref:'ZERO-RATE'}),/km_approved_rate_unavailable/);
      await db.exec(`update fo_attendance set rate_per_km=4 where id='${basis}'`);
    });
    await t.test('reversal is append-only and cannot drive totals negative', async () => {
      await assert.rejects(call({ref:'REVERSE',km:-500,reversal:credit.adjustment.id}),/km_deduction_exceeds_payable/);
      await call({ref:'RESTORE',km:120});
      const reverse=await call({ref:'REVERSE',km:-500,reversal:credit.adjustment.id});assert.equal(reverse.totals.payableKm,0);
      assert.equal(reverse.adjustment.financial_impact,-2000);
      await assert.rejects(call({ref:'REVERSE-AGAIN',km:-500,reversal:credit.adjustment.id}),/km_reversal_invalid/);
      await assert.rejects(db.exec("update fo_approved_km_adjustments set reason='edited'"),/km_adjustment_append_only/);
      assert.deepEqual((await db.query('select to_jsonb(a) snapshot from fo_attendance a')).rows,before);
    });
  } finally { await db.close(); }
});
