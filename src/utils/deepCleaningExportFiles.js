import {notRecorded} from './trainingExport.js';
import {containTrainingPhoto} from './trainingExportFiles.js';

const text=value=>String(notRecorded(value));
const date=value=>value&&!Number.isNaN(Date.parse(value))?new Date(value):'Not recorded';
export function cleaningExportTotals(records,key) {
  const groups=new Map();
  for(const r of records){const id=key==='state'?text(r.state):[r.state,r.storeCode,r.storeName].join('|');const g=groups.get(id)||{state:text(r.state),storeCode:text(r.storeCode),storeName:text(r.storeName),count:0};g.count++;groups.set(id,g);}
  return [...groups.values()].sort((a,b)=>a.state.localeCompare(b.state)||a.storeCode.localeCompare(b.storeCode));
}
export function cleaningScheduleTotals(data){
 const states=new Map();
 for(const r of data.records)if(!states.has(text(r.state)))states.set(text(r.state),{state:text(r.state),scheduled:data.plans?0:'N/A',done:data.plans?0:'N/A',pending:data.plans?0:'N/A',reports:0});
 for(const p of data.plans||[]){
  const state=text(p.state);if(!states.has(state))states.set(state,{state,scheduled:0,done:0,pending:0,reports:0});
  const row=states.get(state);if(p.status!=='Cancelled')row.scheduled++;if(p.status==='Completed'&&p.submissionIds.length)row.done++;if(p.status==='Scheduled')row.pending++;
 }
 for(const r of data.records)states.get(text(r.state)).reports++;
 return [...states.values()].sort((a,b)=>a.state.localeCompare(b.state));
}
export async function buildCleaningWorkbook(data,{title,scope,monthly=false}) {
  const {default:ExcelJS}=await import('exceljs'),book=new ExcelJS.Workbook();book.creator='myQPMS';book.title=title;
  const sheet=(name,headers,rows)=>{
    const s=book.addWorksheet(name);s.addRow(headers);s.addRows(rows);s.views=[{state:'frozen',ySplit:1}];s.autoFilter={from:{row:1,column:1},to:{row:Math.max(1,s.rowCount),column:headers.length}};
    s.columns.forEach((c,i)=>{c.width=headers[i].includes('ID')?38:headers[i].includes('Reference')||headers[i].includes('Warning')?55:27;});
    s.eachRow((r,index)=>{r.alignment={vertical:'top',wrapText:true};r.height=42;if(index===1){r.font={bold:true,color:{argb:'FFFFFFFF'}};r.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF185AA6'}};}else r.eachCell(c=>{if(c.value instanceof Date)c.numFmt=headers[c.col-1].includes('Timestamp')?'yyyy-mm-dd hh:mm:ss "UTC"':'yyyy-mm-dd';});});
    s.pageSetup={orientation:'landscape',fitToPage:true,fitToWidth:1,fitToHeight:0,printTitlesRow:'1:1'};return s;
  };
  const totals=cleaningScheduleTotals(data);
  const rate=(completed,scheduled)=>scheduled>0?completed/scheduled:'N/A';
  if(monthly){
    const scheduled=data.plans?totals.reduce((sum,r)=>sum+r.scheduled,0):'N/A';
    const completed=data.records.length;
    const summary=sheet('Summary',['Metric','Value'],[
      [title,scope],['Scheduled',scheduled],['Completed',completed],['Completion',rate(completed,scheduled)],
      ['Counting rule','All reports for the selected cleaning dates count, including repeat and off-schedule reports.'],
      ['Evidence note','Open myQPMS to access evidence.']
    ]);
    summary.getColumn(2).width=60;
    summary.getCell('B5').numFmt='0.00%';
  }else{
    sheet('Summary',['Metric / State','Submitted records / Value'],[[title,scope],['Persisted submitted records',data.records.length],['Schedules',data.plans?.filter(p=>p.status!=='Cancelled').length??'N/A'],['Completed schedules',data.plans?.filter(p=>p.status==='Completed'&&p.submissionIds.length).length??'N/A'],['Pending schedules',data.plans?.filter(p=>p.status==='Scheduled').length??'N/A'],...cleaningExportTotals(data.records,'state').map(g=>[g.state,g.count]),['Reporting note','Actual cleaning dates; submitted records are independent of scheduled KPIs.'],['Evidence note','Authenticated references require fresh access through myQPMS. No temporary signed Storage URLs are retained.']]);
  }
  sheet('Store summary',['State','Store Code','Store Name',monthly?'Completed':'Submitted Records'],cleaningExportTotals(data.records,'store').map(g=>[g.state,g.storeCode,g.storeName,g.count]));
  sheet('Submissions',['Submission ID','State','Store Code','Store Name','Actual Cleaning Date','FO Name','Employee Code','Status','Submission Timestamp','Evidence Count','Evidence Availability','Scheduled Date','Reporting Scope','Latest Evidence Uploaded Date'],[...data.records,...(data.linkedRecords||[])].map(r=>[r.id,text(r.state),text(r.storeCode),text(r.storeName),date(r.date),text(r.fo),text(r.employeeCode),text(r.status),date(r.submittedAt),r.evidenceStatus==='Authorized evidence list received'||r.evidenceStatus==='No uploaded evidence recorded'?r.evidence.length:'Not recorded',r.evidenceStatus,date(r.scheduledDate),r.scope||'Actual-period report',date(r.uploadedAt)]));
  sheet('Evidence manifest',['Submission ID','Evidence ID','Type','File Name','MIME Type','Access Status','Authenticated Reference','Uploaded Timestamp'],[...data.records,...(data.linkedRecords||[])].flatMap(r=>r.evidence.length?r.evidence.map(e=>[r.id,text(e.id),text(e.type),text(e.fileName),text(e.mime),e.access,e.reference,date(e.uploadedAt)]):[[r.id,'Not recorded','Not recorded','Not recorded','Not recorded',r.evidenceStatus,'Not recorded']]));
  sheet('Schedule details',['Schedule ID','State','Store Code','Store Name','Scheduled Date','Status','Verified submission IDs','Actual Visit Date','Submitted Date','FO Name','FO Employee Code'],data.plans?data.plans.map(p=>[p.id,text(p.state),text(p.storeCode),text(p.storeName),date(p.scheduledDate),p.status,p.submissionIds.join(', '),date(p.actualDate),date(p.submittedAt),text(p.fo),text(p.employeeCode)]):[['N/A','Schedule data unavailable']]);
  if(monthly){
    const performance=sheet('State performance',['State','Scheduled','Completed','Completion'],
      totals.map(r=>[r.state,r.scheduled,r.reports,rate(r.reports,r.scheduled)]));
    performance.getColumn(4).numFmt='0.00%';
  }else{
    sheet('State performance',['State','Schedules','Completed schedules','Pending schedules','Submitted reports'],totals.map(r=>[r.state,r.scheduled,r.done,r.pending,r.reports]));
  }
  sheet('Warnings',['Warning'],data.warnings.length?data.warnings.map(w=>[w]):[['No export warnings. Photographs are embedded in PowerPoint, not Excel.']]);
  return book;
}
export async function buildCleaningPresentation(data) {
  const {default:PptxGenJS}=await import('pptxgenjs'),pptx=new PptxGenJS();
  pptx.layout='LAYOUT_WIDE';pptx.title='Deep Cleaning';pptx.subject='Deep Cleaning';pptx.lang='en-IN';
  pptx.author='';pptx.company='';pptx.theme={headFontFace:'Garamond',bodyFontFace:'Garamond',lang:'en-IN'};
  const addSlide=(record)=>{
    const s=pptx.addSlide();s.background={color:'FFFFFF'};
    s.addText('DEEP CLEANING',{x:.45,y:.25,w:12.43,h:.52,fontFace:'Garamond',fontSize:30,bold:true,color:'185AA6',align:'center',margin:0});
    if(record)s.addText(`Store Code: ${text(record.storeCode)} | Store Name: ${text(record.storeName)}`,{x:.45,y:.86,w:12.43,h:.45,fontFace:'Garamond',fontSize:20,bold:true,color:'183153',align:'center',margin:0,fit:'shrink'});
    return s;
  };
  const ordered=[...data.records,...(data.linkedRecords||[])].sort((a,b)=>text(a.state).localeCompare(text(b.state))||text(a.storeCode).localeCompare(text(b.storeCode))||text(a.date).localeCompare(text(b.date)));
  for(const r of ordered) {
    // Preserve evidence order within each category, including unavailable slots.
    // Position is a presentation convention, not verification of the same area.
    const before=r.evidence.filter(e=>e.type==='before');
    const after=r.evidence.filter(e=>e.type==='after');
    const count=Math.max(1,before.length,after.length);
    for(let i=0;i<count;i++){
      const s=addSlide(r);
      const notes=[`Submission ${r.id}; images aligned by sequence only, not verified pairs.`,r.evidenceStatus||'Evidence status unavailable'];
      if(r.scope&&r.scope!=='Actual-period report')notes.push(r.scope);
      for(const [e,x,label] of [[before[i],.45,'BEFORE'],[after[i],6.84,'AFTER']]){
        const w=6.04;
        s.addText(label,{x,y:1.43,w,h:.40,fontFace:'Garamond',fontSize:23,bold:true,color:'185AA6',align:'center',margin:0});
        if(e?.image)s.addImage({data:e.image,...containTrainingPhoto(e.width,e.height,x,1.95,w,5.17)});
        else s.addText(e?'Image unavailable':'No image recorded',{x,y:1.95,w,h:5.17,fontFace:'Garamond',fontSize:18,color:'64748B',align:'center',valign:'mid',margin:0});
        if(e)notes.push(`${label}; evidence ${e.id}; ${e.reference}; ${e.access}`);
      }
      if(i===0){
        const supporting=r.evidence.filter(e=>!['before','after'].includes(e.type));
        notes.push(...supporting.map(e=>`Supporting evidence: ${text(e.type)} | ${text(e.fileName)} | ${e.access}`));
        notes.push('Supporting files remain available through the authenticated dashboard.');
      }
      if(r===ordered[ordered.length-1]&&i===count-1)notes.push(...(data.warnings||[]));
      s.addNotes(notes.join('\n'));
    }
  }
  if(!ordered.length){const s=addSlide();s.addText('No submitted records match this selection.',{x:.45,y:2.6,w:12.43,h:.7,fontFace:'Garamond',fontSize:20,color:'64748B',align:'center'});s.addNotes((data.warnings||[]).join('\n'));}
  return pptx;
}
export async function downloadCleaningExport(data,{format,filename,...options}) {
  let bytes,type;
  if(format==='xlsx'){const book=await buildCleaningWorkbook(data,options);bytes=await book.xlsx.writeBuffer();type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';}
  else {const deck=await buildCleaningPresentation(data,options);bytes=await deck.write({outputType:'arraybuffer'});type='application/vnd.openxmlformats-officedocument.presentationml.presentation';}
  const url=URL.createObjectURL(new Blob([bytes],{type}));
  try{const a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();}finally{setTimeout(()=>URL.revokeObjectURL(url),60000);}
}
