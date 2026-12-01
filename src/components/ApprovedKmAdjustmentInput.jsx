import { useEffect, useId, useState } from 'react';
import { authenticatedFetch } from '../services/api.js';
import { parseSignedKmInput } from '../utils/parseSignedKmInput.js';
const base = (import.meta.env.VITE_API_URL || 'http://localhost:4000').replace(/\/+$/, '') + '/api/approved-km-adjustments';
async function request(path, options) {
  const response = await authenticatedFetch(base + path, options);
  const body = await response.json();
  if (!response.ok || body.ok !== true) throw new Error(body.message || body.code || 'KM adjustment request failed');
  return body;
}

export default function ApprovedKmAdjustmentInput({ employeeCode, onSaved, disabled = false }) {
  const id = useId();
  const currentMonth = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).format(new Date());
  const [claimMonth, setClaimMonth] = useState(currentMonth);
  const [paymentMonth, setPaymentMonth] = useState(currentMonth);
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [authority, setAuthority] = useState('');
  const [basis, setBasis] = useState('');
  const [context, setContext] = useState(null);
  const [revision, setRevision] = useState(0);
  const [audit, setAudit] = useState(null);
  const [cursor, setCursor] = useState(null);
  const [reversal, setReversal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);
  useEffect(() => {
    if (disabled || !claimMonth || !paymentMonth || !employeeCode) return;
    let active = true;
    setContext(null); setBasis(''); setError('');
    const query = new URLSearchParams({ employeeCode, claimMonth: claimMonth + '-01', paymentMonth: paymentMonth + '-01' });
    request('/context?' + query).then(data => {
      if (active) { setContext(data); setBasis(reversal?.rate_attendance_id || ''); }
    }).catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [employeeCode, claimMonth, paymentMonth, revision, disabled, reversal]);
  let amount;
  try { amount = parseSignedKmInput(value); } catch { amount = NaN; }
  const valid = Number.isFinite(amount) && reason.trim() && reference.trim() && authority && basis && claimMonth <= paymentMonth;
  async function submit(event) {
    event.preventDefault();
    if (!valid || busy || disabled || !context?.enabled) return;
    setBusy(true); setError('');
    try {
      const result = await request('/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeCode, claimMonth: claimMonth + '-01', paymentMonth: paymentMonth + '-01',
          adjustmentKm: amount, reason, approvalReference: reference, approvalAuthority: authority,
          rateAttendanceId: basis, reversalOf: reversal?.id || null }) });
      setReceipt(result); setValue(''); setReason(''); setReference(''); setReversal(null); setAudit(null);
      setRevision(n => n + 1); onSaved?.();
    } catch (cause) { setError(cause.message); } finally { setBusy(false); }
  }
  async function loadAudit(after = '') {
    setBusy(true); setError('');
    try {
      const result = await request('/audit?' + new URLSearchParams({ employeeCode, ...(after ? { after } : {}) }));
      setAudit(rows => after ? [...rows, ...result.rows] : result.rows); setCursor(result.nextCursor);
    } catch (cause) { setError(cause.message); } finally { setBusy(false); }
  }
  const field = 'w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-sm';
  return <section className="my-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:bg-slate-900 print:hidden">
    <h3 className="text-sm font-bold">Verified Manual KM Adjustment</h3>
    <p className="my-2 text-xs text-slate-500">Enter 500 or +500 to add KM; -120 to deduct. Final approval is restricted to QPMSADMIN. Verify the source month's approved rate and approval reference. Earlier-month corrections post to an unsettled payment month. Select complete payment months and All Status in reimbursement reports.</p>
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
      <label className="text-xs">Source month<input className={field} type="month" value={claimMonth} disabled={busy || !!reversal} onChange={e => setClaimMonth(e.target.value)} required /></label>
      <label className="text-xs">Payment month<input className={field} type="month" value={paymentMonth} disabled={busy} onChange={e => setPaymentMonth(e.target.value)} required /></label>
      <label className="text-xs" htmlFor={id}>Signed KM adjustment<input id={id} className={field} type="text" inputMode="decimal" placeholder="500 or -120" value={value} disabled={busy || !!reversal} onChange={e => setValue(e.target.value)} required /></label>
      <label className="text-xs">Approved rate source<select className={field} value={basis} disabled={busy || !!reversal} onChange={e => setBasis(e.target.value)} required>
        <option value="">Select attendance rate</option>{context?.rates.map(row => <option key={row.id} value={row.id}>{row.attendance_date} · {row.travel_mode} · ₹{row.rate_per_km}/km</option>)}
      </select></label>
      <label className="text-xs">Approval authority<select className={field} value={authority} disabled={busy} onChange={e => setAuthority(e.target.value)} required>
        <option value="">Select authenticated Super Admin</option>{context?.authorities.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></label>
      <label className="text-xs">Approval reference<input className={field} value={reference} maxLength={200} disabled={busy} onChange={e => setReference(e.target.value)} required /></label>
      <label className="text-xs sm:col-span-2">Internal reason<textarea className={field} value={reason} maxLength={2000} disabled={busy} onChange={e => setReason(e.target.value)} required /></label>
      <button type="submit" disabled={!valid || busy || disabled || !context?.enabled} className="rounded-xl bg-qpms-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy ? 'Submitting…' : reversal ? 'Submit reversal' : 'Submit'}</button>
      {reversal && <button type="button" onClick={() => { setReversal(null); setValue(''); }}>Cancel reversal</button>}
    </form>
    {context && !context.enabled && <p className="mt-2 text-xs">Posting awaits release approval.</p>}
    {receipt && <p role="status" className="mt-2 text-sm font-bold">Saved. Final payable KM: {Number(receipt.totals.payableKm).toFixed(2)} · Reimbursement: ₹{Number(receipt.totals.payableAmount).toFixed(2)}</p>}
    {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
    <button type="button" disabled={busy} onClick={() => loadAudit()} className="mt-3 text-xs font-bold underline">Internal adjustment audit</button>
    {audit && <div className="mt-2 overflow-auto"><table className="w-full text-xs"><thead><tr>{['Date', 'Source / Payment', 'KM / Amount', 'Approval / Reason', 'Action'].map(h => <th key={h} className="p-2 text-left">{h}</th>)}</tr></thead><tbody>
      {audit.map(row => <tr key={row.id}><td className="p-2">{row.created_at}<br />Submitted: {row.created_by}<br />Approved: {row.approved_by}</td><td>{row.claim_month} / {row.payment_month}</td><td>{row.adjustment_km} km / ₹{row.financial_impact}</td><td>{row.approval_reference}<br />{row.reason}{row.reversal_of && <p>Reverses {row.reversal_of}</p>}</td><td>{!row.reversal_of && !audit.some(other => other.reversal_of === row.id) && <button type="button" disabled={busy} onClick={() => { setReversal(row); setClaimMonth(row.claim_month.slice(0, 7)); setValue(String(-Number(row.adjustment_km))); setReference(''); setReason(''); }}>Reverse</button>}</td></tr>)}
    </tbody></table>{cursor && <button type="button" disabled={busy} onClick={() => loadAudit(cursor)}>Load more</button>}</div>}
  </section>;
}
