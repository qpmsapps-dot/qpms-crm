import RetailLoadingOverlay from '../../components/reliance-retail/RetailLoadingOverlay.jsx';
import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Plus,Download,Search,X,RefreshCw} from 'lucide-react';
import {usePageTitle} from '../../hooks/usePageTitle.js';
import {useModalFocus} from '../../hooks/useModalFocus.js';
import {hkStoreMasterApi as api} from '../../services/retailHkStoreMasterApi.js';
import './retailHkStoreMaster.css';
const format=value=>value==null?'—':Number(value).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:4});
const show=value=>value==null||value===''?'Not Available':String(value);
const dateTime=value=>value?new Date(value).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST':'Not Available';
const asInput=value=>value==null?'':String(value);
export default function RetailHkStoreMaster({centralMis=false}){
 usePageTitle(centralMis?'Store Master · Central MIS':'Store Master · HK-MIS');
 const [data,setData]=useState(null),[filters,setFilters]=useState({state:'',q:'',format:'',status:'',aop:'',page:1}),[search,setSearch]=useState('');
 const [loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState(''),[editor,setEditor]=useState(null),[detail,setDetail]=useState(null),[refresh,setRefresh]=useState(0),[exporting,setExporting]=useState(false);
 const sequence=useRef(0);
 useEffect(()=>{const timer=setTimeout(()=>setFilters(f=>f.q===search?f:{...f,q:search,page:1}),250);return()=>clearTimeout(timer);},[search]);
 useEffect(()=>{const request=++sequence.current;let live=true;
  const timer=setTimeout(()=>{api.list(filters).then(value=>{if(live&&request===sequence.current){const lastPage=Math.max(1,Math.ceil(value.total/50));if(filters.page>lastPage){setFilters(f=>({...f,page:lastPage}));return;}setData(value);setError('');}}).catch(e=>{if(live&&request===sequence.current)setError(e.response?.data?.message||e.message);}).finally(()=>{if(live&&request===sequence.current)setLoading(false);});},0);
  return()=>{live=false;clearTimeout(timer);};
 },[filters,refresh]);
 const filter=(key,value)=>{setLoading(true);setFilters(f=>({...f,[key]:value,page:1}));};
 const states=data?.states||[],today=data?.business_date||'',summary=data?.summary||{};
 async function edit(row=null,mode=row?'edit':'create'){
  if(mode==='reactivate'){try{row=await api.details(row.id);}catch(e){setError(e.response?.data?.message||e.message);return;}}
  setEditor({mode,row,request_id:crypto.randomUUID(),today,states});
 }
 async function details(row){setError('');try{setDetail(await api.details(row.id));}catch(e){setError(e.response?.data?.message||e.message);}}
 async function download(){setExporting(true);setError('');try{const rows=await api.export(filters);const {downloadHkStoreMaster}=await import('../../utils/retailHkStoreMasterExport.js');await downloadHkStoreMaster(rows);}catch(e){setError(e.response?.data?.message||e.message);}finally{setExporting(false);}}
 function saved(message){setEditor(null);setNotice(message);setLoading(true);setRefresh(v=>v+1);}
 return <section className="hk-store" aria-label={centralMis?"Central MIS Store Master":"HK-MIS Store Master"}>
  <header className="hk-store-header"><div><p>Reliance Retail · {centralMis?"Central MIS":"HK-MIS"}</p><h1>Store Master</h1><span>Authorized regions: {states.join(', ')||'Verifying assignment…'}</span></div><div className="hk-store-actions"><button disabled={!data||loading} onClick={()=>edit()}><Plus size={16}/>Add Store</button><button disabled={!data||loading||exporting} onClick={download}><Download size={16}/>{exporting?'Exporting…':'Export Excel'}</button></div></header>
  {notice&&<p role="status" className="hk-store-notice">{notice}</p>}{error&&<p role="alert" className="hk-store-error">{error}<button onClick={()=>setRefresh(v=>v+1)}>Retry</button></p>}
  <div className="hk-store-cards">{[['Total Stores',summary.total],['Active Stores',summary.active],['Inactive Stores',summary.inactive],['HK AOP · active stores',format(summary.hk_aop)],['MEPC AOP · active stores',format(summary.mepc_aop)],['AOP Pending',summary.pending]].map(([label,value])=><article key={label}><span>{label}</span><strong>{value??'—'}</strong></article>)}</div>
  <p className="hk-store-context">Effective AOP on {today||'—'}. Pending counts each store once. No effective record: {summary.no_record??'—'} · HK unconfigured: {summary.hk_null??'—'} · MEPC unconfigured: {summary.mepc_null??'—'} · Both unconfigured: {summary.both_null??'—'}. Zero is configured.</p>
  {states.includes('AP-1')&&states.includes('AP-2')&&<div className="hk-store-table"><table aria-label="AP regional AOP"><thead><tr><th>Region</th><th>Stores</th><th>HK AOP · active</th><th>MEPC AOP · active</th><th>Pending</th></tr></thead><tbody>{(data?.regions||[]).map(r=><tr key={r.state}><td>{r.state}</td><td>{r.stores}</td><td>{format(r.hk_aop)}</td><td>{format(r.mepc_aop)}</td><td>{r.pending}</td></tr>)}</tbody></table></div>}
  <div className="hk-store-filters"><label><Search size={15}/>Search code or name<input aria-label="Search Store Code or Name" value={search} onChange={e=>setSearch(e.target.value)}/></label>
   <label>Region<select aria-label="Region" value={filters.state} onChange={e=>filter('state',e.target.value)}><option value="">All authorized regions</option>{states.includes('AP-1')&&states.includes('AP-2')&&<option value="AP">All AP</option>}{states.includes('TN')&&states.includes('PY')&&<option value="TN-PY">TN and PY</option>}{states.map(s=><option key={s}>{s}</option>)}</select></label>
   <label>Store Format<select aria-label="Store Format" value={filters.format} onChange={e=>filter('format',e.target.value)}><option value="">All formats</option>{(data?.formats||[]).map(s=><option key={s}>{s}</option>)}</select></label>
   <label>Status<select aria-label="Status" value={filters.status} onChange={e=>filter('status',e.target.value)}><option value="">All statuses</option><option>Active</option><option>Inactive</option></select></label>
   <label>AOP availability<select aria-label="AOP availability" value={filters.aop} onChange={e=>filter('aop',e.target.value)}>{[['','All AOP'],['missing','Any unconfigured'],['no-record','No effective record'],['hk-null','HK unconfigured'],['mepc-null','MEPC unconfigured'],['both-null','Both unconfigured'],['configured','Both configured']].map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label>
   <button onClick={()=>{setSearch('');setFilters({state:'',q:'',format:'',status:'',aop:'',page:1});}}>Clear filters</button><button aria-label="Refresh Store Master" onClick={()=>{setLoading(true);setRefresh(v=>v+1);}}><RefreshCw size={16}/></button>
  </div>
  {loading&&<RetailLoadingOverlay label="Loading authorized stores…" />}
  <div className="hk-store-table"><table aria-label="Authorized stores" aria-busy={loading}><thead><tr>{['Store Code','Store Name','Store Format','Region','HK AOP','MEPC AOP','Status','Actions'].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{(data?.rows||[]).map(row=><tr key={row.id}><td><b>{row.preferred_store_code||row.store_code}</b>{row.preferred_store_code&&row.preferred_store_code!==row.store_code&&<div className="text-xs">Registered: {row.store_code}</div>}{Array.isArray(row.alternate_store_codes)&&row.alternate_store_codes.length>0&&<div className="text-xs">Also: {row.alternate_store_codes.join(", ")}</div>}</td><td>{row.store_name}</td><td>{row.store_format||'—'}</td><td>{row.state}</td><td>{format(row.hk_aop)}</td><td>{format(row.mepc_aop)}</td><td><span className={'hk-store-status '+row.status.toLowerCase()}>{row.status}</span></td><td><div className="hk-store-row-actions"><button onClick={()=>details(row)}>View Details</button><button onClick={()=>edit(row)}>Edit Store</button><button onClick={()=>edit(row,row.status==='Active'?'deactivate':'reactivate')}>{row.status==='Active'?'Deactivate':'Reactivate'}</button></div></td></tr>)}</tbody></table>{data&&!data.rows.length&&<p>No stores match these filters.</p>}</div>
  <footer className="hk-store-pagination"><span>{data?.total??0} matching stores · Page {filters.page}</span><button disabled={loading||filters.page===1} onClick={()=>setFilters(f=>({...f,page:f.page-1}))}>Previous</button><button disabled={loading||filters.page*50>=(data?.total||0)} onClick={()=>setFilters(f=>({...f,page:f.page+1}))}>Next</button></footer>
  {editor&&<StoreEditor key={editor.request_id} {...editor} formats={data?.formats||[]} onClose={()=>setEditor(null)} onSaved={saved}/>}
  {detail&&<StoreDetails row={detail} onClose={()=>setDetail(null)}/>}
 </section>;
}
function Overlay({title,onClose,busy=false,children,footer}){
 const ref=useModalFocus({onClose,canDismiss:!busy});
 useEffect(()=>{const prior=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{document.body.style.overflow=prior;};},[]);
 return createPortal(<div className="hk-store hk-store-overlay"><section className="hk-store-drawer" role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}><header><h2>{title}</h2><button aria-label="Close drawer" disabled={busy} onClick={onClose}><X size={20}/></button></header><div className="hk-store-drawer-body">{children}</div>{footer&&<footer>{footer}</footer>}</section></div>,document.body);
}
function StoreEditor({mode,row,request_id,today,states,formats,onClose,onSaved}){
 const initial={store_code:row?.store_code||'',preferred_store_code:row?.preferred_store_code||row?.store_code||'',store_name:row?.store_name||'',state:row?.state||'',city:row?.city||'',store_format:row?.store_format||'',hk_aop:asInput(row?.hk_aop),mepc_aop:asInput(row?.mepc_aop),effective_from:today,reason:'',reference:'',calculation_ref:''};
 const [form,setForm]=useState(initial),[busy,setBusy]=useState(false),[error,setError]=useState(''),[backdate,setBackdate]=useState(false);
 const lifecycle=['deactivate','reactivate'].includes(mode),dirty=Object.keys(form).some(k=>form[k]!==initial[k]);
 const close=()=>{if(!busy&&(!dirty||window.confirm('Discard unsaved Store Master changes?')))onClose();};
 const set=(k,v)=>setForm(f=>({...f,[k]:v}));
 const oldMonth=form.effective_from.slice(0,7)<today.slice(0,7);
 useEffect(()=>{if(!dirty)return;const guard=e=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',guard);return()=>window.removeEventListener('beforeunload',guard);},[dirty]);
 async function submit(e){e.preventDefault();setBusy(true);setError('');try{
  const changes=Object.fromEntries(['store_name','store_format','city','hk_aop','mepc_aop'].filter(k=>mode==='create'||form[k]!==initial[k]).map(k=>[k,form[k]]));
  if(mode==='edit'&&form.preferred_store_code.trim().toUpperCase()!==initial.preferred_store_code.trim().toUpperCase()){
   if(oldMonth||Object.hasOwn(changes,'hk_aop')||Object.hasOwn(changes,'mepc_aop'))throw Error('Save the code correction separately from AOP changes.');
   changes.preferred_store_code=form.preferred_store_code;
  }
  if(!lifecycle&&oldMonth){const fields=['hk_aop','mepc_aop'].filter(k=>Object.hasOwn(changes,k));if(mode==='create'||fields.length!==1||Object.keys(changes).some(k=>!fields.includes(k)))throw Error('Historical requests must contain one AOP category only. Save routine detail changes separately.');
   await api.historyProposal({id:row.id,baseline:row.baseline,request_id,kind:fields[0]==='hk_aop'?'HK':'MEPC',total:changes[fields[0]]===''?null:Number(changes[fields[0]]),effective_from:form.effective_from,reason:form.reason,reference:form.reference,calculation_ref:form.calculation_ref});onSaved('Historical correction recorded for QPMSADMIN approval. No AOP was changed.');return;}
  const payload={mode,request_id,reason:form.reason,...(mode==='create'?{store_code:form.store_code,state:form.state}:{id:row.id,baseline:row.baseline}),...(!lifecycle?changes:{})};
  if(Object.hasOwn(payload,'hk_aop')||Object.hasOwn(payload,'mepc_aop'))Object.assign(payload,{effective_from:form.effective_from,confirm_backdate:backdate});
  await api.save(payload);onSaved(lifecycle?`Store ${mode==='deactivate'?'deactivated':'reactivated'}. Historical records retained.`:'Store saved with audit history.');
 }catch(err){setError(err.response?.data?.message||err.message);}finally{setBusy(false);}}
 const title=mode==='create'?'Add Store':mode==='edit'?'Edit Store':mode==='deactivate'?'Deactivate Store':'Reactivate Store';
 return <Overlay title={title} onClose={close} busy={busy} footer={<><button disabled={busy} onClick={close}>Cancel</button><button form="hk-store-form" type="submit" disabled={busy}>{busy?'Saving…':lifecycle?title:oldMonth?'Request QPMSADMIN approval':'Save Store'}</button></>}>
  <form id="hk-store-form" onSubmit={submit} className="hk-store-form">
   {error&&<p role="alert" className="hk-store-error">{error}</p>}
   {lifecycle?<><p><b>{row.store_code} · {row.store_name}</b></p><p>Current status: {row.status}</p><p>HK AOP: {format(row.hk_aop)} · MEPC AOP: {format(row.mepc_aop)}</p>{mode==='reactivate'&&row.history?.find(h=>h.action==='deactivate')&&<p>Last deactivation: {row.history.find(h=>h.action==='deactivate').timestamp} · {row.history.find(h=>h.action==='deactivate').reason}</p>}<p>This takes effect immediately. Existing attendance, schedules, visits, GPS, AOP history and other operational records are retained.</p></>:<>
    <label>Store Code<input required readOnly={mode!=='create'} value={form.store_code} onChange={e=>set('store_code',e.target.value)} maxLength={100}/></label>
    {mode==='edit'&&<><label>Corrected Store Code<input required value={form.preferred_store_code} onChange={e=>set('preferred_store_code',e.target.value)} maxLength={100}/></label><p>The corrected code is linked to the same physical store. The registered code remains {row.store_code} for historical records and imports that require it. No new store or AOP is created.</p></>}
    <label>Store Name<input required value={form.store_name} onChange={e=>set('store_name',e.target.value)} maxLength={300}/></label>
    <label>State or Region<select required disabled={mode!=='create'} value={form.state} onChange={e=>set('state',e.target.value)}><option value="">Select authorized region</option>{states.map(s=><option key={s}>{s}</option>)}</select></label>
    <label>Store Format<input list="hk-store-formats" value={form.store_format} onChange={e=>set('store_format',e.target.value)}/><datalist id="hk-store-formats">{formats.map(s=><option key={s} value={s}/>)}</datalist></label>
    <label>City<input value={form.city} onChange={e=>set('city',e.target.value)}/></label>
    <div className="hk-store-two">{['hk_aop','mepc_aop'].map(k=><label key={k}>{k==='hk_aop'?'HK AOP':'MEPC AOP'}<input type="number" min="0" max="9999999999.9999" step="0.0001" value={form[k]} onChange={e=>set(k,e.target.value)}/></label>)}</div><p>Blank means Not Configured. Zero is an explicit allocation. Up to four decimal places.</p>
    <label>AOP Effective Date<input required type="date" value={form.effective_from} max={today?new Date(Date.UTC(Number(today.slice(0,4)),Number(today.slice(5,7)),0)).toISOString().slice(0,10):undefined} onChange={e=>{set('effective_from',e.target.value);setBackdate(false);}}/></label>
    {form.effective_from<today&&!oldMonth&&<label className="hk-store-checkbox"><input required type="checkbox" checked={backdate} onChange={e=>setBackdate(e.target.checked)}/>Apply the explicitly selected earlier current-month date.</label>}
    {oldMonth&&<><p className="hk-store-notice">Previous-month AOP corrections require QPMSADMIN approval. This request will not directly change AOP.</p><label>Correction Reference<input required value={form.reference} onChange={e=>set('reference',e.target.value)}/></label><label>Calculation Reference<input required value={form.calculation_ref} onChange={e=>set('calculation_ref',e.target.value)}/></label></>}
   </>}
   <label>{lifecycle?`Reason for ${mode==='deactivate'?'Deactivation':'Reactivation'}`:'Reason for Change'}<textarea required minLength={3} maxLength={2000} value={form.reason} onChange={e=>set('reason',e.target.value)}/></label>
  </form>
 </Overlay>;
}
function StoreDetails({row,onClose}){
 return <Overlay title="Store Details" onClose={onClose}><h3>{row.preferred_store_code||row.store_code} · {row.store_name}</h3>{row.preferred_store_code&&row.preferred_store_code!==row.store_code&&<p>Registered code: {row.store_code}</p>}{row.alternate_store_codes?.length>0&&<p>Alternate codes: {row.alternate_store_codes.join(", ")}</p>}
  <dl className="hk-store-details">{[['Region',row.state],['Format',row.store_format],['City',row.city],['Status',row.status],['Created',dateTime(row.created_at)],['Last Updated',dateTime(row.updated_at)],['HK AOP',format(row.hk_aop)],['HK Effective Date',row.hk_effective_from],['MEPC AOP',format(row.mepc_aop)],['MEPC Effective Date',row.mepc_effective_from],['Assigned FO',row.assigned_fo],['FO Code',row.assigned_fo_code],['Contact',row.assigned_fo_contact],['Current responsible FO',row.current_responsible_fo],['Zone',row.zone],['Supervisor',row.supervisor],['AFM',row.afm],['HK Vendor',row.vendor],['GPS Status',row.gps_status],['GPS Verified',row.gps_verified],['Latitude',row.latitude],['Longitude',row.longitude],['GPS Accuracy (metres)',row.gps_accuracy]].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{show(v)}</dd></div>)}</dl>
  <details open><summary>AOP History</summary>{!row.aop_history?.length&&<p>No AOP revision recorded.</p>}{(row.aop_history||[]).map((a,i)=><article key={i} className="hk-store-history"><b>{a.class||'HK and MEPC'}</b><p>HK {format(a.hk_aop)} · MEPC {format(a.mepc_aop)}</p><p>{a.effective_from} to {a.effective_to||'Open'}{a.superseded_at?' · Superseded':''}</p><p>{show(a.actor)} · {dateTime(a.created_at)}</p></article>)}</details>
  <details><summary>Separate manpower budget</summary>{(row.budgets||[]).map((b,i)=><p key={i}>{b.period}: HK {format(b.hk_budget)} · MEPC {format(b.mepc_budget)}</p>)}{!row.budgets?.length&&<p>Not Available</p>}</details>
  <details open><summary>Store Change History</summary>{!row.history?.length&&<p>No direct Store Master changes recorded.</p>}{(row.history||[]).map((h,i)=><article key={i} className="hk-store-history"><b>{h.action} · {show(h.actor)} ({show(h.role)})</b><p>{h.timestamp}</p><p>{h.reason}</p>{h.before?.preferred_store_code&&h.after?.store?.preferred_store_code&&h.before.preferred_store_code!==h.after.store.preferred_store_code&&<p>Code: {h.before.preferred_store_code} → {h.after.store.preferred_store_code}</p>}<p>Before: {h.before?`${h.before.store_name||''} · ${h.before.status||''} · HK ${format(h.before.hk_aop)} · MEPC ${format(h.before.mepc_aop)}`:'New store'}</p><p>After: {h.after?.store?.store_name} · {h.after?.store?.status} · HK {format(h.after?.store?.hk_aop)} · MEPC {format(h.after?.store?.mepc_aop)}</p></article>)}</details>
 </Overlay>;
}
