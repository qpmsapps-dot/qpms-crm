import {monthEndForAop, usesMonthlyAop} from '../shared/retailAttendanceReporting.js';

// Only call after the existing report access checks. Inputs must come from the
// authorized store inventory, never from raw request parameters. This reads
// approved AOP versions only and does not read or write attendance.
export async function retailMonthlyAopSource(client, stores, date, existing, classes=['HK','MEPC']) {
 if(!usesMonthlyAop(date)||!stores.length)return existing;
 const end=monthEndForAop(date),ids=[...new Set(stores.map(s=>s.id))],rows=[];
 const hk=classes.includes('HK'),mepc=classes.includes('MEPC');
 const columns=['id','retail_store_id','effective_from','effective_to','aop_class','source_version',...(hk?['hk_count']:[]),...(mepc?['mepc_count','mepc_cycle_anchor']:[])].join(',');
 // Keep requests below PostgREST URL/row limits, and don't rely on implicit row ordering.
 const readBatch=async batch=>{
  const allowed=new Set(batch), result=[];
  for(let offset=0;;offset+=500){
   let q=client.from('retail_attendance_aop_versions').select(columns).in('retail_store_id',batch)
    .is('superseded_at',null).lte('effective_from',end);
   if(classes.length===1)q=q.or(`aop_class.is.null,aop_class.eq.${hk?'HK':'MEPC'}`);
   const {data,error}=await q.order('id').range(offset,offset+499);
   if(error||!Array.isArray(data))throw Object.assign(Error('Approved monthly attendance AOP is unavailable.'),{statusCode:503});
   for(const row of data)if(allowed.has(row.retail_store_id)&&!row.superseded_at&&row.effective_from<=end&&(!row.aop_class||classes.includes(row.aop_class))){
    result.push({...row,hk_count:hk?row.hk_count:null,mepc_count:mepc?row.mepc_count:null,mepc_cycle_anchor:mepc?row.mepc_cycle_anchor:null});
   }
   if(data.length<500)break;
  }
  return result;
 };
 // At most three independent store batches in flight; pagination within a
 // batch remains sequential. Promise.all retains the original batch order.
 for(let i=0;i<ids.length;i+=360){
  const batches=[ids.slice(i,i+120),ids.slice(i+120,i+240),ids.slice(i+240,i+360)].filter(b=>b.length);
  const results=await Promise.all(batches.map(readBatch));
  for(const result of results)rows.push(...result);
 }
 return rows;
}
