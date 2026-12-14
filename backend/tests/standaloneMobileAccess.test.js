import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import express from 'express';
import { mobileAccessMeHandler } from '../routes/mobileAccessMe.js';
import { createStandaloneTicketOperationsRouter } from '../routes/standaloneTicketOperationsRoutes.js';
import { standaloneMobileTicketCapability, requireStandaloneMobileTicketAccess,
  requireStandaloneWebTicketAccess, resolveStandaloneMobileAccess } from '../routes/standaloneMobileAccess.js';

test('Standalone access is checked separately for mobile and web, on every request', async t => {
  const id = n => '10000000-0000-0000-0000-' + String(n).padStart(12, '0');
  const authUser = { id: id(1) }, profile = {
    id: id(2), is_active: true, status: 'Active', state: 'TN', business: 'Standalone',
    role: 'FO', web_access_enabled: false, auth_user_id: authUser.id, employee_code:'FIXTURE', mobile_access_enabled:true,
  };
  const previousPilot = process.env.STANDALONE_MOBILE_PILOT_IDENTITY;
  const enroll = () => { process.env.STANDALONE_MOBILE_PILOT_IDENTITY = [authUser.id, profile.id, profile.role].join(':'); };
  enroll();
  t.after(() => { if (previousPilot === undefined) delete process.env.STANDALONE_MOBILE_PILOT_IDENTITY;
    else process.env.STANDALONE_MOBILE_PILOT_IDENTITY = previousPilot; });
  let assigned = true, error = false, legacyCalls = 0;
  const opsCalls = [];
  const client = { async rpc(name, args) {
    if (name === 'rpc_mobile_effective_access_v1') {
      ++legacyCalls;
      assert.deepEqual(args, {p_auth_user_id:authUser.id});
      return { error: { code:'42501' } }; // Legacy admission does not admit Standalone users.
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
  app.get('/api/mobile-access/me', mobileAccessMeHandler({ getClient, ticketCapability: standaloneMobileTicketCapability, resolveAccess: resolveStandaloneMobileAccess }));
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
  const discoveryResponse = await call('/api/mobile-access/me');
  assert.equal(discoveryResponse.status, 200);
  const {access} = await discoveryResponse.json();
  assert.deepEqual(access.permissions, ['mobile.login']);
  assert.deepEqual(access.modules, []);
  assert.equal(access.identity.profile_id, profile.id);
  assert.equal(Date.parse(access.expires_at) - Date.parse(access.issued_at), 60000);
  assert.equal(legacyCalls, 0);
  assert.deepEqual(await discovery(), { can_view: true, can_update: true });
  assert.deepEqual((await (await call(mobile)).json()).tickets, []); // eligible even without tickets
  assert.equal((await call(web)).status, 403);
  const photo = '/' + id(5) + '/photo/before', accept = '/' + id(5) + '/accept';
  assert.equal((await call(mobile + photo)).status, 200);
  assert.equal((await call(mobile + accept, 'POST')).status, 200);
  profile.mobile_access_enabled = false; // same verified token; mobile access was revoked
  assert.equal((await call('/api/mobile-access/me')).status, 403);
  profile.web_access_enabled = true;
  const before = opsCalls.length;
  assert.equal((await call(mobile)).status, 403);
  assert.equal((await call(mobile + photo)).status, 403);
  assert.equal((await call(mobile + accept, 'POST')).status, 403);
  assert.equal(opsCalls.length, before);
  assert.equal((await call(web)).status, 200); // separately granted web access is unaffected
  profile.mobile_access_enabled = true;
  profile.role = 'Operations Manager';
  assert.equal((await call('/api/mobile-access/me')).status, 403); // Role changed; requires explicit enrollment.
  assert.equal((await call(mobile)).status, 403);
  enroll();
  assert.deepEqual(await discovery(), { can_view: true, can_update: false });
  assert.equal((await call(mobile + photo)).status, 200);
  assert.equal((await call(mobile + accept, 'POST')).status, 403);
  assert.equal((await call(web + accept, 'POST')).status, 403);
  assigned = false;
  for (const role of ['FO', 'Operations Manager']) {
    profile.role = role;
    enroll();
    assert.deepEqual(await discovery(), { can_view: true, can_update: false });
    const empty = await call(mobile);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { tickets: [], next: null });
    assert.equal((await call(mobile + photo)).status, 403);
    assert.equal((await call(mobile + accept, 'POST')).status, 403);
  }
  profile.role = 'FO';
  enroll();
  profile.state = 'KA';
  assert.deepEqual(await discovery(), { can_view: true, can_update: false });
  assert.equal((await call(mobile)).status, 200);
  assert.equal((await call(mobile + photo)).status, 403);
  assert.equal((await call(web)).status, 403);
  profile.state = 'TN';
  profile.business = 'Reliance Retail';
  assert.equal((await call('/api/mobile-access/me')).status, 403);
  assert.equal(legacyCalls, 1);
  assert.equal((await call(mobile)).status, 403);
  profile.business = 'Standalone';
  assigned = true;
  profile.auth_user_id = id(99);
  assert.equal((await call('/api/mobile-access/me')).status, 403);
  assert.equal((await call(mobile + photo)).status, 403);
  profile.auth_user_id = authUser.id;
  delete process.env.STANDALONE_MOBILE_PILOT_IDENTITY;
  assert.equal((await call('/api/mobile-access/me')).status, 403);
  assert.equal((await call(mobile)).status, 403);
  enroll();
  for (const restriction of [{role:'Admin'},{is_active:false},{status:'Inactive'},{metadata:{is_demo:true}}]) {
    const prior={...profile};
    Object.assign(profile,restriction);
    assert.equal((await call('/api/mobile-access/me')).status, 403);
    assert.equal((await call(mobile)).status, 403);
    for (const key of Object.keys(restriction))profile[key]=prior[key];
  }
  error = true;
  assert.deepEqual(await discovery(), { can_view: false, can_update: false });
  assert.equal((await call(mobile + photo)).status, 503);
});

test('server uses separate authenticated mounts and enables mobile only with both flags', () => {
  const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(source, /if \(process\.env\.STANDALONE_TICKET_OPERATIONS_ENABLED === 'true'\) \{\s*app\.use\('\/api\/standalone\/tickets', requireSupabaseJwt, requireStandaloneWebTicketAccess,[\s\S]*?if \(process\.env\.STANDALONE_MOBILE_TICKETS_ENABLED === 'true'\) \{\s*app\.use\('\/api\/mobile\/standalone\/tickets', requireSupabaseJwt,\s*requireStandaloneMobileTicketAccess/);
  assert.match(source, /ticketCapability: process\.env\.STANDALONE_TICKET_OPERATIONS_ENABLED === 'true' &&\s*process\.env\.STANDALONE_MOBILE_TICKETS_ENABLED === 'true' \? standaloneMobileTicketCapability : undefined/);
});
