import RetailLoadingOverlay from '../../components/reliance-retail/RetailLoadingOverlay.jsx';
import {hkMisStandardRoutes,isHkStandardView} from '../../utils/retailHkMisStandardRoutes.js';
import {attendancePeriodRows,attendanceExportRows} from '../../utils/retailAttendanceExport.js';
import RetailMisAttendanceUpload from '../../components/reliance-retail/RetailMisAttendanceUpload.jsx';
import {lazy,useEffect,useState} from 'react';
import {useLocation, useParams,Link,Navigate} from 'react-router-dom';
import {useAuth} from '../../context/auth-context.js';
import {authenticatedApiRequest} from '../../services/api.js';
import {RETAIL_MIS_MODULES,RETAIL_MIS_ROLES} from '../../../backend/shared/retailMisAccess.js';
import {indiaToday} from '../../../backend/shared/retailAttendance.js';
import {RETAIL_FAULT_STAGES} from '../../../backend/shared/retailFaultWorkflow.js';
import {OOS_STAGES} from '../../../backend/shared/retailServiceWorkflow.js';
const ThermographyReports = lazy(() => import('../../components/reliance-retail/ThermographyReports.jsx'));
const RetailOperations = lazy(() => import('./RetailOperations.jsx'));
const RetailAttendance = lazy(() => import('./RetailAttendance.jsx'));
const RetailDashboard = lazy(() => import('./RetailDashboard.jsx'));
const CentralOperations = lazy(() => import('../FOActivities.jsx').then(m=>({default:m.HkMisOperationsPresence})));
const RetailManpowerHistory=lazy(()=>import('./RetailManpowerHistory.jsx'));
const RetailHkMisWorkspace = lazy(() => import('./RetailHkMisWorkspace.jsx'));
const RetailHkStoreMaster = lazy(() => import('./RetailHkStoreMaster.jsx'));
const RetailMepcTrainingUploads = lazy(() => import('./RetailMepcTrainingUploads.jsx'));
const RetailHkMisTraining = lazy(() => import('./RetailHkMisTraining.jsx'));
const FaultTracker = lazy(() => import('../FaultTracker.jsx'));
const RetailScopedDeepCleaning = lazy(() => import('./RetailScopedDeepCleaning.jsx'));

const titles={'dashboard':'Retail Dashboard',stores:'Store Master','attendance-hk':'HK M-Here Attendance','attendance-mepc':'MEPC M-Here Attendance',cleaning:'Deep Cleaning',pest:'Pest Control','training-hk':'HK Training','training-mepc':'MEPC Training',fault:'Fault Tracker',maintenance:'CM/PM',thermography:'Thermography',oos:'OOS Tracker',imports:'MIS Imports',manpower:'Manpower Vacancy'};
const api=async(url,config={})=>(await authenticatedApiRequest({url:'/api/reliance-retail/mis'+url,...config})).data.result;
const flatValue=v=>v==null?'':typeof v==='object'?JSON.stringify(v):String(v);
const displayCell=(column,value)=>column==='topic_names'&&Array.isArray(value)?value.join(', '):flatValue(value);
export default function RetailMisWorkspace() {
 const location = useLocation();
 const {module}=useParams();
 const {user}=useAuth();
 const central=(user?.rawRole||user?.role)==='CENTRAL_MIS';
 if(central&&module==='dashboard')return <RetailDashboard centralMis key={user?.profileId||user?.id}/>;
 if(central&&module==='operations')return <CentralOperations central/>;
 if(central&&['attendance-hk','attendance-mepc'].includes(module))return <RetailAttendance centralMis/>;
 if(central&&module==='maintenance')return <RetailOperations kind="maintenance" mepcMis/>;
 if(central&&['training-hk','training-mepc'].includes(module))return <><nav className="flex gap-3 px-4 pt-3"><Link to="/reliance-retail/mis/training-hk">HK Training</Link><Link to="/reliance-retail/mis/training-mepc">MEPC Training</Link></nav><RetailHkMisTraining key={module} mepc={module==='training-mepc'} central extra={<RetailMepcTrainingUploads central mepc={module==='training-mepc'}/>}/></>;
 if(central&&module==='manpower')return <RetailManpowerHistory/>;
 if((user?.rawRole||user?.role)==='MIS_HK'&&module==='dashboard')return <RetailDashboard key={user?.profileId||user?.id} hkMis/>;
 if(['MIS_HK','CENTRAL_MIS'].includes(user?.rawRole||user?.role)&&module==='stores')return <RetailHkStoreMaster centralMis={(user?.rawRole||user?.role)==='CENTRAL_MIS'}/>;
 if(['MIS_HK','CENTRAL_MIS'].includes(user?.rawRole||user?.role)&&module==='cleaning')return <HkDeepCleaningEntry key={user?.profileId||user?.id} expectedRole={user?.rawRole||user?.role}/>;
 if((user?.rawRole||user?.role)==='MIS_HK'&&module==='training-hk')return <RetailHkMisTraining key={user?.profileId||user?.id}/>;
if((user?.rawRole||user?.role)==='MIS_MEPC'&&module==='training-mepc')return <RetailHkMisTraining mepc extra={<RetailMepcTrainingUploads/>}/>;
 if((user?.rawRole||user?.role)==='MIS_MEPC'&&module==='maintenance')return <RetailOperations kind="maintenance" mepcMis/>;
 if((user?.rawRole||user?.role)==='MIS_MEPC'&&module==='attendance-mepc')return <RetailAttendance mepcMis/>;
 if(['MIS_MEPC','CENTRAL_MIS'].includes(user?.rawRole||user?.role)&&module==='fault')return <FaultTracker key={user?.profileId||user?.id} retailScope mepcMis/>;
 if(isHkStandardView(user)&&hkMisStandardRoutes[module])return <Navigate to={hkMisStandardRoutes[module]} state={location.state} replace/>;
 return (user?.rawRole||user?.role)==='MIS_HK' ? <RetailHkMisWorkspace/> : module==='thermography' ? <ThermographyReports/> : <RetailMisLegacyWorkspace key={(user?.rawRole||user?.role)==='CENTRAL_MIS'?module:undefined}/>;
}
function HkDeepCleaningEntry({expectedRole='MIS_HK'}){
 const [access,setAccess]=useState(null),[error,setError]=useState('');
 useEffect(()=>{let live=true;
  api('/access').then(value=>{
   if(value?.role!==expectedRole||value.active!==true||!value.states?.length)throw Error('Verified Retail MIS assignment required.');
   if(live)setAccess(value);
  }).catch(cause=>{if(live)setError(cause.response?.data?.message||cause.message);});
  return()=>{live=false;};
 },[expectedRole]);
 if(error)return <p role="alert">{error}</p>;
 if(!access)return <RetailLoadingOverlay label="Verifying your Deep Cleaning access…" />;
 return <RetailScopedDeepCleaning hkMisAccess={access}/>;
}
function RetailMisLegacyWorkspace(){
 const {module}=useParams(),{user}=useAuth(),role=user?.rawRole||user?.role;
 const [access,setAccess]=useState(null),[report,setReport]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const [from,setFrom]=useState(module==='manpower'?'2026-10-01':indiaToday().slice(0,7)+'-01'),[to,setTo]=useState(module==='manpower'?'2026-10-31':indiaToday()),[state,setState]=useState(''),[refresh,setRefresh]=useState(0),[page,setPage]=useState(0),[search,setSearch]=useState('');
 const [history,setHistory]=useState([]);

 const [selected,setSelected]=useState(null),[action,setAction]=useState(''),[fields,setFields]=useState({}),[confirm,setConfirm]=useState(false),[preview,setPreview]=useState(null),[file,setFile]=useState(null);
 useEffect(()=>{let live=true;queueMicrotask(()=>{if(live)setHistory([]);});if(module==='oos'&&selected?.id)api('/oos/history/'+selected.id).then(v=>{if(live)setHistory(v);}).catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[module,selected?.id]);
 useEffect(()=>{let live=true;api('/access').then(v=>{if(live)setAccess(v);}).catch(e=>{if(live)setError(e.response?.data?.message||e.message);});return()=>{live=false;};},[]);
 useEffect(()=>{let live=true;queueMicrotask(()=>{if(live){setBusy(true);setReport(null);setSelected(null);setPage(0);setPreview(null);setError('');setNotice('');setConfirm(false);setAction('');setFields({});setFile(null);}});api('/report/'+module,{params:{from,to,state}}).then(v=>{if(live)setReport(v);}).catch(e=>{if(live)setError(e.response?.data?.message||e.message);}).finally(()=>{if(live)setBusy(false);});return()=>{live=false;};},[module,from,to,state,refresh]);
 const rows=(report?.rows||[]).filter(r=>Object.values(r).some(v=>flatValue(v).toLowerCase().includes(search.toLowerCase())));
 const columns=[...new Set(rows.flatMap(r=>Object.keys(r)))].filter(k=>!['metadata','raw_row','details','store_ids','store_codes_by_id','created_by','submitted_by_user_id','auth_user_id'].includes(k));
 const set=(key,value)=>setFields(v=>({...v,[key]:value}));
 async function command(e){e.preventDefault();if(!confirm||busy)return;setBusy(true);setError('');try{const data={...fields,request_id:crypto.randomUUID(),...(selected?{id:selected.id,order_id:selected.id,schedule_id:selected.id,revision:selected.revision,expected_updated_at:selected.updated_at}:{} )};if(module==='oos')data.fields=fields;await api('/command/'+module,{method:'POST',data:{action,data}});setNotice('Saved. Reloading the authorized report.');setRefresh(v=>v+1);setConfirm(false);setSelected(null);setFields({});}catch(e){setError(e.response?.data?.message||e.message);}finally{setBusy(false);}}
 async function exportReport(){try{const {default:ExcelJS}=await import('exceljs'),book=new ExcelJS.Workbook(),sheet=book.addWorksheet(titles[module].slice(0,31));if(report?.summary){const summary=book.addWorksheet('Attendance summary');summary.addRows(attendancePeriodRows(report.summary));summary.addRows(attendanceExportRows(report.summary));}sheet.addRow(columns);for(const row of rows)sheet.addRow(columns.map(c=>flatValue(row[c])));if(module==='oos'){const items=book.addWorksheet('Quotation items');items.addRow(['Quotation','Store Code','Description','Quantity','Unit Rate','Line Total']);for(const row of rows)for(const i of row.details?.items||[])items.addRow([row.reference,row.store_codes_by_id?.[i.store_id]||'',i.description,Number(i.quantity),Number(i.unit_rate),Number(i.quantity)*Number(i.unit_rate)]);const audit=book.addWorksheet('Quotation history');audit.addRow(['Quotation','Event','Action','Actor','Timestamp','Evidence']);for(const row of rows){const events=await api('/oos/history/'+row.id);for(const e of events)audit.addRow([row.reference,e.id,e.action,e.actor_id,e.created_at,JSON.stringify(e.evidence)]);}const refs=book.addWorksheet('Operational references');refs.addRow(['Quotation','PO','Commercial Confirmation','Fund','Payment','Delivery']);for(const r of rows)refs.addRow([r.reference,r.details?.po_number,r.details?.confirmation_ref,r.details?.fund_ref,r.details?.payment_ref,r.details?.delivery_ref]);}const {downloadUnified}=await import('../../utils/retailWorkbookDownload.js');await downloadUnified(book,`Retail_${module}.xlsx`);}catch(e){setError(e.message);}}
 async function uploadImage(record,image){setBusy(true);setError('');try{if(!['image/jpeg','image/png','image/webp'].includes(image.type)||image.size>5*1024*1024)throw Error('Select a JPEG, PNG or WebP image up to 5 MB.');const ticket=await api('/evidence/prepare',{method:'POST',data:{module,record_id:record.id,mime_type:image.type,file_size:image.size}});const response=await fetch(ticket.signedUrl,{method:'PUT',headers:{'Content-Type':image.type},body:image});if(!response.ok)throw Error('Image upload failed. Refresh before retrying.');await api('/evidence/finalize',{method:'POST',data:{id:ticket.id}});setRefresh(v=>v+1);}catch(e){setError(e.response?.data?.message||e.message);}finally{setBusy(false);}}
 async function inspectImage(item){try{const result=await api(item.existing?`/existing-evidence/${module}/${item.record_id}/${item.id}`:'/evidence/'+item.id);window.open(result.url,'_blank','noopener,noreferrer');}catch(e){setError(e.response?.data?.message||e.message);}}
 async function quotation(save=false){if(!file)return;setBusy(true);setError('');try{const result=await api('/oos/quotation/'+(save?'import':'preview'),{method:'POST',data:file,headers:{'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(file.name),...(save?{'X-Quotation-Review':JSON.stringify(preview?.plan)}:{})}});setPreview(result);if(save)setRefresh(v=>v+1);}catch(e){setError(e.response?.data?.message||e.message);}finally{setBusy(false);}}
 const activity=['pest','cleaning','training-hk','training-mepc'].includes(module);
 const evidenceByRecord=['cleaning','training-hk','training-mepc'].includes(module);
 const visibleEvidence=(report?.evidence||[]).filter(e=>e.status==='uploaded'&&(!evidenceByRecord||e.record_id===selected?.id));
 const options=report?.read_only||module?.startsWith('training-')?[]:activity?['CREATE',...(selected?.status==='draft'&&!selected.source_kind?['UPDATE','SUBMIT']:[]),...(module==='cleaning'&&selected?.source_kind==='existing_schedule'&&['Planned','Scheduled'].includes(selected.status)?['LINK_FO']:[])]:module==='stores'?['PROPOSE']:module==='maintenance'?['COMPLETE']:module==='thermography'?['Scheduled',...(selected?.status==='Scheduled'?['Completed']:selected?.status==='Completed'?['Client Approved']:[])]:module==='fault'&&selected?['UPDATE']:module==='oos'&&selected&&!selected.retired?[OOS_STAGES[OOS_STAGES.indexOf(selected.status)+1],...(selected.status==='QUOTED'?['RETIRE']:[])].filter(Boolean):[];
 return <section className="retail-report p-4"><header><h1 className="text-2xl font-bold">{titles[module]||'Retail MIS'}</h1><p>{RETAIL_MIS_ROLES[role]} · {access?.states?.join(', ')||'Verifying assigned states…'}</p></header>
  <nav className="my-4 flex flex-wrap gap-3">{(RETAIL_MIS_MODULES[role]||[]).filter(m=>role!=='CENTRAL_MIS'||m!=='oos').map(m=><Link key={m} to={'/reliance-retail/mis/'+m} aria-current={module===m?'page':undefined}>{titles[m]}</Link>)}</nav>
  <div className="flex flex-wrap gap-3"><label>From<input aria-label="Report from" type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>To<input aria-label="Report to" type="date" value={to} onChange={e=>setTo(e.target.value)}/></label><label>Geographic state<select aria-label="Geographic state" value={state} onChange={e=>setState(e.target.value)}><option value="">All assigned states</option>{(access?.states||[]).map(s=><option key={s}>{s}</option>)}</select></label><label>Search<input aria-label="Search report" value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}}/></label><button disabled={busy||!report} onClick={()=>void exportReport()}>Export Excel</button></div>
  <p>TN and PY remain separate geographic permissions; attendance reporting consolidates PY under TN. AP-1 and AP-2 remain separate.</p>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{busy&&<p role="status">Loading…</p>}
  {report?.summary&&<p>Selected reporting date: {report.requested_cutoff || to} | Attendance updated through: {report.attendance_cutoff || 'No uploads for the selected month'}</p>}
  {report?.summary&&<p>Actual man-days: {report.summary.total.total_actual}; attendance percentage: {report.summary.total.overall_pct==null?'N/A':report.summary.total.overall_pct.toFixed(2)+'%'}. Missing AOP never becomes zero.</p>}
  {module==='manpower'&&<p>Read-only October 2026 Excel-reported manpower history. No operational vacancy write workflow exists.</p>}{module==='oos'&&<p>OOS writes remain unavailable until separately approved activation. Commercial and financial reviewer permissions are separate. Retirement preserves original quotations and history.</p>}
  <div className="my-4 overflow-auto"><table className="w-full text-left text-sm"><thead><tr><th>Action</th>{columns.map(c=><th className="p-2" key={c}>{c.replaceAll('_',' ')}</th>)}</tr></thead><tbody>{rows.slice(page*25,page*25+25).map((r,i)=><tr key={r.id||i}><td><button aria-label={'Select record '+(r.store_code||r.reference||r.id||i)} onClick={()=>{setSelected(r);setFields({});setConfirm(false);setAction('');}}>Select</button>{activity&&r.status==='draft'&&!r.source_kind&&<label>Upload image<input aria-label={'Upload image '+r.id} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e=>e.target.files?.[0]&&void uploadImage(r,e.target.files[0])}/></label>}</td>{columns.map(c=><td key={c} className="max-w-xs break-words p-2">{displayCell(c,r[c])}</td>)}</tr>)}</tbody></table></div>
  <p>{rows.length} authorized records</p><button disabled={page===0} onClick={()=>setPage(p=>p-1)}>Previous</button><button disabled={(page+1)*25>=rows.length} onClick={()=>setPage(p=>p+1)}>Next</button>
  {module==='oos'&&selected&&<section aria-label="Quotation history"><h2>Quotation {selected.reference} ? reworks: {selected.rework_count||0}</h2><pre className="overflow-auto">{JSON.stringify(selected.details?.items,null,2)}</pre>{history.map(e=><article key={e.id}><p>{e.created_at} ? {e.action} ? {e.actor_id}</p><pre className="overflow-auto">{JSON.stringify(e.evidence,null,2)}</pre>{e.has_workbook&&<button onClick={async()=>{try{const a=await api('/oos/attachment/'+e.id),bytes=Uint8Array.from(atob(a.original_base64),c=>c.charCodeAt(0)),url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})),link=document.createElement('a');link.href=url;link.download='Quotation_'+e.id+'.xlsx';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(err){setError(err.message);}}}>Download original workbook</button>}</article>)}</section>}
  {visibleEvidence.map((e,index)=><span key={e.id}><button onClick={()=>void inspectImage(e)}>{evidenceByRecord?(e.topic_name?'View photo: '+e.topic_name:'View evidence '+(index+1)):'View image'}</button>{!e.existing&&<button disabled={busy} onClick={async()=>{const reason=window.prompt('Reason for retiring this image reference (original retained)');if(!reason)return;try{await api('/evidence/'+e.id,{method:'DELETE',data:{reason}});setRefresh(v=>v+1);}catch(err){setError(err.response?.data?.message||err.message);}}}>Retire image reference</button>}</span>)}
  {options.length>0&&<form key={[module,from,to,state,refresh].join(':')} onSubmit={command} className="my-4 grid max-w-xl gap-3"><h2 className="font-bold">Operational action</h2><label>Action<select aria-label="Action" required value={action} onChange={e=>{setAction(e.target.value);setConfirm(false);}}><option value="">Select action</option>{options.map(o=><option key={o}>{o}</option>)}</select></label>
   {(action==='CREATE'||module==='stores')&&<><label>Store Code<input required value={fields.store_code||''} onChange={e=>set('store_code',e.target.value)}/></label>{module==='stores'?<><label>Proposed store name<input required onChange={e=>set('store_name',e.target.value)}/></label><label>Proposed city<input onChange={e=>set('city',e.target.value)}/></label></>:<label>Activity date<input required type="date" max={indiaToday()} onChange={e=>set('activity_date',e.target.value)}/></label>}</>}
   {(module==='maintenance'||module==='thermography'&&action==='Scheduled')&&<label>Store<select required onChange={e=>set('store_id',e.target.value)}><option value="">Select store</option>{report?.stores?.map(s=><option key={s.id} value={s.id}>{s.store_code} — {s.store_name}</option>)}</select></label>}
   {module==='maintenance'&&<><label>Kind<select required onChange={e=>set('kind',e.target.value)}><option value="">Select</option><option>CM</option><option>PM</option></select></label><label>Reporting month<input required type="month" onChange={e=>set('month',e.target.value+'-01')}/></label></>}
   {module==='thermography'&&action==='Scheduled'&&<label>Scheduled date<input required type="date" onChange={e=>set('scheduled_date',e.target.value)}/></label>}
   {module==='fault'&&<label>Stage<select required onChange={e=>set('stage',e.target.value)}><option value="">Select stage</option>{RETAIL_FAULT_STAGES.map(s=><option key={s}>{s}</option>)}</select></label>}
   {action==='LINK_FO'&&<label>Existing FO submission ID<input required value={fields.source_id||''} onChange={e=>set('source_id',e.target.value)}/></label>}
   {module==='oos'&&({PO_RECORDED:['po_number','po_date'],COMMERCIALLY_CONFIRMED:['confirmation_ref'],FUND_RECORDED:['fund_ref'],PAYMENT_RECORDED:['payment_ref'],DELIVERED:['delivery_ref','delivery_date']}[action]||[]).map(f=><label key={f}>{f.replaceAll('_',' ')}<input required type={f.endsWith('_date')?'date':'text'} onChange={e=>set(f,e.target.value)}/></label>)}
   {(activity||module==='fault')&&action!=='SUBMIT'&&<label>Remarks<textarea maxLength={2000} value={fields.remarks||''} onChange={e=>set('remarks',e.target.value)}/></label>}
   <label>Reason<input required minLength={3} maxLength={2000} value={fields.reason||''} onChange={e=>set('reason',e.target.value)}/></label><label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/>I reviewed this action and its canonical store scope.</label><button disabled={busy||!confirm||!action}>Confirm {action==='RETIRE'?'audited retirement':'action'}</button>
  </form>}
  {module==='oos'&&<div><label>Quotation workbook<input aria-label="Quotation workbook" type="file" accept=".xlsx" onChange={e=>{setFile(e.target.files?.[0]||null);setPreview(null);setConfirm(false);}}/></label><button disabled={!file||busy} onClick={()=>void quotation()}>Preview quotation</button>{preview&&<><p>{preview.source_rows} rows; {preview.groups?.length} complete quotation groups.</p><pre className="overflow-auto">{JSON.stringify(preview.groups?.map(g=>({reference:g.quotation_number,state:g.state,items:g.items.map(i=>({store_code:i.store_code,description:i.description,quantity:i.quantity,unit_rate:i.unit_rate}))})),null,2)}</pre><pre>{JSON.stringify(preview.plan,null,2)}</pre><label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/>I reviewed this workbook, quotation revisions and complete store scope.</label><button disabled={busy||!confirm} onClick={()=>void quotation(true)}>Import reviewed quotation</button></>}</div>}
  {(module?.startsWith('attendance-')||module==='imports')&&<RetailMisAttendanceUpload key={`${module}:${user?.profileId||user?.id}`} module={module} actor={user?.profileId||user?.id} request={api} disabled={busy} onCommitted={()=>setRefresh(v=>v+1)}/>}
 </section>;
}
