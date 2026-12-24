import {cleaningView,recordedFoName,recordedFoCode} from './deepCleaningView.js';
import {EXPORT_LIMITS,indiaMonth,trainingMonthRange,readTrainingPhoto} from './trainingExport.js';

export {indiaMonth,trainingMonthRange};
const REPORT='/api/reliance-retail/module-reports/deep-cleaning';
export const HK_MIS_CLEANING_REPORT='/api/reliance-retail/mis/cleaning/report';
const submitted=row=>['submitted','completed'].includes(String(row.status||'').toLowerCase());
export async function loadCleaningExport({request,month,from,to,filter={},row,hkMis=false}) {
  const range=month?trainingMonthRange(month):{from,to};
  if(!/^\d{4}-\d{2}-\d{2}$/.test(range.from||'')||!/^\d{4}-\d{2}-\d{2}$/.test(range.to||'')||range.from>range.to)throw Error('Select a valid reporting date range.');
  const params={...range,state:filter.state||undefined,store:filter.store||undefined};
  const response=await request({url:hkMis?HK_MIS_CLEANING_REPORT:REPORT,params});
  const report=response.data?.report;
  if(!report||report.from!==range.from||report.to!==range.to||!Array.isArray(report.submissions)||!Array.isArray(report.stores)||report.complete===false)throw Error('Authorized cleaning report is incomplete. Export cancelled.');
  const {rows,linkedRows,schedules,allRows}=cleaningExportSelection(report,range,filter,row);
  if(allRows.some(r=>!r.id||!r.store?.id||!r.store?.store_code||!report.stores.some(s=>s.id===r.store.id&&s.store_code===r.store.store_code)))throw Error('Persisted submission/store identity could not be verified.');
  if(row&&(!rows.length||rows[0].store.id!==row.store?.id||rows[0].deep_cleaning_date!==row.deep_cleaning_date))throw Error('Submission is no longer available in this authorized view. Refresh before exporting.');
  if(rows.length>EXPORT_LIMITS.sessions)throw Error('More than 500 submissions selected. Narrow the month or filters; no export was downloaded.');
  if(linkedRows.some(r=>!r.store?.id||!report.stores.some(s=>s.id===r.store.id&&s.store_code===r.store.store_code)))throw Error('Associated historical submission/store identity could not be verified.');
  if(rows.length+linkedRows.length>EXPORT_LIMITS.sessions)throw Error('More than 500 submissions selected including historical links. Narrow the selection.');
  return {rows,linkedRows,schedules,range,params,exceptions:report.exceptions?.length||0,hkMis};
}
export function cleaningExportSelection(report,range,filter={},row) {
  const view=cleaningView(report,{schedules:[],submissions:[]},{status:filter.status,query:filter.query});
  const rows=[...new Map(view.work.filter(r=>r.source_kind!=='IFMS_EXCEL'&&submitted(r)&&
    r.deep_cleaning_date>=range.from&&r.deep_cleaning_date<=range.to).map(r=>[r.id,r])).values()];
  const schedules=Array.isArray(report.schedules)?view.schedules.filter(plan=>!row||plan.submission_ids?.includes(row.id)||plan.id===row.schedule_id):null;
  const linkedRows=row?[]:[...new Map((report.submissions||[]).filter(r=>r.linked_only&&submitted(r)&&schedules?.some(plan=>plan.submission_ids?.includes(r.id))).map(r=>[r.id,{...r,scheduled_date:r.scheduled_date||schedules.find(plan=>plan.submission_ids?.includes(r.id))?.scheduled_date}])).values()];
  return {rows:row?rows.filter(r=>r.id===row.id):rows,linkedRows,schedules,allRows:rows};
}
export async function collectCleaningExport({rows,linkedRows=[],schedules=null,params,exceptions=0,request,photos=false,readPhoto=readCleaningPhoto,onProgress=()=>{},hkMis=false}) {
  const actualIds=new Set(rows.map(r=>r.id));
  const unique=[...new Map([...linkedRows,...rows].map(r=>[r.id,r])).values()];
  if(unique.length>EXPORT_LIMITS.sessions)throw Error('More than 500 submissions selected. Narrow the month or filters.');
  const data={records:[],linkedRecords:[],plans:schedules?.map(p=>({id:p.id,state:p.store?.state,storeCode:p.store?.store_code,storeName:p.store?.store_name,scheduledDate:p.scheduled_date,status:p.display_status,submissionIds:p.submission_ids||[],actualDate:p.completion?.actual_date,submittedAt:p.completion?.submitted_at,fo:p.completion?.fo_name,employeeCode:p.completion?.employee_code}))??null,warnings:[]};let evidenceCount=0,photoCount=0,photoBytes=0;
  if(exceptions)data.warnings.push(`${exceptions} source records excluded by the server because canonical store identity could not be resolved.`);
  let batch=[],batchError=null;
  for(const [index,row] of unique.entries()) {
    onProgress(`Loading authorized evidence ${index+1} of ${unique.length}`);
    const reference=`${hkMis?HK_MIS_CLEANING_REPORT:REPORT}/${encodeURIComponent(row.id)}/evidence`;
    const record={id:row.id,scope:actualIds.has(row.id)?'Actual-period report':'Associated historical evidence; excluded from actual-period report totals',storeCode:row.store.store_code,storeName:row.store.store_name,state:row.store.state,date:row.deep_cleaning_date,
      scheduledDate:row.scheduled_date,fo:recordedFoName(row),employeeCode:recordedFoCode(row),status:row.status,submittedAt:row.submitted_at,source:row.source_kind,evidence:[],evidenceStatus:'Not requested'};
    let uploads;
    try {
      if(unique.length>1&&index%25===0){
        batchError=null;
        const ids=unique.slice(index,index+25).map(r=>r.id);
        try{
          const response=await request({url:`${hkMis?HK_MIS_CLEANING_REPORT:REPORT}/evidence-batch`,params:{...params,ids:ids.join(',')}});
          batch=response.data?.records;
          if(!Array.isArray(batch)||batch.length!==ids.length||batch.some((r,i)=>r.id!==ids[i]))throw Error('Incomplete evidence batch response');
        }catch(error){batchError=error;}
      }
      if(batchError)throw batchError;
      const result=unique.length>1?batch[index%25]:(await request({url:reference,params})).data;
      if(unique.length>1&&result.status!==200)throw Object.assign(Error('Evidence unavailable'),{response:{status:result.status}});
      if(!Array.isArray(result?.uploads))throw Error('Incomplete evidence response');
      uploads=result.uploads;record.evidenceStatus='Authorized evidence list received';
    }catch(e){record.evidenceStatus=[401,403].includes(e.response?.status)?'Evidence authorization denied or pending':'Evidence unavailable; retry through dashboard';data.warnings.push(`${row.id}: ${record.evidenceStatus}.`);}
    if(uploads) {
      uploads=[...new Map(uploads.map(u=>[u.id,u])).values()];evidenceCount+=uploads.length;
      if(evidenceCount>EXPORT_LIMITS.evidence)throw Error('Too many evidence references. Narrow the selection; no export was downloaded.');
      for(const upload of uploads) {
        const e={id:upload.id,type:upload.type,fileName:upload.name,mime:upload.mime_type,uploadedAt:upload.uploaded_at||null,reference:`${reference}#${encodeURIComponent(upload.id||'unrecorded')}`,access:'Authorized at export; reopen through dashboard'};
        if(e.uploadedAt&&Number.isFinite(Date.parse(e.uploadedAt))&&(!record.uploadedAt||Date.parse(e.uploadedAt)>Date.parse(record.uploadedAt)))record.uploadedAt=e.uploadedAt;
        record.evidence.push(e);
        let valid=false;try{valid=!!upload.id&&new URL(upload.url).protocol==='https:';}catch{ /* Missing authorization URL. */ }
        if(!valid){e.access='Authorized download unavailable';data.warnings.push(`${row.id} / ${e.id||'Not recorded'}: ${e.access}.`);continue;}
        if(photos&&String(e.mime).startsWith('image/')) {
          if(photoCount>=EXPORT_LIMITS.photos||photoBytes>=EXPORT_LIMITS.totalPhotoBytes){e.access='Photo omitted: bounded export size limit';data.warnings.push(`${row.id} / ${e.id}: ${e.access}.`);continue;}
          try {
            const image=await readPhoto(upload.url,Math.min(EXPORT_LIMITS.photoBytes,EXPORT_LIMITS.totalPhotoBytes-photoBytes),e.mime);
            if(!(image.width>0&&image.height>0&&image.bytes>0&&image.bytes<=EXPORT_LIMITS.photoBytes&&image.bytes+photoBytes<=EXPORT_LIMITS.totalPhotoBytes))throw Error('Invalid photo dimensions or size');
            e.image=image.data;e.width=image.width;e.height=image.height;photoBytes+=image.bytes;photoCount++;
          }catch{e.access='Authorized; photograph download or decoding failed';data.warnings.push(`${row.id} / ${e.id}: ${e.access}.`);}
        }
      }
      if(!uploads.length){record.evidenceStatus='No uploaded evidence recorded';data.warnings.push(`${row.id}: No uploaded evidence recorded.`);}
    }
    if(photos)for(const type of ['before','after'])if(!record.evidence.some(e=>e.type===type&&e.image))data.warnings.push(`${row.id}: No authorized ${type.toUpperCase()} photographs included.`);
    (actualIds.has(row.id)?data.records:data.linkedRecords).push(record);
  }
  if(!unique.length)data.warnings.push('No submitted Deep Cleaning records match this selection.');
  if(data.linkedRecords.length)data.warnings.push(`${data.linkedRecords.length} associated historical report(s) included for verified schedules; original dates are retained and excluded from actual-period submitted-report totals.`);
  return data;
}
// Export-only WebP conversion. Upload bytes, upload queues and evidence identities are untouched.
export async function readCleaningPhoto(url,maxBytes,mime) {
  if(mime!=='image/webp')return readTrainingPhoto(url,maxBytes);
  const response=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(30000)});
  if(!response.ok||response.headers.get('content-type')?.split(';')[0]!=='image/webp')throw Error('Photo unavailable');
  if(Number(response.headers.get('content-length'))>maxBytes){await response.body?.cancel();throw Error('Photo exceeds export limit');}
  const reader=response.body?.getReader();if(!reader)throw Error('Streaming unavailable');
  const chunks=[];let bytes=0;
  try{while(true){const next=await reader.read();if(next.done)break;bytes+=next.value.byteLength;if(bytes>maxBytes)throw Error('Photo exceeds export limit');chunks.push(next.value);}}finally{await reader.cancel();}
  const blob=new Blob(chunks,{type:'image/webp'}),header=new Uint8Array(await blob.slice(0,32).arrayBuffer());
  const {width,height}=webpDimensions(header); // Bound decoded pixels before allocating a bitmap.
  if(width*height>40000000)throw Error('Photo dimensions exceed export limit');
  const bitmap=await createImageBitmap(blob);
  try {
    if(bitmap.width!==width||bitmap.height!==height)throw Error('Photo dimensions changed');
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;canvas.getContext('2d').drawImage(bitmap,0,0);
    const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    if(!png||png.size>maxBytes)throw Error('Converted photo exceeds export limit');
    const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(Error('Photo conversion failed'));r.readAsDataURL(png);});
    return {data,width,height,bytes:Math.max(bytes,png.size)};
  }finally{bitmap.close();}
}
export function webpDimensions(b) {
  const word=(a,z)=>String.fromCharCode(...b.slice(a,z));let width,height;
  if(b.length<30||word(0,4)!=='RIFF'||word(8,12)!=='WEBP')throw Error('Invalid WebP');
  const u24=i=>b[i]+b[i+1]*256+b[i+2]*65536;
  if(word(12,16)==='VP8X'){width=u24(24)+1;height=u24(27)+1;}
  else if(word(12,16)==='VP8L'&&b[20]===47){width=1+((b[21]|b[22]<<8)&16383);height=1+((b[22]>>6|b[23]<<2|b[24]<<10)&16383);}
  else if(word(12,16)==='VP8 '&&b[23]===157&&b[24]===1&&b[25]===42){width=(b[26]|b[27]<<8)&16383;height=(b[28]|b[29]<<8)&16383;}
  if(!(width>0&&height>0))throw Error('Invalid WebP dimensions');return {width,height};
}
export function cleaningExportMonth(range) {
  const month=range.from?.slice(0,7);
  if(!/^\d{4}-\d{2}$/.test(month||'')||Number(month.slice(5))<1||Number(month.slice(5))>12)return null;
  const full=trainingMonthRange(month);
  return full.from===range.from&&full.to===range.to?month:null;
}
export function cleaningExportFilename({format,month,range,record}) {
  const safe=value=>String(value||'Not_recorded').replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,90);
  return `myQPMS_Deep_Cleaning_${record?safe(record.storeCode)+'_'+safe(record.date)+'_'+safe(record.id):safe(month||range.from+'_'+range.to)}.${format}`;
}
