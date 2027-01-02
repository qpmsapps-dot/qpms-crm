import { createHash } from 'node:crypto';
import { resolveOrdinaryFoMobileAccess } from './ordinaryFoMobileAccess.js';
import { resolveKlRetailManagerMobileAccess } from './klRetailManagerMobileAccess.js';
import { resolveStandaloneFoMobileAccess } from './klStandaloneFoMobileAccess.js';
import {retailMisRole} from '../shared/retailMisAccess.js';
import {resolveRetailMisFieldAccess,isRetailMisFieldProfile} from '../services/retailMisMobileAccessService.js';

// Resolve grants from server-owned configuration and the existing registry,
// never from user-editable JWT metadata.
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const failure = (status, code) => Object.assign(new Error(code), { status, code });
const sha256 = value => createHash('sha256').update(value).digest('hex');

function gurukulamLoginAccess(authUser, profile, identityHash, now = Date.now()) {
  // Removing the deployment-owned identity hash disables this single grant.
  if (typeof identityHash !== 'string' || !/^[a-f0-9]{64}$/.test(identityHash) ||
      !uuid(profile?.id) ||
      sha256(authUser.id.toLowerCase() + ':' + profile.id.toLowerCase()) !== identityHash) {
    return null;
  }

  // requireSupabaseJwt loads this profile using the verified Auth identity.
  const employeeCode = typeof profile.employee_code === 'string' && profile.employee_code.trim();
  const state = String(profile.state ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (authUser.is_anonymous === true || profile.auth_user_id !== authUser.id ||
      profile.is_active !== true || profile.mobile_access_enabled !== true ||
      String(profile.status ?? '').trim().toLowerCase() !== 'active' ||
      String(profile.business ?? '').trim().toLowerCase() !== 'gurukulam' ||
      String(profile.role ?? '').trim().toUpperCase() !== 'FO' ||
      !['ap', 'andhrapradesh'].includes(state) || !employeeCode) {
    throw failure(403, 'mobile_access_denied');
  }

  const permissions = ['mobile.login'];
  const access = {
    schema_version: 1, channel: 'mobile', admission_enabled: true,
    identity: {
      auth_user_id: authUser.id, profile_id: profile.id, employee_code: employeeCode,
      role: 'FO', business: 'Gurukulam',
    },
    account: { active: true, mobile_access_enabled: true, web_access_enabled: false, status: profile.status },
    permissions, modules: [],
    assignments: [{
      id: profile.id, role: 'FO', module: 'login_only', permissions,
      scopes: [{ scope_type: 'employee_self', scope_id: profile.id }], configuration: {},
    }],
  };
  return {
    ...access, revision: sha256(JSON.stringify(access)),
    issued_at: new Date(now).toISOString(),
    expires_at: new Date(now + 60000).toISOString(),
    refresh_after_seconds: 30,
  };
}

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

export function mobileAccessMeHandler({
  getClient, ticketCapability, resolveAccess = resolveMobileAccessMe, gurukulamLoginIdentityHash, ordinaryFoCohortHashes, ordinaryFoV2CohortHashes, ordinaryFoV2PilotIdentityHash, klRetailManagerCohortHashes, klBranchHeadCohortHashes, klStandaloneFoCohortHashes, standaloneAllStateFoCohortHashes,
}) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      if (!uuid(req.authUser?.id)) throw failure(401, 'mobile_auth_required');
      if (Object.keys(req.query || {}).length) throw failure(400, 'mobile_access_invalid_query');
      const loginOnly = gurukulamLoginAccess(req.authUser, req.profile, gurukulamLoginIdentityHash);
      if (loginOnly) return res.json({ ok: true, access: loginOnly });
      const client = getClient();
      let access, newStandaloneOperationalAdmission=false;
      if(retailMisRole(req.profile?.role)){
        try { access=await resolveRetailMisFieldAccess(client,req.authUser,req.profile); }
        catch(error){
          // Unconfigured legacy MIS retains its original admission. A revoked,
          // stale or configured field entitlement must not silently fall back.
          if(error.status!==403||!isRetailMisFieldProfile(req.authUser,req.profile))throw error;
          const {data:configured,error:probeError}=await client.rpc('rpc_retail_mis_field_configured',{p_actor:req.profile.id,p_auth:req.authUser.id});
          if(probeError||typeof configured!=='boolean')throw failure(503,'mobile_access_unavailable');
          if(configured)throw error;
          access=await resolveAccess(client,req.authUser,req.profile);
        }
      } else {
      const ordinary = await resolveOrdinaryFoMobileAccess(
        client, req.authUser, req.profile, ordinaryFoCohortHashes,
      );
      const ordinaryV2 = ordinary == null ? await resolveOrdinaryFoMobileAccess(
        client, req.authUser, req.profile, ordinaryFoV2CohortHashes, Date.now(),
        { v2: true, activePilotIdentityHash: ordinaryFoV2PilotIdentityHash },
      ) : null;
      const klManager = ordinary == null && ordinaryV2 == null ? await resolveKlRetailManagerMobileAccess(
        client, req.authUser, req.profile, klRetailManagerCohortHashes, Date.now(), klBranchHeadCohortHashes,
      ) : null;
      const standalone = ordinary == null && ordinaryV2 == null && klManager == null ? await resolveStandaloneFoMobileAccess(
        client, req.authUser, req.profile, klStandaloneFoCohortHashes,
      ) : null;
      access = ordinary ?? ordinaryV2 ?? klManager ?? standalone;
      if (!access) {
        // Existing valid ticket-only and controlled pilot admission remains authoritative.
        // A normal admission denial may enter the independently enrolled all-state
        // Standalone operational lane; auth/service failure never opens new access.
        try { access = await resolveAccess(client, req.authUser, req.profile); }
        catch (error) {
          if (error.status !== 403) throw error;
          access = await resolveStandaloneFoMobileAccess(
            client, req.authUser, req.profile, standaloneAllStateFoCohortHashes,
            Date.now(), { allStates: true },
          );
          if (!access) throw error;
          newStandaloneOperationalAdmission = true;
        }
      }
      }
      // A ticket database failure closes just the optional Tickets tab. It must
      // not block admission to the existing non-ticket mobile features.
      let capability;
      if (newStandaloneOperationalAdmission) {
        // This lane is field operations only, not the distinct ticket pilot.
        capability = { can_view: false, can_update: false };
      } else if (ticketCapability) {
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
