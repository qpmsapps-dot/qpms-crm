import {MAINTENANCE_REPORT_STATES} from '../../backend/shared/retailReportedMaintenance.js';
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
  return {...r,scheduled:hasCounts?Number(ref.total_tasks):null,completed:hasCounts?Number(ref.completed_tasks):null,pending:hasCounts?Number(ref.pending_tasks):null,percentage:Number(ref.reported_percentage),externalReference:true,basis:hasCounts?'Client-reported tasks':'Management-reported percentage'};
 });
 const allCounts=rows.length>0&&rows.every(r=>r.externalReference&&r.scheduled!=null);
 if(allCounts){
  const scheduled=rows.reduce((n,r)=>n+r.scheduled,0),completed=rows.reduce((n,r)=>n+r.completed,0),pending=rows.reduce((n,r)=>n+r.pending,0);
  return {...summary,rows,total:{...summary.total,scheduled,completed,pending,percentage:scheduled?Math.round(completed*10000/scheduled)/100:null,label:'Client task total',externalReference:true}};
 }
 return {...summary,rows,total:{...summary.total,label:'Recorded calls total'}};
}
export const formatReportedMaintenance=value=>Number(value).toFixed(2).replace(/\.00$/,'')+'%';
