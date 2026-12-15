import test from 'node:test';
import assert from 'node:assert/strict';
import { moduleMetric, executiveReport, previousPeriod, comparison, sameInventory, reportExceptions, executiveConclusion, scopedActivity, withDecemberCmCompleted } from '../src/utils/retailExecutiveReport.js';

const attendance = { state: 'TN', hk_actual: 8, hk_target: 10, mepc_actual: 2, mepc_target: 2, total_actual: 10, total_target: 12, complete: true };
function report() { return { from: '2026-11-01', to: '2026-11-09', stores: [{ id: 's1', state: 'TN', store_code: 'S1' }, { id: 's2', state: 'PY', store_code: 'S2' }], modules: {
  attendance: { status: 'ready', rows: [attendance, { ...attendance, state: 'PY', hk_actual: 2, hk_target: 2, mepc_actual: 0, mepc_target: 0, total_actual: 2, total_target: 2 }] },
  cleaning: { status: 'ready', rows: [{ state: 'TN', scheduled: 10, completed: 6, pending: 3, not_completed: 1 }] },
  cm: { status: 'ready', rows: [{ state: 'TN', eligible: 10, completed: 8, remaining: 2 }] },
  pm: { status: 'unavailable', reason: 'No authorized PM source' },
  thermography: { status: 'ready', rows: [{ state: 'TN', scheduled: 3, awaiting: 5, approved: 2, overdue: 1 }] },
  soft: { status: 'ready', rows: [{ state: 'TN', completed: 3 }] }, technical: { status: 'ready', rows: [{ state: 'TN', completed: 2 }] },
} }; }
test('attendance weights credits against mandays instead of averaging state percentages', () => {
  assert.equal(moduleMetric(report(), 'attendance').value, 85.7);
  assert.equal(moduleMetric(report(), 'attendance', { state: 'TN' }).value, 85.7);
  const r = report(); r.modules.attendance.rows[1].complete = false;
  assert.equal(moduleMetric(r, 'attendance').value, null);
});
test('missing, empty and zero denominators do not become zero attendance', () => {
  assert.equal(moduleMetric(null, 'attendance').value, null);
  const r = report(); r.modules.attendance.rows = [];
  assert.equal(moduleMetric(r, 'attendance').value, null);
  r.modules.attendance.rows = [{ ...attendance, total_target: 0 }];
  assert.equal(moduleMetric(r, 'attendance').value, null);
  delete r.modules.cleaning.rows[0].completed;
  assert.equal(moduleMetric(r, 'cleaning').value, null);
});
test('Training is an operational count requiring both valid sources, never a completion rate', () => {
  assert.equal(moduleMetric(report(), 'training').value, 5);
  const r = report(); r.modules.soft.rows[0].completed = null;
  assert.equal(moduleMetric(r, 'training').value, null);
  r.modules.soft = { status: 'unavailable' };
  assert.equal(moduleMetric(r, 'training').ready, false);
});
test('Cleaning reports are counts independent of scheduled and pending work', () => {
  const m = moduleMetric(report(), 'cleaning');
  assert.equal(m.value, 6);
  assert.equal(m.segments.reduce((n, x) => n + x.value, 0), 6);
  assert.equal(m.counts['Recorded Not Done'], 1);
  const r = report(); r.modules.cleaning.rows[0].pending = 8;
  assert.equal(moduleMetric(r, 'cleaning').value, 6);
  assert.equal(moduleMetric(r, 'cleaning').counts.Pending,8);
});

test('Cleaning MTD and store charts retain submitted counts above schedule totals',()=>{
 const r=report();r.modules.cleaning.rows=[{state:'TN',scheduled:0,completed:4,pending:0,not_completed:0}];
 r.modules.cleaning.stores=[{store_id:'s1',state:'TN',scheduled:0,completed:4,pending:0,not_completed:0}];
 assert.equal(moduleMetric(r,'cleaning').value,4);
 assert.equal(moduleMetric(r,'cleaning',{state:'TN'}).counts.Completed,4);
 assert.equal(moduleMetric(r,'cleaning',{store:'s1'}).value,4);
 assert.equal(executiveReport(r).states[0].modules.cleaning.value,4);
 r.modules.cleaning.schedule_available=false;
 assert.equal(moduleMetric(r,'cleaning').counts.Scheduled,null);
 assert.equal(moduleMetric(r,'cleaning').counts.Completed,4);
});
test('thermography overdue is a subset, not an added inspection total', () => {
  const m = moduleMetric(report(), 'thermography');
  assert.equal(m.value, 2);
  assert.equal(m.counts['Awaiting approval'], 5);
  assert.equal(m.counts['Approval overdue'], 1);
});
test('canonical state mapping consolidates PY into TN and keeps AP partitions separate', () => {
  const m = executiveReport(report(), { state: 'TN' });
  assert.equal(m.stores.length, 2);
  assert.equal(m.states[0].stores, 2);
  assert.equal(moduleMetric(report(), 'training', { state: 'AP-1' }).value, 0);
  assert.equal(moduleMetric(report(), 'training', { store: 's1' }).value, null);
  assert.equal(executiveReport(report(), { store: 'outside' }).stores.length, 0);
});
test('month comparison uses equal elapsed days and rejects shorter previous months', () => {
  assert.deepEqual(previousPeriod('2026-11-01', '2026-11-09'), { from: '2026-10-01', to: '2026-10-09', comparable: true });
  assert.equal(previousPeriod('2026-03-01', '2026-03-31').comparable, false);
  assert.equal(previousPeriod('2024-03-01', '2024-03-29').to, '2024-02-29');
  assert.equal(comparison({ ready: true, value: 91 }, { ready: true, value: 90 }, true), 1);
  assert.equal(comparison({ ready: true, value: 91 }, { ready: true, value: null }, true), null);
});
test('comparable inventory is exact; no hidden widening across months', () => {
  const a = report(), b = report(); assert.equal(sameInventory(a, b), true);
  b.stores.pop(); assert.equal(sameInventory(a, b), false);
  assert.equal(sameInventory(a, null), false);
});
test('conclusions are explicit and positive exceptions do not invent severity or owners', () => {
  const m = executiveReport(report()); const e = reportExceptions(m);
  assert.equal(e.find(r => r.label === 'Deep Cleaning pending').count, 3);
  assert.equal(e.some(r => 'owner' in r || 'severity' in r), false);
  assert.equal(executiveConclusion(m, {}).achievements.length, 0);
  assert.deepEqual(executiveConclusion(m, { training: 2 }).achievements, ['Training']);
  assert.ok(executiveConclusion(m, {}).gaps.includes('PM'));
});
test('historical Excel rows never inflate operational KPIs', () => {
  const r = report(); r.historical_ifms = { rows: [{ state: 'TN', module: 'deep_cleaning', metrics: { completed: 900 } }] };
  assert.equal(executiveReport(r).modules.cleaning.counts.Completed, 6);
});
test('recent records require a unique canonical Store Master identity and matching geography', () => {
  const r = report();
  assert.equal(scopedActivity([{ id: 'a', store: { store_code: 'S1', state: 'TN' } }], r, { state: 'TN' }).length, 1);
  assert.equal(scopedActivity([{ id: 'a', store: { store_code: 'S1', state: 'KL' } }], r).length, 0);
  assert.equal(scopedActivity([{ id: 'a', store: { store_code: 'OUTSIDE', state: 'TN' } }], r).length, 0);
  r.stores.push({ id: 'duplicate', store_code: 'S1', state: 'TN' });
  assert.equal(scopedActivity([{ store: { store_code: 'S1', state: 'TN' } }], r).length, 0);
});

test('later approval is current cohort status, never historical comparison or achievement', async () => {
  const {thermographyReport} = await import('../backend/shared/retailOperations.js');
  const source={today:'2026-11-09',stores:[{id:'s',state:'TN'}],thermography:[{id:'t',retail_store_id:'s',scheduled_date:'2026-10-02',status:'Client Approved',approved_at:'2026-11-02T00:00:00Z'}],events:[]};
  const cohort=thermographyReport(source,'2026-10');
  const r=report();r.modules.thermography.rows=cohort.states;
  const metric=moduleMetric(r,'thermography');
  assert.equal(metric.value,1);assert.equal(metric.comparisonEligible,false);
  assert.match(metric.reason,/not status at the historical cutoff/);
  assert.equal(comparison(metric,{ready:true,value:0},true),null);
  assert.equal(executiveConclusion(executiveReport(r),{thermography:comparison(metric,{ready:true,value:0},true)}).achievements.includes('Thermography'),false);
});

test('November 2026 month-end target balance includes independent cleaning submissions without altering schedule pending', () => {
  const r=report();
  r.to='2026-11-30';
  r.modules.cleaning.rows=[
    {state:'TN',scheduled:95,completed:2,pending:95,not_completed:0},
    {state:'KN',scheduled:285,completed:0,pending:285,not_completed:0},
    {state:'KL',scheduled:69,completed:20,pending:69,not_completed:0},
    {state:'AP-1',scheduled:41,completed:16,pending:41,not_completed:0},
    {state:'AP-2',scheduled:53,completed:0,pending:53,not_completed:0},
    {state:'TG',scheduled:45,completed:2,pending:45,not_completed:0}
  ];
  const metric=moduleMetric(r,'cleaning');
  assert.equal(metric.counts.Scheduled,588);
  assert.equal(metric.counts.Completed,40);
  assert.equal(metric.counts['Target balance'],548);
  assert.equal(metric.counts['Schedule pending'],588);
  assert.equal(moduleMetric(r,'cleaning',{state:'AP-1'}).counts['Target balance'],25);
  assert.equal(reportExceptions(executiveReport(r)).find(x=>x.id==='cleaning'&&x.label==='Deep Cleaning pending').count,588);
  r.modules.cleaning.schedule_available=false;
  assert.equal(moduleMetric(r,'cleaning').counts['Target balance'],null);
  assert.equal(moduleMetric(r,'cleaning').counts['Schedule pending'],null);
  assert.equal(moduleMetric(r,'cleaning').value,40);
});
test('November target exception excludes store and partial-month views and does not apply from December', () => {
  const r=report();
  r.to='2026-11-30';
  r.modules.cleaning.stores=[{store_id:'s1',state:'TN',scheduled:1,completed:1,pending:1,not_completed:0}];
  assert.equal(moduleMetric(r,'cleaning',{store:'s1'}).counts.Pending,1);
  r.to='2026-11-29';
  assert.equal(moduleMetric(r,'cleaning').counts.Pending,3);
  r.from='2026-12-01';r.to='2026-12-31';
  assert.equal(moduleMetric(r,'cleaning').counts.Pending,3);
  assert.equal(moduleMetric(r,'cleaning').counts['Target balance'],undefined);
});

test('November CM management confirmation is a separate aggregate from recorded calls', () => {
  const r=report(); r.to='2026-11-30';
  const counts={TN:153,KN:328,KL:146,'AP-1':97,'AP-2':161,TG:137};
  r.stores=Object.entries(counts).flatMap(([state,n])=>Array.from({length:n},(_,i)=>({id:state+i,state,store_code:state+i})));
  r.modules.cm.rows=Object.entries(counts).map(([state,eligible])=>{
    const completed=state==='TN'||state==='TG'?1:0;
    return {state,eligible,completed,remaining:eligible-completed};
  });
  r.modules.pm={status:'ready',rows:r.modules.cm.rows.map(r=>({...r,completed:0,remaining:r.eligible}))};
  const m=executiveReport(r);
  assert.equal(m.modules.cm.value,100);
  assert.equal(m.modules.cm.managementConfirmed,true);
  assert.equal(m.modules.cm.counts['Management-confirmed completed'],1022);
  assert.equal(m.modules.cm.counts['Management-confirmed remaining'],0);
  assert.equal(m.modules.cm.counts['Recorded completed'],2);
  assert.equal(m.modules.cm.counts['Remaining to record'],1020);
  assert.equal(m.modules.pm.value,0);
  assert.equal(m.states.find(s=>s.state==='KN').modules.cm.value,100);
  assert.equal(moduleMetric(r,'cm',{store:'TN0'}).value,null);
  assert.equal(comparison(m.modules.cm,{ready:true,value:90},true),null);
  assert.equal(reportExceptions(m).find(x=>x.id==='cm').count,1020);
  r.stores.pop();
  assert.notEqual(moduleMetric(r,'cm').managementConfirmed,true);
  assert.notEqual(moduleMetric(r,'cm',{state:'TG'}).managementConfirmed,true);
  r.to='2026-11-29';
  assert.equal(moduleMetric(r,'cm').counts.Completed,2);
  r.from='2026-12-01';r.to='2026-12-31';
  assert.equal(moduleMetric(r,'cm').counts.Completed,2);
  assert.equal(moduleMetric(r,'cm').managementConfirmed,undefined);
});

test('December CM adds confirmed stores once without altering recorded calls, PM or other periods', () => {
  const r = { ...report(), from: '2026-12-01', to: '2026-12-15' };
  r.stores.push({ id: 'ap1', state: 'AP-1' }, { id: 'ap2', state: 'AP-2' });
  r.modules.cm.rows = [{state:'TN',eligible:2,completed:1,remaining:1},
    {state:'AP-1',eligible:1,completed:0,remaining:1},{state:'AP-2',eligible:1,completed:0,remaining:1}];
  r.modules.cm.stores = [{id:'s1',state:'TN',completed:true},{id:'s2',state:'PY',completed:false},
    {id:'ap1',state:'AP-1',completed:false},{id:'ap2',state:'AP-2',completed:false},{id:'outside',state:'TN',completed:false}];
  const cm = { team_confirmation_available: true, stores: ['s1', 's2', 's2', 'ap1', 'outside'].map(id => ({ id, team_confirmed_as_of: '2026-12-15' })) };
  const result = withDecemberCmCompleted(r, cm);
  assert.equal(moduleMetric(result, 'cm').counts.Completed, 3);
  assert.equal(moduleMetric(result, 'cm').counts.Remaining, 1);
  assert.equal(moduleMetric(result, 'cm').value, 75);
  assert.equal(moduleMetric(result, 'cm', {state:'TN'}).value, 100);
  assert.equal(moduleMetric(result, 'cm', {state:'AP-2'}).counts.Completed, 0);
  assert.equal(moduleMetric(r, 'cm').counts.Completed, 1);
  assert.equal(result.modules.cm.stores, r.modules.cm.stores);
  assert.equal(result.modules.pm, r.modules.pm);
  const early = {...r,to:'2026-12-14'};
  const january = {...r,from:'2027-01-01',to:'2027-01-15'};
  assert.equal(withDecemberCmCompleted(early, cm), early);
  assert.equal(withDecemberCmCompleted(january, cm), january);
  assert.equal(withDecemberCmCompleted(r, {...cm,team_confirmation_available:false}), r);
});
