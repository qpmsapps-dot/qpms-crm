import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mobileAccessMeHandler, resolveMobileAccessMe } from '../routes/mobileAccessMe.js';

const authUser = { id: '11111111-1111-4111-8111-111111111111' };
const now = Date.now();
const fixture = () => ({
  schema_version: 1, channel: 'mobile', admission_enabled: true,
  identity: { auth_user_id: authUser.id, profile_id: '22222222-2222-4222-8222-222222222222', employee_code: 'SYNTHETIC' },
  account: { active: true, mobile_access_enabled: true },
  permissions: ['mobile.login'], assignments: [{ id: 'synthetic-assignment' }],
  modules: ['mobile'], revision: 'a'.repeat(32),
  issued_at: new Date(now).toISOString(), expires_at: new Date(now + 60000).toISOString(),
});
const clientFor = data => ({ rpc: async (name, args) => {
  assert.equal(name, 'rpc_mobile_effective_access_v1');
  assert.deepEqual(args, { p_auth_user_id: authUser.id });
  return { data, error: null };
} });

test('allowed authenticated user receives unchanged server grants', async () => {
  const data = fixture();
  assert.strictEqual(await resolveMobileAccessMe(clientFor(data), authUser, now), data);
});

for (const [label, mutate, status] of [
  ['inactive', d => { d.account.active = false; }, 403],
  ['mobile disabled', d => { d.account.mobile_access_enabled = false; }, 403],
  ['no login grant', d => { d.permissions = []; }, 403],
  ['no assignments', d => { d.assignments = []; }, 403],
  ['admission disabled', d => { d.admission_enabled = false; }, 503],
  ['wrong identity', d => { d.identity.auth_user_id = d.identity.profile_id; }, 503],
  ['missing employee', d => { delete d.identity.employee_code; }, 503],
  ['bad schema', d => { d.schema_version = 2; }, 503],
  ['bad assignment', d => { d.assignments = [null]; }, 503],
  ['expired', d => { d.expires_at = new Date(now - 1).toISOString(); }, 503],
  ['unbounded expiry', d => { d.expires_at = new Date(now + 60001).toISOString(); }, 503],
  ['missing issued time', d => { delete d.issued_at; }, 503],
  ['profile role cannot replace grants', d => { d.role = 'ADMIN'; d.permissions = []; }, 403],
]) test(label + ' fails closed', async () => {
  const data = fixture(); mutate(data);
  await assert.rejects(resolveMobileAccessMe(clientFor(data), authUser, now), { status });
});

async function request({
  data = fixture(), query = {}, user = authUser, error, throws, profile, grant, ticketCapability,
} = {}) {
  let calls = 0;
  const client = { rpc: async (...args) => {
    calls++;
    if (throws) throw new Error('sensitive provider details');
    if (error) return { error };
    return clientFor(data).rpc(...args);
  } };
  const res = { statusCode: 200, headers: {}, set(k, v) { this.headers[k] = v; },
    status(v) { this.statusCode = v; return this; }, json(v) { this.body = v; return this; } };
  await mobileAccessMeHandler({
    getClient: () => client, gurukulamLoginIdentityHash: grant, ticketCapability,
  })({ authUser: user, profile, query }, res);
  assert.equal(res.headers['Cache-Control'], 'private, no-store');
  return { res, calls };
}
test('GET envelope matches mobile API access key', async () => {
  const data = fixture();
  const { res } = await request({ data });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, access: data });
});

const gurukulamProfile = {
  id: fixture().identity.profile_id,
  auth_user_id: authUser.id,
  employee_code: 'SYNTHETIC',
  is_active: true,
  mobile_access_enabled: true,
  web_access_enabled: true,
  status: 'Active',
  state: 'AP',
  business: 'Gurukulam',
  role: 'FO',
};
const grant = createHash('sha256')
  .update(authUser.id + ':' + gurukulamProfile.id).digest('hex');
const legacyDenial = { code: '42501' };

test('the approved Auth and profile pair receives a short-lived, self-scoped login only', async () => {
  let ticketChecks = 0;
  const { res, calls } = await request({
    profile: { ...gurukulamProfile, permissions: ['attendance.start_day'], metadata: { role: 'Admin' } },
    grant, error: legacyDenial,
    ticketCapability: () => { ticketChecks++; return { can_view: true, can_update: true }; },
  });
  assert.equal(calls, 0);
  assert.equal(ticketChecks, 0);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  const access = res.body.access;
  assert.equal(access.schema_version, 1);
  assert.equal(access.channel, 'mobile');
  assert.equal(access.admission_enabled, true);
  assert.equal(access.identity.auth_user_id, authUser.id);
  assert.equal(access.identity.employee_code, gurukulamProfile.employee_code);
  assert.deepEqual(access.permissions, ['mobile.login']);
  assert.deepEqual(access.modules, []);
  assert.deepEqual(access.assignments, [{
    id: gurukulamProfile.id, role: 'FO', module: 'login_only', permissions: ['mobile.login'],
    scopes: [{ scope_type: 'employee_self', scope_id: gurukulamProfile.id }], configuration: {},
  }]);
  assert.equal(access.account.web_access_enabled, false);
  assert.equal(access.standalone_tickets, undefined);
  assert.match(access.revision, /^[a-f0-9]{64}$/);
  assert.equal(Date.parse(access.expires_at) - Date.parse(access.issued_at), 60000);
});

test('another Gurukulam FO and a revoked grant stay denied by the existing pilot', async () => {
  const otherUser = { id: '33333333-3333-4333-8333-333333333333' };
  const other = {
    ...gurukulamProfile, auth_user_id: otherUser.id, id: '44444444-4444-4444-8444-444444444444',
  };
  for (const options of [
    { user: otherUser, profile: other, grant },
    { profile: gurukulamProfile, grant: '' },
    { profile: gurukulamProfile, grant: 'disabled' },
  ]) {
    const { res, calls } = await request({ ...options, error: legacyDenial });
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.access, undefined);
    assert.equal(calls, 1);
  }
});

test('the enrolled profile must still match the verified, active AP Gurukulam FO', async () => {
  for (const update of [
    { auth_user_id: null }, { is_active: false }, { mobile_access_enabled: false },
    { status: 'Inactive' }, { state: 'TN' }, { business: 'Reliance Retail' }, { role: 'Admin' },
  ]) {
    const { res, calls } = await request({ profile: { ...gurukulamProfile, ...update }, grant });
    assert.equal(res.statusCode, 403);
    assert.equal(calls, 0);
  }
  const { res } = await request({
    user: { ...authUser, is_anonymous: true }, profile: gurukulamProfile, grant,
  });
  assert.equal(res.statusCode, 403);
});

test('the configured Gurukulam grant leaves Retail permissions and ticket discovery unchanged', async () => {
  const data = fixture();
  const retailProfile = { ...gurukulamProfile, id: '55555555-5555-4555-8555-555555555555', business: 'Reliance Retail' };
  data.identity.profile_id = retailProfile.id;
  data.identity.business = retailProfile.business;
  data.permissions.push('attendance.start_day', 'travel.claim.view_own');
  const capability = { can_view: false, can_update: false };
  const { res, calls } = await request({
    profile: retailProfile, grant, data, ticketCapability: () => capability,
  });
  assert.equal(calls, 1);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, access: { ...data, standalone_tickets: capability } });
});
test('unauthenticated request never resolves grants', async () => {
  const { res, calls } = await request({ user: null });
  assert.equal(res.statusCode, 401); assert.equal(calls, 0);
});
test('client supplied identity is rejected before resolution', async () => {
  const { res, calls } = await request({ query: { auth_user_id: authUser.id } });
  assert.equal(res.statusCode, 400); assert.equal(calls, 0);
});
test('missing RPC and network errors return sanitized 503; permission denial stays 403', async () => {
  for (const [options, status] of [[{ error: { code: 'PGRST202' } }, 503],
    [{ throws: true }, 503], [{ error: { code: '42501' } }, 403]]) {
    const { res } = await request(options);
    assert.equal(res.statusCode, status);
    assert.equal(res.body.ok, false);
    assert.ok(!JSON.stringify(res.body).includes('sensitive'));
  }
});
test('server mounts only GET me with existing JWT middleware', () => {
  const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(source, /app\.get\('\/api\/mobile-access\/me', requireSupabaseJwt,\s*mobileAccessMeHandler\(\{/);
});

test('mobile access mount is adjacent to the existing profile GET route', () => {
  const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const start = source.indexOf("app.get('/api/mobile-access/me'");
  const end = source.indexOf("app.get('/api/profile/me'");
  assert.ok(start >= 0 && end > start);
  assert.match(source.slice(start, end), /getClient: requireServiceRoleSupabase/);
  assert.match(source.slice(start, end), /gurukulamLoginIdentityHash: process\.env\.GURUKULAM_MOBILE_LOGIN_IDENTITY_SHA256/);
  assert.equal(source.split("app.get('/api/mobile-access/me'").length, 2);
});
