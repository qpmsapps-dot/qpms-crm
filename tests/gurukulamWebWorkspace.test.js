import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gurukulamQueuePath,
  gurukulamChecklistMapsUrl,
  isGurukulamChecklistMeetingDemo,
  isGurukulamChecklistView,
  isGurukulamTicketRoute,
  isGurukulamTicketsOnly,
} from '../src/utils/gurukulamWebWorkspace.js';

test('ticket-only navigation requires the Supabase workspace marker, not the Branch Head role', () => {
  const branchHead = { authProvider: 'supabase', role: 'Branch Head' };
  assert.equal(isGurukulamTicketsOnly(branchHead), false);
  assert.equal(isGurukulamTicketsOnly({ ...branchHead, metadata: { gurukulamTicketsOnly: true } }), false);
  assert.equal(isGurukulamTicketsOnly({ ...branchHead, gurukulamTicketsOnly: true, isDemoReadOnly: true }), false);
  assert.equal(isGurukulamTicketsOnly({ ...branchHead, gurukulamTicketsOnly: true }), true);
});

test('ticket-only navigation allows the queue and ticket detail, not other protected pages', () => {
  assert.equal(isGurukulamTicketRoute(gurukulamQueuePath), true);
  assert.equal(isGurukulamTicketRoute(`${gurukulamQueuePath}/tickets/2eacd66b-e86c-4f87-b676-75f929267063`), true);
  for (const route of ['/dashboard', '/profile', '/settings', '/fault-tracker', '/hospital-ticketing/nims',
    `${gurukulamQueuePath}/tickets/fake/more`, `${gurukulamQueuePath}-other`]) {
    assert.equal(isGurukulamTicketRoute(route), false);
  }
});

test('meeting demo is only for the signed-in Nagaraj tickets workspace and expires', () => {
  const now = Date.parse('2026-12-21T06:00:00Z');
  const user = {authProvider:'supabase',gurukulamTicketsOnly:true,employeeCode:'QPMSAPC17012'};
  assert.equal(isGurukulamChecklistMeetingDemo(user,now),true);
  assert.equal(isGurukulamChecklistMeetingDemo(user,Date.parse('2027-01-01T00:00:00+05:30')),false);
  assert.equal(isGurukulamChecklistMeetingDemo({...user, employeeCode:'OTHER'},now),false);
  assert.equal(isGurukulamChecklistMeetingDemo({...user, gurukulamTicketsOnly:false},now),false);
  assert.equal(isGurukulamChecklistMeetingDemo({...user, isDemoReadOnly:true},now),false);
  assert.equal(isGurukulamChecklistView(gurukulamQueuePath,'?view=checklist',null),false);
});

test('submitted coordinates open the exact point in Google Maps, with invalid values rejected', () => {
  const url = new URL(gurukulamChecklistMapsUrl(18.285045,83.872788));
  assert.equal(url.origin,'https://www.google.com');
  assert.equal(url.pathname,'/maps/search/');
  assert.equal(url.searchParams.get('api'),'1');
  assert.equal(url.searchParams.get('query'),'18.285045,83.872788');
  assert.equal(gurukulamChecklistMapsUrl(undefined,83.872788),null);
  assert.equal(gurukulamChecklistMapsUrl(18.285045,180.1),null);
});
