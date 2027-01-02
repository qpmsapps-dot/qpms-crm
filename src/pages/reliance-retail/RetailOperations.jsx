import {isRetailSouthHead} from '../../../backend/shared/retailSouthHeadAccess.js';
import {isCooRetailViewer} from '../../../backend/shared/retailCooViewer.js';
import ClientMaintenanceImport from '../../components/reliance-retail/ClientMaintenanceImport.jsx';
import RetailLoadingOverlay from '../../components/reliance-retail/RetailLoadingOverlay.jsx';
import ThermographyReports from '../../components/reliance-retail/ThermographyReports.jsx';
import { useLocation } from 'react-router-dom';
import { readRetailNavigation } from '../../utils/retailNavigation.js';
import {useRetailExcelRows} from '../../utils/useRetailExcelRows.js';
import {excelOperationsRows,isExcelSource} from '../../utils/retailExcelInline.js';
import {useEffect,useRef,useState} from 'react';
import {authenticatedApiRequest} from '../../services/api.js';
import {indiaToday,reportingState} from '../../../backend/shared/retailAttendance.js';
import {REPORTING_STATES} from './ifmsDashboardModel.js';
import {ReportHeader,ReportFilters,ReportNotice,ReportPager} from '../../components/reliance-retail/RetailReportUi.jsx';
import {matchesReportQuery,reportPage} from '../../utils/retailReportView.js';
import {downloadUnified} from '../../utils/retailWorkbookDownload.js';
import {usePageTitle} from '../../hooks/usePageTitle.js';
import {useAuth} from '../../context/auth-context.js';
import {isPlatformAdmin} from '../../utils/authRoles.js';
import {isCompleteOperationsReport} from '../../utils/retailOperationsReport.js';
import RetailStatePerformance from '../../components/reliance-retail/RetailStatePerformance.jsx';
import {summarizeReportedOperations} from '../../utils/retailStatePerformance.js';
import {reportedMaintenanceScope,readReportedMaintenance,readStoreMatchedPM,selectMaintenanceBasis,withReportedMaintenance,formatReportedMaintenance} from '../../utils/retailReportedMaintenanceView.js';

const emptyForm=()=>({store_id:'',scheduled_date:indiaToday(),request_id:crypto.randomUUID()});
export default function RetailOperations({kind='maintenance',mepcMis=false}) {
 return kind==='thermography'?<ThermographyReports/>:<RetailOperationsTracker kind={kind} mepcMis={mepcMis}/>;
}
function RetailOperationsTracker({kind,mepcMis=false}) {
 const {user}=useAuth();
 const cooView=isCooRetailViewer(user);
 const entry=useRef(null);
 const [importOpen,setImportOpen]=useState(false);
 const defaultedMonth=useRef('');
 const maintenance=kind==='maintenance',title=maintenance?'CM / PM Calls':'Thermography';
 usePageTitle(`Reliance Retail ${title}`);
 const location=useLocation();
 const [entryScope]=useState(()=>readRetailNavigation(location.state,kind,indiaToday()));
 const [month,setMonth]=useState(entryScope?.month||indiaToday().slice(0,7)),[state,setState]=useState(entryScope?.state||''),[store,setStore]=useState(entryScope?.store||''),[query,setQuery]=useState('');
 const [loadedReport,setReport]=useState(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[saving,setSaving]=useState(false),[refresh,setRefresh]=useState(0);
 const [form,setForm]=useState(emptyForm),[confirmation,setConfirmation]=useState(null),[history,setHistory]=useState(null),[callKind,setCallKind]=useState(entryScope?.kind||'CM'),[page,setPage]=useState(0),[size,setSize]=useState(25);
 const endpoint=mepcMis?'/api/reliance-retail/mis/mepc-standard/maintenance':`/api/reliance-retail/operations/${kind}`;
 const [referenceCutoff,setReferenceCutoff]=useState('');
 const monthLast=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10);
 const reportThrough=referenceCutoff&&referenceCutoff.slice(0,7)===month?referenceCutoff:monthLast<indiaToday()?monthLast:indiaToday();
 const reportKey=JSON.stringify([kind,month,state,store,maintenance?reportThrough:'']);
 const report=loadedReport?.key===reportKey&&isCompleteOperationsReport(loadedReport.data,kind)?loadedReport.data:null;
 const isMisVisibility=mepcMis&&['MIS_MEPC','CENTRAL_MIS'].includes(user?.rawRole||user?.role);
 const canReadReference=reportedMaintenanceScope({maintenance,mepcMis,admin:isPlatformAdmin(user)||cooView||isRetailSouthHead(user),role:user?.rawRole||user?.role,month,state,store});
 const [preferStoreMatch,setPreferStoreMatch]=useState(true);
 const verifiedReferences=canReadReference&&report?readReportedMaintenance({from:report.client_report_from,to:report.client_report_through,reported_maintenance:report.reported_maintenance},{from:month+'-01',to:reportThrough}).filter(r=>!state||r.reporting_state===reportingState(state)):[];
 const storeMatchedPM=canReadReference&&report?readStoreMatchedPM({from:report.client_report_from,to:report.client_report_through,store_matched_maintenance:report.store_matched_maintenance},{from:month+'-01',to:reportThrough}).filter(r=>!state||r.reporting_state===reportingState(state)):[];
 const usingStoreMatch=preferStoreMatch&&storeMatchedPM.length>0;
 const references=selectMaintenanceBasis(verifiedReferences,storeMatchedPM,usingStoreMatch);
 useEffect(()=>{
  let live=true;
  queueMicrotask(()=>{if(live){setBusy(true);setReport(null);setError('');setHistory(null);setConfirmation(null);setPage(0);}});
  authenticatedApiRequest({url:endpoint,params:{month,state,store,...(maintenance&&(!mepcMis||isMisVisibility)?{client_report_through:reportThrough}:{})}}).then(r=>{if(live){setReport({key:reportKey,data:r.data?.result});if(!isCompleteOperationsReport(r.data?.result,kind))setError('Operational report is incomplete or unavailable. Refresh to try again.');}}).catch(e=>{if(live)setError(e.response?.data?.message||e.message);}).finally(()=>{if(live)setBusy(false);});
  return()=>{live=false;};
 },[endpoint,kind,month,state,store,refresh,reportKey,maintenance,mepcMis,isMisVisibility,reportThrough]);
 useEffect(()=>{
  if(entryScope?.kind&&month===entryScope.month)return;
  if(maintenance&&report?.today&&month===report.today.slice(0,7)&&defaultedMonth.current!==month){defaultedMonth.current=month;queueMicrotask(()=>setCallKind(Number(report.today.slice(8,10))<=15?'CM':'PM'));}
 },[maintenance,report?.today,month,entryScope]);
 function openEntry(){entry.current?.scrollIntoView({behavior:'smooth',block:'center'});entry.current?.querySelector('select')?.focus({preventScroll:true});}
 const selected=report?.stores.find(s=>s.id===form.store_id);
 const module=report?.modules?.[callKind.toLowerCase()];
 const excel=useRetailExcelRows(maintenance?'cmpm':'thermography',!mepcMis&&month==='2026-10',month);
 const completedForReport=r=>r.completed===true||Boolean(r.team_confirmed_as_of);
 const reported=excelOperationsRows(excel.rows,maintenance?callKind:'THERMOGRAPHY',{state,store,query});
 const unsearchedExcel=excelOperationsRows(excel.rows,maintenance?callKind:'THERMOGRAPHY',{state,store});
 const rows=[...(maintenance?module?.stores||[]:report?.rows||[]),...reported]
  .filter(r=>matchesReportQuery([r.store_code||r.store?.store_code,r.store_name||r.store?.store_name,(maintenance&&!isExcelSource(r)?completedForReport(r)?'Completed':'Pending':r.status),r.reporting_state],query));
 const visible=reportPage(rows,page,size);
 const window=module?.window;
 const canComplete=Boolean(selected?.can_save&&selected.status==='Active'&&window?.open);
 const canSchedule=Boolean(selected?.can_save&&selected.status==='Active'&&form.scheduled_date);
 function resetFilters(fn){fn();setPage(0);setNotice('');setForm(emptyForm());}
 function prepare(e){e.preventDefault();if(!(maintenance?canComplete:canSchedule))return;setConfirmation({data:{...form,...(maintenance?{kind:callKind,month}:{status:'Scheduled'})},label:maintenance?`Record ${callKind} completion for ${selected.store_code}? This creates an additional immutable call log.`:`Schedule Thermography for ${selected.store_code} on ${form.scheduled_date}?`});}
 async function save(){
  setSaving(true);setError('');
  try{await authenticatedApiRequest({method:'POST',url:endpoint,data:confirmation.data});if(!maintenance&&confirmation.data.status==='Scheduled')setMonth(confirmation.data.scheduled_date.slice(0,7));setConfirmation(null);setForm(emptyForm());setNotice('Saved. Refreshing the report.');setRefresh(v=>v+1);}
  catch(e){setError(e.response?.data?.message||e.message);}
  finally{setSaving(false);}
 }
 async function exportReport(){
  try{
   const {default:ExcelJS}=await import('exceljs'),book=new ExcelJS.Workbook();
   const states=book.addWorksheet('State summary');
   states.addRow(['Reporting month',month,'State',state||'All authorized states','Store',store||'All authorized stores']);
   if(maintenance){
    const headings=['State','CM scheduled','CM completed','CM pending','PM scheduled','PM completed','PM pending'];
    states.addRow(references.length?[...headings,'CM completion %','PM completion %','CM basis','PM basis']:headings);
    const recorded=references.length?book.addWorksheet('Recorded state summary'):null;
    recorded?.addRow(headings);
    for(const cm of report.modules.cm.rows.filter(r=>!isMisVisibility||!state||r.state===reportingState(state))){
     const pm=report.modules.pm.rows.find(r=>r.state===cm.state);
     const completed=report.modules.cm.stores.filter(r=>r.reporting_state===cm.state&&completedForReport(r)).length;
     const raw=[cm.state,cm.eligible,completed,cm.eligible-completed,pm?.eligible,pm?.completed,pm?.remaining];
     if(!references.length){states.addRow(raw);continue;}
     recorded.addRow(raw);
     const cmRef=references.find(r=>r.reporting_state===cm.state&&r.kind==='CM');
     const pmRef=references.find(r=>r.reporting_state===cm.state&&r.kind==='PM');
     const cmValues=cmRef?[cmRef.total_tasks,cmRef.completed_tasks,cmRef.pending_tasks]:raw.slice(1,4);
     const pmValues=pmRef?[pmRef.total_tasks,pmRef.completed_tasks,pmRef.pending_tasks]:raw.slice(4,7);
     const percent=(values,ref)=>ref?Number(ref.reported_percentage):values[0]>0?Math.round(values[1]/values[0]*1000)/10:null;
     states.addRow([cm.state,...cmValues,...pmValues,percent(cmValues,cmRef),percent(pmValues,pmRef),cmRef?.source_label||'Recorded calls',pmRef?.source_label||'Recorded calls']);
    }
   }
   else{states.addRow(['State','Scheduled','Completed awaiting approval','Client Approved','Approval overdue','Approved late']);report.states.forEach(r=>states.addRow([r.state,r.scheduled,r.awaiting,r.approved,r.overdue,r.approved_late]));}
   if(references.length){
    const referenceSheet=book.addWorksheet('Reported maintenance');
    referenceSheet.addRow(['Region','Kind','As of','Reported %','Completed tasks','Pending tasks','Total tasks','Distinct stores','Source']);
    for(const r of references)referenceSheet.addRow([r.reporting_state==='TN'?'TN + PY':r.reporting_state==='KN'?'KA':r.reporting_state,r.kind,r.reported_on,Number(r.reported_percentage),r.completed_tasks,r.pending_tasks,r.total_tasks,r.distinct_stores,r.source_label]);
   }
   if(usingStoreMatch){const confirmed=book.addWorksheet('QPMS confirmed PM');confirmed.addRow(['State','Scheduled','Completed','Pending','Percentage','Source']);for(const r of verifiedReferences.filter(r=>r.kind==='PM'))confirmed.addRow([r.reporting_state,r.total_tasks,r.completed_tasks,r.pending_tasks,r.reported_percentage,r.source_label]);}
   const details=book.addWorksheet('Store details');
   if(maintenance){const confirmations=report.modules.cm.team_confirmation_available===true;details.addRow(['Kind','Store Code','Store Name','State','Status','Call count','Completed on','Completed at','Completed by','Source','Evidence verified',...(confirmations?['Confirmation date (not completion date)']:[])]);for(const k of ['cm','pm'])report.modules[k].stores.filter(r=>matchesReportQuery([r.store_code,r.store_name,r.reporting_state],query)).forEach(r=>details.addRow([k.toUpperCase(),r.store_code,r.store_name,r.reporting_state,completedForReport(r)?'Completed':'Pending',r.call_count,r.completed_on,r.completed_at,r.completed_by,r.completed?'Operational':r.team_confirmed_as_of?'Bulk confirmation':'Operational',r.completed?'See audit':null,...(confirmations?[r.team_confirmed_as_of??null]:[])]));}
   else{details.addRow(['Reference','Store Code','Store Name','State','Scheduled date','Status','Completed on','Approval due','Approved on','Approval overdue','Approved late','Source','Evidence verified']);rows.forEach(r=>details.addRow([r.id,r.store.store_code,r.store.store_name,r.reporting_state,r.scheduled_date,r.status,r.completed_on,r.approval_due_on,r.approved_on,r.approval_overdue?'Yes':'No',r.approved_late?'Yes':'No',isExcelSource(r)?'October Excel':'Operational',isExcelSource(r)?'No':'See audit']));}
   const audit=book.addWorksheet('Audit history');audit.addRow(['At','Action','Record','Actor','Before','After']);report.events.forEach(e=>audit.addRow([e.created_at,e.action,e.entity_id,e.actor_profile_id,JSON.stringify(e.before_state),JSON.stringify(e.after_state)]));
   await downloadUnified(book,`Retail_${maintenance?'CM_PM':'Thermography'}_${month}.xlsx`);
  }catch(e){setError(e.message);}
 }
 // October Excel rows are source-reported, not canonical verified call logs.
 const performanceSource=unsearchedExcel.length?unsearchedExcel:maintenance?(module?.stores||[]):(report?.rows||[]);
 const statePerformance=summarizeReportedOperations(maintenance&&!unsearchedExcel.length?performanceSource.map(r=>({...r,completed:completedForReport(r)})):performanceSource);
 if(mepcMis)statePerformance.rows=statePerformance.rows.filter(row=>report?.available_states?.some(s=>reportingState(s)===row.state));
 if(state&&(!mepcMis||isMisVisibility))statePerformance.rows=statePerformance.rows.filter(row=>row.state===reportingState(state));
 const selectedReferences=references.filter(r=>r.kind===callKind);
 const selectedReference=selectedReferences.length>0;
 const displayPerformance=withReportedMaintenance(statePerformance,selectedReferences);
 const sourceLabel=unsearchedExcel.length?'October Excel-reported rows':module?.team_confirmation_available===true?'Recorded calls and bulk-confirmed completions':'Recorded operational rows';
 const confirmationSummary=maintenance&&callKind==='CM'&&month==='2026-12'?module:null;
 return <section className={`retail-report ${maintenance ? "retail-maintenance-report" : "retail-thermography-report"}`}>
  <ReportHeader title={title} description={maintenance?'Record completed CM and PM calls and review monthly progress.':'Schedule inspections, record completion and track client approval within 10 calendar days.'}>
   {maintenance&&!mepcMis&&isPlatformAdmin(user)&&user?.employeeCode==='QPMSADMIN'&&<button type="button" onClick={()=>setImportOpen(v=>!v)}>Import client Excel</button>}
   {!cooView&&<button disabled={!report||busy||saving} onClick={openEntry}>{maintenance?'Record CM/PM Call':'Schedule Thermography'}</button>}
   <button onClick={()=>setRefresh(v=>v+1)} disabled={busy||saving}>Refresh</button><button disabled={!report||busy} onClick={()=>void exportReport()}>Export Excel</button>
  </ReportHeader>
  {importOpen&&<ClientMaintenanceImport key={month} month={month} onClose={()=>setImportOpen(false)} onSaved={receipt=>{setReferenceCutoff('');setNotice(receipt.duplicate?'This exact workbook was already imported; no duplicate counts added.':'Client counts saved. Refreshing report.');setRefresh(v=>v+1);}}/>}
  <ReportFilters>
   <label>Month<input aria-label={`${title} month`} type="month" value={month} onChange={e=>{if(/^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value))resetFilters(()=>{setMonth(e.target.value);setReferenceCutoff('');});}}/></label>
   {canReadReference&&reportThrough>=month+'-01'&&<label>Client report through<input aria-label="Client report through" type="date" min={month+'-01'} max={monthLast<indiaToday()?monthLast:indiaToday()} value={reportThrough} onChange={e=>{if(e.target.value)setReferenceCutoff(e.target.value);}}/></label>}
   <label>State<select aria-label={`${title} state`} value={state} onChange={e=>resetFilters(()=>{setState(e.target.value);setStore('');})}><option value="">All authorized states</option>{(mepcMis?(report?.available_states||[]).map(s=>({code:s,label:s})):REPORTING_STATES).map(s=><option key={s.code} value={s.code}>{s.label}</option>)}</select></label>
   <label>Store Code<select aria-label={`${title} store filter`} value={store} onChange={e=>resetFilters(()=>setStore(e.target.value))}><option value="">All authorized stores</option>{report?.stores.map(s=><option key={s.id} value={s.id}>{s.store_code} · {s.store_name}</option>)}</select></label>
   <label>Search<input aria-label={`${title} search`} value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}} placeholder="Store Code, name or status"/></label>
   {maintenance&&<label>Call<select aria-label="Maintenance kind" value={callKind} onChange={e=>{setCallKind(e.target.value);setPage(0);setConfirmation(null);}}><option>CM</option><option>PM</option></select></label>}
   {maintenance&&callKind==='PM'&&storeMatchedPM.length>0&&<label>PM reporting basis<select aria-label="PM reporting basis" value={usingStoreMatch?'matched':'verified'} onChange={e=>setPreferStoreMatch(e.target.value==='matched')}><option value="matched">Store matched (vendor unverified)</option><option value="verified">QPMS confirmed</option></select></label>}
  </ReportFilters>
  {maintenance&&callKind==='PM'&&usingStoreMatch&&<ReportNotice>Store-code matched national PM task rows. Vendor ownership is unverified; not for billing. Choose QPMS confirmed for vendor-verified figures.</ReportNotice>}
  {entryScope&&<ReportNotice>Dashboard period through {entryScope.to}. This report retains its existing full-month cohort and maintenance window rules.</ReportNotice>}
  {!maintenance&&<ReportNotice>Current recorded status for the selected schedule month. Historical point-in-time approval status is not reconstructed.</ReportNotice>}
  {busy&&<RetailLoadingOverlay label="Loading operational data…" />}{error&&<ReportNotice error>{error}</ReportNotice>}{notice&&<ReportNotice>{notice}</ReportNotice>}
  {report&&<>

   {excel.loading&&<ReportNotice>Loading October Excel records into the store details table…</ReportNotice>}
   {excel.error&&<ReportNotice error>October source records unavailable: {excel.error}</ReportNotice>}
   {!!reported.length&&<p className="retail-report-description">October Excel records appear within Store details as read-only reported entries. They do not create a verified call log, client approval or thermography evidence.</p>}
   {entryScope&&<ReportNotice>Opened from Dashboard through {entryScope.to}. This module retains its existing full-month schedule cohort and CM/PM window rules.</ReportNotice>}
   {!maintenance&&<ReportNotice>Current recorded statuses for the selected schedule month, not reconstructed historical status at a cutoff.</ReportNotice>}
   <ReportNotice>{maintenance?`${callKind}: ${window.start} through ${window.end} · ${window.status}. Today (India): ${report.today}. Previous months are locked. Multiple call logs per store are allowed within the selected window. Existing logs cannot be edited or deleted.`:`Reports follow the scheduled month. Client approval is due 10 calendar days after completion; overdue starts the next day. Late approvals remain marked late.`}</ReportNotice>
   <RetailStatePerformance title={maintenance?`${callKind} — state-wise performance${callKind==='PM'&&usingStoreMatch?' (vendor unverified)':''}`:'Thermography — state-wise performance'}
    summary={displayPerformance} scopeLabel={mepcMis?"Assigned states":"Six reporting states"} selectedState={mepcMis?reportingState(state):state}
    onState={value=>resetFilters(()=>{setState(mepcMis?report?.available_states?.find(s=>reportingState(s)===value)||'':value);setStore('');})}
    columns={[{key:'scheduled',label:maintenance?'Scheduled':'Inspection rows'},
     {key:'completed',label:maintenance?'Completed':'Reports submitted / completed'},
     {key:'pending',label:'Pending'},
     {key:'percentage',label:maintenance?'Completion %':'Submission %',rate:true,...(selectedReference?{format:(value,row)=>row.externalReference?formatReportedMaintenance(value):Number(value).toLocaleString('en-IN',{maximumFractionDigits:1})+'%'}:{})}]}
    note={`${sourceLabel}. ${maintenance?'CM and PM windows remain separate; repeated source rows are preserved.':'Excel report submission does not constitute client approval.'} ${unsearchedExcel.length?'Live records are not added twice to these source totals.':''} Existing verified audit remains authoritative. ${selectedReference?'Imported states use client task counts; the footer never mixes task and store units. Partial imports retain the recorded-calls total.':''}`}/>
   {canReadReference&&!selectedReference&&<ReportNotice>No client report imported for this scope and date. Recorded calls are unchanged.</ReportNotice>}
   {selectedReference&&<ReportNotice>{selectedReferences.map(r=>`${r.reporting_state==='TN'?'TN + PY':r.reporting_state==='KN'?'KA':r.reporting_state}: ${formatReportedMaintenance(r.reported_percentage)} as of ${r.reported_on}`).join(' · ')}. {callKind==='PM'&&usingStoreMatch?'Store-matched task counts are vendor unverified; not for billing.':'Client task counts replace the display only for imported states;'} Store details and recorded audit are unchanged.</ReportNotice>}
   {confirmationSummary?.team_confirmation_available===false&&<ReportNotice error>December CM bulk confirmations are temporarily unavailable. Recorded calls and completion dates are unchanged.</ReportNotice>}
   {!cooView&&<form ref={entry} onSubmit={prepare} className="retail-report-filters" aria-label={`${title} entry`}>
    <label>Store Code<select required aria-label={`${title} entry Store Code`} value={form.store_id} onChange={e=>{setConfirmation(null);setForm({...emptyForm(),store_id:e.target.value});}}><option value="">Select authorized store</option>{report.stores.filter(s=>s.can_save&&s.status==='Active').map(s=><option key={s.id} value={s.id}>{s.store_code} · {s.store_name}</option>)}</select></label>
    {!maintenance&&<label>Scheduled Date<input required aria-label="Thermography Scheduled Date" type="date" value={form.scheduled_date} onChange={e=>setForm(f=>({...f,scheduled_date:e.target.value,request_id:crypto.randomUUID()}))}/></label>}
    <button disabled={saving||busy||!(maintenance?canComplete:canSchedule)}>{maintenance?`Record ${callKind} Call`:'Save scheduled inspection'}</button>
    {selected&&<p>{selected.store_code} · {selected.store_name} · {REPORTING_STATES.find(s=>s.code===reportingState(selected.state))?.label} · {selected.store_format||'Format unavailable'} · {selected.city||'City unavailable'}</p>}
   </form>}
   <section className="retail-report-panel retail-report-table" aria-label={`${title} store details`}><table><thead><tr>{(maintenance?['Store Code','Store Name','State','Status','Call logs','Completed on','History']:['Store Code','Store Name','Scheduled','Status','Completed','Approval due','Approved','Overdue history','Actions']).map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{visible.map(r=><tr key={r.id}>
    <td>{r.store_code||r.store?.store_code}</td><td>{r.store_name||r.store?.store_name}</td>
    {maintenance?<><td>{REPORTING_STATES.find(s=>s.code===r.reporting_state)?.label||r.reporting_state}</td>
    <td>{isExcelSource(r)?r.status:completedForReport(r)?'Completed':'Pending'}{!r.completed&&r.team_confirmed_as_of&&<p className="retail-report-description">No recorded completion date</p>}{isExcelSource(r)&&<p className="retail-report-description">October Excel · unverified</p>}</td>
    <td>{isExcelSource(r)?'Not verified':r.call_count||0}</td><td>{r.completed_on||'—'}</td>
    <td>{isExcelSource(r)?<span title="Source is not an immutable call log">Excel-reported only</span>:r.call_logs?.length>0&&<button onClick={()=>setHistory(r.call_logs.map(c=>c.id))}>View {r.call_count} call log{r.call_count===1?'':'s'}</button>}</td></>:
    <><td>{r.scheduled_date}</td><td>{r.status}{isExcelSource(r)&&<p className="retail-report-description">October Excel · unverified</p>}</td>
    <td>{r.completed_on||'—'}</td><td>{r.approval_due_on||'—'}</td><td>{r.approved_on||'—'}</td>
    <td>{r.approval_overdue?'Approval overdue':r.approved_late?'Approved late — retained':'—'}</td>
    <td>{isExcelSource(r)?'Excel-reported only · no approval action':<><button onClick={()=>setHistory(r.id)}>View history</button>{r.store.can_save&&r.status!=='Client Approved'&&<button disabled={saving||(r.status==='Scheduled'&&report.today<r.scheduled_date)} onClick={()=>setConfirmation({data:{id:r.id,status:r.status==='Scheduled'?'Completed':'Client Approved',revision:r.revision,request_id:crypto.randomUUID()},label:`Record ${r.status==='Scheduled'?'completion':'client approval'} for ${r.store.store_code}? The actual date is recorded by the server.`})}>{r.status==='Scheduled'?'Record completion':'Record client approval'}</button>}</>}</td></>}
   </tr>)}</tbody></table>{!rows.length&&<ReportNotice>No operational records match this authorized scope.</ReportNotice>}</section>
   <ReportPager label={title} count={rows.length} page={page} size={size} onPage={setPage} onSize={setSize}/>
   {history&&<section aria-label="Operational audit history"><h2>Recorded history</h2>{report.events.filter(e=>Array.isArray(history)?history.includes(e.entity_id):e.entity_id===history).map(e=><p key={e.id}>{e.created_at} · {e.action}{isPlatformAdmin(user)&&<> · Actor {e.actor_profile_id}</>}</p>)}<button onClick={()=>setHistory(null)}>Close history</button></section>}
  </>}
  {confirmation&&<section role="dialog" aria-modal="false" aria-label="Confirm operational save" className="retail-report-notice"><p>{confirmation.label}</p><button disabled={saving} onClick={()=>void save()}>{saving?'Saving…':'Confirm save'}</button><button autoFocus disabled={saving} onClick={()=>setConfirmation(null)}>Cancel</button></section>}
 </section>;
}
