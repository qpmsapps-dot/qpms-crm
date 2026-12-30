// Review-only capability contract. Do not mount until the corresponding
// scoped database guards, mobile duty endpoints and financial review pass.
import { createHash } from 'node:crypto';
import { RETAIL_MIS_STATES, retailMisRole, retailMisState } from '../shared/retailMisAccess.js';

const FIELD_PERMISSIONS = Object.freeze([
  'mobile.login', 'mobile.tasks.view',
  'attendance.start_day', 'attendance.end_day', 'site_visit.create',
  'travel.gps_tracking', 'travel.km_tracking',
  'travel.claim.create', 'travel.claim.view_own',
]);
const ROLE_PERMISSIONS = Object.freeze({
  MIS_HK: ['training.hk.create', 'deep_cleaning.create'],
  MIS_MEPC: ['training.mepc.create'],
  MIS_OOS: ['training.mepc.create'],
  CENTRAL_MIS: ['training.hk.create', 'training.mepc.create', 'deep_cleaning.create'],
});
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const denied = (code = 'mobile_access_denied', status = 403) => Object.assign(new Error(code), { code, status });
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const canon = value => String(value ?? '').trim().toUpperCase();

export function isRetailMisFieldProfile(authUser, profile) {
  return !!retailMisRole(profile?.role) && uuid(authUser?.id) && uuid(profile?.id) &&
    authUser.is_anonymous !== true && profile.auth_user_id === authUser.id &&
    profile.is_active === true && profile.mobile_access_enabled === true &&
    canon(profile.status) === 'ACTIVE' &&
    canon(profile.business) === 'RELIANCE RETAIL' &&
    typeof profile.employee_code === 'string' && /^[A-Z0-9_-]+$/i.test(profile.employee_code) &&
    !profile.metadata?.is_demo && !profile.metadata?.read_only && !authUser.app_metadata?.read_only &&
    !authUser.app_metadata?.is_demo;
}

export function verifyRetailMisFieldAssignment(profile, access) {
  // The RPC must resolve the exact official MIS assignment, not the separate
  // Admin OOS operator fallback, a role alias, or a client-provided state.
  if (!access || access.active !== true || access.operator === true ||
      access.profile_id !== profile.id || access.role !== profile.role ||
      !Number.isInteger(access.revision) || access.revision < 1 ||
      !Array.isArray(access.states) || !access.states.length) throw denied();
  const states = access.states.map(retailMisState);
  if (states.some((s, i) => !s || s !== access.states[i]) ||
      new Set(states).size !== states.length) throw denied();
  if (profile.role === 'CENTRAL_MIS' &&
      (states.length !== RETAIL_MIS_STATES.length || !RETAIL_MIS_STATES.every(s => states.includes(s)))) throw denied();
  return [...states].sort();
}

export function assertRetailMisFieldStore(access, store) {
  if (!store || store.status !== 'Active' ||
      !access.states.includes(retailMisState(store.state))) throw denied('retail_store_outside_scope');
  return store;
}

export function assertRetailMisFieldTraining(access, category) {
  const categoryPermission = { hk: 'training.hk.create', technical_mep: 'training.mepc.create' }[category];
  if (!categoryPermission || !ROLE_PERMISSIONS[access.role]?.includes(categoryPermission)) throw denied('training_category_forbidden');
}

export function buildRetailMisMobileContract(authUser, profile, verifiedAccess, now = Date.now()) {
  if (!isRetailMisFieldProfile(authUser, profile)) throw denied();
  const states = verifyRetailMisFieldAssignment(profile, verifiedAccess);
  const permissions = [...FIELD_PERMISSIONS, ...ROLE_PERMISSIONS[profile.role]];
  const modules = ['travel', 'site_visits', 'tasks', 'training',
    ...(permissions.includes('deep_cleaning.create') ? ['deep_cleaning'] : [])];
  const payload = { schema_version: 1, channel: 'mobile', admission_enabled: true,
    identity: { auth_user_id: authUser.id, profile_id: profile.id, employee_code: profile.employee_code,
      role: profile.role, business: profile.business },
    account: { active: true, mobile_access_enabled: true, web_access_enabled: profile.web_access_enabled === true, status: profile.status },
    permissions, modules,
    assignments: [{ id: profile.id, role: profile.role, module: 'retail_mis_field',
      permissions, scopes: [{ scope_type: 'employee_self', scope_id: profile.id },
        ...states.map(state => ({ scope_type: 'retail_state', scope_id: state }))],
      configuration: { workspace: 'retail_mis_field', training_contract: 'fo_visit', states,
        // This is a capability description only; financial values still come
        // exclusively from the existing verified duty-travel pipeline.
        travel_contract: 'verified_fo_payable' } }],
  };
  return { ...payload, revision: digest([payload, verifiedAccess.revision]),
    issued_at: new Date(now).toISOString(), expires_at: new Date(now + 60000).toISOString(),
    refresh_after_seconds: 30 };
}

export async function resolveRetailMisFieldAccess(client, authUser, profile, now = Date.now()) {
  // Same database activation and verified entitlement as the RLS predicates.
  // Nothing is activated by this source-only patch.
  if (!isRetailMisFieldProfile(authUser, profile)) throw denied();
  const { data, error } = await client.rpc('rpc_retail_mis_field_access', { p_actor: profile.id, p_auth: authUser.id });
  if (error) throw denied('mobile_access_unavailable', 503);
  return buildRetailMisMobileContract(authUser, profile, data, now);
}
