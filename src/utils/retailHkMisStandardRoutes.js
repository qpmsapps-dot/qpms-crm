// An opt-in UI rollout, not a permission grant. Every data read still goes
// through the existing authenticated MIS API and its verified assignment.
export const hkMisStandardEnabled = import.meta.env?.VITE_RETAIL_HK_MIS_STANDARD_ENABLED === 'true';
export const hkMisStandardRoutes = Object.freeze({
 'attendance-hk':'/reliance-retail/attendance',
 operations:'/reliance-retail/operations',
});
export const isHkStandardView = user=>hkMisStandardEnabled&&(user?.rawRole||user?.role)==='MIS_HK';
