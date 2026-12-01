import { useState } from 'react';

/**
 * Restricted adjustment input for an employee's detail panel.
 * Presentation only until the authenticated approval endpoint is connected.
 * Never writes GPS evidence or financial records directly.
 */
export default function ApprovedKmAdjustmentInput({ employeeCode, onSubmit, disabled = false }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const amount = value.trim() === '' ? NaN : Number(value);
  const valid = Number.isFinite(amount) && amount !== 0 &&
    /^[-+]?\d+(?:\.\d{1,2})?$/.test(value.trim());

  async function submit(event) {
    event.preventDefault();
    if (!valid || busy || disabled || !employeeCode || typeof onSubmit !== 'function') return;
    setBusy(true);
    setError('');
    try {
      await onSubmit({ employeeCode, adjustmentKm: amount });
      setValue('');
    } catch (cause) {
      setError(cause?.message || 'Could not submit KM adjustment.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <h3 className="text-sm font-bold text-slate-900 dark:text-white">Approved KM Adjustment</h3>
      <p className="mt-1 text-xs text-slate-500">Enter 120 to add 120 KM, or -120 to deduct 120 KM.</p>
      <div className="mt-3 flex items-center gap-2">
        <label htmlFor="approved-km-adjustment" className="sr-only">Signed KM adjustment</label>
        <input id="approved-km-adjustment" type="text" inputMode="decimal" value={value}
          onChange={event => setValue(event.target.value)} placeholder="120 or -120"
          disabled={busy || disabled} aria-invalid={value.trim() !== '' && !valid}
          className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-600" />
        <button type="submit" disabled={!valid || busy || disabled || !employeeCode || !onSubmit}
          className="rounded-xl bg-qpms-700 px-4 py-2 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">
          {busy ? 'Submitting…' : 'Submit'}
        </button>
      </div>
      {value.trim() !== '' && !valid && <p role="alert" className="mt-2 text-xs text-red-600">Enter a nonzero KM amount with up to two decimal places.</p>}
      {error && <p role="alert" className="mt-2 text-xs text-red-600">{error}</p>}
    </form>
  );
}
