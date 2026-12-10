import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

async function request({ data = fixture(), query = {}, user = authUser, error, throws } = {}) {
  let calls = 0;
  const client = { rpc: async (...args) => {
    calls++;
    if (throws) throw new Error('sensitive provider details');
    if (error) return { error };
    return clientFor(data).rpc(...args);
  } };
  const res = { statusCode: 200, headers: {}, set(k, v) { this.headers[k] = v; },
    status(v) { this.statusCode = v; return this; }, json(v) { this.body = v; return this; } };
  await mobileAccessMeHandler({ getClient: () => client })({ authUser: user, query }, res);
  assert.equal(res.headers['Cache-Control'], 'private, no-store');
  return { res, calls };
}
test('GET envelope matches mobile API access key', async () => {
  const data = fixture();
  const { res } = await request({ data });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, access: data });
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
  assert.match(source, /app\.get\('\/api\/mobile-access\/me', requireSupabaseJwt,\s*mobileAccessMeHandler\(\{ getClient: requireServiceRoleSupabase \}\)\)/);
});

test('mobile access mount is adjacent to the existing profile GET route', () => {
  const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const start = source.indexOf("app.get('/api/mobile-access/me'");
  const end = source.indexOf("app.get('/api/profile/me'");
  assert.ok(start >= 0 && end > start);
  assert.equal(source.slice(start, end).trim(), "app.get('/api/mobile-access/me', requireSupabaseJwt,\n  mobileAccessMeHandler({ getClient: requireServiceRoleSupabase }));");
  assert.equal(source.split("app.get('/api/mobile-access/me'").length, 2);
});
