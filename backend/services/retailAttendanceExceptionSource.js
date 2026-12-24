import { decodeAttendanceSource } from './retailAttendancePreviewAudit.js';
import { attendanceTimeSource } from '../shared/retailAttendanceExceptions.js';
import { attendanceClass, storeKey } from '../shared/retailAttendance.js';

const identity = row => JSON.stringify([row.employee_code,row.retail_store_id,row.store_code_snapshot,row.attendance_date,row.class,row.original_status,row.source_row]);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

// Read only. Follow administrative correction references only after checking
// the immutable superseded row and its exact identity against an authorized row.
export async function hydrateAttendanceExceptionTimes(client, rows) {
  const missing = rows.filter(r => r.time_source?.version !== 1);
  const batches = new Map(), recovered = new Map();
  let decodedBytes = 0;
  async function load(id) {
    if (batches.has(id)) return batches.get(id);
    if (batches.size >= 128) throw Object.assign(new Error('Too many source archives. Narrow the exception reporting period.'), { statusCode: 413 });
    const result = await client.from('retail_attendance_uploads').select('id,kind,status,raw_source').eq('id', id).eq('kind', 'attendance').eq('status', 'committed').maybeSingle();
    if (result.error) throw result.error;
    const batch = result.data;
    if (!batch || batch.id !== id || batch.kind !== 'attendance' || batch.status !== 'committed') throw Object.assign(new Error('Committed attendance source is unavailable.'), { statusCode: 502 });
    decodedBytes += batch.raw_source?.encoding ? batch.raw_source.uncompressed_bytes : Buffer.byteLength(JSON.stringify(batch.raw_source || {}));
    if (!Number.isSafeInteger(decodedBytes) || decodedBytes > 256 * 1024 * 1024) throw Object.assign(new Error('Source archives exceed the safe exception report budget. Narrow the reporting period.'), { statusCode: 413 });
    const archive = await decodeAttendanceSource(batch.raw_source);
    const bySource = new Map();
    if (archive?.headers && archive?.rows) {
      if (!Array.isArray(archive.headers) || archive.headers.length > 101 || !Array.isArray(archive.rows) || archive.rows.length > 100000) throw Object.assign(new Error('Invalid attendance source archive.'), { statusCode: 502 });
      for (const source of archive.rows) {
        if (bySource.has(source.source_row)) throw Object.assign(new Error('Ambiguous attendance source row.'), { statusCode: 502 });
        bySource.set(source.source_row, source);
      }
    }
    let correctionRefs=null;
    if(archive?.source_type==='administrative_policy_correction'&&Array.isArray(archive.original_record_references)&&archive.original_record_references.length<=100000){
      correctionRefs=new Map();
      for(const ref of archive.original_record_references){
        if(!uuid(ref?.original_attendance_id)||!uuid(ref?.original_batch_id))continue;
        const key=ref.original_source_row;
        if(!correctionRefs.has(key))correctionRefs.set(key,[]);
        correctionRefs.get(key).push(ref);
      }
    }
    const entry = { archive, bySource, correctionRefs };
    batches.set(id, entry);
    return entry;
  }
  const unavailable = row => recovered.set(row, { time_source: null, time_source_issue: 'Stored source identity mismatch; time data unavailable' });
  // Process one correction depth at a time. Archives are intentionally loaded
  // once per distinct ID, sequentially: each can contain a large compressed
  // workbook and the decoded memory budget must be enforced before proceeding.
  let pending = missing.map(row => ({row,id:row.batch_id,sourceRow:row.source_row,visited:new Set()}));
  while(pending.length){
    const corrections=new Map();
    for(const item of pending){
      const {row,id,sourceRow,visited}=item;
      if (visited.has(id) || visited.size >= 8) { unavailable(row); continue; }
      const { archive, bySource, correctionRefs } = await load(id);
      if (archive?.source_type === 'administrative_policy_correction') {
        if (!correctionRefs || !uuid(id)) { unavailable(row); continue; }
        const candidates=correctionRefs.get(sourceRow)||[];
        if (!candidates.length || candidates.length > 128) { unavailable(row); continue; }
        if(!corrections.has(id))corrections.set(id,[]);
        corrections.get(id).push({...item,candidates});
        continue;
      }
      if (!archive?.headers || !archive?.rows) continue;
      const original = bySource.get(sourceRow); let kind;
      try { kind = attendanceClass(original?.class); } catch { /* Missing/unsupported source never becomes attendance. */ }
      if (!original || storeKey(original.employee_code) !== row.employee_code || storeKey(original.store_code) !== storeKey(row.store_code_snapshot)
        || original.attendance_date !== row.attendance_date || kind !== row.class || String(original.original_status) !== row.original_status || !Array.isArray(original.raw_cells)) {
        unavailable(row); continue;
      }
      recovered.set(row, { time_source: attendanceTimeSource(archive.headers, original.raw_cells, original.raw_formulas || {}) });
    }
    pending=[];
    for(const [id,items] of corrections){
      // Each ID is unique in the historical table; the bounded IN read can
      // return at most 100 rows. Preserve every former per-row identity check
      // before accepting a source, and do not return any historical record.
      const ids=[...new Set(items.flatMap(i=>i.candidates.map(ref=>ref.original_attendance_id)))];
      const byId=new Map();
      for(let offset=0;offset<ids.length;offset+=100){
        const batch=ids.slice(offset,offset+100);
        const result=await client.from('retail_employee_daily_attendance')
          .select('id,employee_code,retail_store_id,store_code_snapshot,attendance_date,class,original_status,source_row,batch_id,superseded_at,superseded_by_batch')
          .eq('superseded_by_batch',id).in('id',batch);
        if(result.error)throw result.error;
        for(const h of result.data||[]){
          if(!batch.includes(h.id))continue;
          // Ambiguous duplicate results never authorize a historical identity.
          byId.set(h.id,byId.has(h.id)?null:h);
        }
      }
      for(const {row,candidates,visited} of items){
        const matches=[...new Set(candidates.map(ref=>ref.original_attendance_id))].map(key=>byId.get(key))
          .filter(h=>h&&h.superseded_at&&h.superseded_by_batch===id&&identity(h)===identity(row)
            && candidates.some(ref=>ref.original_attendance_id===h.id&&ref.original_batch_id===h.batch_id&&ref.original_source_row===h.source_row));
        if(matches.length!==1){unavailable(row);continue;}
        pending.push({row,id:matches[0].batch_id,sourceRow:matches[0].source_row,visited:new Set([...visited,id])});
      }
    }
  }
  return rows.map(row => recovered.has(row) ? { ...row, ...recovered.get(row) } : row);
}
