import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { attendanceAccess, commitRetailAttendance, validateAttendanceRows } from '../services/retailAttendanceService.js';
import { decodeAttendanceSource, encodeAttendanceSource } from '../services/retailAttendancePreviewAudit.js';
import { isGoodsReceiving, storeKey } from '../shared/retailAttendance.js';

const december = value => /^2026-12-\d{2}$/.test(String(value));
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const rowKey = row => JSON.stringify([storeKey(row.employee_code),storeKey(row.store_code),row.attendance_date]);

export async function decemberGoodsReceivingPlan(batches, stores) {
  const candidates = [], evidence = [], seen = new Set();
  for(const batch of batches.toSorted((a,b)=>a.id.localeCompare(b.id))){
    if(batch.kind!=='attendance'||batch.status!=='committed')throw Error('Select committed attendance archives only.');
    const source=await decodeAttendanceSource(batch.raw_source);
    if(!Array.isArray(source?.rows)||!Array.isArray(source?.excluded)||!Array.isArray(source?.headers))throw Error('Archive is incomplete.');
    const exclusions = new Map(source.excluded.filter(r=>december(r.attendance_date)&&isGoodsReceiving(r.original_class)).map(r=>[r.source_row,r]));
    for(const row of source.rows){
      const match=exclusions.get(row.source_row);
      if(!match)continue;
      if(!isGoodsReceiving(row.class)||rowKey(row)!==rowKey(match))throw Error('Excluded row identity changed.');
      exclusions.delete(row.source_row);
      const key=rowKey(row);
      if(seen.has(key))throw Error('Duplicate employee/site/day across archives. Review the source before proceeding.');
      seen.add(key);
      // Use a new row number in the recovery batch without changing the original archive.
      const source_row=candidates.length+2;
      candidates.push({...row,source_row});
      evidence.push({source_row,original_batch:batch.id,original_checksum:batch.checksum,original_row:row.source_row,headers:source.headers});
    }
    if(exclusions.size)throw Error('An excluded December row is missing from its archive.');
  }
  const {valid,rejected,excluded}=validateAttendanceRows(candidates,stores);
  if(!valid.length||rejected.length||excluded.length)throw Error(`Review required: ${valid.length} valid, ${rejected.length} rejected, ${excluded.length} excluded.`);
  return {valid,candidates,evidence,checksum:digest({valid,evidence})};
}

const query = async request => {
  const { data,error } = await request;
  if(error)throw Error(error.code||'Database request failed');
  return data;
};

async function main(){
  const args=process.argv.slice(2), apply=args[0]==='--apply';
  const reviewed=apply?args[1]:null, ids=apply?args.slice(2):args;
  const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  if(!ids.length||ids.length>30||new Set(ids).size!==ids.length||ids.some(id=>!uuid.test(id))||(apply&&!/^[0-9a-f]{64}$/.test(reviewed??'')))
    throw Error('Pass exact archive UUIDs. To apply a reviewed plan, use --apply <dry-run checksum> <archive IDs>.');
  const {SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY,QPMS_ATTENDANCE_ADMIN_ID}=process.env;
  if(!SUPABASE_URL||!SUPABASE_SERVICE_ROLE_KEY||!uuid.test(QPMS_ATTENDANCE_ADMIN_ID??''))throw Error('Configure the approved database and attendance admin environment.');
  const client=createClient(SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY,{auth:{autoRefreshToken:false,persistSession:false}});
  const actor=await query(client.from('profiles').select('id,role,designation,department,is_active,status').eq('id',QPMS_ATTENDANCE_ADMIN_ID).single());
  attendanceAccess(actor,true);
  if(actor.is_active!==true)throw Error('An active attendance administrator is required.');
  // Verify the subclass migration exists without exposing employee records.
  await query(client.from('retail_employee_daily_attendance').select('attendance_subclass').limit(0));
  const batches=[];
  for(const id of ids)batches.push(await query(client.from('retail_attendance_uploads').select('id,kind,status,checksum,raw_source').eq('id',id).single()));
  const stores=[];
  for(let offset=0;offset<10000;offset+=500){
    const page=await query(client.from('reliance_retail_store_master').select('id,store_code').order('id').range(offset,offset+499));
    stores.push(...page);
    if(page.length<500)break;
    if(offset===9500)throw Error('Store scope incomplete.');
  }
  const plan=await decemberGoodsReceivingPlan(batches,stores);
  if(apply&&reviewed!==plan.checksum)throw Error('Archive, store or plan changed after review. Run dry-run again.');
  const previous=await query(client.from('retail_attendance_uploads').select('id,status,uploaded_by,validation_summary').eq('kind','attendance').eq('checksum',plan.checksum).maybeSingle());
  if(previous?.status==='committed'){
    console.log(JSON.stringify({alreadyCommitted:true,batchId:previous.id}));
    return;
  }
  const snapshot=await query(client.rpc('rpc_retail_attendance_conflict_snapshot',{p_rows:plan.valid}));
  if(snapshot?.count!==0||!Array.isArray(snapshot.records)||snapshot.records.length)throw Error('Existing employee/day records found or conflict check incomplete. No rows replaced.');
  console.log(JSON.stringify({dryRun:!apply,candidates:plan.valid.length,credit:plan.valid.reduce((sum,r)=>sum+r.credit,0),checksum:plan.checksum}));
  if(!apply)return;
  if(previous&&previous.uploaded_by!==actor.id)throw Error('A different operator owns the existing recovery preview.');
  const dates=plan.valid.map(row=>row.attendance_date).sort();
  const previewKey=previous?.validation_summary?.preview_key||randomUUID();
  const archiveRows=plan.candidates;
  const exactSources=plan.evidence;
  // Keep the source headings for punch-time reconstruction even when archives used different column orders.
  const headers=[...new Set(exactSources.flatMap(source=>source.headers))];
  const aligned=archiveRows.map((row,i)=>{
    const sourceHeaders=exactSources[i].headers;
    const index=header=>sourceHeaders.indexOf(header);
    return {...row,raw_cells:headers.map(header=>row.raw_cells?.[index(header)]??''),
      raw_formulas:Object.fromEntries(headers.flatMap((header,column)=>row.raw_formulas?.[index(header)]==null?[]:[[column,row.raw_formulas[index(header)]]]))};
  });
  const rawSource=await encodeAttendanceSource({sheet:'December Goods Receiving recovery',headers,rows:aligned,original_sources:exactSources});
  const batch=previous||await query(client.from('retail_attendance_uploads').insert({
    kind:'attendance',filename:'December-2026-Goods-Receiving-recovery.xlsx',checksum:plan.checksum,uploaded_by:actor.id,
    date_from:dates[0],date_to:dates.at(-1),total_rows:plan.valid.length,valid_rows:plan.valid.length,rejected_rows:0,
    validation_summary:{preview_key:previewKey,valid_rows:plan.valid.length,excluded_rows:0,dates:[...new Set(dates)],class_counts:{'Goods Receiving':plan.valid.length}},
    payload:plan.valid,expected_ids:[],raw_source:rawSource
  }).select('id').single());
  const id=await commitRetailAttendance(client,actor,{id:batch.id,preview_key:previewKey,replace:false,
    reason:'Recover December Goods Receiving from original committed attendance archive'});
  const saved=await query(client.from('retail_employee_daily_attendance').select('class,attendance_subclass,credit').eq('batch_id',id).is('superseded_at',null));
  if(saved.length!==plan.valid.length||saved.some(r=>r.class!=='HK'||r.attendance_subclass!=='GOODS_RECEIVING')||
     saved.reduce((n,r)=>n+Number(r.credit),0)!==plan.valid.reduce((n,r)=>n+r.credit,0))
    throw Error('Recovery was submitted, but its final receipt does not match. Investigate before retrying.');
  console.log(JSON.stringify({committed:true,batchId:id,rows:saved.length}));
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)main().catch(error=>{
  console.error(error.message);process.exitCode=1;
});
