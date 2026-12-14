// Resolve grants from the server-owned access registry, never profile roles or
// user-editable JWT metadata. This module does not load environment files.
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const failure = (status, code) => Object.assign(new Error(code), { status, code });

export async function resolveMobileAccessMe(client, authUser, now = Date.now()) {
  if (!uuid(authUser?.id)) throw failure(401, 'mobile_auth_required');
  const { data, error } = await client.rpc('rpc_mobile_effective_access_v1', {
    p_auth_user_id: authUser.id,
  });
  if (error) throw failure(error.code === '42501' ? 403 : 503,
    error.code === '42501' ? 'mobile_access_denied' : 'mobile_access_unavailable');
  const issued = Date.parse(data?.issued_at);
  const expires = Date.parse(data?.expires_at);
  if (!object(data) || data.schema_version !== 1 || data.channel !== 'mobile' ||
      data.identity?.auth_user_id !== authUser.id || !uuid(data.identity?.profile_id) ||
      typeof data.identity?.employee_code !== 'string' || !data.identity.employee_code.trim() ||
      !object(data.account) || !Array.isArray(data.permissions) ||
      data.permissions.some(p => typeof p !== 'string' || !p.length || p.length > 160) ||
      !Array.isArray(data.assignments) || data.assignments.some(a => !object(a)) ||
      !Array.isArray(data.modules) || typeof data.revision !== 'string' ||
      !/^[a-f0-9]{32,64}$/.test(data.revision) ||
      !Number.isFinite(issued) || !Number.isFinite(expires) ||
      expires <= issued || expires - issued > 60000 || expires <= now || issued > now + 5000) {
    throw failure(503, 'mobile_access_contract_invalid');
  }
  if (data.admission_enabled !== true) throw failure(503, 'mobile_access_admission_disabled');
  if (data.account.active !== true || data.account.mobile_access_enabled !== true ||
      !data.permissions.includes('mobile.login') || !data.assignments.length) {
    throw failure(403, 'mobile_access_denied');
  }
  return data;
}

export function mobileAccessMeHandler({ getClient, ticketCapability, resolveAccess = resolveMobileAccessMe }) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      if (!uuid(req.authUser?.id)) throw failure(401, 'mobile_auth_required');
      if (Object.keys(req.query || {}).length) throw failure(400, 'mobile_access_invalid_query');
      const client = getClient();
      const access = await resolveAccess(client, req.authUser, req.profile);
      // A ticket database failure closes just the optional Tickets tab. It must
      // not block admission to the existing non-ticket mobile features.
      let capability;
      if (ticketCapability) {
        try { capability = await ticketCapability(client, req.profile, access); }
        catch { capability = { can_view: false, can_update: false }; }
      }
      return res.json({ ok: true, access: capability ? { ...access, standalone_tickets: capability } : access });
    } catch (error) {
      const status = [400, 401, 403, 503].includes(error.status) ? error.status : 503;
      return res.status(status).json({
        ok: false,
        code: status === 503 ? 'mobile_access_unavailable' : error.code,
        message: status === 503 ? 'Access could not be verified. Retry without clearing app data.'
          : status === 403 ? 'Mobile access is not enabled for this account.'
          : status === 401 ? 'Authentication is required.' : 'Unsupported request parameters.',
      });
    }
  };
}
