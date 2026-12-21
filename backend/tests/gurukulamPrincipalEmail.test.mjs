import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { mountPrincipalEmailRequester, principalInviteHandler, principalSetupUrl } from '../routes/gurukulamPrincipalEmail.js';

const school = 'SCHOOL-A';
const body = { school_code: school, full_name: 'Test Principal', mobile: '6000000000', email: 'principal@example.invalid', confirmed: true };
const token = 'apgd_' + 'a'.repeat(64);
const authId = 'test-principal';
async function serve(t, options = {}) {
  const calls = [];
  const client = { auth: { admin: { inviteUserByEmail: async (email, data) => {
    calls.push({ email, data });
    return { data: { user: { id: authId } } };
  } } }, rpc: async (fn, data) => {
    calls.push({ fn, data });
    if (options.rpc) return options.rpc(fn, data);
    if (data.p_action === 'lookup') return { data: { email: body.email, auth_user_id: authId } };
    if (data.p_action === 'issue') return { data: { school_code: school, auth_user_id: authId } };
    return { data: true };
  } };
  const app = express();
  app.use(express.json());
  const router = express.Router();
  router.post('/admin/invite', (req,res,next) => {
    req.profile = { id: 'test-admin' };
    if (!options.noAdmin) req.authUser = { id: 'test-admin' };
    next();
  }, principalInviteHandler({ getClient: () => client, school: options.enabled === false ? null : school, redirectTo: 'https://example.invalid/gurukulam/set-password' }));
  mountPrincipalEmailRequester(router, { enabled: options.enabled !== false, pilotSchool: school, deviceEnrollment: true,
    serviceClient: client, anonClient: { auth: { getUser: async (jwt) => jwt === 'test-jwt'
      ? { data: { user: { id: authId } } } : { error: { status: 401 } } } },
    passwordAuth: () => ({ signInWithPassword: async (data) => {
      calls.push({ credentialAttempt: true });
      return data.password === 'Example-Only-Pass'
        ? { data: { user: { id: options.wrongAuthId ?? authId }, session: { access_token: 'must-not-return' } } }
        : { error: { status: 400 } };
    } }),
  });
  app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.on('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { calls, async post(path, payload = {}, jwt = null) {
    const r = await fetch('http://127.0.0.1:' + server.address().port + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(jwt && { Authorization: 'Bearer ' + jwt }) },
      body: JSON.stringify(payload),
    });
    return { status: r.status, data: await r.json() };
  } };
}
test('invite reserves the exact school before mail and binds only the returned Auth identity', async t => {
  const { post, calls } = await serve(t);
  assert.equal((await post('/admin/invite', { ...body, school_code: 'SCHOOL-B' })).status, 400);
  assert.equal((await post('/admin/invite', { ...body, password: 'admin-cannot-set' })).status, 400);
  assert.equal(calls.length, 0);
  assert.deepEqual(await post('/admin/invite', body), { status: 200, data: { invited: true } });
  assert.equal(calls[0].data.p_action, 'reserve');
  assert.equal(calls[1].data.redirectTo, 'https://example.invalid/gurukulam/set-password');
  assert.equal(calls[2].data.p_auth, authId);
  assert.equal(calls[0].data.p_reservation, calls[2].data.p_reservation);
});
test('feature off and unauthenticated admin cannot cause sends', async t => {
  const off = await serve(t, { enabled: false });
  const noAdmin = await serve(t, { noAdmin: true });
  assert.equal((await off.post('/admin/invite', body)).status, 404);
  assert.equal((await noAdmin.post('/admin/invite', body)).status, 403);
  assert.equal(off.calls.length + noAdmin.calls.length, 0);
});
test('password setup authenticates each call and takes identity only from the verified token', async t => {
  const { post, calls } = await serve(t);
  assert.equal((await post('/requester/password-setup', {}, 'bad')).status, 401);
  assert.equal((await post('/requester/password-complete', { auth_user_id: 'ignored' }, 'test-jwt')).status, 200);
  assert.deepEqual(calls[0].data, { p_action: 'complete', p_auth: authId, p_school: school });
});
test('invalid passwords and mismatched auth identity never get a device session', async t => {
  const first = await serve(t);
  const second = await serve(t, { wrongAuthId: 'another' });
  assert.equal((await first.post('/requester/password-sign-in', { mobile: body.mobile, password: 'wrong', device_session: token })).status, 401);
  assert.equal((await second.post('/requester/password-sign-in', { mobile: body.mobile, password: 'Example-Only-Pass', device_session: token })).status, 401);
  assert.ok([...first.calls, ...second.calls].every(c => c.data?.p_action !== 'issue'));
});
test('valid mobile password creates only a scoped device session and returns no Auth tokens', async t => {
  const { post, calls } = await serve(t);
  const reply = await post('/requester/password-sign-in', { mobile: body.mobile, password: 'Example-Only-Pass', device_session: token });
  assert.deepEqual(reply, { status: 200, data: { requester_id: authId } });
  const issued = calls.find(x => x.data?.p_action === 'issue').data;
  assert.equal(issued.p_school, school);
  assert.match(issued.p_session_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(issued.p_session_hash, token);
});
test('only a fixed approved HTTPS origin can be used for email redirects', () => {
  const allowed = ['https://example.invalid'];
  assert.equal(principalSetupUrl('https://example.invalid', allowed), 'https://example.invalid/gurukulam/set-password');
  assert.equal(principalSetupUrl('https://example.invalid/another', allowed), null);
  assert.equal(principalSetupUrl('https://other.invalid', allowed), null);
  assert.equal(principalSetupUrl('http://example.invalid', allowed), null);
});
