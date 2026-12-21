import test from 'node:test';
import assert from 'node:assert/strict';
import { checklistCalendar, checklistDate, isChecklistMonth } from '../src/utils/gurukulamChecklistCalendar.js';
test('selected month contains exactly its calendar dates, including leap February', () => {
  assert.equal(checklistCalendar('2028-02',[]).length,29);
  assert.equal(checklistCalendar('2026-02',[]).length,28);
  assert.equal(checklistCalendar('2026-12',[]).at(-1).date,'2026-12-31');
  assert.equal(isChecklistMonth('2026-13'),false);
});
test('IST day and month boundaries are honoured; repeated same-day visits are retained', () => {
  const incoming = [
    {id:'a',submitted_at:'2026-11-30T18:30:00Z'},
    {id:'b',submitted_at:'2026-12-01T01:00:00Z'},
    {id:'prior',submitted_at:'2026-11-30T18:29:59.999Z'},
    {id:'last',submitted_at:'2026-12-31T18:29:59.999Z'},
    {id:'after',submitted_at:'2026-12-31T18:30:00Z'},
  ];
  const days=checklistCalendar('2026-12',incoming);
  assert.equal(checklistDate(incoming[0].submitted_at),'2026-12-01');
  assert.deepEqual(days[0].visits.map(x=>x.id),['a','b']);
  assert.deepEqual(days.at(-1).visits.map(x=>x.id),['last']);
  assert.equal(days.flatMap(x=>x.visits).length,3);
  assert.equal(days[1].visits.length,0);
});
