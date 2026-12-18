import { useEffect, useState } from 'react';
import { gurukulamAdminDraft } from '../../services/api.js';

const box = 'rounded-xl border border-slate-200 p-4';
const label = 'block text-xs font-bold uppercase text-slate-500';
const input = 'focus-ring mt-2 block w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm text-slate-950';
const feedback = {
  existing_draft_conflict: 'A different Principal is already registered for this school. The existing draft was not changed.',
  duplicate_mobile: 'This mobile number already belongs to another Principal draft.',
  school_not_found: 'This school is no longer available. Reopen the form and select it again.',
  ambiguous_school: 'More than one school matches. No registration was saved.',
  review_required: 'The school match changed. Reopen the form and select it again.',
};

export default function GurukulamClientPerson({ renderInviteTypes, onClose }) {
  const [schools, setSchools] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [fullName, setFullName] = useState('');
  const [mobile, setMobile] = useState('');
  const [schoolCode, setSchoolCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let mounted = true;
    gurukulamAdminDraft('schools', {}).then(({ schools: options }) => {
      if (mounted) setSchools(Array.isArray(options) ? options : []);
    }).catch(() => {
      if (mounted) setLoadError('Could not load Gurukulam schools. Reopen this tab to retry.');
    }).finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, []);

  const school = schools.find((item) => item.code === schoolCode);
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setNotice('');
    const digits = mobile.trim();
    if (!fullName.trim() || !/^[6-9]\d{9}$/.test(digits) || !school) {
      setError('Enter the full name, a valid 10-digit Indian mobile number, and select a school.');
      return;
    }
    setBusy(true);
    try {
      const { rows } = await gurukulamAdminDraft('principals/commit', {
        candidates: [{
          source_row: 1, full_name: fullName.trim(), mobile: digits, district: school.district,
          school_name: school.name, expected_school_code: school.code,
        }],
      });
      const row = rows?.[0];
      if (row?.status === 'saved' || row?.status === 'already_saved') {
        setNotice(row.status === 'saved'
          ? 'Principal registered for this school. App access is not enabled.'
          : 'This Principal is already registered for this school. No changes made.');
        setFullName(''); setMobile(''); setSchoolCode('');
      } else {
        setError(feedback[row?.status] || 'No registration was saved. Check the school and mobile number.');
      }
    } catch {
      setError('Could not confirm the registration. Retry to check whether it was saved.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5 p-5" aria-label="Register Gurukulam Client Person">
      <section className={box}>
        {renderInviteTypes(busy)}
        <h3 className="mt-5 text-sm font-bold text-slate-950">Basic Details</h3>
        <fieldset disabled={busy} className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
          <label className={label}>Full Name *
            <input className={input} required placeholder="Enter full name" maxLength={160} value={fullName} onChange={(event) => setFullName(event.target.value)} />
          </label>
          <label className={label}>Mobile Number *
            <input className={input} required type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="Enter mobile number" maxLength={10}
              value={mobile} onChange={(event) => setMobile(event.target.value)} />
          </label>
          <label className={label}>Designation
            <input className={input + ' bg-slate-50'} value="Principal" readOnly />
          </label>
          <label className={label}>School Name *
            <select className={input} required disabled={loading || Boolean(loadError) || !schools.length}
              value={schoolCode} onChange={(event) => setSchoolCode(event.target.value)}>
              <option value="">{loading ? 'Loading schools…' : schools.length ? 'Select school' : 'No schools available'}</option>
              {schools.map((item) => <option key={item.code} value={item.code}>{item.name}, {item.district}</option>)}
            </select>
          </label>
        </fieldset>
        {loadError && <p className="mt-3 text-sm text-rose-700" role="alert">{loadError}</p>}
      </section>
      <section className={box}>
        <h3 className="text-sm font-bold text-slate-950">Review &amp; Register</h3>
        <dl className="mt-3 space-y-3 text-sm">
          {[
            ['Type', 'Gurukulam Client Person'],
            ['Designation', 'Principal'], ['School', school ? school.name + ', ' + school.district : 'Not selected'],
            ['Scope', 'Selected school only'],
          ].map(([key, value]) => <div key={key}>
            <dt className="text-[11px] font-bold uppercase text-slate-500">{key}</dt>
            <dd className="break-words font-semibold text-slate-800">{value}</dd>
          </div>)}
        </dl>
      </section>
      <p className="text-sm text-slate-600">Registration saves the draft. App access is enabled separately.</p>
      {error && <p className="text-sm text-rose-700" role="alert">{error}</p>}
      {notice && <p className="text-sm font-semibold text-emerald-700" role="status">{notice}</p>}
      <div className="sticky bottom-0 -mx-5 flex justify-end gap-2 border-t border-slate-200 bg-white px-5 py-4">
        <button type="button" disabled={busy} onClick={onClose} className="focus-ring rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold text-slate-700">Cancel</button>
        <button type="submit" disabled={busy || loading || Boolean(loadError) || !schools.length}
          className="focus-ring rounded-xl bg-qpms-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-60">
          {busy ? 'Registering…' : 'Register Person'}
        </button>
      </div>
    </form>
  );
}
