import {useEffect,useRef,useState} from 'react';
import {useNavigate,useParams} from 'react-router-dom';
import {compressStandalonePhoto,encodeStandalonePhoto} from '../utils/standalonePhoto.js';

const apiBase=(import.meta.env.VITE_API_URL||'http://localhost:4000').replace(/\/+$/,'');
async function read(token,path='',body){
 const r=await fetch(apiBase+'/api/public/standalone/q/'+encodeURIComponent(token)+path,{
  method:body?'POST':'GET',...(body?{body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}:{}),referrerPolicy:'no-referrer'
 });
 const data=await r.json().catch(()=>({}));
 if(!r.ok)throw Error(data.message||'Could not complete the request. Try again.');
 return data;
}
const field='mt-1 block w-full rounded-xl border border-slate-300 bg-white p-3';
const blue='rounded-xl bg-blue-700 px-4 py-3 font-semibold text-white disabled:opacity-50';
export default function StandalonePublicTicket({verify}){
 const {token}=useParams(),navigate=useNavigate();
 const [site,setSite]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [challenge,setChallenge]=useState(''),[time,setTime]=useState(0),[code,setCode]=useState('');
 const [receipt,setReceipt]=useState(null),[photo,setPhoto]=useState(null),[preview,setPreview]=useState('');
 const [preparingPhoto,setPreparingPhoto]=useState(false),[photoError,setPhotoError]=useState('');
 const [copied,setCopied]=useState(false),pending=useRef(false),photoInput=useRef(null),guestAttempt=useRef(null),photoPending=useRef(false);
 const k='standalone:verification:'+token;
 useEffect(()=>{let active=true;read(token).then(d=>{if(active)setSite(d);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[token]);
 useEffect(()=>{if(!photo){setPreview('');return;}const url=URL.createObjectURL(photo);setPreview(url);return()=>URL.revokeObjectURL(url);},[photo]);
 useEffect(()=>{if(time<1)return;const t=setTimeout(()=>setTime(time-1),1000);return()=>clearTimeout(t);},[time]);
 useEffect(()=>{if(site&&!site.guest&&!verify&&!sessionStorage.getItem(k))navigate('../verify',{relative:'path',replace:true});},[verify,k,navigate,site]);
 async function action(fn){if(pending.current)return;pending.current=true;setBusy(true);setError('');try{await fn();}catch(e){setError(e.message);}finally{pending.current=false;setBusy(false);}}
 async function send(){
  await action(async()=>{const r=await read(token,'/request',{});setChallenge(r.challenge);setCode('');setTime(r.resend_after_seconds);});
 }
 async function confirm(e){
  e.preventDefault();await action(async()=>{const r=await read(token,'/verify',{challenge,code});sessionStorage.setItem(k,r.verification);navigate('../raise-ticket',{relative:'path'});});
 }
 async function selectPhoto(e){
  const file=e.currentTarget.files?.[0]; e.currentTarget.value='';
  if(!file||photoPending.current||pending.current)return;
  photoPending.current=true;setPreparingPhoto(true);setPhoto(null);setPhotoError('');setError('');
  try{setPhoto(await compressStandalonePhoto(file));}catch(e){setPhotoError(e.message);}
  finally{photoPending.current=false;setPreparingPhoto(false);}
 }
 async function submit(e){
  e.preventDefault();if(photoPending.current)return;const f=new FormData(e.currentTarget);
  await action(async()=>{
    const verification=sessionStorage.getItem(k);
    if(!site?.guest&&!verification)throw Error('Verify on WhatsApp first.');
    if(!photo)throw Error('Add an issue photo first.');
    const encoded=await encodeStandalonePhoto(photo);
    const body={service:f.get('service'),issue:f.get('issue'),photo:encoded};
    let result;
    if(site.guest){
      const fingerprint=JSON.stringify([token,body.service,body.issue,encoded]);
      if(guestAttempt.current?.fingerprint!==fingerprint)guestAttempt.current={fingerprint,id:crypto.randomUUID()};
      result=await read(token,'/guest-ticket',{...body,request_id:guestAttempt.current.id});
    }else result=await read(token,'/ticket',{...body,verification});
    setReceipt(result);sessionStorage.removeItem(k);
  });
 }
 return <main className="min-h-screen bg-slate-100 px-4 py-8 text-slate-900">
  <section className="mx-auto max-w-lg space-y-4 rounded-3xl bg-white p-6 shadow-lg">
   <header><strong>myQPMS</strong><h1 className="mt-2 text-2xl font-bold">{receipt?'Ticket submitted':verify&&!site?.guest?'Verify with WhatsApp':'Raise a Ticket'}</h1></header>
   {site&&<p className="rounded-xl bg-blue-50 p-3"><b>Site:</b> {site.name}</p>}
   {error&&<p role="alert" className="rounded-xl bg-red-50 p-3 text-red-900">{error}{!verify&&!site?.guest&&<> <a className="underline" href={'/standalone/q/'+encodeURIComponent(token)+'/verify'}>Verify again</a></>}</p>}
   {!site&&!error&&<p role="status">Opening the site…</p>}
   {site&&(receipt?<div className="space-y-3" role="status">
     <p className="text-green-800">Your ticket and photo were saved.</p>
     <p>Ticket reference: <strong className="break-all">{receipt.ticket}</strong></p>
     <p>Service: {receipt.service} · Status: Open</p>
     <button type="button" className={blue} onClick={async()=>{try{await navigator.clipboard.writeText(receipt.ticket);setCopied(true);}catch{setCopied(false);}}}>{copied?'Copied':'Copy reference'}</button>
     <p>Keep this reference for follow-up.</p>
   </div>:verify&&!site.guest?<div className="space-y-4">
     <p>Request a code for the approved site contact ending in {site.whatsapp_last4}.</p>
     <button type="button" className={blue} disabled={busy||time>0} onClick={send}>
      {challenge?time>0?'Resend in '+time+'s':'Resend Code':'Send WhatsApp Code'}
     </button>
     {challenge&&<form className="space-y-3" onSubmit={confirm}>
      <p role="status">Code requested. It expires in five minutes.</p>
      <label className="block">6-digit code<input className={field} autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,''))} required/></label>
      <button className={blue} disabled={busy}>Verify &amp; Continue</button>
     </form>}
    </div>:<form onSubmit={submit} className="space-y-4"><fieldset disabled={busy} className="space-y-4">
     <p>{site.guest?"Report an issue at this pilot site. Do not include personal information.":"WhatsApp verified. This verification allows one ticket."}</p>
     <label className="block">Service<select name="service" className={field} defaultValue="" required><option value="" disabled>Select a service</option>{site.services.map(s=><option key={s}>{s}</option>)}</select></label>
     <label className="block">Describe the issue<textarea name="issue" className={field} required rows={4} maxLength={700}/></label>
     <div className="rounded-2xl border border-blue-200 bg-blue-50 p-4">
      <label className="block font-semibold" htmlFor="standalone-photo">Issue photo <span className="text-sm font-normal text-slate-600">(required)</span></label>
      <p id="standalone-photo-help" className="mt-1 text-sm text-slate-600">JPEG, PNG or WebP. We resize the photo before upload.</p>
      <input ref={photoInput} id="standalone-photo" className="sr-only" tabIndex={-1} type="file" accept="image/jpeg,image/png,image/webp" disabled={preparingPhoto} onChange={selectPhoto}/>
      {preparingPhoto&&<p role="status" className="mt-2 text-sm">Preparing photo…</p>}
      {photoError&&<p role="alert" className="mt-2 text-sm text-red-900">{photoError}</p>}
      {preview&&<div className="mt-3 flex items-center gap-3"><img src={preview} alt="Selected issue photo" className="h-16 w-16 rounded-lg object-cover"/><p className="min-w-0 break-all text-sm" role="status">{photo.name}</p></div>}
      <div className="mt-3 flex flex-wrap gap-2">
       <button type="button" aria-describedby="standalone-photo-help" className="rounded-xl border border-blue-300 bg-white px-4 py-2 font-semibold text-blue-800" disabled={preparingPhoto} onClick={()=>photoInput.current?.click()}>{photo?'Replace photo':'Add photo'}</button>
       {photo&&<button type="button" className="rounded-xl px-4 py-2 text-sm font-semibold text-slate-700" onClick={()=>{if(photoInput.current)photoInput.current.value='';setPhoto(null);setError('');}}>Remove photo</button>}
      </div>
     </div>
     <button className={blue} disabled={preparingPhoto||!photo}>{busy?'Submitting…':error?'Retry submission':'Submit Ticket'}</button>
   </fieldset></form>)}
  </section>
 </main>;
}
