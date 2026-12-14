import { createHash } from 'node:crypto';
import { resolveMobileAccessMe } from './mobileAccessMe.js';

const noTickets = () => ({ can_view: false, can_update: false });
const denied = status => Object.assign(new Error('Standalone ticket access denied'), { status });

export function isStandaloneTicketProfile(profile) {
  return profile?.is_active === true && String(profile.status).trim().toLowerCase() === 'active' &&
    profile.business === 'Standalone' &&
    ['FO', 'Operations Manager'].includes(profile.role);
}

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const demo = value => value?.is_demo === true || value?.read_only === true || value?.isDemoReadOnly === true;

// Admission is pinned by deployment configuration. Profile fields can further
// restrict access, but can never admit a user.
function canUseStandaloneMobile(profile, authUser) {
  const [approvedAuth, approvedProfile, approvedRole, extra] =
    String(process.env.STANDALONE_MOBILE_PILOT_IDENTITY || '').split(':');
  return !extra && authUser?.id === approvedAuth && profile?.id === approvedProfile && profile?.role === approvedRole &&
    isStandaloneTicketProfile(profile) && profile.mobile_access_enabled === true &&
    uuid(authUser?.id) && uuid(profile.id) && profile.auth_user_id === authUser.id &&
    typeof profile.employee_code === 'string' && !!profile.employee_code.trim() &&
    !demo(profile) && !demo(profile.metadata) && !demo(authUser.app_metadata);
}

export async function resolveStandaloneMobileAccess(client, authUser, profile, now = Date.now()) {
  // Do not modify the older Retail admission registry or its response.
  if (profile?.business !== 'Standalone') return resolveMobileAccessMe(client, authUser, now);
  if (!canUseStandaloneMobile(profile, authUser)) {
    throw Object.assign(denied(uuid(authUser?.id) ? 403 : 401), {
      code: uuid(authUser?.id) ? 'mobile_access_denied' : 'mobile_auth_required',
    });
  }
  const permissions = ['mobile.login'];
  const payload = {
    schema_version: 1, channel: 'mobile', admission_enabled: true,
    identity: { auth_user_id: authUser.id, profile_id: profile.id, employee_code: profile.employee_code.trim(),
      role: profile.role, business: profile.business },
    account: { active: true, mobile_access_enabled: true, web_access_enabled: profile.web_access_enabled === true, status: profile.status },
    permissions, modules: [],
    assignments: [{ id: profile.id, role: profile.role, module: 'standalone_tickets', permissions,
      scopes: [{ scope_type: 'employee_self', scope_id: profile.id }], configuration: {} }],
  };
  return { ...payload, revision: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
    issued_at: new Date(now).toISOString(), expires_at: new Date(now + 60000).toISOString(), refresh_after_seconds: 30 };
}

// Only called with a verified profile and fresh, validated mobile-access result.
// Tab visibility is a role entitlement. Site assignments only scope ticket data and actions.
export async function standaloneMobileTicketCapability(client, profile, access) {
  if (!isStandaloneTicketProfile(profile) || access.identity.profile_id !== profile.id) return noTickets();
  const sites = profile.role === 'FO' ? await assignedSites(client, profile) : [];
  return { can_view: true, can_update: sites.some(row => row.can_update === true) };
}

async function assignedSites(client, profile) {
  // The Site Master is a TN pilot. Do not broaden the data scope.
  if (profile.state !== 'TN') return [];
  const { data, error } = await client.rpc('standalone_actor_sites', { p_actor: profile.id });
  if (error || !Array.isArray(data)) throw denied(503);
  return data;
}

export function requireStandaloneMobileTicketAccess({ getClient }) {
  return async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      if (!canUseStandaloneMobile(req.profile, req.authUser)) throw denied(403);
      const client = getClient();
      // Listing is safe without a site: the SQL query joins current assignments.
      if (!(['GET', 'HEAD'].includes(req.method) && req.path === '/')) {
        const sites = await assignedSites(client, req.profile);
        if (!sites.length || (req.method === 'POST' &&
          (req.profile.role !== 'FO' || !sites.some(row => row.can_update === true)))) throw denied(403);
      }
    } catch (error) {
      const status = [401, 403].includes(error.status) ? error.status : 503;
      return res.status(status).json({
        message: status === 503 ? 'Ticket access could not be verified. Try again.' :
          'Standalone mobile ticket access is not enabled for this account.',
      });
    }
    return next();
  };
}

export function requireStandaloneWebTicketAccess(req, res, next) {
  if (req.profile?.web_access_enabled === true) return next();
  res.set('Cache-Control', 'private, no-store');
  return res.status(403).json({ message: 'Standalone web ticket access is not enabled for this account.' });
}
