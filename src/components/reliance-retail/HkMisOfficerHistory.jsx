import {useEffect,useState} from "react";
import {authenticatedApiRequest} from "../../services/api.js";
import {indiaToday} from "../../../backend/shared/retailAttendance.js";

const url="/api/reliance-retail/mis/hk-standard/operations/history";
const num=value=>typeof value==="number" && Number.isFinite(value) && value>=0;
const rupees=value=>num(value)?value.toLocaleString("en-IN",{style:"currency",currency:"INR"}):"Not available";
const km=value=>num(value)?`${value.toLocaleString("en-IN",{maximumFractionDigits:2})} km`:"Not available";
const time=value=>{
  const d=new Date(value||"");
  return Number.isFinite(+d)?d.toLocaleTimeString("en-IN",{timeZone:"Asia/Kolkata",hour:"2-digit",minute:"2-digit"}):"—";
};
const day=value=>Date.parse(`${value}T00:00:00Z`);
const safeRange=(from,to,today)=>Number.isFinite(day(from)) && Number.isFinite(day(to)) &&
  day(from)<=day(to) && day(to)<=day(today) && day(to)-day(from)<31*86400000;
const field="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950";
const cell="border-b border-slate-100 px-2 py-2 text-left dark:border-slate-800";

export default function HkMisOfficerHistory({officer,state,onClose,fullPage=false}) {
  const today=indiaToday(),combined=state==="ap-combined",all=state==="all";
  const [from,setFrom]=useState(today),[to,setTo]=useState(today);
  const [requested,setRequested]=useState({from:today,to:today});
  const [data,setData]=useState(null),[error,setError]=useState(""),[invalid,setInvalid]=useState("");
  const [tab,setTab]=useState("visits");
  useEffect(()=>{
    const abort=new AbortController();
    const scope=all?{map_scope:"all"}:combined?{map_scope:"ap-combined"}:{state};
    authenticatedApiRequest({url,params:{...scope,employee_code:officer.employeeCode,...requested},signal:abort.signal})
      .then(({data:body})=>{
        if(abort.signal.aborted)return;
        const value=body?.result;
        const scoped=all?value?.state===null&&value?.map_scope==="all":combined?value?.state===null && value?.map_scope==="ap-combined":value?.state===state && value?.map_scope===null;
        if(!scoped || value.employee_code!==officer.employeeCode || value.from!==requested.from ||
          value.to!==requested.to || !Array.isArray(value.days))throw Error("The selected officer's verified history is unavailable.");
        setData(value);setError("");
      }).catch(e=>{if(!abort.signal.aborted){setData(null);setError(e.response?.data?.message||e.message);}});
    return ()=>abort.abort();
  },[all,combined,officer.employeeCode,requested,state]);
  const applied=data?.from===requested.from && data?.to===requested.to?data:null;
  const days=applied?.days||[];
  const measured=days.filter(d=>num(d.actual_travel_km));
  const visits=days.flatMap(d=>(d.visits||[]).map(v=>({...v,date:d.date})));
  const total=measured.length?measured.reduce((n,d)=>n+d.actual_travel_km,0):null;
  function submit(event){
    event.preventDefault();
    if(!safeRange(from,to,today)){setInvalid("Choose up to 31 days, ending no later than today.");return;}
    setInvalid("");setData(null);setError("");setRequested({from,to});
  }
  return <section aria-label="Field officer history" className={`space-y-3 border-slate-200 p-3 dark:border-slate-800 ${fullPage?"rounded-xl border bg-white p-4 shadow-sm dark:bg-slate-900":"border-b"}`}>
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-black text-slate-900 dark:text-white">Field officer history</h3>
      {onClose?<button type="button" onClick={onClose} className="focus-ring rounded border px-2 py-1 text-xs">Close history</button>:null}
    </div>
    <form onSubmit={submit} className={fullPage?"grid max-w-xl grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]":"grid grid-cols-2 items-end gap-2"}>
      <label className="space-y-1 text-xs">From<input type="date" required max={today} value={from} onChange={event=>setFrom(event.target.value)} className={field} /></label>
      <label className="space-y-1 text-xs">To<input type="date" required max={today} value={to} onChange={event=>setTo(event.target.value)} className={field} /></label>
      <button type="submit" className={`focus-ring col-span-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-bold dark:border-slate-700 ${fullPage?"sm:col-span-1":""}`}>Apply dates</button>
    </form>
    {invalid?<p role="alert" className="text-xs text-rose-700">{invalid}</p>:null}
    <div aria-label="History view" className="flex gap-2">
      {[["visits","Verified Visits"],["report","Travel Report"]].map(([key,text])=><button key={key} type="button" aria-pressed={tab===key} onClick={()=>setTab(key)}
        className={`focus-ring rounded-lg border px-2 py-1 text-xs font-bold ${tab===key?"border-qpms-300 bg-qpms-50 text-qpms-800 dark:bg-slate-800":"border-slate-200 dark:border-slate-700"}`}>{text}</button>)}
    </div>
    {error?<p role="alert" className="text-xs text-rose-700">{error}</p>:null}
    {!error&&!applied?<p role="status" className="text-xs font-semibold text-slate-500">Loading verified history…</p>:null}
    {applied && tab==="visits" ? visits.length ? <div className={fullPage?"max-h-[65vh] overflow-auto":"max-h-64 overflow-auto"}>
      <table className="w-full text-xs">
        <caption className="sr-only">Verified site visits</caption>
        <thead><tr>{["Date","Site","Check-in","Check-out"].map(label=><th scope="col" className={cell} key={label}>{label}</th>)}</tr></thead>
        <tbody>{visits.map((v,i)=><tr key={`${v.date}-${v.site_code}-${i}`}>
          <td className={cell}>{v.date}</td><td className={cell}><strong>{v.site_name}</strong><br />{v.site_code} · {v.status}</td>
          <td className={cell}>{time(v.check_in_time)}</td><td className={cell}>{time(v.check_out_time)}</td>
        </tr>)}</tbody>
      </table>
    </div>:<p className="text-xs text-slate-500">No verified visits for this date range.</p>:null}
    {applied && tab==="report" ? <>
      <p className="text-xs"><strong>Recorded actual travel: {km(total)}</strong> · {visits.length} verified visits. {measured.length} of {days.length} days have a recorded distance.</p>
      <div className={fullPage?"max-h-[65vh] overflow-auto":"max-h-64 overflow-auto"}>
        <table className="w-full text-xs">
          <caption className="sr-only">Daily travel, recorded claim amounts and verified visits</caption>
          <thead><tr>{["Date","Actual travel","Visits","Payable KM","Saved rate/km","Petrol amount"].map(label=><th scope="col" className={cell} key={label}>{label}</th>)}</tr></thead>
          <tbody>{days.map(d=><tr key={d.date}><td className={cell}>{d.date}</td><td className={cell}>{km(d.actual_travel_km)}</td>
            <td className={cell}>{Array.isArray(d.visits)?d.visits.length:0}</td><td className={cell}>{km(d.payable_km)}</td>
            <td className={cell}>{rupees(d.rate_per_km)}</td><td className={cell}>{rupees(d.petrol_amount)}</td></tr>)}</tbody>
        </table>
      </div>
    </>:null}
  </section>;
}
