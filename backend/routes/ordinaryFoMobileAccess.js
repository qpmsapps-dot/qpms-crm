import { createHash } from 'node:crypto';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const failure = (status, code) => Object.assign(new Error(code), { status, code });
const deny = () => failure(403, 'mobile_access_denied');
const unavailable = () => failure(503, 'mobile_access_unavailable');
const normalize = value => String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
const demo = value => value?.is_demo === true || value?.read_only === true || value?.isDemoReadOnly === true;
const basePermissions = [
  'mobile.login', 'attendance.start_day', 'attendance.end_day',
  'travel.gps_tracking', 'travel.km_tracking', 'travel.claim.create',
  'site_visit.create', 'mobile.tasks.view', 'mobile.activity.create', 'deep_cleaning.create',
];
const allowedStates = new Set(['TN', 'PY', 'KA', 'KN', 'KL', 'TG', 'TS', 'AP1', 'AP2',
  'TAMILNADU', 'PUDUCHERRY', 'PONDICHERRY', 'KARNATAKA', 'KERALA', 'TELANGANA',
  'ANDHRAPRADESH1', 'ANDHRAPRADESH2']);

export function ordinaryFoIdentityHash(authId, profileId) {
  return createHash('sha256').update(authId.toLowerCase() + ':' + profileId.toLowerCase()).digest('hex');
}

// This is a separate, explicitly enrolled normal-FO lane, not an automatic
// fallback from a rejected pilot grant. Empty/malformed config enables nobody.
export function ordinaryFoCohort(value) {
  if (!value || typeof value !== 'string') return new Set();
  const hashes = value.split(',').map(value => value.trim().toLowerCase());
  return hashes.length <= 500 && hashes.every(value => /^[a-f0-9]{64}$/.test(value))
    ? new Set(hashes) : new Set();
}

export async function resolveOrdinaryFoMobileAccess(client, authUser, profile, configuredCohort, now = Date.now(), options = {}) {
  if (!uuid(authUser?.id) || !uuid(profile?.id)) return null;
  const identityHash = ordinaryFoIdentityHash(authUser.id, profile.id);
  if (!ordinaryFoCohort(configuredCohort).has(identityHash)) return null;
  const useV2 = options.v2 === true;
  const allowActivePilot = useV2 && typeof options.activePilotIdentityHash === 'string' &&
    options.activePilotIdentityHash === identityHash;

  if (authUser.is_anonymous === true || profile.auth_user_id !== authUser.id ||
    profile.is_active !== true || profile.mobile_access_enabled !== true ||
    normalize(profile.status) !== 'ACTIVE' ||
    !['FO','FIELDOFFICER'].includes(normalize(profile.role)) ||
    !['RELIANCE','RELIANCERETAIL'].includes(normalize(profile.business)) ||
    !(allowedStates.has(normalize(profile.state)) ||
      (useV2 && ['AP','ANDHRAPRADESH'].includes(normalize(profile.state)))) ||
    typeof profile.employee_code !== 'string' || !profile.employee_code.trim() ||
    demo(profile) || demo(profile.metadata) || demo(authUser.app_metadata)) throw deny();

  // Only the DB can check the private pilot registry and uniqueness atomically.
  // The RPC is service-role-only; a failure never opens legacy permissions.
  const { data, error } = await client.rpc(useV2 ? 'rpc_mobile_ordinary_fo_scope_v2' : 'rpc_mobile_ordinary_fo_scope_v1', {
    p_auth_user_id: authUser.id, p_profile_id: profile.id,
    ...(useV2 ? { p_transition_active_pilot: allowActivePilot } : {}),
  });
  if (error) throw error.code === '42501' ? deny() : unavailable();
  if (data?.kind === 'pilot') return null; // Existing pilot resolver remains authoritative.
  if (data?.kind !== 'ordinary_fo' || data.auth_user_id !== authUser.id ||
    data.profile_id !== profile.id || data.employee_code !== profile.employee_code.trim() ||
    data.state !== profile.state || typeof data.hk_training !== 'boolean') throw unavailable();

  const permissions = [...basePermissions];
  const modules = ['travel', 'site_visits', 'tasks', 'deep_cleaning'];
  if (data.hk_training) { permissions.push('training.hk.create'); modules.push('training'); }
  const access = {
    schema_version: 1, channel: 'mobile', admission_enabled: true,
    identity: {
      auth_user_id: authUser.id, profile_id: profile.id, employee_code: data.employee_code,
      role: profile.role, business: profile.business,
    },
    account: { active: true, mobile_access_enabled: true,
      web_access_enabled: profile.web_access_enabled === true, status: profile.status },
    permissions, modules,
    assignments: [{
      id: profile.id, role: 'FO', module: 'retail_fo', permissions,
      scopes: [{ scope_type: 'employee_self', scope_id: profile.id }],
      configuration: { training_contract: 'fo_visit', retail_state: data.state },
    }],
  };
  return {
    ...access, revision: createHash('sha256').update(JSON.stringify(access)).digest('hex'),
    issued_at: new Date(now).toISOString(), expires_at: new Date(now + 60000).toISOString(),
    refresh_after_seconds: 30,
  };
}
