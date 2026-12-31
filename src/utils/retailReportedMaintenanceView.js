// Reuse the authorized dashboard reference without treating external task counts
// as immutable store-call completion or as part of the South total.
export function reportedMaintenanceScope({maintenance,mepcMis,admin,month,state,store}){
 return maintenance&&!mepcMis&&admin&&month==='2026-12'&&!store&&(!state||state==='TN');
}
export function readReportedMaintenance(report,{from,to}){
 if(report?.from!==from||report?.to!==to||!Array.isArray(report.reported_maintenance))return [];
 return report.reported_maintenance.filter(r=>r.reporting_state==='TN'&&['CM','PM'].includes(r.kind)&&r.reported_on>=from&&r.reported_on<=to&&r.reported_percentage!=null&&Number.isFinite(Number(r.reported_percentage))&&Number(r.reported_percentage)>=0&&Number(r.reported_percentage)<=100);
}
export function withReportedMaintenance(summary,reference){
 if(!reference)return summary;
 const hasCounts=reference.completed_tasks!=null&&reference.pending_tasks!=null&&reference.total_tasks!=null;
 return {...summary,
  rows:summary.rows.map(r=>r.state==='TN'?{...r,
   scheduled:hasCounts?Number(reference.total_tasks):null,
   completed:hasCounts?Number(reference.completed_tasks):null,
   pending:hasCounts?Number(reference.pending_tasks):null,
   percentage:Number(reference.reported_percentage),
   externalReference:true,
   basis:hasCounts?'Client-reported tasks':'Management-reported percentage'
  }:r),
  total:{...summary.total,label:'Recorded calls total'}
 };
}
export const formatReportedMaintenance=value=>Number(value).toFixed(2).replace(/\.00$/,'')+'%';
