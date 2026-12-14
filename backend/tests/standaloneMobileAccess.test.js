import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import express from 'express';
import { mobileAccessMeHandler } from '../routes/mobileAccessMe.js';
import { createStandaloneTicketOperationsRouter } from '../routes/standaloneTicketOperationsRoutes.js';
import { standaloneMobileTicketCapability, requireStandaloneMobileTicketAccess,
  requireStandaloneWebTicketAccess } from '../routes/standaloneMobileAccess.js';

test('Standalone access is checked separately for mobile and web, on every request', async t => {
  const id = n => '10000000-0000-0000-0000-' + String(n).padStart(12, '0');
  const authUser = { id: id(1) }, profile = {
    id: id(2), is_active: true, status: 'Active', state: 'TN', business: 'Standalone',
    role: 'FO', web_access_enabled: false,
  };
  let login = true, assigned = true, error = false, identityMatches = true;
  const opsCalls = [];
  const client = { async rpc(name, args) {
    if (name === 'rpc_mobile_effective_access_v1') {
      assert.deepEqual(args, { p_auth_user_id: authUser.id });
      const now = Date.now();
      return { data: { schema_version: 1, channel: 'mobile', admission_enabled: true,
        identity: { auth_user_id: authUser.id, profile_id: identityMatches ? profile.id : id(99), employee_code: 'FIXTURE' },
        account: { active: true, mobile_access_enabled: true },
        permissions: login ? ['mobile.login'] : [], assignments: [{ id: 'fixture' }], modules: [],
        revision: 'a'.repeat(32), issued_at: new Date(now).toISOString(),
        expires_at: new Date(now + 60000).toISOString() } };
    }
    assert.equal(args.p_actor, profile.id);
    if (name === 'standalone_actor_sites') return error ? { error: new Error('internal') } :
      { data: assigned ? [{ can_update: profile.role === 'FO' }] : [] };
    opsCalls.push(name);
    if (name === 'standalone_list_assigned_tickets') return { data: [] };
    if (name === 'standalone_assigned_ticket_photo') return { data: 'YWJjZA==' };
    if (name === 'standalone_transition_ticket') return { data: 'In Progress' };
    throw Error(name);
  } };
  const getClient = () => client;
  const app = express();
  app.use(express.json(), (req, _res, next) => { req.authUser = authUser; req.profile = profile; next(); });
  app.get('/api/mobile-access/me', mobileAccessMeHandler({ getClient, ticketCapability: standaloneMobileTicketCapability }));
  app.use('/api/mobile/standalone/tickets', requireStandaloneMobileTicketAccess({ getClient }),
    createStandaloneTicketOperationsRouter({ getClient, mobile: true }));
  app.use('/api/standalone/tickets', requireStandaloneWebTicketAccess, createStandaloneTicketOperationsRouter({ getClient }));
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  t.after(() => server.close());
  const call = (path, method = 'GET') => fetch('http://127.0.0.1:' + server.address().port + path, { method });
  const mobile = '/api/mobile/standalone/tickets', web = '/api/standalone/tickets';
  const discovery = async () => {
    const r = await call('/api/mobile-access/me');
    assert.equal(r.status, 200);
    return (await r.json()).access.standalone_tickets;
  };
  assert.deepEqual(await discovery(), { can_view: true, can_update: true });
  assert.deepEqual((await (await call(mobile)).json()).tickets, []); // eligible even without tickets
  assert.equal((await call(web)).status, 403);
  const photo = '/' + id(5) + '/photo/before', accept = '/' + id(5) + '/accept';
  assert.equal((await call(mobile + photo)).status, 200);
  assert.equal((await call(mobile + accept, 'POST')).status, 200);
  login = false; // same verified token; grant has just been removed
  profile.web_access_enabled = true;
  const before = opsCalls.length;
  assert.equal((await call(mobile)).status, 403);
  assert.equal((await call(mobile + photo)).status, 403);
  assert.equal((await call(mobile + accept, 'POST')).status, 403);
  assert.equal(opsCalls.length, before);
  assert.equal((await call(web)).status, 200); // separately granted web access is unaffected
  login = true;
  profile.role = 'Operations Manager';
  assert.deepEqual(await discovery(), { can_view: true, can_update: false });
  assert.equal((await call(mobile + photo)).status, 200);
  assert.equal((await call(mobile + accept, 'POST')).status, 403);
  assert.equal((await call(web + accept, 'POST')).status, 403);
  assigned = false;
  for (const role of ['FO', 'Operations Manager']) {
    profile.role = role;
    assert.deepEqual(await discovery(), { can_view: true, can_update: false });
    const empty = await call(mobile);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { tickets: [], next: null });
    assert.equal((await call(mobile + photo)).status, 403);
    assert.equal((await call(mobile + accept, 'POST')).status, 403);
  }
  profile.role = 'FO';
  profile.state = 'KA';
  assert.deepEqual(await discovery(), { can_view: true, can_update: false });
  assert.equal((await call(mobile)).status, 200);
  assert.equal((await call(mobile + photo)).status, 403);
  assert.equal((await call(web)).status, 403);
  profile.state = 'TN';
  profile.business = 'Reliance Retail';
  assert.deepEqual(await discovery(), { can_view: false, can_update: false });
  assert.equal((await call(mobile)).status, 403);
  profile.business = 'Standalone';
  assigned = true;
  identityMatches = false;
  assert.deepEqual(await discovery(), { can_view: false, can_update: false });
  assert.equal((await call(mobile + photo)).status, 403);
  identityMatches = true;
  error = true;
  assert.deepEqual(await discovery(), { can_view: false, can_update: false });
  assert.equal((await call(mobile + photo)).status, 503);
});

test('server uses separate authenticated mounts and enables mobile only with both flags', () => {
  const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(source, /if \(process\.env\.STANDALONE_TICKET_OPERATIONS_ENABLED === 'true'\) \{\s*app\.use\('\/api\/standalone\/tickets', requireSupabaseJwt, requireStandaloneWebTicketAccess,[\s\S]*?if \(process\.env\.STANDALONE_MOBILE_TICKETS_ENABLED === 'true'\) \{\s*app\.use\('\/api\/mobile\/standalone\/tickets', requireSupabaseJwt,\s*requireStandaloneMobileTicketAccess/);
  assert.match(source, /ticketCapability: process\.env\.STANDALONE_TICKET_OPERATIONS_ENABLED === 'true' &&\s*process\.env\.STANDALONE_MOBILE_TICKETS_ENABLED === 'true' \? standaloneMobileTicketCapability : undefined/);
});
