import { createHash, randomUUID } from 'node:crypto';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^(?:\+91)?[6-9]\d{9}$/;
const devicePattern = /^apgd_[0-9a-f]{64}$/;
const deny = 'Check your mobile number and password, and finish setup from your invite email.';
const unavailable = 'Principal email onboarding is temporarily unavailable.';
const privateResponse = (res) => res.set('Cache-Control', 'private, no-store');
const send = (res, status, message) => res.status(status).json({ message });

export function principalSetupUrl(origin, allowedOrigins) {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
        url.search || url.hash || !allowedOrigins.includes(url.origin)) return null;
    return url.origin + '/gurukulam/set-password';
  } catch { return null; }
}

function normalizeMobile(value) {
  return typeof value === 'string' && phonePattern.test(value.trim())
    ? '+91' + value.trim().slice(-10) : null;
}

export function principalInviteHandler({ getClient, school, redirectTo }) {
  return async (req, res) => {
    privateResponse(res);
    if (!school || !redirectTo) return send(res, 404, 'Principal email invites are not enabled.');
    if (!req.authUser?.id || req.authUser.is_anonymous) return send(res, 403, 'Platform admin sign-in is required.');
    const { school_code, full_name, mobile, email, confirmed } = req.body ?? {};
    const name = typeof full_name === 'string' ? full_name.trim() : '';
    const address = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const phone = normalizeMobile(mobile);
    if (school_code !== school || confirmed !== true || !name || name.length > 160 ||
        !phone || address.length > 254 || !emailPattern.test(address) ||
        Object.keys(req.body ?? {}).some((k) => !['school_code', 'full_name', 'mobile', 'email', 'confirmed'].includes(k))) {
      return send(res, 400, 'Confirm the pilot school, Principal’s name, registered mobile and email.');
    }
    try {
      const client = getClient();
      const reservation = randomUUID();
      const { error: reserveError } = await client.rpc('gurukulam_principal_email_invite', {
        p_action: 'reserve', p_school: school, p_reservation: reservation,
        p_actor: req.profile.id, p_name: name, p_mobile: phone, p_email: address,
      });
      if (reserveError?.code === '42501') return send(res, 403, 'Platform admin access is required.');
      if (reserveError?.code === 'PT409') return send(res, 409, 'A draft, invitation or existing account conflicts with these details. No access was replaced.');
      if (reserveError) return send(res, 503, unavailable);
      const { data, error } = await client.auth.admin.inviteUserByEmail(address, { redirectTo });
      if (error || !data?.user?.id) {
        // Only release on a definite request failure and after the database independently checks
        // that no Auth identity was created. Ambiguous sends require admin review.
        if (error?.status >= 400 && error.status < 500) {
          await client.rpc('gurukulam_principal_email_invite', {
            p_action: 'release', p_school: school, p_reservation: reservation, p_actor: req.profile.id,
          });
        }
        return send(res, 503, 'Email delivery was not confirmed. Check the invitation before retrying.');
      }
      const bound = await client.rpc('gurukulam_principal_email_invite', {
        p_action: 'bind', p_school: school, p_reservation: reservation,
        p_actor: req.profile.id, p_auth: data.user.id,
      });
      if (bound.error || bound.data !== true) return send(res, 503, 'Email was requested, but the school link was not confirmed. Ask an administrator to review.');
      return res.json({ invited: true });
    } catch { return send(res, 503, unavailable); }
  };
}

export function mountPrincipalEmailRequester(router, { enabled, pilotSchool, deviceEnrollment, serviceClient, anonClient, passwordAuth }) {
  const allowed = enabled && pilotSchool && deviceEnrollment;
  const rpc = (params) => serviceClient.rpc('gurukulam_principal_email_access', {
    p_school: pilotSchool, ...params,
  });
  for (const action of ['setup', 'complete']) {
    router.post('/requester/password-' + action, async (req, res) => {
      privateResponse(res);
      if (!allowed) return send(res, 404, 'Principal email onboarding is not enabled.');
      if (!anonClient || !serviceClient) return send(res, 503, unavailable);
      const bearer = /^Bearer ([^\s]+)$/i.exec(req.get('Authorization') || '');
      if (!bearer) return send(res, 401, 'Open the password setup link from your invite email.');
      try {
        const { data, error } = await anonClient.auth.getUser(bearer[1]);
        if (error?.status >= 500) return send(res, 503, unavailable);
        if (error || !data?.user?.id || data.user.is_anonymous) {
          return send(res, 401, 'Open the password setup link from your invite email.');
        }
        const access = await rpc({ p_action: action, p_auth: data.user.id });
        if (access.error?.code === 'PT409') return send(res, 409, 'School access conflicts with an existing account or password setup is incomplete.');
        if (access.error) return send(res, 503, unavailable);
        if (access.data !== true) return send(res, 403, 'This account does not have an eligible Principal invitation.');
        return res.json({ ok: true });
      } catch { return send(res, 503, unavailable); }
    });
  }
  router.post('/requester/password-sign-in', async (req, res) => {
    privateResponse(res);
    if (!allowed) return send(res, 404, 'Principal password sign-in is not enabled.');
    if (!serviceClient || !passwordAuth) return send(res, 503, unavailable);
    const { mobile, password, device_session } = req.body ?? {};
    const phone = normalizeMobile(mobile);
    if (!phone || typeof password !== 'string' || !password || Buffer.byteLength(password) > 1024 ||
        typeof device_session !== 'string' || !devicePattern.test(device_session)) return send(res, 401, deny);
    try {
      const found = await rpc({ p_action: 'lookup', p_mobile: phone });
      if (found.error) return send(res, 503, unavailable);
      if (!found.data?.email || !found.data?.auth_user_id) return send(res, 401, deny);
      const auth = passwordAuth();
      const { data, error } = await auth.signInWithPassword({ email: found.data.email, password });
      if (error?.status === 429) return send(res, 429, 'Wait before trying again.');
      if (error?.status >= 500) return send(res, 503, unavailable);
      if (error || !data?.session || data.user?.id !== found.data.auth_user_id || data.user?.is_anonymous) {
        return send(res, 401, deny);
      }
      // This disposable Supabase client never returns Auth credentials to the handset.
      const issued = await rpc({ p_action: 'issue', p_auth: data.user.id, p_mobile: phone,
        p_session_hash: createHash('sha256').update(device_session).digest('hex') });
      if (issued.error?.code === 'PT409') return send(res, 401, deny);
      if (issued.error) return send(res, 503, unavailable);
      if (issued.data?.auth_user_id !== data.user.id || issued.data.school_code !== pilotSchool) return send(res, 401, deny);
      return res.json({ requester_id: data.user.id });
    } catch { return send(res, 503, unavailable); }
  });
}
