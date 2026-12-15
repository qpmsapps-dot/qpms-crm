import {useEffect,useId,useRef,useState} from 'react';
import {Navigate} from 'react-router-dom';
import {Check,CheckCircle2,ChevronDown,CircleAlert,Download,Plus,QrCode,Search,X} from 'lucide-react';
import {useAuth} from '../../context/auth-context.js';
import {usePageTitle} from '../../hooks/usePageTitle.js';
import {isPlatformAdmin} from '../../utils/authRoles.js';
import {authenticatedApiRequest} from '../../services/api.js';
import '../standaloneTickets.css';
import './standaloneSiteMaster.css';

const path='/api/standalone/site-master';
const services=['HK','Security','Technical'];
const control='st-field sm-field';
const primary='st-button st-primary';
const secondary='st-button st-secondary';
const message=e=>e?.response?.data?.message||'Could not reach the Standalone Site Master. Try again.';
const locationOf=site=>site.branch+', Tamil Nadu';

function StaffChooser({label,name,people}){
 const id=useId();
 const input=useRef(null);
 const [text,setText]=useState(''),[selected,setSelected]=useState(null),[expanded,setExpanded]=useState(false),[active,setActive]=useState(-1);
 const query=selected?'':text.trim().toLowerCase();
 const matches=people.filter(p=>p.name.toLowerCase().includes(query));
 function choose(person){setSelected(person);setText(person.name);setExpanded(false);setActive(-1);}
 return <div className="sm-picker" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setExpanded(false);}}>
  <label htmlFor={id}>{label}</label>
  <div className="sm-search-staff">
   <Search size={18} aria-hidden="true"/>
   <input id={id} ref={input} className={control} type="text" role="combobox" autoComplete="off" aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded?id+'-list':undefined}
    aria-activedescendant={expanded&&matches[active]?id+'-option-'+active:undefined} placeholder="Search User Management..." required value={text}
    onChange={e=>{setSelected(null);setText(e.target.value);setExpanded(true);setActive(-1);}}
    onKeyDown={e=>{
     if(e.key==='Escape'&&expanded){e.preventDefault();e.stopPropagation();setExpanded(false);setActive(-1);}
     if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();setExpanded(true);setActive(i=>matches.length?Math.max(0,Math.min(matches.length-1,i+(e.key==='ArrowDown'?1:-1))):-1);}
     if(e.key==='Enter'&&expanded&&matches[active]){e.preventDefault();choose(matches[active]);}
    }}/>
   <button type="button" aria-label={'Show '+label+' options'} onClick={()=>{input.current?.focus();setExpanded(v=>!v);setActive(-1);}}><ChevronDown size={18} aria-hidden="true"/></button>
  </div>
  <input type="hidden" name={name} value={selected?.id||''}/>
  {expanded&&<div className="sm-picker-popover">
   <ul id={id+'-list'} role="listbox" aria-label={label+' options'}>
    {matches.map((p,i)=><li key={p.id} id={id+'-option-'+i} role="option" aria-selected={p.id===selected?.id} className={i===active?'sm-picker-active':''}
     onMouseDown={e=>e.preventDefault()} onClick={()=>choose(p)}><span>{p.name}</span><small>{name==='fo'?'FO':'OM'} · TN</small></li>)}
   </ul>
   {!matches.length&&<p role="status">No matching active staff.</p>}
  </div>}
 </div>;
}

function SiteForm(){
 const [data,setData]=useState(null),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[reload,setReload]=useState(0);
 const [savedSite,setSavedSite]=useState(null),[mode,setMode]=useState('add'),[qr,setQr]=useState(null),[qrBusy,setQrBusy]=useState(false);
 const [formVersion,setFormVersion]=useState(0);
 const pending=useRef(false),qrPending=useRef(false),dialog=useRef(null);
 const canQr=import.meta.env.VITE_STANDALONE_QR_TICKETS_ENABLED==='true';
 function open(site=null){setError('');setQr(null);setSavedSite(site);setMode(site?'existing':'add');setFormVersion(v=>v+1);dialog.current.showModal();}
 function close(){if(!pending.current&&!qrPending.current)dialog.current.close();}
 async function generate(){
   if(!savedSite||!canQr||qrPending.current)return;
   qrPending.current=true;setQrBusy(true);setError('');
   try{
    const r=await authenticatedApiRequest({url:path+'/'+savedSite.id+'/qr',method:'POST',data:{}});
    if(!/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(r.data?.qr_png_data_url||''))throw Error('Missing QR image');
    setQr(r.data.qr_png_data_url);
   }catch(e){setError(message(e));}
   finally{qrPending.current=false;setQrBusy(false);}
 }
 useEffect(()=>{
   const c=new AbortController();
   authenticatedApiRequest({url:path,signal:c.signal}).then(r=>{if(!c.signal.aborted)setData(r.data);})
    .catch(e=>{if(!c.signal.aborted)setLoadError(message(e));})
    .finally(()=>{if(!c.signal.aborted)setLoading(false);});
   return()=>c.abort();
 },[reload]);
 async function save(event){
   event.preventDefault();
   if(pending.current)return;
   const f=new FormData(event.currentTarget);
   const selected=[...f.getAll('services'),...String(f.get('extras')||'').split(',').map(s=>s.trim()).filter(Boolean)];
   setError('');
   if(!selected.length){setError('Select or enter at least one service.');return;}
   if(!f.get('fo')||!f.get('ops')){setError('Select the FO and Ops Manager from the staff lists.');return;}
   pending.current=true;setSaving(true);
   try{
     const phone=String(f.get('client_phone')||'').trim();
     const r=await authenticatedApiRequest({url:path,method:'POST',data:{
       name:f.get('name'),state:f.get('state'),branch:f.get('branch'),services:selected,
       fo_profile_id:f.get('fo'),ops_profile_id:f.get('ops'),client_contact_name:f.get('client_name'),client_whatsapp_e164:phone?'+91'+phone:'',
     }});
     setData(d=>({...d,sites:[r.data.site,...d.sites.filter(site=>site.id!==r.data.site.id)]}));setSavedSite(r.data.site);setMode('saved');
   }catch(e){setError(message(e));}
   finally{pending.current=false;setSaving(false);}
 }
 const fo=data?.staff.filter(p=>p.role==='FO')||[],ops=data?.staff.filter(p=>p.role==='Operations Manager')||[];
 const staffName=id=>data?.staff.find(p=>p.id===id)?.name||'Assignment not in active list';
 return <div className="st-workspace sm-workspace">
  <header className="st-header"><div><h1>Standalone Site Master</h1><p>Register standalone sites, assign operational leads, and download site QR codes.</p></div>
   {data&&<button type="button" className={primary} onClick={()=>open()}><Plus size={18} aria-hidden="true"/>Add Site</button>}
  </header>
  {loading&&<p role="status">Loading sites and staff…</p>}
  {loadError&&<div role="alert" className="st-card st-queue-state"><p>{loadError}</p><button type="button" className={secondary} onClick={()=>{setLoadError('');setLoading(true);setReload(n=>n+1);}}>Retry</button></div>}
  {data&&<>
   <section className="sm-sites" aria-label="Saved Sites">
    <header><h2>Saved Sites</h2><span>{data.sites.length} saved standalone {data.sites.length===1?'site':'sites'}</span></header>
    {data.sites.length?<div className="st-card sm-table-card" tabIndex={0} role="region" aria-label="Saved sites table"><table className="st-table sm-table">
     <thead><tr>{['Site Name','Branch','Services','Assigned Staff','Client Contact','Action'].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
     <tbody>{data.sites.map(site=><tr key={site.id}>
      <td className="st-site">{site.name}</td><td>{site.branch}<small>Tamil Nadu</small></td>
      <td><div className="sm-chips">{site.services.map(service=><span key={service} className="st-chip st-service">{service}</span>)}</div></td>
      <td className="sm-staff">FO: {staffName(site.fo_profile_id)}<small>OM: {staffName(site.ops_profile_id)}</small></td>
      <td className="sm-contact">{site.client_contact_name||'—'}{site.client_whatsapp_last4&&<small className="st-mono" aria-label={'WhatsApp ending '+site.client_whatsapp_last4}>••••{site.client_whatsapp_last4}</small>}</td>
      <td>{canQr?<button type="button" className={secondary+' sm-row-action'} onClick={()=>open(site)}><QrCode size={16} aria-hidden="true"/>View QR</button>:'—'}</td>
     </tr>)}</tbody>
    </table></div>:<div className="st-card st-queue-state"><p>No sites saved yet.</p></div>}
   </section>

   <dialog ref={dialog} aria-labelledby="standalone-site-modal-title" onCancel={e=>{if(saving||qrBusy)e.preventDefault();}} className="st-card sm-dialog">
    {mode==='add'?<>
     <header className="sm-modal-heading"><div><h2 id="standalone-site-modal-title">Add Site</h2><p>Register a standalone site and its official client WhatsApp contact.</p></div>
      <button type="button" aria-label="Close popup" className={secondary+' sm-icon'} onClick={close} disabled={saving}><X size={18} aria-hidden="true"/></button>
     </header>
     {error&&<div role="alert" className="st-error small"><CircleAlert size={18} aria-hidden="true"/><p>{error}</p></div>}
     <form key={formVersion} onSubmit={save} className="sm-form">
      <fieldset disabled={saving}>
       <div className="sm-form-row sm-three">
        <label>Site Name<input name="name" required maxLength={100} placeholder="e.g., Altezza" className={control}/></label>
        <label>State<span className="sm-select"><select name="state" aria-label="State" className={control}><option value="TN">Tamil Nadu</option></select><ChevronDown size={18} aria-hidden="true"/></span></label>
        <label>Branch<span className="sm-branch"><input name="branch" aria-label="Branch" list="standalone-branches" required maxLength={80} placeholder="Select or enter branch" className={control}/><ChevronDown size={18} aria-hidden="true"/></span><datalist id="standalone-branches">{['Chennai','Coimbatore','Madurai','Trichy'].map(b=><option key={b} value={b}/>)}</datalist></label>
       </div>
       <div className="sm-form-row sm-service-row">
        <fieldset><legend>Services</legend><div className="sm-chips sm-service-pick">{services.map(s=><label key={s}><input type="checkbox" className="sr-only" name="services" value={s}/><span><Check size={16} aria-hidden="true"/>{s}</span></label>)}</div></fieldset>
        <label><span>Other Services <small>(optional)</small></span><input name="extras" placeholder="e.g., Landscaping" maxLength={440} className={control}/></label>
       </div>
       <div className="sm-form-row sm-two"><StaffChooser label="Assigned FO" name="fo" people={fo}/><StaffChooser label="Assigned Ops Manager" name="ops" people={ops}/></div>
       <div className="sm-form-row sm-two">
        <label>Client Contact Name<input name="client_name" maxLength={100} placeholder="Enter client contact name" className={control}/></label>
        <label>Client WhatsApp Number<span className="sm-phone st-inset"><span aria-hidden="true">+91</span><input name="client_phone" type="tel" inputMode="numeric" maxLength={10} pattern="[6-9][0-9]{9}" placeholder="10-digit WhatsApp number" aria-label="Client WhatsApp Number" /></span></label>
       </div>
       {(!fo.length||!ops.length)&&<p>Check active Tamil Nadu Standalone staff in User Management before saving.</p>}
      </fieldset>
      <footer className="sm-modal-footer"><button type="button" className={secondary} disabled={saving} onClick={close}>Cancel</button><button type="submit" className={primary} disabled={!fo.length||!ops.length||saving}>{saving?'Saving…':'Save Site'}</button></footer>
     </form>
    </>:qr?<>
     <header className="sm-modal-heading"><h2 id="standalone-site-modal-title">Site QR Code</h2><button type="button" aria-label="Close QR preview" className={secondary+' sm-icon'} onClick={close}><X size={18} aria-hidden="true"/></button></header>
     <div className="sm-qr-center"><div className="sm-qr-frame"><img src={qr} alt={'Ticket QR for '+savedSite?.name}/></div><div><h2>{savedSite?.name}</h2><p>{locationOf(savedSite)}</p></div></div>
     <footer className="sm-modal-footer"><button type="button" className={secondary} onClick={close}>Done</button><a className={primary} href={qr} download="standalone-site-qr.png"><Download size={18} aria-hidden="true"/>Download PNG</a></footer>
    </>:<div className="sm-qr-center sm-save-confirm">
     <span className={'st-state-icon st-inset '+(mode==='saved'?'st-success':'')} aria-hidden="true">{mode==='saved'?<CheckCircle2 size={28}/>:<QrCode size={28}/>}</span>
     <div><h2 id="standalone-site-modal-title">{mode==='saved'?'Site saved':'Site QR Code'}</h2>
      <p>{mode==='saved'?savedSite.name+' ('+locationOf(savedSite)+') has been added to Saved Sites.':savedSite.name+' · '+locationOf(savedSite)}</p></div>
     {error&&<div role="alert" className="st-error small"><CircleAlert size={18} aria-hidden="true"/><p>{error}</p></div>}
     <div className="sm-modal-footer sm-footer-center"><button type="button" className={secondary} onClick={close} disabled={qrBusy}>Done</button>{canQr&&<button type="button" className={primary} onClick={generate} disabled={qrBusy}><QrCode size={18} aria-hidden="true"/>{qrBusy?'Generating…':'Generate QR'}</button>}</div>
    </div>}
   </dialog>
  </>}
 </div>;
}

export default function StandaloneSiteMaster(){
 usePageTitle('Standalone Site Master');
 const {user}=useAuth();
 return isPlatformAdmin(user)?<SiteForm key={user?.profileId||user?.id}/>:<Navigate to="/dashboard" replace/>;
}
