import {createHash} from 'node:crypto';
import XLSX from 'xlsx';
import {indiaToday,validDate} from '../shared/retailAttendance.js';
import {isInitialRetailAdmin} from './retailInitialAdminAccess.js';

const fail=(statusCode,message)=>Object.assign(new Error(message),{statusCode});
const clean=v=>String(v??'').trim();
const upper=v=>clean(v).toUpperCase().replace(/\s+/g,' ');
const regions={
 'TN':'TN','TAMIL NADU':'TN','ROTN':'TN','PY':'TN','PUDUCHERRY':'TN','PONDICHERRY':'TN',
 'KA':'KN','KN':'KN','KARNATAKA':'KN','KARNATAKA-1':'KN','KARNATAKA-2':'KN',
 'KL':'KL','KERALA':'KL','TG':'TG','TS':'TG','TELANGANA':'TG','TELANGANA-1':'TG','TELANGANA-2':'TG',
 'AP-1':'AP-1','ANDHRA PRADESH-1':'AP-1','AP-2':'AP-2','ANDHRA PRADESH-2':'AP-2'
};
const pending=new Set(['DEFAULT','PENDING','ASSIGNED','ACCEPTED','PENDING_FOR_AUDIT','IN_PROGRESS','NOT STARTED','NOT_STARTED']);
const headerKey=v=>upper(v).replace(/[^A-Z0-9]/g,'');
export const MAINTENANCE_IMPORT_MAX_BYTES=12*1024*1024;
export function parseClientMaintenance(bytes,filename,month,asOf,today=indiaToday()){
 if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAINTENANCE_IMPORT_MAX_BYTES||! /\.(xlsx|xlsb|xls)$/i.test(filename)||filename.length>240)
  throw fail(400,'Select a client Excel (.xlsx, .xlsb or .xls) up to 12 MB.');
 try {validDate(asOf);validDate(month+'-01');}catch{throw fail(400,'Select a valid month and report date.');}
 if(asOf.slice(0,7)!==month||asOf>today)throw fail(400,'Report date must be within the selected month and not in the future.');
 let workbook,sheets;
 try{
  const names=XLSX.read(bytes,{type:'buffer',bookSheets:true}).SheetNames;
  const detail=names.find(n=>upper(n)==='TICKET DETAILS');
  sheets=detail?[detail]:names.filter(n=>['CM','PM'].includes(upper(n)));
  if(!sheets.length)throw Error('missing');
  workbook=XLSX.read(bytes,{type:'buffer',sheets,sheetRows:120002,cellFormula:false,cellHTML:false});
 }catch{throw fail(400,'The Excel must contain a Ticket Details, CM or PM detail sheet.');}
 const groups=new Map(),excluded=new Map();let otherVendors=0,matched=0,repeatedIds=0,totalRows=0;
 const ids=new Set(),required=['VENDOR','STATE','STOREID','TASKNAME','COMPLETIONSTATUS','WORKORDERSTARTTIME'];
 for(const sheetName of sheets){
 const sheet=workbook.Sheets[sheetName];if(!sheet)throw fail(400,'The Excel detail sheet is unavailable.');
 const raw=XLSX.utils.sheet_to_json(sheet,{header:1,defval:'',raw:true,blankrows:false});
 totalRows+=raw.length-1;
 if(raw.length<2||totalRows>120000)throw fail(400,'The detail sheet is empty or the workbook exceeds 120,000 rows.');
 const headers=raw.shift().map(headerKey);
 if(required.some(h=>headers.filter(v=>v===h).length!==1))throw fail(400,'Required columns missing or duplicated: Vendor, State, Store ID, Task Name, Completion Status, Work Order Start Time.');
 const idx=Object.fromEntries(headers.map((h,i)=>[h,i]));
 for(const [i,row] of raw.entries()){
  if(upper(row[idx.VENDOR])!=='QPMS'){otherVendors++;continue;}
  const state=regions[upper(row[idx.STATE]).replace(/\s*-\s*/g,'-')];
  if(!state){const label=upper(row[idx.STATE])||'(blank)';excluded.set(label,(excluded.get(label)||0)+1);continue;}
  const kind=upper(row[idx.TASKNAME]).match(/^(CM|PM)(?=[_\s-])/)?.[1];
  if(!kind||(sheets.length>1&&kind!==upper(sheetName)))throw fail(400,`Unknown CM/PM task name on Excel row ${i+2}.`);
  const rawDate=row[idx.WORKORDERSTARTTIME];let date=clean(rawDate).match(/^(\d{2})[-/](\d{2})[-/](\d{4})(?:\s|$)/);
  let start=date?`${date[3]}-${date[2]}-${date[1]}`:clean(rawDate).match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if(typeof rawDate==='number'){const d=XLSX.SSF.parse_date_code(rawDate);if(d)start=`${d.y}-${String(d.m).padStart(2,'0')}-${String(d.d).padStart(2,'0')}`;}
  try{validDate(start);}catch{throw fail(400,`Invalid work order start date on Excel row ${i+2}.`);}
  if(start.slice(0,7)!==month||start>asOf)throw fail(400,`Excel row ${i+2} is outside the selected month/report date.`);
  const status=upper(row[idx.COMPLETIONSTATUS]),status2=upper(row[idx.STATUS2]);
  if(status!=='COMPLETED'&&!pending.has(status))throw fail(400,`Unknown completion status on Excel row ${i+2}.`);
  if(status2&&(status2!=='COMPLETED'&&!pending.has(status2)||(status2==='COMPLETED')!==(status==='COMPLETED')))
   throw fail(400,`Conflicting completion status on Excel row ${i+2}.`);
  const store=upper(row[idx.STOREID]);if(!store)throw fail(400,`Missing Store ID on Excel row ${i+2}.`);
  const id=clean(row[idx.SRNO]);if(id){if(ids.has(id))repeatedIds++;ids.add(id);}
  const key=state+':'+kind,group=groups.get(key)||{reporting_state:state,kind,completed_tasks:0,pending_tasks:0,total_tasks:0,stores:new Set()};
  group.total_tasks++;group[status==='COMPLETED'?'completed_tasks':'pending_tasks']++;group.stores.add(store);groups.set(key,group);matched++;
 }
 }
 if(!matched)throw fail(400,'No QPMS CM/PM tasks for the six reporting states were found.');
 const rows=[...groups.values()].map(({stores,...r})=>({...r,distinct_stores:stores.size,reported_percentage:Math.round(r.completed_tasks*10000/r.total_tasks)/100})).sort((a,b)=>(a.reporting_state+':'+a.kind).localeCompare(b.reporting_state+':'+b.kind));
 return {filename,month,as_of:asOf,sha256:createHash('sha256').update(bytes).digest('hex'),rows,sheets,matched,other_vendors:otherVendors,excluded_states:[...excluded].map(([state,count])=>({state,count})),repeated_ids:repeatedIds};
}
export async function importClientMaintenance(client,req,confirm=false){
 if(!isInitialRetailAdmin(req.profile,req.authUser)||!req.authUser?.id)throw fail(403,'The existing QPMS Admin account is required.');
 let filename;try{filename=decodeURIComponent(req.get('x-file-name')||'');}catch{throw fail(400,'Invalid filename.');}
 const preview=parseClientMaintenance(req.body,filename,req.query.month,req.query.as_of);
 if(!confirm){
  const {data,error}=await client.from('retail_maintenance_reported_status').select('reporting_state,kind,reported_on,completed_tasks,pending_tasks,total_tasks,source_sha256').gte('reported_on',preview.month+'-01').lte('reported_on',preview.as_of).order('reported_on',{ascending:false}).limit(400);
  if(error)throw fail(503,'Existing report counts unavailable.');
  const current=preview.rows.map(r=>({reporting_state:r.reporting_state,kind:r.kind,previous:data.find(p=>p.reporting_state===r.reporting_state&&p.kind===r.kind)||null}));
  return {...preview,current};
 }
 // Never trust client-supplied counts. Reparse the exact approved workbook.
 if(req.get('x-preview-sha256')!==preview.sha256)throw fail(409,'The workbook changed. Preview it again.');
 let expected;try{expected=JSON.parse(decodeURIComponent(req.get('x-preview-current')||''));if(!Array.isArray(expected)||expected.length!==preview.rows.length)throw Error('invalid');}catch{throw fail(400,'Fresh preview required.');}
 const {data,error}=await client.rpc('rpc_import_retail_client_maintenance',{p_actor:req.profile.id,p_month:preview.month+'-01',p_as_of:preview.as_of,p_sha:preview.sha256,p_filename:preview.filename,p_rows:preview.rows,p_expected:expected,p_evidence:{matched:preview.matched,other_vendors:preview.other_vendors,excluded_states:preview.excluded_states,repeated_ids:preview.repeated_ids}});
 if(error){if(error.code==='42501')throw fail(403,'Import access denied.');if(error.code==='23505'||error.code==='40001')throw fail(409,'A more recent or duplicate import exists. Refresh and preview again.');throw fail(503,'Import could not be confirmed. Refresh before retrying.');}
 return {preview,receipt:data};
}
