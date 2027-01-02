import { endDayKmEvidenceRows } from '../utils/endDayKmEvidence.js';

const time = value => value ? new Date(value).toLocaleString('en-IN', {timeZone:'Asia/Kolkata',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',hour12:true}) : '--';

export default function EndDayKmEvidenceTable({dataset, print=false}) {
  const rows=endDayKmEvidenceRows(dataset);
  if (!rows.length) return null;
  const cell=print?'border border-slate-200 px-2 py-1.5 align-top':'border-b border-slate-100 px-3 py-2 align-top';
  return <section className={print?'fo-report-table-section mt-6':'rounded-2xl border border-slate-200 bg-white p-4 shadow-sm'}>
    <h2 className="text-base font-black text-slate-950">End Day GPS &amp; KM Reconciliation</h2>
    <p className="mt-1 text-xs text-slate-600">Last observed fixes are evidence only, not verified logout locations. Observed GPS is calculated from valid recorded points only; unmeasured gaps are excluded. GPS-based credits may include reconstructed gaps. Google fallback credits are estimates, not observed travel. Receipt additions explain recorded payable distance; snapshot GPS and reconstructed components are not additive across repeat receipts. No claim is changed by this report.</p>
    <div className={print?'mt-2':'mt-3 w-full overflow-x-auto'}>
      <table className={print?'w-full border-collapse text-left text-[10px]':'w-full min-w-[1100px] text-left text-xs'}>
        <thead className="bg-slate-100 text-slate-700"><tr>
          {['Date / End Day','Last observed GPS','Last qualified / effective end','Final journey evidence','Observed GPS / payable / source totals','Applied receipt breakdown'].map(h=><th key={h} className={cell}>{h}</th>)}
        </tr></thead>
        <tbody>{rows.map(r=><tr key={r.attendanceId}>
          <td className={cell}><strong>{r.date}</strong><div>{time(r.endTime)}</div><div>{r.status}</div></td>
          <td className={cell}><strong>{r.observedCoordinates||'Not available'}</strong><div>{time(r.observedTime)}</div><div>Accuracy: {r.accuracy??'--'} m; age: {r.age??'--'} min</div><div>{r.quality}</div></td>
          <td className={cell}><strong>{r.qualifiedCoordinates||'Not available'}</strong><div>{time(r.qualifiedTime)}; age: {r.qualifiedAge??'--'} min</div><div>Effective end: {r.effectiveCoordinates||'Unverified'}</div><div>{r.effectiveSource}</div></td>
          <td className={cell}><strong>{r.journey}</strong><div>Observed: {r.observedKm} KM</div><div>Points: {r.points??'--'}; gaps: {r.gaps??'--'}</div><div>Calculated: {r.finalCalculatedKm} KM</div><div>Applied final credits: {r.finalPostedKm}</div><div>{r.finalReason}</div></td>
          <td className={cell}><strong>{r.dailyPayableKm} KM</strong><div>Full duty observed GPS: {r.fullDayObservedGpsKm} KM</div><div>Points: {r.fullDayGpsPoints??'--'}; gaps: {r.fullDayGpsGaps??'--'}</div><div>Stored GPS audit: {r.dailyGpsAuditKm} KM</div><div>GPS-based credit: {r.gpsBasedCreditKm} KM</div><div>Route-supported: {r.routeSupportedCreditKm} KM</div><div>Google fallback: {r.googleFallbackCreditKm} KM</div><div>Manual/other: {r.manualOtherCreditKm} KM</div><div>Receipt additions: {r.receiptPostedKm}</div><div>Remainder: {r.receiptResidualKm}</div><div>Petrol: {r.recordedAmount===null?'--':r.recordedAmount.toFixed(2)} INR</div></td>
          <td className={cell}>{r.receipts.length?r.receipts.map((c,i)=><div key={i} className="mb-1 border-b border-slate-100 pb-1"><strong>{c.label}: +{c.posted} KM</strong><div>{time(c.startedAt)} to {time(c.endedAt)}</div><div>Snapshot GPS {c.gps}; reconstructed {c.reconstructed}; total {c.snapshot}</div><div>{c.source} {c.flags}</div></div>):'No applied receipt evidence available'}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}
