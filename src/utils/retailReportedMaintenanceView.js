import {MAINTENANCE_REPORT_STATES,STORE_MATCHED_PM_LABEL} from '../../backend/shared/retailReportedMaintenance.js';
import {reportingState} from '../../backend/shared/retailAttendance.js';
// Keep imported client tasks separate from the immutable operational audit.
export function reportedMaintenanceScope({maintenance,mepcMis,admin,role,month,state,store}){
 return maintenance&&(mepcMis?['MIS_MEPC','CENTRAL_MIS'].includes(role):admin)&&/^\d{4}-(0[1-9]|1[0-2])$/.test(month)&&!store&&(!state||state!=='PY'&&MAINTENANCE_REPORT_STATES.includes(reportingState(state)));
}
export function readReportedMaintenance(report,{from,to}){
 if(report?.from!==from||report?.to!==to||!Array.isArray(report.reported_maintenance))return [];
 return report.reported_maintenance.filter(r=>MAINTENANCE_REPORT_STATES.includes(r.reporting_state)&&['CM','PM'].includes(r.kind)&&r.reported_on>=from&&r.reported_on<=to&&r.reported_percentage!=null&&Number.isFinite(Number(r.reported_percentage))&&Number(r.reported_percentage)>=0&&Number(r.reported_percentage)<=100);
}
export function withReportedMaintenance(summary,references=[]){
 if(!references.length)return summary;
 const refs=new Map(references.map(r=>[r.reporting_state,r]));
 const rows=summary.rows.map(r=>{
  const ref=refs.get(r.state);if(!ref)return r;
  const hasCounts=ref.completed_tasks!=null&&ref.pending_tasks!=null&&ref.total_tasks!=null;
  return {...r,scheduled:hasCounts?Number(ref.total_tasks):null,completed:hasCounts?Number(ref.completed_tasks):null,pending:hasCounts?Number(ref.pending_tasks):null,percentage:Number(ref.reported_percentage),externalReference:true,basis:hasCounts?(ref.source_label===STORE_MATCHED_PM_LABEL?'Store match · vendor unverified':'Client-reported tasks'):'Management-reported percentage'};
 });
 const allCounts=rows.length>0&&rows.every(r=>r.externalReference&&r.scheduled!=null);
 if(allCounts){
  const scheduled=rows.reduce((n,r)=>n+r.scheduled,0),completed=rows.reduce((n,r)=>n+r.completed,0),pending=rows.reduce((n,r)=>n+r.pending,0);
  return {...summary,rows,total:{...summary.total,scheduled,completed,pending,percentage:scheduled?Math.round(completed*10000/scheduled)/100:null,label:references.some(r=>r.source_label===STORE_MATCHED_PM_LABEL)?'Store-matched total (vendor unverified)':'Client task total',externalReference:true}};
 }
 return {...summary,rows,total:{...summary.total,label:'Recorded calls total'}};
}
export const formatReportedMaintenance=value=>Number(value).toFixed(2).replace(/\.00$/,'')+'%';

 // Dashboard-only aggregation: never combine recorded store counts with client task counts.
 // A state/call kind contributes at most its newest authoritative counted reference.
 const safeTaskCount = value => ((typeof value==='number')||(typeof value==='string'&&/^[0-9]+$/.test(value)))&&Number.isSafeInteger(Number(value))&&Number(value)>=0;
 export function clientMaintenanceTaskTotals(references,kind) {
   const latest=new Map();
   for(const r of Array.isArray(references)?references:[]){
     if(r?.kind!==kind||!MAINTENANCE_REPORT_STATES.includes(r.reporting_state)||typeof r.reported_on!=='string')continue;
     const prior=latest.get(r.reporting_state);
     if(!prior||r.reported_on>prior.reported_on||(r.reported_on===prior.reported_on&&String(r.received_on||'')>String(prior.received_on||'')))latest.set(r.reporting_state,r);
   }
   const states={};
   for(const [state,r] of latest){
     if(![r.completed_tasks,r.pending_tasks,r.total_tasks].every(safeTaskCount))continue;
     const completed=Number(r.completed_tasks),pending=Number(r.pending_tasks),total=Number(r.total_tasks);
     if(total<=0||completed+pending!==total)continue;
     states[state]={completed,pending,total,percentage:Math.round(completed*10000/total)/100,reportedOn:r.reported_on};
   }
   const counted=MAINTENANCE_REPORT_STATES.filter(s=>states[s]);
   if(!counted.length)return null;
   const completed=counted.reduce((sum,s)=>sum+states[s].completed,0),pending=counted.reduce((sum,s)=>sum+states[s].pending,0),total=counted.reduce((sum,s)=>sum+states[s].total,0);
   if(![completed,pending,total].every(Number.isSafeInteger))return null;
   return {kind,states,counted,completed,pending,total,percentage:Math.round(completed*10000/total)/100};
 }

export function readStoreMatchedPM(report,range){
 return readReportedMaintenance({...report,reported_maintenance:report?.store_matched_maintenance},range)
  .filter(r=>r.kind==='PM'&&r.source_label===STORE_MATCHED_PM_LABEL&&[r.completed_tasks,r.pending_tasks,r.total_tasks].every(safeTaskCount)&&Number(r.total_tasks)>0&&Number(r.completed_tasks)+Number(r.pending_tasks)===Number(r.total_tasks));
}
// Selected store-match mode never combines PM vendor-confirmed and store-match task denominators.
export function selectMaintenanceBasis(verified,matched,useMatched){
 return useMatched&&matched.length?[...verified.filter(r=>r.kind!=='PM'),...matched]:verified;
}
