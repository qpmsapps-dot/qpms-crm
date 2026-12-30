import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {loadCleaningExport,collectCleaningExport,cleaningExportFilename,cleaningExportMonth,webpDimensions,indiaMonth} from '../src/utils/deepCleaningExport.js';
import {buildCleaningWorkbook,buildCleaningPresentation} from '../src/utils/deepCleaningExportFiles.js';

const store={id:'store-1',store_code:'0012',store_name:'SYNTHETIC TEST STORE',state:'Tamil Nadu'};
const row=(id='synthetic-cleaning-1',extra={})=>({id,store,status:'submitted',deep_cleaning_date:'2026-11-14',submitted_at:'2026-11-14T10:00:00Z',fo_name:'Synthetic FO',submitted_by_employee_code:'0007',...extra});
const range={from:'2026-11-01',to:'2026-11-30'};
const uploads=['before','after','checklist'].map((type,i)=>({id:'synthetic-evidence-'+i,type,name:'SYNTHETIC_'+type+(i===2?'.pdf':'.png'),mime_type:i===2?'application/pdf':'image/png',url:'https://example.invalid/private?token=NEVER_RETAIN'}));
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0L0AAAAASUVORK5CYII=';
const readPhoto=async()=>({data:png,bytes:68,width:1,height:1});
function fixture(rows=[row()]){const calls=[];return {calls,request:async c=>{calls.push(c);assert.equal(c.method,undefined);return {data:c.url.endsWith('/evidence')?{uploads}:{report:{...range,submissions:rows,stores:[store],schedules:null}}};}};}

test('India default month uses Asia/Kolkata',()=>assert.equal(indiaMonth(new Date('2026-10-31T20:00:00Z')),'2026-11'));
test('fresh monthly report preserves state/store/status/search and filters actual cleaning dates',async()=>{
  const f=fixture([row(),row('duplicate'),row('outside',{deep_cleaning_date:'2026-10-31'}),row('draft',{status:'draft'}),row('historical',{source_kind:'IFMS_EXCEL'}),row()]);
  const loaded=await loadCleaningExport({request:f.request,month:'2026-11',filter:{state:'TN',store:'store-1',status:'submitted',query:'Synthetic FO'}});
  assert.deepEqual(f.calls[0].params,{...range,state:'TN',store:'store-1'});assert.deepEqual(loaded.rows.map(r=>r.id),['synthetic-cleaning-1','duplicate']);
  assert.equal((await loadCleaningExport({request:f.request,month:'2026-11',filter:{query:'no-match'}})).rows.length,0);
});
test('incomplete reports, unresolved identities and stale individual records fail closed',async()=>{
  for(const report of [{...range,submissions:[]},{...range,submissions:[],stores:[],complete:false},{...range,submissions:[row('x',{store:{...store,id:'wrong'}})],stores:[store],schedules:null}])await assert.rejects(loadCleaningExport({request:async()=>({data:{report}}),month:'2026-11'}),/incomplete|identity/);
  await assert.rejects(loadCleaningExport({request:fixture().request,month:'2026-11',row:row('missing')}),/no longer available/);
  await assert.rejects(loadCleaningExport({request:fixture().request,month:'2026-11',row:row(undefined,{deep_cleaning_date:'2026-11-13'})}),/no longer available/);
});
test('report authorization failure prevents all evidence access',async()=>{
  let calls=0;await assert.rejects(loadCleaningExport({request:async()=>{calls++;throw Object.assign(Error('Denied'),{response:{status:403}});},month:'2026-11'}),/Denied/);assert.equal(calls,1);
});
test('confirmed evidence is deduplicated, paired labels retained, signed URLs never retained',async()=>{
  const f=fixture();const data=await collectCleaningExport({rows:[row(),row()],params:range,request:async c=>{f.calls.push(c);return {data:{uploads:[...uploads,uploads[0]]}};},photos:true,readPhoto});
  assert.equal(data.records.length,1);assert.equal(data.records[0].evidence.length,3);assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0].params,range);
  assert.deepEqual(data.records[0].evidence.filter(e=>e.image).map(e=>e.type),['before','after']);assert.equal(JSON.stringify(data).includes('NEVER_RETAIN'),false);assert.equal(data.warnings.length,0);
});
test('Excel authorizes manifest without downloading images',async()=>{
  const data=await collectCleaningExport({rows:[row()],params:range,request:fixture().request,readPhoto:()=>{throw Error('Unexpected download');}});
  assert.equal(data.records[0].evidence.length,3);assert.ok(data.records[0].evidence.every(e=>!e.image));
});
test('Associated historical photographs are included without inflating actual-period report totals',async()=>{
 const historical=row('historical',{deep_cleaning_date:'2026-10-31',linked_only:true});
 const plan={id:'plan',store,scheduled_date:'2026-11-01',display_status:'Completed',submission_ids:['historical'],completion:{actual_date:'2026-10-31',submitted_at:'2026-11-02T10:00:00Z'}};
 const request=async config=>({data:config.url.endsWith('/evidence')?{uploads}:{report:{...range,stores:[store],submissions:[historical],schedules:[plan]}}});
 const loaded=await loadCleaningExport({request,month:'2026-11'});assert.equal(loaded.rows.length,0);assert.equal(loaded.linkedRows.length,1);
 const data=await collectCleaningExport({...loaded,request,photos:true,readPhoto});assert.equal(data.records.length,0);assert.equal(data.linkedRecords.length,1);assert.equal(data.linkedRecords[0].date,'2026-10-31');assert.equal(data.linkedRecords[0].scheduledDate,'2026-11-01');
 const book=await buildCleaningWorkbook(data,{title:'SYNTHETIC',scope:'Test'});assert.equal(book.getWorksheet('State performance').getCell('E2').value,0);assert.equal(book.getWorksheet('State performance').getCell('C2').value,1);
 assert.match(book.getWorksheet('Submissions').getCell('M2').value,/Associated historical/);
 const ppt=await buildCleaningPresentation(data,{title:'SYNTHETIC',scope:'Test'}),zip=await JSZip.loadAsync(await ppt.write({outputType:'nodebuffer'}));assert.ok(Object.keys(zip.files).some(p=>p.startsWith('ppt/media/')));assert.equal(JSON.stringify(data).includes('NEVER_RETAIN'),false);
});
test('evidence denied, absent, malformed URLs and failed downloads are explicit partial warnings',async()=>{
  for(const request of [async()=>{throw Object.assign(Error('Denied'),{response:{status:403}});},async()=>({data:{uploads:[]}}),async()=>({data:{uploads:[{...uploads[0],url:'http://example.invalid'}]}}),fixture().request]) {
    const data=await collectCleaningExport({rows:[row()],params:range,request,photos:true,readPhoto:async()=>{throw Error('Contains private URL? token=SECRET');}});
    assert.ok(data.warnings.length);assert.ok(data.warnings.some(w=>w.includes('BEFORE')));assert.equal(JSON.stringify(data).includes('SECRET'),false);assert.equal(data.records[0].evidence.filter(e=>e.image).length,0);
  }
});
test('export budgets fail explicitly rather than silently truncate records or evidence',async()=>{
  await assert.rejects(collectCleaningExport({rows:Array.from({length:501},(_,i)=>row(String(i))),request:fixture().request}),/500/);
  await assert.rejects(collectCleaningExport({rows:[row()],request:async()=>({data:{uploads:Array.from({length:2001},(_,i)=>({...uploads[0],id:String(i)}))}})}),/Too many evidence/);
});
test('missing FO/timestamps stay Not recorded; empty months generate honest reports',async()=>{
  const data=await collectCleaningExport({rows:[row('missing',{fo_name:undefined,submitted_by_employee_code:undefined,submitted_at:undefined})],request:fixture().request});
  const book=await buildCleaningWorkbook(data,{title:'SYNTHETIC',scope:'Test'});assert.equal(book.getWorksheet('Submissions').getCell('F2').value,'Not recorded');assert.equal(book.getWorksheet('Submissions').getCell('I2').value,'Not recorded');
  const empty=await collectCleaningExport({rows:[],request:()=>{throw Error('No requests expected');}});assert.match(empty.warnings[0],/No submitted/);assert.ok(await buildCleaningPresentation(empty,{title:'SYNTHETIC empty month',scope:'Test'}));
});
test('WebP dimensions are parsed before decoding, malformed files rejected',()=>{
  const b=new Uint8Array(30);b.set(Buffer.from('RIFF'),0);b.set(Buffer.from('WEBPVP8X'),8);b[24]=99;b[27]=49;assert.deepEqual(webpDimensions(b),{width:100,height:50});assert.throws(()=>webpDimensions(new Uint8Array(10)),/Invalid/);
});
test('existing legacy schedule/work Excel export remains byte-for-byte intact',()=>{
  const file='src/pages/reliance-retail/RetailScopedDeepCleaning.jsx';const original=execFileSync('git',['-c',`safe.directory=${process.cwd()}`,'show',`ffcdf2718582d25a8d4b11530fc84fe474af9850:${file}`],{encoding:'utf8'}).replaceAll('\r\n','\n');
  const current=readFileSync(file,'utf8').replaceAll('\r\n','\n');
  const legacyExport=source=>source.slice(source.indexOf('  async function exportReport()'),source.indexOf('  return <section',source.indexOf('  async function exportReport()')));
  assert.ok(legacyExport(original).length>500);assert.equal(legacyExport(current),legacyExport(original));
});
test('individual and monthly XLSX/PPTX are genuine packages with correct typed data and no signed links',async()=>{
  const out=process.env.CLEANING_EXPORT_OUTPUT_DIR||path.join(os.tmpdir(),'qpms-cleaning-export-validation');await mkdir(out,{recursive:true});
  const data=await collectCleaningExport({rows:[row()],params:range,request:fixture().request,photos:true,readPhoto});
  for(const mode of ['individual','monthly']) {
    const options={title:`SYNTHETIC TEST - ${mode} Deep Cleaning`,scope:'SYNTHETIC fixtures only | November 2026'};
    const book=await buildCleaningWorkbook(data,options),bytes=await book.xlsx.writeBuffer();await writeFile(path.join(out,`SYNTHETIC_${mode}.xlsx`),bytes);
    const reopened=new ExcelJS.Workbook();await reopened.xlsx.load(bytes);assert.equal(reopened.worksheets.length,7);assert.equal(reopened.getWorksheet('Submissions').getCell('C2').value,'0012');assert.ok(reopened.getWorksheet('Submissions').getCell('E2').value instanceof Date);assert.equal(reopened.getWorksheet('Submissions').getCell('J2').value,3);
    const deck=await buildCleaningPresentation(data,options),ppt=await deck.write({outputType:'nodebuffer'});await writeFile(path.join(out,`SYNTHETIC_${mode}.pptx`),ppt);
    for(const packageBytes of [bytes,ppt]){const zip=await JSZip.loadAsync(packageBytes);const xml=(await Promise.all(Object.keys(zip.files).filter(p=>p.endsWith('.xml')||p.endsWith('.rels')).map(p=>zip.file(p).async('string')))).join('\n');assert.equal(xml.includes('NEVER_RETAIN'),false);assert.equal(xml.includes('https://example.invalid'),false);assert.ok(xml.includes('0012'));}
    const zip=await JSZip.loadAsync(ppt);assert.ok(Object.keys(zip.files).some(p=>p.startsWith('ppt/media/')));const slides=(await Promise.all(Object.keys(zip.files).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).map(p=>zip.file(p).async('string')))).join('');assert.ok(slides.includes('BEFORE'));assert.ok(slides.includes('AFTER'));assert.equal(slides.includes('SYNTHETIC_checklist.pdf'),false);const notes=(await Promise.all(Object.keys(zip.files).filter(p=>/^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(p)).map(p=>zip.file(p).async('string')))).join('');assert.ok(notes.includes('SYNTHETIC_checklist.pdf'));
  }
  assert.match(cleaningExportFilename({format:'xlsx',month:'2026-11',range}),/2026-11.xlsx$/);
});

test('PPT is photo-only with one comparison per slide and Garamond, including missing sides',async()=>{
 const data=await collectCleaningExport({rows:[row()],params:range,request:fixture().request,photos:true,readPhoto});
 const record=data.records[0];const before=record.evidence.find(e=>e.type==='before');
 record.evidence.push({...before,id:'extra-before'});
 const deck=await buildCleaningPresentation(data,{title:'Private test title',scope:'November 2026'});
 const zip=await JSZip.loadAsync(await deck.write({outputType:'nodebuffer'}));
 const names=Object.keys(zip.files).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).sort();
 assert.equal(names.length,2);
 const slides=await Promise.all(names.map(p=>zip.file(p).async('string')));
 for(const xml of slides){
  for(const label of ['DEEP CLEANING','Store Code: 0012','Store Name:','BEFORE','AFTER','Garamond'])assert.ok(xml.includes(label),label);
  for(const label of ['Reliance Retail','myQPMS','QPMS','2026-11','Synthetic FO','Supporting evidence','State-wise','Private test title'])assert.equal(xml.includes(label),false,label);
 }
 assert.equal((slides[0].match(/<p:pic>/g)||[]).length,2);
 assert.equal((slides[1].match(/<p:pic>/g)||[]).length,1);
 assert.ok(slides[1].includes('No image recorded'));
 const empty=await buildCleaningPresentation({records:[],warnings:['No records']});
 const emptyZip=await JSZip.loadAsync(await empty.write({outputType:'nodebuffer'}));
 assert.equal(Object.keys(emptyZip.files).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).length,1);
});

test('export name uses month only when the visible KPI window covers that full month',()=>{
 assert.equal(cleaningExportMonth(range),'2026-11');
 assert.equal(cleaningExportMonth({from:'2026-11-01',to:'2026-11-23'}),null);
 assert.equal(cleaningExportMonth({from:'2026-11-01',to:'2026-12-03'}),null);
 assert.equal(cleaningExportFilename({format:'pptx',range:{from:'2026-11-01',to:'2026-11-23'}}),'myQPMS_Deep_Cleaning_2026-11-01_2026-11-23.pptx');
});

test('a single submission can still export when the monthly list exceeds its batch limit',async()=>{
 const rows=Array.from({length:501},(_,i)=>row('large-selection-'+i));
 const f=fixture(rows);
 await assert.rejects(loadCleaningExport({request:f.request,...range}),/500/);
 const selected=await loadCleaningExport({request:f.request,...range,row:rows[500]});
 assert.deepEqual(selected.rows.map(record=>record.id),['large-selection-500']);
});

test('multi-record export batches authorization and preserves per-record warnings without signed links',async()=>{
 const records=Array.from({length:25},(_,i)=>row('batch-'+i));
 let calls=0;
 const result=await collectCleaningExport({rows:records,params:range,request:async config=>{
  calls++;assert.ok(config.url.endsWith('/evidence-batch'));
  return {data:{records:config.params.ids.split(',').map((id,i)=>i===1?{id,status:403}:{id,status:200,uploads})}};
 }});
 assert.equal(calls,1);assert.equal(result.records.length,25);assert.match(result.records[1].evidenceStatus,/denied/);assert.equal(result.records[0].evidence.length,uploads.length);assert.equal(JSON.stringify(result).includes('NEVER_RETAIN'),false);
});

test('Monthly Excel counts actual-period reports even without a schedule match',async()=>{
  const record=i=>({id:String(i),state:'KL',storeCode:'A',status:'submitted',evidence:[]});
  const records=Array.from({length:18},(_,i)=>record(i));
  const plans=Array.from({length:57},(_,i)=>({state:'KL',status:i<9?'Completed':'Scheduled',submissionIds:i<9?[String(i)]:[]}));
  plans.push({state:'KL',status:'Cancelled',submissionIds:[]});
  const options={title:'Cleaning',scope:'December',monthly:true};
  const book=await buildCleaningWorkbook({records,plans,linkedRecords:[record(99)],warnings:[]},options);
  const saved=new ExcelJS.Workbook();
  await saved.xlsx.load(await book.xlsx.writeBuffer());
  const summary=saved.getWorksheet('Summary');
  assert.deepEqual(['B3','B4','B5'].map(key=>summary.getCell(key).value),[57,18,18/57]);
  assert.equal(summary.getCell('B5').numFmt,'0.00%');
  assert.deepEqual(saved.getWorksheet('State performance').getRow(2).values.slice(1),['KL',57,18,18/57]);
  assert.equal(saved.getWorksheet('Submissions').rowCount,20);
  for(const empty of [null,[]]){
    const noPlan=await buildCleaningWorkbook({records,plans:empty,warnings:[]},options);
    assert.equal(noPlan.getWorksheet('Summary').getCell('B5').value,'N/A');
  }
});
