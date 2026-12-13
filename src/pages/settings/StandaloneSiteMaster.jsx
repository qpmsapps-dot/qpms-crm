import {useEffect,useRef,useState} from 'react';
import {Navigate} from 'react-router-dom';
import PageHeader from '../../components/PageHeader.jsx';
import {useAuth} from '../../context/auth-context.js';
import {usePageTitle} from '../../hooks/usePageTitle.js';
import {isPlatformAdmin} from '../../utils/authRoles.js';
import {authenticatedApiRequest} from '../../services/api.js';

const path='/api/standalone/site-master';
const services=['HK','Security','Technical'];
const control='mt-1 block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-950 focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-slate-600 dark:bg-slate-900 dark:text-white';
const message=e=>e?.response?.data?.message||'Could not reach the Standalone Site Master. Try again.';

function SiteForm(){
 const [data,setData]=useState(null),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(''),[result,setResult]=useState('');
 const pending=useRef(false);
 useEffect(()=>{
   const c=new AbortController();
   authenticatedApiRequest({url:path,signal:c.signal}).then(r=>{if(!c.signal.aborted)setData(r.data);})
    .catch(e=>{if(!c.signal.aborted)setError(message(e));})
    .finally(()=>{if(!c.signal.aborted)setLoading(false);});
   return()=>c.abort();
 },[]);
 async function save(event){
   event.preventDefault();
   if(pending.current)return;
   const form=event.currentTarget,f=new FormData(form),extra=String(f.get('extras')||'').split(',').map(s=>s.trim()).filter(Boolean);
   const selected=[...f.getAll('services'),...extra];
   setResult('');setError('');
   if(!selected.length){setError('Select or enter at least one service.');return;}
   pending.current=true;setSaving(true);
   try{
     const r=await authenticatedApiRequest({url:path,method:'POST',data:{
       name:f.get('name'),state:f.get('state'),branch:f.get('branch'),services:selected,
       fo_profile_id:f.get('fo'),ops_profile_id:f.get('ops'),
     }});
     setData(d=>({...d,sites:[r.data.site,...d.sites]}));form.reset();setResult(r.data.site.name+' saved.');
   }catch(e){setError(message(e));}
   finally{pending.current=false;setSaving(false);}
 }
 const fo=data?.staff.filter(p=>p.role==='FO')||[],ops=data?.staff.filter(p=>p.role==='Operations Manager')||[];
 const staffName=(id)=>data?.staff.find(p=>p.id===id)?.name||'Assignment not in active list';
 return <div className="max-w-5xl space-y-5">
   <PageHeader title="Standalone Site Master" description="Create and assign Tamil Nadu Standalone sites. This is separate from Site Visit."/>
   {loading&&<p role="status">Loading sites and staff…</p>}
   {error&&<p role="alert" className="text-red-800 dark:text-red-300">{error}</p>}
   {result&&<p role="status" className="text-green-800 dark:text-green-300">{result}</p>}
   {data&&<>
   <form className="rounded-2xl border border-slate-200 bg-slate-50 p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800" onSubmit={save}>
    <h2 className="mb-4 text-lg font-bold">Add Site</h2>
    <fieldset disabled={saving} className="space-y-4">
     <label className="block">Site Name<input name="name" required maxLength={100} className={control}/></label>
     <div className="grid gap-3 sm:grid-cols-2">
      <label>State<select name="state" className={control}><option value="TN">Tamil Nadu</option></select></label>
      <label>Branch<input name="branch" required maxLength={80} className={control}/></label>
     </div>
     <fieldset><legend className="mb-2">Services</legend><div className="flex flex-wrap gap-2">
       {services.map(s=><label key={s} className="flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 px-3"><input type="checkbox" name="services" value={s}/>{s}</label>)}
     </div></fieldset>
     <label className="block">Other services (optional)<input name="extras" placeholder="Separate each service with a comma" maxLength={440} className={control}/></label>
     <div className="grid gap-3 sm:grid-cols-2">
      <label>Assigned FO<select name="fo" defaultValue="" required className={control}><option value="" disabled>Select Field Officer</option>{fo.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label>Assigned Operations Manager<select name="ops" defaultValue="" required className={control}><option value="" disabled>Select Operations Manager</option>{ops.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
     </div>
     {(!fo.length||!ops.length)&&<p>Check active Tamil Nadu Standalone staff in User Management before saving.</p>}
     <button disabled={!fo.length||!ops.length||saving} className="min-h-11 rounded-xl bg-blue-700 px-4 font-semibold text-white disabled:opacity-60">{saving?'Saving…':'Save Site'}</button>
    </fieldset>
   </form>
   <section aria-label="Saved sites" className="space-y-2"><h2 className="text-lg font-bold">Saved Sites</h2>
   {data.sites.length?data.sites.map(s=><article key={s.id} className="rounded-xl border border-slate-200 p-4 dark:border-slate-700"><h3 className="font-semibold">{s.name}</h3><p>Tamil Nadu · {s.branch}</p><p>{s.services.join(', ')}</p><p>FO: {staffName(s.fo_profile_id)} · Ops: {staffName(s.ops_profile_id)}</p></article>):<p>No sites saved yet.</p>}
   </section></>}
 </div>;
}

export default function StandaloneSiteMaster(){
 usePageTitle('Standalone Site Master');
 const {user}=useAuth();
 return isPlatformAdmin(user)?<SiteForm/>:<Navigate to="/dashboard" replace/>;
}
