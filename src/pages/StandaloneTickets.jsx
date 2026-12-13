import {useEffect,useRef,useState} from 'react';
import PageHeader from '../components/PageHeader.jsx';
import {useAuth} from '../context/auth-context.js';
import {usePageTitle} from '../hooks/usePageTitle.js';
import {authenticatedApiRequest} from '../services/api.js';

const base='/api/standalone/tickets';
const choices=['Open','In Progress','Closed'];
const panel='rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 sm:p-5';
const field='mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-950 dark:border-slate-600 dark:bg-slate-950 dark:text-white';
const button='min-h-11 rounded-xl bg-blue-700 px-4 py-2 font-semibold text-white hover:bg-blue-800 disabled:opacity-50';
const secondary='min-h-11 rounded-xl border border-slate-300 px-4 py-2 font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50 dark:border-slate-600 dark:text-blue-200 dark:hover:bg-slate-800';
const message=e=>e?.response?.data?.message || (e?.response?.status===401?'Sign in again to view your tickets.':'Could not complete the request. Please try again.');
const date=new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'});
const when=value=>value&&Number.isFinite(Date.parse(value))?date.format(new Date(value))+' IST':'';
const validPhoto=f=>f?.size>0&&f.size<=5_000_000&&['image/jpeg','image/png','image/webp'].includes(f.type);
const encode=f=>new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(new Error('The photo could not be read.'));r.readAsDataURL(f);});
function Status({value}){
 const colour={Open:'bg-amber-100 text-amber-900','In Progress':'bg-blue-100 text-blue-900',Closed:'bg-emerald-100 text-emerald-900'};
 return <span className={'inline-flex rounded-full px-3 py-1 text-xs font-bold '+(colour[value]||'bg-slate-200 text-slate-900')}>{value}</span>;
}
function Evidence({ticket,kind}){
 const [photo,setPhoto]=useState(''),[error,setError]=useState(false),[retry,setRetry]=useState(0);
 const title=kind==='before'?'Reported photo':'After photo';
 useEffect(()=>{
  const c=new AbortController();
  let objectUrl='';
  authenticatedApiRequest({url:base+'/'+ticket+'/photo/'+kind,responseType:'blob',signal:c.signal}).then(r=>{
   if(c.signal.aborted)return;
   if(!r.data?.size||r.data.type!=='image/jpeg')throw Error('Invalid photo response');
   objectUrl=URL.createObjectURL(r.data);setPhoto(objectUrl);
  }).catch(()=>{if(!c.signal.aborted)setError(true);});
  return()=>{c.abort();if(objectUrl)URL.revokeObjectURL(objectUrl);};
 },[ticket,kind,retry]);
 return <figure className="min-w-0 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
   <figcaption className="mb-2 text-sm font-semibold">{title}</figcaption>
   {photo?<img src={photo} alt={title+' on ticket'} className="max-h-72 w-full rounded-lg object-contain"/>:error?<div><p className="text-sm">Photo couldn’t load.</p><button className={secondary} onClick={()=>{setError(false);setRetry(v=>v+1);}}>Retry photo</button></div>:<p role="status" className="text-sm">Loading photo…</p>}
 </figure>;
}
function TicketDetail({item,refresh}){
 const [note,setNote]=useState(''),[file,setFile]=useState(null),[preview,setPreview]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[result,setResult]=useState('');
 const pending=useRef(false),input=useRef(null);
 useEffect(()=>{if(!file){setPreview('');return;}const url=URL.createObjectURL(file);setPreview(url);return()=>URL.revokeObjectURL(url);},[file]);
 async function send(action){
  if(pending.current)return;
  setError('');setResult('');
  if(action==='close'&&(!note.trim()||!validPhoto(file))){setError('Add a resolution note and a JPEG, PNG or WebP After photo up to 5 MB.');return;}
  pending.current=true;setBusy(true);
  try{
   const data=action==='close'?{resolution:note.trim(),photo:await encode(file)}:{};
   const response=await authenticatedApiRequest({url:base+'/'+item.id+'/'+action,method:'POST',data});
   setResult(action==='close'?'Ticket closed. No WhatsApp message was sent.':'Ticket accepted.');
   if(action==='close'){setFile(null);setNote('');}
   refresh({...item,status:response.data.status,...(action==='close'?{resolution:data.resolution,has_after_photo:true}:{})});
  }catch(e){setError(e?.message==='The photo could not be read.'?e.message:message(e));}
  finally{pending.current=false;setBusy(false);}
 }
 return <div className="space-y-4 border-t border-slate-200 pt-4 dark:border-slate-700">
  <p className="whitespace-pre-wrap break-words text-sm text-slate-700 dark:text-slate-200">{item.issue}</p>
  <div className="grid gap-3 sm:grid-cols-2">
   <Evidence ticket={item.id} kind="before"/>
   {item.has_after_photo&&<Evidence ticket={item.id} kind="after"/>}
  </div>
  {item.resolution&&<div><h3 className="font-semibold">Resolution</h3><p className="whitespace-pre-wrap break-words text-sm">{item.resolution}</p>{when(item.closed_at)&&<p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Closed {when(item.closed_at)}</p>}</div>}
  {error&&<p role="alert" className="rounded-xl bg-red-50 p-3 text-red-800">{error}</p>}
  {result&&<p role="status" className="font-medium text-emerald-800 dark:text-emerald-300">{result}</p>}
  {item.can_update&&item.status==='Open'&&<button type="button" className={button} disabled={busy} onClick={()=>send('accept')}>{busy?'Accepting…':'Accept ticket'}</button>}
  {item.can_update&&item.status==='In Progress'&&<form onSubmit={e=>{e.preventDefault();send('close');}}>
   <fieldset disabled={busy} className="space-y-3">
    <legend className="font-bold">Close ticket</legend>
    <label className="block text-sm font-semibold">Resolution note<textarea className={field} value={note} onChange={e=>setNote(e.target.value)} required maxLength={500} rows={3}/></label>
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800">
     <p className="text-sm font-semibold">After photo · required</p>
     {preview&&<div className="my-2 flex items-center gap-3"><img src={preview} alt="Selected After photo" className="h-16 w-16 rounded-lg object-cover"/><span className="break-all text-sm">{file?.name}</span></div>}
     <input ref={input} className="sr-only" aria-label="After photo file" tabIndex={-1} type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{const f=e.target.files?.[0];if(!f)return;if(!validPhoto(f)){setError('Choose a JPEG, PNG or WebP photo up to 5 MB.');e.target.value='';return;}setError('');setFile(f);}}/>
     <div className="mt-2 flex flex-wrap gap-2"><button type="button" className={secondary} onClick={()=>input.current?.click()}>{file?'Replace After photo':'Add After photo'}</button>
      {file&&<button type="button" className={secondary} onClick={()=>{setFile(null);if(input.current)input.current.value='';}}>Remove</button>}
     </div>
    </div>
    <button className={button} disabled={busy||!file||!note.trim()}>{busy?'Closing…':'Close ticket'}</button>
   </fieldset>
  </form>}
 </div>;
}
export default function StandaloneTickets(){
 usePageTitle('Standalone Tickets');
 const {user}=useAuth();
 return <TicketWorkspace key={user?.profileId||'no-profile'} readOnly={user?.rawRole==='Operations Manager'}/>;
}
function TicketWorkspace({readOnly}){
 const [rows,setRows]=useState([]),[cursor,setCursor]=useState(null),[status,setStatus]=useState(''),[query,setQuery]=useState(''),[loading,setLoading]=useState(true),[error,setError]=useState(''),[open,setOpen]=useState(null);
 const [revision,refresh]=useState(0);
 const request=useRef(null);
 async function load(filter,after=null){
  request.current?.abort();
  const c=new AbortController();request.current=c;
  setLoading(true);setError('');
  try{
   const r=await authenticatedApiRequest({url:base,params:{status:filter||undefined,...(after||{})},signal:c.signal});
   if(c.signal.aborted)return;
   if(!Array.isArray(r.data?.tickets))throw Error('Missing ticket list');
   setRows(old=>after?[...new Map([...old,...r.data.tickets].map(x=>[x.id,x])).values()]:r.data.tickets);
   setCursor(r.data.next||null);
  }catch(e){if(!c.signal.aborted){setError(message(e));if(!after||[401,403].includes(e?.response?.status)){setRows([]);setCursor(null);setOpen(null);}}}
  finally{if(!c.signal.aborted)setLoading(false);}
 }
 useEffect(()=>{load(status);return()=>request.current?.abort();},[status,revision]);
 const q=query.trim().toLowerCase(),filtered=rows.filter(t=>(!status||t.status===status||open===t.id)&&(!q||[t.reference,t.site_name,t.branch,t.service].some(v=>String(v||'').toLowerCase().includes(q))));
 function updated(ticket){
  setRows(old=>old.map(row=>row.id===ticket.id?ticket:row));
  // Keep the open ticket and its confirmation visible until the next explicit refresh.
 }
 return <div className="space-y-4">
  <PageHeader title="Standalone Tickets" description={readOnly?'Review tickets and photos for your assigned sites. This view is read-only.':'Review and resolve tickets for your assigned sites.'} actions={<button className={secondary} disabled={loading} onClick={()=>{setOpen(null);refresh(v=>v+1);}}>Refresh</button>}/>
  <div className={panel+' grid gap-3 sm:grid-cols-2'}>
   <label className="text-sm font-semibold">Status<select className={field} value={status} onChange={e=>{setRows([]);setCursor(null);setLoading(true);setOpen(null);setStatus(e.target.value);}}><option value="">All statuses</option>{choices.map(s=><option key={s}>{s}</option>)}</select></label>
   <label className="text-sm font-semibold">Search loaded tickets<input className={field} type="search" placeholder="Ticket reference, site, branch or service" value={query} onChange={e=>setQuery(e.target.value)}/></label>
  </div>
  {error&&<p role="alert" className="rounded-xl bg-red-50 p-3 text-red-800">{error}</p>}
  {loading&&<p role="status" className="text-sm text-slate-600 dark:text-slate-300">Loading tickets…</p>}
  {!loading&&!error&&!filtered.length&&<p className={panel}>{q?'No matches in the loaded tickets.':'No assigned tickets match this status.'}</p>}
  <ul className="space-y-3">
   {filtered.map(t=><li key={t.id} className={panel+' space-y-3'}>
    <button type="button" className="flex min-h-11 w-full flex-wrap items-start justify-between gap-2 text-left" aria-expanded={open===t.id} onClick={()=>setOpen(open===t.id?null:t.id)}>
     <span className="min-w-0"><span className="block break-words font-bold">{t.site_name}</span><span className="block break-all text-sm text-slate-600 dark:text-slate-300">{t.reference}</span><span className="block text-sm text-slate-600 dark:text-slate-300">{[t.service,t.branch,when(t.created_at)].filter(Boolean).join(' · ')}</span></span>
     <span className="flex items-center gap-2"><Status value={t.status}/>{status&&t.status!==status&&<span className="text-xs text-slate-600 dark:text-slate-300">Just updated</span>}<span className="text-sm font-semibold text-blue-800 dark:text-blue-200">{open===t.id?'Hide':'View'}</span></span>
    </button>
    {open===t.id&&<TicketDetail key={t.id} item={readOnly?{...t,can_update:false}:t} refresh={updated}/>}
   </li>)}
  </ul>
  {cursor&&<button type="button" className={secondary} disabled={loading} onClick={()=>load(status,cursor)}>Load more</button>}
 </div>;
}
