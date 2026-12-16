import {useCallback,useEffect,useRef,useState} from 'react';
import {ArrowLeft, Camera, CheckCircle2, CircleAlert, Eye, Inbox, RefreshCw, Search} from 'lucide-react';
import {useAuth} from '../context/auth-context.js';
import {usePageTitle} from '../hooks/usePageTitle.js';
import {authenticatedApiRequest} from '../services/api.js';
import {compressStandalonePhoto,encodeStandalonePhoto} from '../utils/standalonePhoto.js';
import './standaloneTickets.css';

const base='/api/standalone/tickets';
const pilotBase='/api/standalone/site-master/pilot-tickets';
const choices=['Open','In Progress','Closed'];
const panel='st-card';
const field='st-field';
const button='st-button st-primary';
const secondary='st-button st-secondary';
const message=e=>e?.response?.data?.message || (e?.response?.status===401?'Sign in again to view your tickets.':'Could not complete the request. Please try again.');
const date=new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'});
const when=value=>value&&Number.isFinite(Date.parse(value))?date.format(new Date(value))+' IST':'';
function Status({value}){
 const kind={Open:'open','In Progress':'progress',Closed:'closed'};
 return <span className={'st-chip st-chip-'+(kind[value]||'closed')}>{value}</span>;
}
function Evidence({ticket,kind,readOnly,pilotAdmin}){
 const [photo,setPhoto]=useState(''),[error,setError]=useState(false),[retry,setRetry]=useState(0);
 const title=kind==='before'?'Reported photo':'After photo';
 const label=kind==='before'?(readOnly?'Before · Original Photo':'Original Photo'):(readOnly?'After · Resolution Photo':'After Photo');
 useEffect(()=>{
  const c=new AbortController();
  let objectUrl='';
  authenticatedApiRequest({url:(pilotAdmin?pilotBase:base)+'/'+ticket+'/photo/'+kind,responseType:'blob',signal:c.signal}).then(r=>{
   if(c.signal.aborted)return;
   if(!r.data?.size||r.data.type!=='image/jpeg')throw Error('Invalid photo response');
   objectUrl=URL.createObjectURL(r.data);setPhoto(objectUrl);
  }).catch(()=>{if(!c.signal.aborted)setError(true);});
  return()=>{c.abort();if(objectUrl)URL.revokeObjectURL(objectUrl);};
 },[ticket,kind,pilotAdmin,retry]);
 return <figure className="st-evidence">
  <figcaption>{label}</figcaption>
  <div className="st-photo-frame">
   {photo?<img src={photo} alt={title+' on ticket'} className={kind==='after'?'st-after':''}/>:error?<div className="st-photo-message"><p>Photo couldn’t load.</p><button className={secondary} onClick={()=>{setError(false);setRetry(v=>v+1);}}>Retry photo</button></div>:<p role="status" className="st-photo-message">Loading photo…</p>}
  </div>
 </figure>;
}
function TicketDetail({item,refresh,onBack,readOnly,pilotAdmin}){
 const titleRef=useRef(null);
 useEffect(()=>{titleRef.current?.focus();},[]);
 const [note,setNote]=useState(''),[file,setFile]=useState(null),[preview,setPreview]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[result,setResult]=useState('');
 const pending=useRef(false),input=useRef(null),photoPending=useRef(false);
 const [preparingPhoto,setPreparingPhoto]=useState(false);
 useEffect(()=>{
  if(!file){setPreview('');return;}
  const url=URL.createObjectURL(file);setPreview(url);return()=>URL.revokeObjectURL(url);
 },[file]);
 function selectPhoto(photo){setFile(photo);}
 async function choosePhoto(e){
  const photo=e.currentTarget.files?.[0];e.currentTarget.value='';
  if(!photo||pending.current||photoPending.current)return;
  photoPending.current=true;setPreparingPhoto(true);setError('');selectPhoto(null);
  try{selectPhoto(await compressStandalonePhoto(photo));}catch(e){setError(e.message);}
  finally{photoPending.current=false;setPreparingPhoto(false);}
 }
 async function send(action){
  if(pending.current||photoPending.current)return;
  setError('');setResult('');
  if(action==='close'&&(!note.trim()||!file)){setError('Add a resolution note and an After photo.');return;}
  pending.current=true;setBusy(true);
  try{
   const data=action==='close'?{resolution:note.trim(),photo:await encodeStandalonePhoto(file)}:{};
   const response=await authenticatedApiRequest({url:base+'/'+item.id+'/'+action,method:'POST',data});
   setResult(action==='close'?'Ticket closed. No WhatsApp message was sent.':'Ticket accepted.');
   if(action==='close'){selectPhoto(null);setNote('');}
   refresh({...item,status:response.data.status,...(action==='close'?{resolution:data.resolution,has_after_photo:true}:{})});
  }catch(e){setError(e?.message==='The photo could not be read.'?e.message:message(e));}
  finally{pending.current=false;setBusy(false);}
 }
 return <section className="st-stack" aria-label="Ticket detail">
  <div><button type="button" className={secondary} onClick={onBack} disabled={busy}><ArrowLeft size={18} aria-hidden="true"/>Back to queue</button></div>
  <header className="st-header">
   <div>
    <div className="st-ticket-title"><h1 ref={titleRef} tabIndex={-1}>{item.reference}</h1><Status value={item.status}/><span className="st-chip st-service">{item.service}</span></div>
    <p>{[item.site_name,item.branch,when(item.created_at)&&'Reported '+when(item.created_at)].filter(Boolean).join(' · ')}</p>
   </div>
   {readOnly&&<p className="st-readonly"><Eye size={18} aria-hidden="true"/>Read-only · {pilotAdmin?'QPMS test site':'Operations Manager'}</p>}
  </header>
  <div className="st-detail-grid">
   <section className="st-card st-detail-card">
    <div className="st-card-heading"><h2>Reported Issue</h2>{readOnly&&<span className="st-mono">{when(item.created_at)}</span>}</div>
    <p className="st-issue">{item.issue}</p>
    <Evidence ticket={item.id} kind="before" readOnly={readOnly} pilotAdmin={pilotAdmin}/>
   </section>
   <section className="st-card st-detail-card" aria-label="Ticket resolution">
    <div className={'st-card-heading'+(item.status==='Open'&&item.can_update?' st-heading-plain':'')}>
     <h2>{item.status==='Closed'?(readOnly?'Resolution Summary':<><CheckCircle2 aria-hidden="true" size={20} className="st-success"/>Ticket Closed</>):item.status==='In Progress'?'Resolution Update':item.can_update?'Accept Assignment':'Assignment'}</h2>
     {item.status==='Closed'&&when(item.closed_at)&&<span className="st-mono">{readOnly?'Closed ':''}{when(item.closed_at)}</span>}
     {item.status==='In Progress'&&item.can_update&&<span>Required to close</span>}
    </div>
    {item.status==='Open'&&<p>{item.can_update?'Review the reported issue and original photo. Accept this ticket to start work and unlock resolution upload.':'Waiting for the assigned Field Officer to accept this ticket.'}</p>}
    {item.status==='In Progress'&&!item.can_update&&<p>Waiting for the Field Officer’s resolution and After photo.</p>}
    {item.resolution&&<div className="st-resolution"><h3>{readOnly?'Resolution Note':'Saved Resolution Note'}</h3><p className="st-inset">{item.resolution}</p></div>}
    {item.has_after_photo&&<Evidence ticket={item.id} kind="after" readOnly={readOnly} pilotAdmin={pilotAdmin}/>}
    {error&&<div role="alert" className="st-error small"><CircleAlert size={18} aria-hidden="true"/><p>{error}</p></div>}
    {result&&<p role="status" className="st-success">{result}</p>}
    {item.can_update&&item.status==='Open'&&<div className="st-buttons"><button type="button" className={button} disabled={busy} onClick={()=>send('accept')}><CheckCircle2 size={18} aria-hidden="true"/>{busy?'Accepting…':'Accept Ticket'}</button></div>}
    {item.can_update&&item.status==='In Progress'&&<form onSubmit={e=>{e.preventDefault();send('close');}}>
     <fieldset disabled={busy} className="st-detail-form">
      <legend className="sr-only">Close ticket</legend>
      <label><span>Resolution Note <span aria-hidden="true" className="st-required">*</span></span><textarea className={field} value={note} placeholder="Describe the corrective action taken..." onChange={e=>setNote(e.target.value)} required maxLength={500} rows={3}/></label>
      <div className="st-resolution">
       <p>After Photo <span aria-hidden="true" className="st-required">*</span></p>
       <input ref={input} className="sr-only" aria-label="After photo file" tabIndex={-1} type="file" accept="image/jpeg,image/png,image/webp" disabled={preparingPhoto} onChange={choosePhoto}/>
       {preparingPhoto?<p role="status">Preparing photo…</p>:preview?<div className="st-selected st-inset"><img src={preview} alt="Selected After photo"/><div><strong>{file?.name}</strong><p>Ready to upload</p></div><div className="st-photo-actions"><button type="button" className={secondary} disabled={busy} onClick={()=>input.current?.click()}>Replace</button><button type="button" className={secondary+' st-required'} disabled={busy} onClick={()=>{selectPhoto(null);if(input.current)input.current.value='';}}>Remove</button></div></div>
       :<button type="button" className="st-upload st-inset" disabled={busy} onClick={()=>input.current?.click()}><span><Camera size={22} aria-hidden="true"/></span><strong>Add After Photo</strong><small>Capture from camera or choose an image from gallery</small></button>}
      </div>
      <div className="st-buttons"><button className={button} disabled={busy||preparingPhoto||!file||!note.trim()}><CheckCircle2 size={18} aria-hidden="true"/>{busy?'Closing…':'Close Ticket'}</button></div>
     </fieldset>
    </form>}
   </section>
  </div>
 </section>;
}
export default function StandaloneTickets({pilotAdmin=false}){
 usePageTitle(pilotAdmin?'QPMS Test Tickets':'Standalone Tickets');
 const {user}=useAuth();
 return <TicketWorkspace key={user?.profileId||'no-profile'} pilotAdmin={pilotAdmin} readOnly={pilotAdmin||user?.rawRole==='Operations Manager'}/>;
}
function TicketWorkspace({readOnly,pilotAdmin}){
 const [rows,setRows]=useState([]),[cursor,setCursor]=useState(null),[status,setStatus]=useState(''),[query,setQuery]=useState(''),[loading,setLoading]=useState(true),[error,setError]=useState(''),[open,setOpen]=useState(null);
 const request=useRef(null);
 const load=useCallback(async(filter,after=null)=>{
  request.current?.abort();
  const c=new AbortController();request.current=c;
  setLoading(true);setError('');
  try{
   const r=await authenticatedApiRequest({url:pilotAdmin?pilotBase:base,params:{status:filter||undefined,...(after||{})},signal:c.signal});
   if(c.signal.aborted)return;
   if(!Array.isArray(r.data?.tickets))throw Error('Missing ticket list');
   setRows(old=>after?[...new Map([...old,...r.data.tickets].map(x=>[x.id,x])).values()]:r.data.tickets);
   setCursor(r.data.next||null);
  }catch(e){if(!c.signal.aborted){setError(message(e));if(!after||[401,403].includes(e?.response?.status)){setRows([]);setCursor(null);setOpen(null);}}}
  finally{if(!c.signal.aborted)setLoading(false);}
 },[pilotAdmin]);
 useEffect(()=>{
  const timer=setTimeout(()=>load(''),0);
  return()=>{clearTimeout(timer);request.current?.abort();};
 },[load]);
 const q=query.trim().toLowerCase();
 const filtered=rows.filter(t=>(!status||t.status===status)&&(!q||[t.reference,t.site_name,t.branch,t.service].some(v=>String(v||'').toLowerCase().includes(q))));
 const selected=rows.find(row=>row.id===open);
 const queueFocus=useRef(null);
 function back(){
  setOpen(null);
  requestAnimationFrame(()=>{
   const trigger=queueFocus.current?.querySelectorAll('button[data-ticket]');
   const match=Array.from(trigger||[]).find(button=>button.dataset.ticket===open);
   (match||queueFocus.current)?.focus();
  });
 }
 function updated(ticket){setRows(old=>old.map(row=>row.id===ticket.id?ticket:row));}
 const refreshQueue=()=>load(status);
 function changeFilter(value){
  if(status===value)return;
  setRows([]);setCursor(null);setStatus(value);load(value);
 }
 return <div className="st-workspace">
  {selected ? <TicketDetail key={selected.id} item={readOnly?{...selected,can_update:false}:selected} refresh={updated} onBack={back} readOnly={readOnly} pilotAdmin={pilotAdmin}/> : <section ref={queueFocus} tabIndex={-1} className="st-stack" aria-label="Ticket queue">
   <header className="st-header">
    <div><h1>Standalone Tickets</h1><p>{pilotAdmin?'Submitted tickets for the QPMS test site. This view is read-only.':readOnly?'Assigned standalone site tickets for your active sites. This view is read-only.':'Assigned standalone site tickets for your active sites.'}</p></div>
    <button type="button" className={secondary} disabled={loading} onClick={refreshQueue}><RefreshCw size={18} aria-hidden="true"/>Refresh</button>
   </header>
   <div className={panel+' st-filters'}>
    <div role="group" aria-label="Filter by status" className="st-filter-chips">
     {['',...choices].map(value=><button type="button" key={value} onClick={()=>changeFilter(value)} aria-pressed={value===status} className="st-filter">{value||'All statuses'}</button>)}
    </div>
    <label className="st-search">
     <span className="sr-only">Search loaded tickets by reference, site, branch, or service</span>
     <Search size={18} aria-hidden="true"/>
     <input className={field} type="search" placeholder="Search reference, site, branch, or service..." value={query} onChange={e=>setQuery(e.target.value)}/>
    </label>
   </div>
   {error&&<section role="alert" className={panel+' st-queue-state'}><span className="st-state-icon st-error"><CircleAlert size={24} aria-hidden="true"/></span><div><h2>Unable to load tickets</h2><p>{error}</p></div><button className={button} onClick={refreshQueue}><RefreshCw size={18} aria-hidden="true"/>Retry</button></section>}
   {loading&&<section role="status" aria-label="Loading tickets" className={panel+' st-skeleton'}><span className="sr-only">Loading tickets…</span>{[0,1,2,3].map(index=><div key={index} aria-hidden="true"/>)}</section>}
   {!loading&&!error&&!filtered.length&&<section className={panel+' st-queue-state'}><span className="st-state-icon st-inset"><Inbox size={24} aria-hidden="true"/></span><div><h2>No matching tickets</h2><p>{q?'No matches in the loaded tickets.':pilotAdmin?'No QPMS test tickets match this status.':'No assigned tickets match this status.'}</p></div>{(q||status)&&<button className={secondary} onClick={()=>{setQuery('');changeFilter('');}}>Clear filters</button>}</section>}
   {!!filtered.length&&<div className={panel+' st-table-card'}>
    <table className="st-table">
     <thead><tr><th scope="col">Ticket Ref</th><th scope="col">Site</th><th scope="col">Service</th><th scope="col">Branch</th><th scope="col">Date &amp; Time (IST)</th><th scope="col">Status</th></tr></thead>
     <tbody>{filtered.map(t=><tr key={t.id} onClick={()=>setOpen(t.id)}>
      <td><button type="button" data-ticket={t.id} className="st-ref" onClick={e=>{e.stopPropagation();setOpen(t.id);}}>{t.reference}</button></td>
      <td className="st-site">{t.site_name}<span className="st-mobile-facts">{[t.service,t.branch,when(t.created_at)].filter(Boolean).join(' · ')}</span></td>
      <td className="st-table-service"><span className="st-chip st-service">{t.service}</span></td>
      <td className="st-table-branch">{t.branch}</td>
      <td className="st-table-date st-mono">{when(t.created_at)}</td>
      <td className="st-table-status"><Status value={t.status}/></td>
     </tr>)}</tbody>
    </table>
   </div>}
   {cursor&&<div className="st-load-more"><button type="button" className={secondary} disabled={loading} onClick={()=>load(status,cursor)}>Load more</button></div>}
  </section>}
 </div>;
}
