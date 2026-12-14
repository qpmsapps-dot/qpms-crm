import { resolveMobileAccessMe } from './mobileAccessMe.js';

const noTickets = () => ({ can_view: false, can_update: false });
const denied = status => Object.assign(new Error('Standalone ticket access denied'), { status });

export function isStandaloneTicketProfile(profile) {
  return profile?.is_active === true && String(profile.status).trim().toLowerCase() === 'active' &&
    profile.business === 'Standalone' &&
    ['FO', 'Operations Manager'].includes(profile.role);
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
      if (!isStandaloneTicketProfile(req.profile)) throw denied(403);
      const client = getClient();
      const access = await resolveMobileAccessMe(client, req.authUser);
      if (access.identity.profile_id !== req.profile.id) throw denied(403);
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
