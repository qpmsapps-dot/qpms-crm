import { useState } from 'react';
import { gurukulamAdminDraft } from '../../services/api.js';

export default function GurukulamPilotPrincipal() {
  const [authId, setAuthId] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');

  async function enroll(event) {
    event.preventDefault();
    if (busy || !confirmed) return;
    setBusy(true);
    setError('');
    setCode('');
    try {
      const data = await gurukulamAdminDraft('principals/enroll-demo', {
        auth_user_id: authId.trim(), verified_demo_control: confirmed,
      });
      if (typeof data?.enrollment_code !== 'string' || !/^[a-f0-9]{32}$/.test(data.enrollment_code)) {
        throw new Error('No enrollment code was returned.');
      }
      setCode(data.enrollment_code);
      setConfirmed(false);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Enrollment could not be completed. Check the account and pilot configuration.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="rounded-xl border border-slate-200 p-4">
      <summary className="cursor-pointer text-sm font-bold text-slate-950">Gurukulam Principal (Duppalavalasa demo)</summary>
      <form onSubmit={enroll} className="mt-3 space-y-3">
        <p className="text-sm text-slate-600">Link an existing phone-verified demo Auth account you control. This does not create an Auth account or send an SMS or email.</p>
        <label className="block text-sm font-semibold">
          School
          <input className="mt-1 block w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-700"
            value="Duppalavalasa, Srikakulam" readOnly />
        </label>
        <label className="block text-sm font-semibold">
          Demo Auth User UID
          <input className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2" required
            autoComplete="off" spellCheck={false}
            value={authId} onChange={(event) => { setAuthId(event.target.value); setCode(''); }} />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" required checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          I control this dedicated verified demo account and approve access only to Duppalavalasa. Generating a new code revokes its previous device session.
        </label>
        {error && <p role="alert" className="text-sm font-semibold text-rose-700">{error}</p>}
        {code && (
          <div role="status" className="rounded-lg bg-slate-50 p-3 text-sm">
            <strong>Enrollment code (expires in 20 minutes)</strong>
            <code className="block break-all py-2">{code}</code>
            Enter it only in the Gurukulam Client app. Don’t post or share it.
            <button type="button" className="ml-2 underline" onClick={() => setCode('')}>Hide code</button>
          </div>
        )}
        <button type="submit" disabled={busy || !confirmed || !authId.trim()}
          className="rounded-xl bg-qpms-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
          {busy ? 'Checking…' : 'Enroll verified demo Principal'}
        </button>
      </form>
    </details>
  );
}
