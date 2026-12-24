import test from 'node:test';
import assert from 'node:assert/strict';
import {authorizedAttendanceSummary,authorizedAttendanceTrend,monthlyAttendanceAop,monthEndForAop} from '../shared/retailAttendanceReporting.js';
import {retailMonthlyAopSource} from '../services/retailMonthlyAopSource.js';

const stores=[{id:'s',store_code:'S1',state:'KL',status:'Active'}];
const version=(effective_from,hk_count,mepc_count,extra={})=>({retail_store_id:'s',effective_from,hk_count,mepc_count,...extra});
const november=version('2026-11-01',4,2,{effective_to:'2026-11-30'});
const december=version('2026-12-05',5,3,{effective_to:'2026-12-31'});
const january=version('2027-01-04',10,null,{aop_class:'HK'});
const makeAttendance=(month,days)=>Array.from({length:days},(_,i)=>['HK','MEPC'].map(kind=>({
 retail_store_id:'s',class:kind,attendance_date:month+'-'+String(i+1).padStart(2,'0'),credit:1
}))).flat();
const report=(cutoff,aop,view='mtd',classes=['HK','MEPC'])=>({
 stores,attendance:makeAttendance(cutoff.slice(0,7),Number(cutoff.slice(8))),aop,cutoff,view,classes
});

test('December starts with the last approved target, even if that version ended in November',()=>{
 const r=authorizedAttendanceSummary(report('2026-12-01',[november]));
 assert.equal(r.total.hk_pct,25);
 assert.equal(r.total.mepc_pct,50);
 assert.deepEqual(r.total.missing_aop,[]);
});
test('December 5 approval replaces targets for December 1 through month end without rewriting actuals',()=>{
 const budgets=[november,december,january];
 const dec1=authorizedAttendanceSummary(report('2026-12-01',budgets,'daily'));
 assert.equal(dec1.total.hk_target,5);
 const dec5=authorizedAttendanceSummary(report('2026-12-05',budgets));
 assert.equal(dec5.total.hk_target,25);
 assert.equal(dec5.total.mepc_target,15);
 assert.equal(dec5.total.hk_actual,5);
 assert.equal(dec5.total.mepc_actual,5);
 assert.equal(authorizedAttendanceSummary(report('2026-12-31',budgets)).total.hk_target,155);
 assert.ok(authorizedAttendanceTrend(report('2026-12-05',budgets)).every(p=>p.hk_target===5&&p.hk_pct===20));
});
test('January inherits December, then a January 4 class-specific update applies from January 1 only',()=>{
 const suffix=version('2027-01-01',4,2,{source_version:'Preserved suffix of previous-version'});
 assert.equal(authorizedAttendanceSummary(report('2027-01-01',[november,december,suffix])).total.hk_target,5);
 const budgets=[november,december,january];
 const jan=authorizedAttendanceSummary(report('2027-01-01',budgets));
 assert.equal(jan.total.hk_target,10);
 assert.equal(jan.total.mepc_target,3);
 assert.equal(authorizedAttendanceSummary(report('2027-01-31',budgets)).total.hk_target,310);
 const oneClass=authorizedAttendanceSummary(report('2027-01-04',budgets,'mtd',['MEPC'])).total;
 assert.equal(oneClass.hk_target,0);
 assert.equal(oneClass.hk_actual,0);
 assert.equal(oneClass.mepc_target,12);
 assert.equal(authorizedAttendanceSummary(report('2026-12-01',budgets)).total.hk_target,5);
 assert.equal(authorizedAttendanceSummary(report('2026-11-01',budgets)).total.hk_target,4);
});
test('zero rate, unknown target, ambiguity, supersession, February and preview rows remain distinct',()=>{
 assert.equal(monthEndForAop('2028-02-01'),'2028-02-29');
 const superseded=version('2026-12-10',99,99,{superseded_at:'2026-12-12'});
 const zero=version('2026-12-11',0,null,{aop_class:'HK'});
 const [selected]=monthlyAttendanceAop([november,superseded,zero],'2026-12-01');
 assert.equal(selected.hk_count,0);
 assert.equal(selected.mepc_count,2);
 assert.equal(authorizedAttendanceSummary(report('2026-12-01',[])).total.hk_pct,null);
 assert.equal(authorizedAttendanceSummary(report('2026-12-01',[zero,{...zero,hk_count:2},november])).total.hk_pct,null);
 const opts=report('2026-12-01',[november]);
 opts.attendance=opts.attendance.map(r=>({...r,batch_status:'preview'}));
 assert.equal(authorizedAttendanceSummary(opts).total.hk_pct,null);
});
test('database read stays scoped to authorized stores and requested class and reports read failure',async()=>{
 const calls=[];
 const client={from(table){calls.push(['table',table]);const q={};for(const op of ['select','in','is','lte','or','order']){
  q[op]=(...args)=>{calls.push([op,...args]);return q};
 }q.range=async()=>({data:[{id:'approved',...december},{...january},{...december,retail_store_id:'outside'},{...december,aop_class:'MEPC'}]});return q;}};
 const rows=await retailMonthlyAopSource(client,stores,'2026-12-01',[],['HK']);
 assert.deepEqual(calls.find(c=>c[0]==='in'),['in','retail_store_id',['s']]);
 assert.deepEqual(calls.find(c=>c[0]==='lte'),['lte','effective_from','2026-12-31']);
 assert.match(calls.find(c=>c[0]==='or')[1],/eq\.HK/);
 assert.doesNotMatch(calls.find(c=>c[0]==='select')[1],/mepc_count/);
 assert.equal(rows.length,1);
 assert.equal(rows[0].mepc_count,null);
 assert.deepEqual(await retailMonthlyAopSource({},stores,'2026-11-30',[november]),[november]);
 await assert.rejects(retailMonthlyAopSource({from(...args){const q=client.from(...args);q.range=async()=>({error:{code:'42501'}});return q}},stores,'2026-12-01',[]),{statusCode:503});
});

test('monthly AOP batches retain original order, bounded concurrency and all pages',async()=>{
 const items=Array.from({length:721},(_,i)=>({id:'store-'+i}));
 let active=0,peak=0,reads=0;
 const client={from(){let ids;const q={select(){return q},in(_k,v){ids=v;return q},is(){return q},lte(){return q},order(){return q},
 async range(a,b){reads++;active++;peak=Math.max(peak,active);
  await new Promise(r=>setTimeout(r,10+(ids[0]==='store-0'?10:0)));
  const rows=ids.flatMap(id=>Array.from({length:5},(_,i)=>({id:id+'-'+i,retail_store_id:id,effective_from:'2026-12-01',hk_count:i,mepc_count:2})));
  active--;return {data:rows.slice(a,b+1)};
 }};return q;}};
 const rows=await retailMonthlyAopSource(client,items,'2026-12-24',[]);
 assert.deepEqual(rows.map(r=>r.id),items.flatMap(s=>Array.from({length:5},(_,i)=>s.id+'-'+i)));
 assert.equal(peak,3);assert.equal(reads,13);
});
