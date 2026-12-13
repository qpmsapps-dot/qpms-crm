import {useCallback,useEffect,useRef,useState} from 'react';
import {ArrowLeft, ArrowRight, Camera, CircleAlert, Inbox, RefreshCw, Search} from 'lucide-react';
import PageHeader from '../components/PageHeader.jsx';
import {useAuth} from '../context/auth-context.js';
import {usePageTitle} from '../hooks/usePageTitle.js';
import {authenticatedApiRequest} from '../services/api.js';

const base='/api/standalone/tickets';
const choices=['Open','In Progress','Closed'];
const panel='rounded-2xl border border-white bg-[#f1f5fb] p-4 shadow-[0_8px_22px_#263d6212] dark:border-slate-700 dark:bg-slate-900 sm:p-5';
const field='mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-950 dark:border-slate-600 dark:bg-slate-950 dark:text-white';
const button='min-h-11 rounded-xl bg-blue-700 px-4 py-2 font-semibold text-white hover:bg-blue-800 disabled:opacity-50';
const secondary='inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white/70 px-4 py-2 font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-900 dark:text-blue-200 dark:hover:bg-slate-800';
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
function TicketDetail({item,refresh,onBack,readOnly}){
 const titleRef=useRef(null);
 useEffect(()=>{titleRef.current?.focus();},[]);
 const [note,setNote]=useState(''),[file,setFile]=useState(null),[preview,setPreview]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[result,setResult]=useState('');
 const pending=useRef(false),input=useRef(null);
 useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview);},[preview]);
 function selectPhoto(photo){setFile(photo);setPreview(photo?URL.createObjectURL(photo):'');}
 async function send(action){
  if(pending.current)return;
  setError('');setResult('');
  if(action==='close'&&(!note.trim()||!validPhoto(file))){setError('Add a resolution note and a JPEG, PNG or WebP After photo up to 5 MB.');return;}
  pending.current=true;setBusy(true);
  try{
   const data=action==='close'?{resolution:note.trim(),photo:await encode(file)}:{};
   const response=await authenticatedApiRequest({url:base+'/'+item.id+'/'+action,method:'POST',data});
   setResult(action==='close'?'Ticket closed. No WhatsApp message was sent.':'Ticket accepted.');
   if(action==='close'){selectPhoto(null);setNote('');}
   refresh({...item,status:response.data.status,...(action==='close'?{resolution:data.resolution,has_after_photo:true}:{})});
  }catch(e){setError(e?.message==='The photo could not be read.'?e.message:message(e));}
  finally{pending.current=false;setBusy(false);}
 }
 return <section className="space-y-4" aria-label="Ticket detail">
  <button type="button" className={secondary} onClick={onBack} disabled={busy}><ArrowLeft size={16} aria-hidden="true"/>Back to queue</button>
  <header className={panel+' space-y-2'}>
   <div className="flex flex-wrap items-center gap-2"><h1 ref={titleRef} tabIndex={-1} className="break-all text-2xl font-bold">{item.reference}</h1><Status value={item.status}/><span className="rounded-full bg-slate-200 px-3 py-1 text-xs font-semibold text-slate-800 dark:bg-slate-700 dark:text-white">{item.service}</span></div>
   <p className="break-words text-sm text-slate-700 dark:text-slate-200">{[item.site_name,item.branch,when(item.created_at)].filter(Boolean).join(' · ')}</p>
   {readOnly&&<p className="text-sm font-medium">Read-only · Operations Manager</p>}
  </header>
  <div className="grid gap-4 lg:grid-cols-2">
  <section className={panel+' space-y-3'}>
   <h2 className="font-bold">Reported issue</h2>
   <p className="whitespace-pre-wrap break-words text-sm text-slate-700 dark:text-slate-200">{item.issue}</p>
   <Evidence ticket={item.id} kind="before"/>
  </section>
  <section className={panel+' min-w-0 space-y-3'} aria-label="Ticket resolution">
  <h2 className="font-bold">{item.status==='Closed'?'Resolution summary':item.status==='In Progress'?'Resolution update':'Assignment'}</h2>
  {item.status==='Open'&&<p className="text-sm">{item.can_update?'Review the issue and reported photo before accepting this ticket.':'Waiting for the assigned Field Officer to accept this ticket.'}</p>}
  {item.status==='In Progress'&&!item.can_update&&<p className="text-sm">Waiting for the Field Officer’s resolution and After photo.</p>}
  {item.resolution&&<div><h3 className="font-semibold">Resolution note</h3><p className="whitespace-pre-wrap break-words text-sm">{item.resolution}</p>{when(item.closed_at)&&<p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Closed {when(item.closed_at)}</p>}</div>}
  {item.has_after_photo&&<Evidence ticket={item.id} kind="after"/>}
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
     <input ref={input} className="sr-only" aria-label="After photo file" tabIndex={-1} type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{const f=e.target.files?.[0];if(!f)return;if(!validPhoto(f)){setError('Choose a JPEG, PNG or WebP photo up to 5 MB.');e.target.value='';return;}setError('');selectPhoto(f);e.target.value='';}}/>
     <div className="mt-2 flex flex-wrap gap-2"><button type="button" className={secondary} onClick={()=>input.current?.click()}><Camera size={16} aria-hidden="true"/>{file?'Replace After photo':'Add After photo'}</button>
      {file&&<button type="button" className={secondary} onClick={()=>{selectPhoto(null);if(input.current)input.current.value='';}}>Remove</button>}
     </div>
    </div>
    <button className={button} disabled={busy||!file||!note.trim()}>{busy?'Closing…':'Close ticket'}</button>
   </fieldset>
  </form>}
  </section>
  </div>
 </section>;
}
export default function StandaloneTickets(){
 usePageTitle('Standalone Tickets');
 const {user}=useAuth();
 return <TicketWorkspace key={user?.profileId||'no-profile'} readOnly={user?.rawRole==='Operations Manager'}/>;
}
function TicketWorkspace({readOnly}){
 const [rows,setRows]=useState([]),[cursor,setCursor]=useState(null),[status,setStatus]=useState(''),[query,setQuery]=useState(''),[loading,setLoading]=useState(true),[error,setError]=useState(''),[open,setOpen]=useState(null);
 const request=useRef(null);
 const load=useCallback(async(filter,after=null)=>{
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
 },[]);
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
 return <div className="space-y-4 rounded-2xl bg-[#e8eef7] p-2 text-slate-900 dark:bg-slate-950 dark:text-slate-100 sm:p-5">
  {selected ? <TicketDetail key={selected.id} item={readOnly?{...selected,can_update:false}:selected} refresh={updated} onBack={back} readOnly={readOnly}/> : <section ref={queueFocus} tabIndex={-1} className="space-y-4" aria-label="Ticket queue">
  <PageHeader title="Standalone Tickets" description={readOnly?'Review tickets and photos for your assigned sites. This view is read-only.':'Review and resolve tickets for your assigned sites.'} actions={<button className={secondary} disabled={loading} onClick={refreshQueue}><RefreshCw size={16} aria-hidden="true"/>Refresh</button>}/>
  <div className={panel}>
   <div className="flex flex-wrap items-center justify-between gap-3">
    <div role="group" aria-label="Status" className="flex flex-wrap gap-1 rounded-2xl bg-slate-200/85 p-1 dark:bg-slate-800">
     {['',...choices].map(value=><button type="button" key={value} onClick={()=>changeFilter(value)} aria-pressed={value===status} className={'min-h-11 rounded-xl px-3 py-2 text-sm font-semibold '+(value===status?'bg-blue-700 text-white shadow-sm':'text-slate-700 hover:bg-white/70 dark:text-slate-200 dark:hover:bg-slate-700')}>{value||'All statuses'}</button>)}
    </div>
    <label className="relative block w-full max-w-sm">
     <span className="sr-only">Search loaded tickets</span>
     <Search size={17} aria-hidden="true" className="pointer-events-none absolute left-3 top-3.5 text-slate-500 dark:text-slate-400"/>
     <input className={field+' !mt-0 min-h-11 !pl-10'} type="search" placeholder="Search loaded tickets" value={query} onChange={e=>setQuery(e.target.value)}/>
    </label>
   </div>
  </div>
  {error&&<div role="alert" className={panel+' flex flex-wrap items-center gap-3'}><CircleAlert size={20} aria-hidden="true"/><p>{error}</p><button className={secondary} onClick={refreshQueue}>Retry</button></div>}
  {loading&&<p role="status" className={panel+' text-sm'}>Loading tickets…</p>}
  {!loading&&!error&&!filtered.length&&<div className={panel+' flex flex-col items-center gap-3 py-8 text-center'}><Inbox size={26} aria-hidden="true"/><p>{q?'No matches in the loaded tickets.':'No assigned tickets match this status.'}</p>{(q||status)&&<button className={secondary} onClick={()=>{setQuery('');changeFilter('');}}>Clear filters</button>}</div>}
  {!!filtered.length&&<div className="overflow-hidden rounded-2xl border border-white bg-[#f1f5fb] shadow-sm dark:border-slate-700 dark:bg-slate-900">
   <div aria-hidden="true" className="hidden grid-cols-[1.1fr_1.3fr_.8fr_1fr_1.4fr_1fr_1.25rem] gap-3 bg-slate-200/85 px-4 py-3 text-sm font-semibold dark:bg-slate-800 xl:grid">
    <span>Ticket ref</span><span>Site</span><span>Service</span><span>Branch</span><span>Date &amp; time (IST)</span><span>Status</span><span/>
   </div>
   <ul className="divide-y divide-slate-200 dark:divide-slate-700">
   {filtered.map(t=><li key={t.id}>
    <button type="button" data-ticket={t.id} onClick={()=>setOpen(t.id)} className="grid min-h-14 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 text-left text-sm hover:bg-blue-50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-700 dark:hover:bg-slate-800 xl:grid-cols-[1.1fr_1.3fr_.8fr_1fr_1.4fr_1fr_1.25rem] xl:gap-3">
     <span className="row-start-1 break-all font-bold">{t.reference}</span>
     <span className="col-start-1 row-start-2 break-words font-medium xl:col-auto xl:row-auto">{t.site_name}</span>
     <span className="hidden break-words xl:block">{t.service}</span>
     <span className="hidden break-words xl:block">{t.branch}</span>
     <span className="hidden text-slate-600 dark:text-slate-300 xl:block">{when(t.created_at)}</span>
     <span className="col-span-2 row-start-3 text-xs text-slate-600 dark:text-slate-300 xl:hidden">{[t.service,t.branch,when(t.created_at)].filter(Boolean).join(' · ')}</span>
     <span className="col-start-2 row-start-1 xl:col-auto xl:row-auto"><Status value={t.status}/></span>
     <ArrowRight size={16} aria-hidden="true" className="col-start-2 row-start-2 justify-self-end text-blue-800 dark:text-blue-200 xl:col-auto xl:row-auto"/>
    </button>
   </li>)}
   </ul>
  </div>}
  {cursor&&<button type="button" className={secondary} disabled={loading} onClick={()=>load(status,cursor)}>Load more</button>}
  </section>}
 </div>;
}
