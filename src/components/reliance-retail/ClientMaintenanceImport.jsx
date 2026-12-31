import {useState} from 'react';
import {authenticatedApiRequest} from '../../services/api.js';
import {indiaToday} from '../../../backend/shared/retailAttendance.js';

const label=s=>s==='KN'?'KA':s==='TN'?'TN + PY':s;
export default function ClientMaintenanceImport({month,onSaved,onClose}){
 const last=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10);
 const [asOf,setAsOf]=useState(last<indiaToday()?last:indiaToday());
 const [file,setFile]=useState(null),[preview,setPreview]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function submit(confirm=false){
  if(!file||busy)return;setBusy(true);setError('');
  try{
   const headers={'Content-Type':'application/octet-stream','x-file-name':encodeURIComponent(file.name)};
   if(confirm){headers['x-preview-sha256']=preview.sha256;headers['x-preview-current']=encodeURIComponent(JSON.stringify(preview.current));}
   const {data}=await authenticatedApiRequest({method:'POST',url:'/api/reliance-retail/operations/maintenance/client-report/'+(confirm?'confirm':'preview'),data:await file.arrayBuffer(),headers,params:{month,as_of:asOf}});
   if(confirm){onSaved(data.result.receipt);onClose();}else setPreview(data.result);
  }catch(e){setError(e.response?.data?.message||e.message);if(confirm)setPreview(null);}
  finally{setBusy(false);}
 }
 return <section className="retail-report-panel" aria-label="Import client CM/PM report">
  <div className="retail-report-panel-heading"><h2>Import client Excel</h2><button type="button" disabled={busy} onClick={onClose}>Close</button></div>
  <p className="retail-report-description">Upload the client workbook (Ticket Details, CM or PM sheet). Only QPMS task rows are counted. CM and PM are detected from the task name. Daily reports replace the displayed snapshot, not the recorded call audit.</p>
  <div className="retail-report-filters"><label>Report date<input type="date" value={asOf} min={month+'-01'} max={last<indiaToday()?last:indiaToday()} disabled={busy} onChange={e=>{setAsOf(e.target.value);setPreview(null);}}/></label>
   <label>Excel file<input type="file" accept=".xls,.xlsx,.xlsb" disabled={busy} onChange={e=>{setFile(e.target.files?.[0]||null);setPreview(null);}}/></label>
   <button type="button" disabled={!file||!asOf||busy} onClick={()=>void submit()}>Preview counts</button></div>
  {error&&<p role="alert">{error}</p>}{busy&&<p role="status">Checking report…</p>}
  {preview&&<><p>{preview.matched.toLocaleString('en-IN')} QPMS task rows · {preview.other_vendors.toLocaleString('en-IN')} other-vendor rows excluded. {preview.repeated_ids>0&&`${preview.repeated_ids} repeated source IDs retained as task rows.`}</p>
   {!!preview.excluded_states.length&&<p role="alert">Outside the six reporting states or unknown state labels, excluded: {preview.excluded_states.map(r=>r.state+' ('+r.count+')').join(', ')}. Review before saving.</p>}
   <div className="retail-report-table"><table><thead><tr>{['State','Call','Total','Completed','Pending','Completion','Previous report'].map(h=><th key={h}>{h}</th>)}</tr></thead>
   <tbody>{preview.rows.map(r=>{const old=preview.current.find(x=>x.reporting_state===r.reporting_state&&x.kind===r.kind)?.previous;return <tr key={r.reporting_state+r.kind}><td>{label(r.reporting_state)}</td><td>{r.kind}</td><td>{r.total_tasks}</td><td>{r.completed_tasks}</td><td>{r.pending_tasks}</td><td>{r.reported_percentage.toFixed(2)}%</td><td>{old?old.reported_on+' · '+(old.completed_tasks??'—')+'/'+(old.total_tasks??'—'):'No prior report'}</td></tr>;})}</tbody></table></div>
   <p className="retail-report-description">Use the complete cumulative report for each reporting state and call type, not a daily delta or partial state file. Combine split Karnataka/Telangana regions before importing if applicable. Missing states keep their previous figures; same-day corrections retain an audit trail.</p>
   <button type="button" disabled={busy} onClick={()=>void submit(true)}>Confirm and save counts</button></>}
 </section>;
}
