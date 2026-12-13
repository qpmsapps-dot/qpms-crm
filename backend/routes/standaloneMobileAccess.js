import { resolveMobileAccessMe } from './mobileAccessMe.js';

const noTickets = () => ({ can_view: false, can_update: false });
const denied = status => Object.assign(new Error('Standalone ticket access denied'), { status });

export function isStandaloneTicketProfile(profile) {
  return profile?.is_active === true && String(profile.status).trim().toLowerCase() === 'active' &&
    profile.state === 'TN' && profile.business === 'Standalone' &&
    ['FO', 'Operations Manager'].includes(profile.role);
}

// Only called with a verified profile and fresh, validated mobile-access result.
// Check the assignments themselves, not the ticket queue (which can be empty).
export async function standaloneMobileTicketCapability(client, profile, access) {
  if (!isStandaloneTicketProfile(profile) || access.identity.profile_id !== profile.id) return noTickets();
  const { data, error } = await client.rpc('standalone_actor_sites', { p_actor: profile.id });
  if (error || !Array.isArray(data)) throw denied(503);
  if (!data.length) return noTickets();
  return { can_view: true, can_update: profile.role === 'FO' && data.some(row => row.can_update === true) };
}

export function requireStandaloneMobileTicketAccess({ getClient }) {
  return async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      if (!isStandaloneTicketProfile(req.profile)) throw denied(403);
      const client = getClient();
      const access = await resolveMobileAccessMe(client, req.authUser);
      const capability = await standaloneMobileTicketCapability(client, req.profile, access);
      if (!capability.can_view || (req.method === 'POST' && !capability.can_update)) throw denied(403);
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
