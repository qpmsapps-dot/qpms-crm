import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gurukulamQueuePath,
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
