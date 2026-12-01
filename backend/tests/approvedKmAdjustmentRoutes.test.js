import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createApprovedKmAdjustmentRouter, canApproveManualKm } from '../routes/approvedKmAdjustmentRoutes.js';

const actor = '79cd196c-c6f3-404a-b22a-d4683afefa3f';
const input = { employeeCode: 'FO1', claimMonth: '2026-10-01', paymentMonth: '2026-12-01',
  adjustmentKm: 500, reason: 'Synthetic approval', approvalReference: 'TEST-1',
  approvalAuthority: actor, rateAttendanceId: actor };
const enabled = { KM_MANUAL_ADJUSTMENTS_ENABLED: 'true', KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED: 'true',
  KM_FINANCIAL_WRITES_EMERGENCY_PAUSE: 'false' };

test('only the exact active QPMSADMIN identity qualifies for final approval',()=>{
  const profile={id:'d40c2b3f-87f1-4c34-8798-cf9b0d9ca784',auth_user_id:actor,employee_code:'QPMSADMIN',role:'QPMS Admin',is_active:true,web_access_enabled:true,status:'active'};
  assert.equal(canApproveManualKm(profile),true);
  for(const change of [{id:'00000000-0000-4000-8000-000000000099'},{auth_user_id:'00000000-0000-4000-8000-000000000099'},{employee_code:'DELEGATED-ADMIN'},{role:'Super Admin'},{is_active:false},{web_access_enabled:false},{status:'disabled'},{role:'Branch Head'},{role:'FO'},{role:'DEMO_ADMIN'}]){
    assert.equal(canApproveManualKm({...profile,...change}),false);
  }
});

test('mounted adjustment API: authentication, authorization, gates, validation and trusted RPC', async t => {
  let calls = [], environment = { ...enabled }, failure;
  const app = express(); app.use(express.json());
  app.use('/api/approved-km-adjustments', createApprovedKmAdjustmentRouter({
    environment,
    requireAuth(req, res, next) {
      // Synthetic local middleware only. Production mounts requireSupabaseJwt.
      if (!req.headers['x-test-role']) return res.sendStatus(401);
      req.authUser = { id: actor };
      req.profile = {id:'d40c2b3f-87f1-4c34-8798-cf9b0d9ca784',auth_user_id:actor,employee_code:'QPMSADMIN', role: req.headers['x-test-role'], is_active: true, web_access_enabled: true };
      next();
    },
    getClient: () => ({ rpc: async (name, args) => {
      calls.push({ name, args });
      return failure ? { error: failure } : { data: { ok: true, adjustment: { id: actor }, totals: { payableKm: 500, payableAmount: 2000 } } };
    } }),
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const post = (body = input, role = 'Admin') => fetch(`http://127.0.0.1:${server.address().port}/api/approved-km-adjustments/submit`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(role ? { 'x-test-role': role } : {}) }, body: JSON.stringify(body),
  });
  try {
    await t.test('missing authentication and unauthorized roles never reach database', async () => {
      assert.equal((await post(input, '')).status, 401);
      assert.equal((await post(input, 'FO')).status, 403);
      assert.equal(calls.length, 0);
      for (const endpoint of ['context','audit']) {
        const url=`http://127.0.0.1:${server.address().port}/api/approved-km-adjustments/${endpoint}?employeeCode=FO1`;
        assert.equal((await fetch(url)).status,401);
        assert.equal((await fetch(url,{headers:{'x-test-role':'FO'}})).status,403);
      }
    });
    await t.test('final authority cannot be supplied as another administrator',async()=>{
      const before=calls.length;
      assert.equal((await post({...input,approvalAuthority:'00000000-0000-4000-8000-000000000099'})).status,403);
      assert.equal(calls.length,before);
    });
    await t.test('reference, precision and rate source required', async () => {
      for (const change of [{ approvalReference: '' }, { adjustmentKm: 1.234 }, { rateAttendanceId: '' }]) {
        assert.equal((await post({ ...input, ...change })).status, 400);
      }
      assert.equal(calls.length, 0);
    });
    await t.test('posting, reporting and emergency gates fail closed', async () => {
      for (const key of Object.keys(enabled)) {
        delete environment[key];
        assert.equal((await post()).status, 503);
        environment[key] = enabled[key];
      }
      assert.equal(calls.length, 0);
    });
    await t.test('signed input reaches RPC with authenticated actor and no browser rate', async () => {
      for (const km of [500, -120]) {
        assert.equal((await post({ ...input, adjustmentKm: km, ratePerKm: 999, actor: 'forged' })).status, 200);
        assert.equal(calls.at(-1).args.p_actor, actor);
        assert.equal(calls.at(-1).args.p_km, km);
        assert.equal(Object.hasOwn(calls.at(-1).args, 'ratePerKm'), false);
      }
    });
    await t.test('database reference conflicts and settled month errors remain explicit', async () => {
      for (const code of ['23505', '55000']) {
        failure = { code, message: 'km_adjustment_reference_conflict' };
        assert.equal((await post()).status, 409);
      }
    });
  } finally { await new Promise(resolve => server.close(resolve)); }
});
