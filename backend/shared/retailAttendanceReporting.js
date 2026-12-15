import {indiaToday,validDate,monthDates,stateLabel,reportingState,storeKey,summarizeAttendance,finalizeAttendanceRow} from './retailAttendance.js';
import {novemberStateAttendanceSummary,centralMisStateAttendanceBaseline,NOVEMBER_2026_STATE_AOP} from './retailAttendanceNov2026.js';
import {retailAttendanceTrend} from './retailAttendanceTrend.js';

// Reporting RPCs return committed live rows; imports change the live table only
// inside the atomic commit. Honor explicit provenance when supplied by a source.
export const liveAttendance=row=>!row.superseded_at&&(!row.batch_status||row.batch_status==='committed');
export function uploadedAttendanceCutoff(attendance,requestedCutoff,classes=['HK','MEPC'],today=indiaToday()){
 validDate(requestedCutoff);
 const from=requestedCutoff.slice(0,7)+'-01',to=requestedCutoff<today?requestedCutoff:today;
 let latest=null;
 for(const row of attendance){const date=row.attendance_date;
  if(liveAttendance(row)&&classes.includes(row.class)&&typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&date>=from&&date<=to&&(!latest||date>latest))latest=date;
 }
 return latest;
}

// catalogStores is the authoritative inventory before any requested store filter
// or canonical-identity exclusion. States are server-verified geographic grants.
// The existing snapshot/MIS RPC contracts authorize whole geographic states.
export function completeAttendanceRegionScope({stores,catalogStores,authorizedStates}){
 if(!stores.length||!Array.isArray(catalogStores)||!Array.isArray(authorizedStates))return false;
 const ids=new Set(stores.map(s=>s.id)),grants=new Set(authorizedStates.map(stateLabel));
 const regions=new Set(stores.map(s=>reportingState(s.state))),geographies=new Set(stores.map(s=>stateLabel(s.state)));
 const codes=new Map();for(const s of catalogStores){const code=storeKey(s.store_code);codes.set(code,(codes.get(code)||0)+1);}
 return stores.every(s=>grants.has(stateLabel(s.state))&&storeKey(s.store_code)&&codes.get(storeKey(s.store_code))===1)&&
  [...regions].every(region=>(region==='TN'?['TN','PY']:[region]).every(g=>grants.has(g)&&geographies.has(g)))&&
  catalogStores.every(s=>!regions.has(reportingState(s.state))||ids.has(s.id));
}

// Keep the approved November engine byte-for-byte unchanged. A class-limited
// reader receives only that class's existing targets and its own real coverage;
// no opposite-class evidence or proportional store allocation is invented.
function projectNovemberClass(summary,{classes,stores,attendance,cutoff,view}){
 if(!summary||classes.length===2)return summary;
 const states=new Map(stores.map(s=>[s.id,reportingState(s.state)]));
 const observed=new Set(attendance.map(r=>`${states.get(r.retail_store_id)}:${r.attendance_date}:${r.class}`));
 const dates=view==='daily'?[cutoff]:monthDates(cutoff);
 const finish=row=>{
  for(const [kind,prefix] of [['HK','hk'],['MEPC','mepc']])if(!classes.includes(kind))for(const field of ['aop','actual','target'])row[prefix+'_'+field]=0;
  row.total_aop=row.hk_aop+row.mepc_aop;row.total_actual=row.hk_actual+row.mepc_actual;row.total_target=row.hk_target+row.mepc_target;
  row.complete=row.missing_dates.length===0;
  row.hk_pct=row.complete&&row.hk_target>0?row.hk_actual/row.hk_target*100:null;
  row.mepc_pct=row.complete&&row.mepc_target>0?row.mepc_actual/row.mepc_target*100:null;
  row.overall_pct=row.complete&&row.total_target>0?row.total_actual/row.total_target*100:null;
  row.shortfall=row.complete?Math.round((row.total_target-row.total_actual+Number.EPSILON)*1e8)/1e8:null;
  row.over_target=row.complete&&row.total_actual>row.total_target;return row;
 };
 for(const row of summary.states){row.missing_dates=dates.filter(date=>classes.some(kind=>row[kind==='HK'?'hk_aop':'mepc_aop']>0&&!observed.has(`${row.state}:${date}:${kind}`)));finish(row);}
 summary.total.missing_dates=[...new Set(summary.states.flatMap(r=>r.missing_dates))].sort();finish(summary.total);
 return summary;
}

// November's temporary state controls remain historical. Starting in December,
// resolve each store/class once for the full calendar month (not as of cutoff).
export const usesMonthlyAop=date=>date.slice(0,7)>='2026-12';
export function monthEndForAop(date){
 validDate(date);
 return new Date(Date.UTC(Number(date.slice(0,4)),Number(date.slice(5,7)),0)).toISOString().slice(0,10);
}
export function monthlyAttendanceAop(aop,cutoff,classes=['HK','MEPC']){
 const monthStart=cutoff.slice(0,7)+'-01',end=monthEndForAop(cutoff),latest=new Map();
 for(const row of aop){
  // The approval workflow may split older versions around a finite window.
  // A preserved suffix is not a new approval and must not reset a carry-forward.
  if(row.superseded_at||!row.effective_from||row.effective_from>end||row.source_version?.startsWith('Preserved suffix of '))continue;
  for(const kind of classes){
   const field=kind==='HK'?'hk_count':'mepc_count';
   // A class-specific NULL is an explicit clear, not a missing old import field.
   if(row.aop_class&&row.aop_class!==kind||row[field]==null&&row.aop_class!==kind)continue;
   const key=row.retail_store_id+':'+kind,previous=latest.get(key);
   if(!previous||previous.row.effective_from<row.effective_from)latest.set(key,{row,field,kind,ambiguous:false});
   else if(previous.row.effective_from===row.effective_from)previous.ambiguous=true;
  }
 }
 const budgets=new Map();
 for(const {row,field,kind,ambiguous} of latest.values()){
  // Same-date conflicting versions must remain unavailable, not be guessed.
  if(ambiguous)continue;
  const b=budgets.get(row.retail_store_id)||{retail_store_id:row.retail_store_id,effective_from:monthStart,effective_to:end};
  b[field]=row[field];
  if(kind==='MEPC')b.mepc_cycle_anchor=row.mepc_cycle_anchor;
  budgets.set(row.retail_store_id,b);
 }
 return [...budgets.values()];
}

const metrics=['hk_aop','mepc_aop','hk_actual','mepc_actual','hk_target','mepc_target'];
const prefixFor=kind=>kind==='HK'?'hk':'mepc';
const projectClassBudget=(budgets,classes)=>classes.length===2?budgets:budgets.map(a=>({...a,
 hk_count:classes.includes('HK')?a.hk_count:0,mepc_count:classes.includes('MEPC')?a.mepc_count:0,aop_class:null
}));
const uniqueDates=dates=>[...new Set(dates)].sort();

// During the rollout, the separately approved November totals carry forward
// only for whole reporting regions and only for classes without complete
// approved store AOP. A partial grant must never get a full-state denominator.
function applyStateBaseline(summary,{stores,coverageStores,catalogStores,authorizedStates,rows,budgets,cutoff,view,classes}){
 const byStore=new Map(budgets.map(row=>[row.retail_store_id,row]));
 const regions=(values,state)=>values.filter(s=>reportingState(s.state)===state);
 const dates=view==='daily'?[cutoff]:monthDates(cutoff);
 const observed=new Set(rows.map(r=>r.retail_store_id+':'+r.attendance_date+':'+r.class));
 let applied=false;
 summary.states=summary.states.map(stateRow=>{
  const state=stateRow.state;
  if(!Object.hasOwn(NOVEMBER_2026_STATE_AOP,state)||!completeAttendanceRegionScope({
   stores:regions(coverageStores,state),catalogStores,authorizedStates
  }))return stateRow;
  const local=regions(stores,state);
  const fallback=classes.filter(kind=>!local.some(s=>Object.hasOwn(byStore.get(s.id)||{},prefixFor(kind)+'_count')&&byStore.get(s.id)[prefixFor(kind)+'_count']===null)&&local.some(s=>byStore.get(s.id)?.[prefixFor(kind)+'_count']==null));
  if(!fallback.length)return stateRow;
  const ids=new Set(local.map(s=>s.id)),localRows=rows.filter(r=>ids.has(r.retail_store_id));
  const baseline=centralMisStateAttendanceBaseline({stores:local,attendance:localRows,cutoff,view}).states[0];
  const result={...stateRow,missing_aop:[],missing_dates:[],aop_source_by_class:{}};
  for(const kind of classes){
   const prefix=prefixFor(kind);
   if(fallback.includes(kind)){
    result.aop_source_by_class[kind]='nov_2026_central_mis_carry_forward';
    for(const key of ['aop','actual','target'])result[prefix+'_'+key]=baseline[prefix+'_'+key];
    // As in the original approved state report, no state/class upload for
    // the day means unavailable, not zero attendance.
    if(result[prefix+'_aop']>0)result.missing_dates.push(...dates.filter(date=>
     !local.some(s=>observed.has(s.id+':'+date+':'+kind))));
   }else{
    result.aop_source_by_class[kind]='approved_store_aop';
    const scoped=summarizeAttendance({stores:local,attendance:localRows.filter(r=>r.class===kind),
     aop:projectClassBudget(budgets.filter(r=>ids.has(r.retail_store_id)),[kind]),cutoff,view}).total;
    result.missing_aop.push(...scoped.missing_aop);
    result.missing_dates.push(...scoped.missing_dates);
   }
  }
  applied=true;
  result.missing_dates=uniqueDates(result.missing_dates);
  result.missing_aop=uniqueDates(result.missing_aop);
  return finalizeAttendanceRow(result);
 });
 if(!applied)return;
 for(const key of metrics)summary.total[key]=summary.states.reduce((sum,row)=>sum+row[key],0);
 summary.total.missing_dates=uniqueDates(summary.states.flatMap(row=>row.missing_dates));
 summary.total.missing_aop=uniqueDates(summary.states.flatMap(row=>row.missing_aop));
 finalizeAttendanceRow(summary.total);
 summary.state_aop_source='nov_2026_central_mis_carry_forward';
 summary.aop_scope_note='Approved November state AOP carries forward for full reporting regions until approved store targets cover the region and class. No state AOP is allocated to individual stores.';
 summary.mepc_target_policy='Carried-forward state MEPC AOP uses the November aggregate weekly-off allowance; approved store AOP uses its existing 7-day planning cycle.';
}

export function authorizedAttendanceSummary({stores,coverageStores=stores,catalogStores,authorizedStates,attendance,aop,cutoff,view='mtd',classes=['HK','MEPC'],allowStateBaseline=true}){
 const ids=new Set(stores.map(s=>s.id));
 const rows=attendance.filter(r=>ids.has(r.retail_store_id)&&liveAttendance(r)&&classes.includes(r.class));
 const budgets=aop.filter(r=>ids.has(r.retail_store_id)&&!r.superseded_at);
 const applicable=usesMonthlyAop(cutoff)?monthlyAttendanceAop(budgets,cutoff,classes):budgets;
 const classBudgets=projectClassBudget(applicable,classes);
 const summary=summarizeAttendance({stores,attendance:rows,aop:classBudgets,cutoff,view});
 const completeScope=completeAttendanceRegionScope({stores:coverageStores,catalogStores,authorizedStates});
 const november=completeScope?projectNovemberClass(novemberStateAttendanceSummary({stores,attendance:rows,cutoff,view}),{classes,stores,attendance:rows,cutoff,view}):null;
 if(november){
  summary.states=november.states;summary.total=november.total;summary.state_aop_source=november.state_aop_source;
  summary.mepc_target_policy='Temporary November 2026 state AOP: daily targets retain full AOP; MEPC MTD eligible days = elapsed days minus floor((elapsed days - 1)/7). Weekly offs never remove uploaded actuals.';
 }
 summary.aop_scope_note=november?'Complete authorized reporting geography; November Central MIS state AOP.':usesMonthlyAop(cutoff)?'Approved store-level AOP applies to the full reporting month and carries forward until replaced. Missing approved AOP remains N/A.':'Approved store-level AOP only. Full-state targets require complete geographic and store scope; missing approved AOP remains N/A.';
 if(allowStateBaseline&&usesMonthlyAop(cutoff))applyStateBaseline(summary,{stores,coverageStores,catalogStores,authorizedStates,rows,budgets:applicable,cutoff,view,classes});
 if(classes.includes('HK')&&rows.some(r=>Object.hasOwn(r,'goods_receiving_actual'))){
  const credits=new Map();
  for(const r of rows){
   if(r.class!=='HK'||r.attendance_date>cutoff||r.attendance_date<(view==='daily'?cutoff:cutoff.slice(0,7)+'-01'))continue;
   credits.set(r.retail_store_id,(credits.get(r.retail_store_id)||0)+Number(r.goods_receiving_actual||0));
  }
  const stateCredits=new Map();
  for(const store of summary.stores){
   store.goods_receiving_actual=credits.get(store.id)||0;
   stateCredits.set(store.state,(stateCredits.get(store.state)||0)+store.goods_receiving_actual);
  }
  for(const state of summary.states)state.goods_receiving_actual=stateCredits.get(state.state)||0;
  summary.total.goods_receiving_actual=[...credits.values()].reduce((sum,n)=>sum+n,0);
 }
 return summary;
}

export function authorizedAttendanceTrend(options){
 const {stores,attendance,aop,cutoff,classes=['HK','MEPC']}=options;
 const rows=attendance.filter(r=>liveAttendance(r)&&classes.includes(r.class));
 // Reuse the same daily authorization and denominator policy at every point.
 return retailAttendanceTrend({stores,attendance:rows,aop,cutoff}).map(point=>{
  const day=authorizedAttendanceSummary({...options,attendance:rows,cutoff:point.date,view:'daily'}).total;
  const observed=point.has_attendance_upload;
  return {...point,hk_actual:observed?day.hk_actual:null,mepc_actual:observed?day.mepc_actual:null,total_actual:observed?day.total_actual:null,
   hk_target:day.missing_aop.length?null:day.hk_target,mepc_target:day.missing_aop.length?null:day.mepc_target,total_target:day.missing_aop.length?null:day.total_target,
   hk_pct:observed?day.hk_pct:null,mepc_pct:observed?day.mepc_pct:null,overall_pct:observed?day.overall_pct:null,complete:observed&&day.complete};
 });
}
