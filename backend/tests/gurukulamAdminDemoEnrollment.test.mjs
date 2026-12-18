import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { createGurukulamAdminDraftRouter } from '../routes/gurukulamAdminDraftRoutes.js';

const actor = '11111111-1111-4111-8111-111111111111';
const authUser = '22222222-2222-4222-8222-222222222222';

async function launch(t, { admin = true, enabled = true, rosterActivation = false, error = null } = {}) {
  const app = express();
  const calls = [];
  app.use(express.json());
  app.use((req, _res, next) => { req.profile = { id: actor, is_active: true }; next(); });
  app.use(createGurukulamAdminDraftRouter({
    isAdmin: () => admin,
    principalPilotSchool: enabled ? 'TEST-PILOT' : undefined,
    rosterActivationSchool: rosterActivation ? 'TEST-PILOT' : undefined,
    getClient: () => ({ rpc: async (...args) => { calls.push(args); return { error }; } }),
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const activate = (payload = { school_code: 'TEST-PILOT', confirm_activation: true }) =>
    fetch('http://127.0.0.1:' + server.address().port + '/principals/activate', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
  const enroll = (payload = { auth_user_id: authUser, verified_demo_control: true }) =>
    fetch('http://127.0.0.1:' + server.address().port + '/principals/enroll-demo', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
  return { enroll, activate, calls };
}

test('Gurukulam demo enrollment is disabled by default and refuses non-admins', async t => {
  const off = await launch(t, { enabled: false });
  assert.equal((await off.enroll()).status, 404);
  assert.equal(off.calls.length, 0);
  const notAdmin = await launch(t, { admin: false });
  assert.equal((await notAdmin.enroll()).status, 403);
  assert.equal(notAdmin.calls.length, 0);
});

test('requires a valid identity and approval, pins the school and sends only the hash to SQL', async t => {
  const { enroll, calls } = await launch(t);
  assert.equal((await enroll({ auth_user_id: authUser })).status, 400);
  assert.equal((await enroll({ auth_user_id: 'wrong', verified_demo_control: true })).status, 400);
  assert.equal(calls.length, 0);
  const result = await enroll({ auth_user_id: authUser, verified_demo_control: true, school_code: 'ignored' });
  assert.equal(result.status, 200);
  assert.match(result.headers.get('cache-control'), /no-store/);
  const data = await result.json();
  assert.match(data.enrollment_code, /^[a-f0-9]{32}$/);
  assert.equal(data.expires_in_minutes, 20);
  assert.deepEqual(calls, [['gurukulam_enroll_demo_principal', {
    p_actor: actor, p_school: 'TEST-PILOT', p_principal: authUser,
    p_code_hash: createHash('sha256').update(data.enrollment_code).digest('hex'),
  }]]);
});

test('refused identities and mapping conflicts return no enrollment code', async t => {
  for (const [code, status] of [['PT403', 403], ['PT409', 409], ['unexpected', 503]]) {
    const { enroll } = await launch(t, { error: { code, message: 'untrusted storage detail' } });
    const result = await enroll();
    assert.equal(result.status, status);
    const data = await result.json();
    assert.equal(data.enrollment_code, undefined);
    assert.doesNotMatch(data.message, /untrusted storage detail/);
  }
});

test('roster activation uses a separate pilot flag, admin guard, and exact confirmation', async t => {
  const off = await launch(t);
  assert.equal((await off.activate()).status, 404);
  assert.equal(off.calls.length, 0);
  const nonAdmin = await launch(t, { rosterActivation: true, admin: false });
  assert.equal((await nonAdmin.activate()).status, 403);
  assert.equal(nonAdmin.calls.length, 0);
  const { activate, calls } = await launch(t, { rosterActivation: true, enabled: false });
  assert.equal((await activate({school_code:'TEST-PILOT'})).status, 400);
  assert.equal((await activate({school_code:'OTHER',confirm_activation:true})).status, 400);
  assert.equal(calls.length, 0);
  const res = await activate({school_code:'TEST-PILOT',confirm_activation:true, auth_user_id:'ignored', mobile:'ignored'});
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /no-store/);
  assert.match(data.enrollment_code,/^[a-f0-9]{32}$/);
  assert.equal(data.expires_in_minutes, 20);
  assert.deepEqual(calls,[['gurukulam_activate_roster_principal',{
    p_actor:actor,p_school:'TEST-PILOT',p_code_hash:createHash('sha256').update(data.enrollment_code).digest('hex'),
  }]]);
});

test('roster activation never returns a code when identity or school access is not ready', async t => {
  for (const [code, status] of [['42501',403],['PT412',422],['PT409',409],['other',503]]) {
    const { activate } = await launch(t,{rosterActivation:true,error:{code,message:'private storage details'}});
    const r = await activate();
    assert.equal(r.status,status);
    const body = await r.json();
    assert.equal(body.enrollment_code,undefined);
    assert.doesNotMatch(body.message,/private storage details/);
  }
});
