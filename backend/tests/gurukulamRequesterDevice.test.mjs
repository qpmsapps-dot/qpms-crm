import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { createGurukulamTicketRouter } from '../routes/gurukulamTicketRoutes.js';

const school = 'DEVICE-FIXTURE-A';
const token = 'apgd_' + 'a'.repeat(64);
const digest = (value) => createHash('sha256').update(value).digest('hex');

test('device enrollment disables OTP and delegates requester data to the scoped RPC', async (t) => {
  const calls = [];
  const response = { school_code: school, auth_user_id: 'fixture-principal' };
  let scope = response;
  const serviceClient = {
    async rpc(name, args) {
      calls.push([name, args]);
      return {
        data: name === 'gurukulam_requester_device' ? scope : [],
      };
    },
  };
  assert.throws(
    () => createGurukulamTicketRouter({ serviceClient, deviceEnrollment: true }),
    /requires a configured pilot school/,
  );
  const app = express();
  app.use(express.json());
  app.use(createGurukulamTicketRouter({
    serviceClient,
    anonClient: { auth: { getUser: async () => ({ data: { user: { id: 'fixture-fo' } } }) } },
    phoneAuth: () => assert.fail('Device enrollment tried to send or verify OTP'),
    pilotSchool: school,
    deviceEnrollment: true,
  }));
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (path, body, bearer) => fetch(`http://127.0.0.1:${server.address().port}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(bearer && { Authorization: `Bearer ${bearer}` }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  const mobile = '0000000001';
  const code = 'b'.repeat(32);
  assert.equal((await request('requester/sign-in', { mobile })).status, 403);
  assert.equal((await request('requester/verify', { mobile })).status, 403);
  assert.equal((await request('requester/enroll', { mobile })).status, 400);
  assert.equal((await request('requester/tickets', null, 'apg_' + 'a'.repeat(64))).status, 401);
  assert.deepEqual(calls, []);

  const enrolled = await request('requester/enroll', { mobile, code, device_session: token });
  assert.equal(enrolled.status, 200);
  assert.deepEqual(await enrolled.json(), { requester_id: 'fixture-principal' });
  assert.deepEqual(calls[0], ['gurukulam_requester_device', {
    action: 'enroll',
    pilot_school: school,
    registered_phone: '+910000000001',
    session_digest: digest(token),
    enrollment_digest: digest(code),
  }]);

  assert.equal((await request('requester/tickets', null, token)).status, 200);
  assert.deepEqual(calls.at(-1), ['gurukulam_device_ticket_api', {
    pilot_school: school, session_digest: digest(token), operation: 'list',
    input: { offset: 0, unassigned: false },
  }]);
  assert.equal((await request('requester/supplies', { month: '2027-01-02', status: 'received' }, token)).status, 400);
  assert.equal((await request('requester/supplies', null, token)).status, 200);
  assert.deepEqual(calls.at(-1), ['gurukulam_requester_supplies', {
    pilot_school: school, session_digest: digest(token), action: 'list',
  }]);
  for (const status of ['received', 'not_received']) {
    assert.equal((await request('requester/supplies', {
      month: '2027-01-01', status, school_code: 'DEVICE-FIXTURE-B',
    }, token)).status, 200);
    assert.deepEqual(calls.at(-1), ['gurukulam_requester_supplies', {
      pilot_school: school, session_digest: digest(token), action: 'submit',
      supply_month: '2027-01-01', decision: status,
    }]);
  }
  scope = { ...response, school_code: 'DEVICE-FIXTURE-B' };
  assert.equal((await request('requester/supplies', null, token)).status, 401);
  assert.equal(calls.at(-1)[0], 'gurukulam_requester_device');

  assert.equal((await request('fo/tickets', null, 'fixture-fo-token')).status, 200);
  assert.deepEqual(calls.at(-1), ['gurukulam_ticket_api', {
    actor_id: 'fixture-fo', surface: 'fo', operation: 'list',
    input: { offset: 0, unassigned: false, pilot_school: school },
  }]);
});
