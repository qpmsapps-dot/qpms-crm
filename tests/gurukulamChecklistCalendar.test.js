import test from 'node:test';
import assert from 'node:assert/strict';
import { checklistCalendar, checklistDate, checklistSubmittedVisits, checklistVisitSummary, isChecklistMonth } from '../src/utils/gurukulamChecklistCalendar.js';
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

test('school visit history hides empty dates and sorts only submitted visits in the selected month newest first', () => {
  const rows = [
    {id:'older',submitted_at:'2026-12-01T01:00:00Z'},
    {id:'outside',submitted_at:'2026-12-31T18:30:00Z'},
    {id:'newer',submitted_at:'2026-12-21T05:15:00Z'},
  ];
  assert.deepEqual(checklistSubmittedVisits('2026-12',rows).map(x=>x.id),['newer','older']);
  assert.deepEqual(checklistSubmittedVisits('2026-11',rows),[]);
});
test('counts known answers only and lists failed questions in template order', () => {
  const visit={questions:[{key:'a',label:'Classroom'},{key:'b',label:'Corridors'},{key:'c',label:'Terrace'},{key:'d',label:'Road'}],
    answers:{a:'yes',b:'no',c:'not_applicable',unused:'yes'}};
  assert.deepEqual(checklistVisitSummary(visit),{yes:1,no:1,not_applicable:1,issues:['Corridors']});
});
