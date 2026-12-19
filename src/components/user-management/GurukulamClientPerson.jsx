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
  const [demoQrEnabled,setDemoQrEnabled]=useState(false);
  const [passwordDemoAvailable,setPasswordDemoAvailable]=useState(false);
  const [demoQr,setDemoQr]=useState(null);
  const [demoPhoneName,setDemoPhoneName]=useState('');
  const [demoPhones,setDemoPhones]=useState([]);
  const [qrMessage,setQrMessage]=useState('');
  const [demoEnabled, setDemoEnabled] = useState(false);
  const [demoImage, setDemoImage] = useState(null);
  const [demoInputKey, setDemoInputKey] = useState(0);
  const [demoReference, setDemoReference] = useState('');
  const [demoError, setDemoError] = useState('');
  const [schools, setSchools] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [inviteSchool, setInviteSchool] = useState(null);
  const [email, setEmail] = useState('');
  const [inviteStatus, setInviteStatus] = useState(null);
  const [fullName, setFullName] = useState('');
  const [mobile, setMobile] = useState('');
  const [schoolCode, setSchoolCode] = useState('');
  const [activationSchoolCode, setActivationSchoolCode] = useState(null);
  const [confirmActivation, setConfirmActivation] = useState(false);
  const [activation, setActivation] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let mounted = true;
    gurukulamAdminDraft('schools', {}).then(({ schools: options, activation_school_code: pilotSchoolCode, admin_demo_enabled: demo, admin_demo_device_enabled: demoDevice, admin_demo_password_enabled: demoPassword, principal_email_invite_enabled: emailInvite, principal_email_invite_school_code: emailSchool }) => {
      if (mounted) {
        setDemoEnabled(demo === true);
        setDemoQrEnabled(demoDevice === true);
        setPasswordDemoAvailable(demoPassword === true);
        setInviteSchool(emailInvite === true ? emailSchool : null);
        setSchools(Array.isArray(options) ? options : []);
        setActivationSchoolCode(pilotSchoolCode ?? null);
      }
    }).catch(() => {
      if (mounted) setLoadError('Could not load Gurukulam schools. Reopen this tab to retry.');
    }).finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, []);

  const school = schools.find((item) => item.code === schoolCode);
  const canInviteHere = Boolean(inviteSchool && school?.code === inviteSchool);

  async function sendPrincipalInvite() {
    if (busy || !canInviteHere) return;
    const address = email.trim();
    const name = fullName.trim();
    const phone = mobile.trim();
    if (!name || !/^[6-9]\d{9}$/.test(phone) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setInviteStatus({ error: 'Enter the Principal’s name, valid Indian mobile number and email.' });
      return;
    }
    if (!window.confirm('Send a Principal password setup email to ' + address + ' for ' + school.name + '?')) return;
    setBusy(true);
    setInviteStatus(null);
    try {
      const data = await gurukulamAdminDraft('principals/invite', {
        school_code: school.code, full_name: name, mobile: phone, email: address, confirmed: true,
      });
      if (data?.invited !== true) throw new Error('Invitation not confirmed');
      setInviteStatus({ success: 'Setup email requested. The Principal can set a password and sign in on mobile.' });
      setEmail('');
    } catch (error) {
      setInviteStatus({ error: error.response?.status === 409
        ? 'The saved draft, account or invitation conflicts. No existing access was replaced.'
        : 'Could not confirm the invitation. Ask an administrator to check before retrying.' });
    } finally { setBusy(false); }
  }

  function selectSchool(code) {
    setInviteStatus(null);
    setEmail('');
    setSchoolCode(code);
    setConfirmActivation(false);
    setActivation(null);
    setError('');
    setNotice('');
  }

  async function activatePrincipal() {
    if (busy || !school || school.code !== activationSchoolCode || !confirmActivation || activation) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await gurukulamAdminDraft('principals/activate', {
        school_code: school.code,
        confirm_activation: true,
      });
      if (!/^[0-9a-f]{32}$/.test(result?.enrollment_code ?? '')) throw new Error('No setup code was returned. Check the activation status before retrying.');
      setActivation(result);
      setConfirmActivation(false);
    } catch (e) {
      setError(e.message || 'Could not activate this Principal.');
    } finally {
      setBusy(false);
    }
  }

  async function loadDemoPhones() {
    try {
      const result=await gurukulamAdminDraft('demo-device/list',{});
      setDemoPhones(Array.isArray(result.devices)?result.devices:[]);
    } catch {
      setQrMessage('Could not refresh the demo phone list.');
    }
  }

  useEffect(() => {
    if (demoQrEnabled) void loadDemoPhones();
  },[demoQrEnabled]);

  async function manageDemoQr(action,phone=null) {
    if (busy || !demoQrEnabled) return;
    if (action==='issue' && !demoPhoneName.trim()) return;
    if (action==='revoke' && !window.confirm('Revoke access for '+phone.label+'? Other phones stay signed in.')) return;
    setBusy(true);
    setQrMessage('');
    try {
      const result=await gurukulamAdminDraft('demo-device/'+action,action==='issue'
        ? {confirmed:true,label:demoPhoneName.trim()} : {confirmed:true,device_id:phone.id});
      if (action==='issue' && result?.id && /^apg_demo_[a-f0-9]{64}$/.test(result?.code ?? '') &&
          /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(result?.qr ?? '')) {
        setDemoQr(result);
        setDemoPhoneName('');
      } else if (action==='revoke' && result?.revoked) {
        setDemoQr((shown)=>shown?.id===phone.id?null:shown);
        setQrMessage('Access revoked for '+phone.label+'.');
      } else setQrMessage('Could not confirm the demo device action.');
      await loadDemoPhones();
    } catch(e) {
      setQrMessage(e.response?.data?.message || 'Could not confirm the demo device action.');
    } finally { setBusy(false); }
  }

  async function manageDemoPassword(action) {
    if (busy || !passwordDemoAvailable || !window.confirm(action === 'enable'
      ? 'Enable the configured Maple Grove test login? No school account is changed and no email is sent.'
      : 'Disable the test password login and sign out its devices?')) return;
    setBusy(true);
    setQrMessage('');
    try {
      const result=await gurukulamAdminDraft('demo-device/password-access',{action,confirmed:true});
      setQrMessage(result.enabled === true ? 'Test sign-in enabled. Demo ID: 0000000001.'
        : 'Demo password sign-in disabled.');
    } catch(e) {
      setQrMessage(e.response?.data?.message || 'Could not confirm the test sign-in change.');
    } finally { setBusy(false); }
  }

  async function submitDemo() {
    if (busy || !demoImage || demoReference) return;
    setBusy(true);
    setDemoError('');
    try {
      const photo = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Could not read the selected image.'));
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.readAsDataURL(demoImage.file);
      });
      const { reference } = await gurukulamAdminDraft('demo-ticket', { request_id: demoImage.requestId, photo });
      if (!reference) throw new Error('The demo ticket was not confirmed. Retry with the same photo.');
      setDemoReference(reference);
    } catch (e) {
      setDemoError(e.response?.data?.message || e.message || 'Could not raise the demo ticket.');
    } finally { setBusy(false); }
  }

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
        setFullName(''); setMobile('');
        setConfirmActivation(false); setActivation(null);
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
              value={schoolCode} onChange={(event) => selectSchool(event.target.value)}>
              <option value="">{loading ? 'Loading schools…' : schools.length ? 'Select school' : 'No schools available'}</option>
              {schools.map((item) => <option key={item.code} value={item.code}>{item.name}, {item.district}</option>)}
            </select>
          </label>
        </fieldset>
        {loadError && <p className="mt-3 text-sm text-rose-700" role="alert">{loadError}</p>}
      </section>
      {inviteSchool && <section className={box} aria-label="Principal email invitation">
        <h3 className="text-sm font-bold text-slate-950">Email Invitation</h3>
        <p className="mt-2 text-sm text-slate-600">Send a password setup link for the selected Principal. Register Person still only saves a draft.</p>
        {school && !canInviteHere && <p className="mt-2 text-sm text-slate-600">Email onboarding is not enabled for this school.</p>}
        <label className={label + ' mt-3'}>Principal Email Address
          <input className={input} type="text" inputMode="email" maxLength={254} value={email} disabled={busy || !canInviteHere}
            onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}
            onChange={(event) => { setEmail(event.target.value); setInviteStatus(null); }} placeholder="Enter Principal email" />
        </label>
        <button type="button" disabled={busy || !canInviteHere || !email.trim()} onClick={sendPrincipalInvite}
          className="focus-ring mt-3 rounded-xl bg-qpms-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-60">
          Send Setup Invite
        </button>
        {inviteStatus?.error && <p className="mt-3 text-sm text-rose-700" role="alert">{inviteStatus.error}</p>}
        {inviteStatus?.success && <p className="mt-3 text-sm font-semibold text-emerald-700" role="status">{inviteStatus.success}</p>}
      </section>}
      {demoEnabled && <section className={box} aria-label="Maple Grove admin demo">
        <h3 className="text-sm font-bold text-slate-950">Maple Grove Demo School</h3>
        <p className="mt-2 text-sm text-slate-600">Internal demo only. This sends one labelled demo ticket to the assigned pilot FO under your admin account.</p>
        {demoQrEnabled && <div className="my-3 rounded-xl border border-slate-200 p-3">
          <h4 className="font-semibold">Android demo setup</h4>
          <p className="text-sm text-slate-600">Create one QR per demo phone. Other phones stay signed in.</p>
          <label className={label + ' mt-3'}>Demo phone name
            <input className={input} maxLength={60} placeholder="e.g. Vijayawada demo phone" value={demoPhoneName}
              onChange={(event)=>setDemoPhoneName(event.target.value)} disabled={busy} />
          </label>
          <button type="button" disabled={busy || !demoPhoneName.trim()} onClick={() => manageDemoQr('issue')}
            className="mt-3 rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-60">Generate demo QR</button>
          {demoQr && <div className="mt-3" role="status">
            <p className="font-semibold">{demoQr.label}</p>
            <img src={demoQr.qr} alt="One-time Maple Grove demo setup QR" width={240} height={240} className="max-w-full" />
            <p className="text-sm">Scan from the demo screen within 20 minutes. Don’t share the QR.</p>
            <details className="mt-2 text-sm"><summary>Show setup code for use on this same phone</summary><code className="break-all">{demoQr.code}</code></details>
          </div>}
          <div className="mt-4 border-t border-slate-200 pt-3">
            <div className="flex items-center justify-between gap-2">
              <h5 className="font-semibold">Demo phones</h5>
              <button type="button" disabled={busy} onClick={loadDemoPhones} className="text-sm text-qpms-700">Refresh</button>
            </div>
            {!demoPhones.length && <p className="text-sm text-slate-600">No pending or signed-in demo phones.</p>}
            {demoPhones.map((phone) => <div key={phone.id} className="mt-2 flex items-center justify-between gap-2">
              <div className="min-w-0 text-sm">
                <p className="break-words font-semibold">{phone.label}</p>
                <p className="text-slate-600">{phone.status==='signed_in'?'Signed in':'Waiting to scan'}</p>
              </div>
              <button type="button" disabled={busy} onClick={()=>manageDemoQr('revoke',phone)}
                aria-label={'Revoke '+phone.label} className="rounded-lg border border-slate-200 px-3 py-1 text-sm">Revoke</button>
            </div>)}
          </div>
          {passwordDemoAvailable && <div className="my-3 border-t border-slate-200 pt-3">
            <h4 className="font-semibold">Demo password sign-in</h4>
            <p className="text-sm text-slate-600">Only the configured test account can sign in. Demo ID: 0000000001.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={()=>manageDemoPassword('enable')} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">Enable demo password</button>
              <button type="button" disabled={busy} onClick={()=>manageDemoPassword('disable')} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">Disable demo password</button>
            </div>
          </div>}
          {qrMessage && <p role="status" className="mt-2 text-sm">{qrMessage}</p>}
        </div>}
        <label className={label + ' mt-3'}>Demo image (JPEG or PNG)
          <input key={demoInputKey} className={input} type="file" disabled={busy || Boolean(demoReference)}
            accept="image/jpeg,image/png" onChange={(event) => {
              const file = event.target.files?.[0];
              setDemoError(file?.size > 2097152 ? 'Choose an image up to 2 MB.' : '');
              setDemoImage(file && file.size <= 2097152 ? { file, requestId: crypto.randomUUID() } : null);
            }} />
        </label>
        <button type="button" disabled={busy || !demoImage || Boolean(demoReference)} onClick={submitDemo}
          className="focus-ring mt-3 rounded-xl bg-qpms-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-60">Raise demo ticket</button>
        {demoReference && <div className="mt-3">
          <p className="text-sm font-semibold text-emerald-700" role="status">{demoReference} was submitted. Refresh Tickets in the FO app.</p>
          <button type="button" onClick={() => {
            setDemoImage(null); setDemoReference(''); setDemoError(''); setDemoInputKey((value) => value + 1);
          }} className="focus-ring mt-3 rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold">Raise another demo ticket</button>
        </div>}
        {demoError && <p className="mt-3 text-sm text-rose-700" role="alert">{demoError}</p>}
      </section>}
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
      {school && school.code === activationSchoolCode && (
        <section className={box} aria-label="Activate saved Principal">
          <h3 className="text-sm font-bold text-slate-950">Activate Principal</h3>
          <p className="mt-2 text-sm text-slate-600">
            Uses the saved Principal for {school.name}, {school.district}. The saved mobile number must already be verified.
          </p>
          {activation ? (
            <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm" role="status">
              <p className="font-semibold">Setup code issued. Valid for {activation.expires_in_minutes} minutes.</p>
              <code className="mt-1 block break-all">{activation.enrollment_code}</code>
              <p>Give this only to the Principal. They enter it in the Gurukulam Client app.</p>
            </div>
          ) : (
            <>
              <label className="mt-3 flex items-start gap-2 text-sm text-slate-800">
                <input type="checkbox" className="mt-1" disabled={busy} checked={confirmActivation}
                  onChange={(event) => setConfirmActivation(event.target.checked)} />
                I confirm this is the Principal for the selected school.
              </label>
              <button type="button" disabled={busy || !confirmActivation} onClick={activatePrincipal}
                className="focus-ring mt-3 rounded-xl bg-qpms-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-60">
                {busy ? 'Please wait…' : 'Activate Principal'}
              </button>
            </>
          )}
        </section>
      )}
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
