import { createClient } from '@supabase/supabase-js';
import { useEffect, useRef, useState } from 'react';
import Logo from '../components/Logo.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';

const expired = 'This link could not be verified. It may have expired or already been used. Ask your administrator to check the invitation.';
const apiUrl = (import.meta.env.VITE_API_URL || 'http://localhost:4000').replace(/\/+$/, '');
const field = 'mt-2 block h-12 w-full rounded-2xl border border-slate-200 px-4 text-sm outline-none focus:ring-4 focus:ring-qpms-100';

async function setupRequest(action, accessToken) {
  const result = await fetch(apiUrl + '/api/client-ticketing/gurukulam/requester/password-' + action, {
    method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken },
    body: '{}',
  });
  if (!result.ok || (await result.json()).ok !== true) throw new Error('Principal setup not confirmed.');
}

async function openInvite() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  window.history.replaceState(window.history.state, '', window.location.pathname);
  const access_token = params.get('access_token');
  const refresh_token = params.get('refresh_token');
  const url = import.meta.env.VITE_SUPABASE_URL?.replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '');
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key || params.get('type') !== 'invite' || !access_token || !refresh_token) {
    throw new Error('Missing invitation.');
  }
  const client = createClient(url, key, { auth: {
    storageKey: 'gurukulam-principal-invite', flowType: 'implicit',
    persistSession: false, autoRefreshToken: false, detectSessionInUrl: false,
  } });
  const { data, error } = await client.auth.setSession({ access_token, refresh_token });
  if (error || !data.session?.access_token) throw new Error('Invalid invitation.');
  await setupRequest('setup', data.session.access_token);
  return client;
}

export default function GurukulamSetPassword() {
  usePageTitle('Gurukulam Principal Setup');
  const bootstrap = useRef(null);
  const [client, setClient] = useState(null);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [saving, setSaving] = useState(false);
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let mounted = true;
    bootstrap.current ||= openInvite();
    bootstrap.current.then((ready) => { if (mounted) setClient(ready); })
      .catch(() => { if (mounted) setError(expired); });
    return () => { mounted = false; };
  }, []);

  async function save(event) {
    event.preventDefault();
    if (!client || saving || completed) return;
    if (!passwordSaved && (password.length < 8 || password !== repeat)) {
      setError('Use at least eight characters and enter the same password twice.');
      return;
    }
    setSaving(true);
    setError('');
    let saved = passwordSaved;
    try {
      const { data, error: sessionError } = await client.auth.getSession();
      const token = data.session?.access_token;
      if (sessionError || !token) { setError(expired); return; }
      if (!saved) {
        await setupRequest('setup', token);
        const { error: updateError } = await client.auth.updateUser({ password });
        if (updateError) {
          setError(updateError.code === 'weak_password' ? 'Choose a stronger password.' : 'Could not save the password. Please try again.');
          return;
        }
        saved = true;
        setPasswordSaved(true);
        setPassword('');
        setRepeat('');
      }
      await setupRequest('complete', token);
      setCompleted(true);
      try { await client.auth.signOut({ scope: 'local' }); } catch { /* in-memory only */ }
      bootstrap.current = null;
      setClient(null);
    } catch {
      setError(saved ? 'Password saved, but school access was not confirmed. Select Finish Setup to retry.'
        : 'Could not verify the setup link. Check your connection and try again.');
    } finally { setSaving(false); }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-slate-950 px-5 py-8">
      <section className="w-full max-w-md rounded-3xl bg-white p-7 shadow-xl">
        <div className="mb-6 flex justify-center"><Logo className="h-12 w-12" /></div>
        <h1 className="text-center text-3xl font-black text-slate-950">Set your Principal password</h1>
        <p className="mt-2 text-center text-sm text-slate-600">For your school’s Gurukulam Client app access.</p>
        {error && <p role="alert" className="mt-4 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
        {!client && !error && !completed && <p className="mt-4 text-sm" role="status">Checking your setup link…</p>}
        {completed && <p className="mt-5 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800" role="status">
          Setup complete. Open the Gurukulam Client app and sign in with your registered mobile number and this password.
        </p>}
        {client && !completed && <form onSubmit={save} className="mt-7 space-y-4">
          {!passwordSaved && <>
            <label className="block text-sm font-bold text-slate-700">New Password
              <input className={field} type="password" required minLength={8} maxLength={256} autoComplete="new-password"
                value={password} onChange={(event) => setPassword(event.target.value)} disabled={saving} />
            </label>
            <label className="block text-sm font-bold text-slate-700">Confirm Password
              <input className={field} type="password" required minLength={8} maxLength={256} autoComplete="new-password"
                value={repeat} onChange={(event) => setRepeat(event.target.value)} disabled={saving} />
            </label>
          </>}
          <button type="submit" disabled={saving} className="focus-ring h-12 w-full rounded-2xl bg-qpms-600 text-sm font-black text-white disabled:opacity-60">
            {saving ? 'Saving…' : passwordSaved ? 'Finish Setup' : 'Set Password'}
          </button>
        </form>}
      </section>
    </main>
  );
}
