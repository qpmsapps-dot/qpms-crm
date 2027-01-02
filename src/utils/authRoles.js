import {isCooRetailViewer,isCooRetailReportPath} from '../../backend/shared/retailCooViewer.js';
import {hkMisStandardRoutes,isHkStandardView} from './retailHkMisStandardRoutes.js';
import {retailMisRole,RETAIL_MIS_MODULES,retailMisRouteModule,RETAIL_MIS_ONBOARDING_ADMINS} from '../../backend/shared/retailMisAccess.js';
import {isRetailLeadership} from '../../backend/shared/retailSouthHeadAccess.js';
import {isOos12Specialist} from '../../backend/shared/retailOos12Workflow.js';
const viteEnv = import.meta.env || {};
const explicitDemoAuthFlag = String(
  viteEnv.VITE_ENABLE_DEMO_AUTH ?? viteEnv.VITE_DEMO_MODE ?? '',
).trim().toLowerCase();

export const isDemoAuthEnabled = explicitDemoAuthFlag === 'true';
export const appMode = isDemoAuthEnabled ? 'demo' : 'production';
export const isProductionAuthMode = !isDemoAuthEnabled;
export const EXECUTIVE_ASSISTANT_ROLE = 'Executive Assistant';

export const roleGroups = {
  BD: ['BD', 'BD Team', 'BD Executive', 'BD Head'],
  PreSales: ['Pre-Sales'],
  Operations: ['Operations', 'Operations Team', 'Operations Manager', 'Branch Head', 'Business Head', 'South Head', 'KAM'],
  Coordinator: ['Coordinator'],
  HR: ['HR', 'HR Reviewer', 'HR GM'],
  Commercial: ['Commercial', 'Commercial Team', 'Commercial Reviewer'],
  Finance: ['Finance', 'Finance Team', 'Finance Reviewer'],
  FinanceLeadership: ['Finance GM', 'CFO'],
  Tender: ['Tender'],
  Management: ['Management', 'MD', 'COO', EXECUTIVE_ASSISTANT_ROLE, 'GM', 'Top Management', 'GM / Top Management'],
  ExistingOperations: ['Existing Business Operations Team'],
  FieldOfficer: ['Field Officer', 'FO'],
  Client: ['Client', 'Client Login'],
  Admin: ['Admin', 'QPMS Admin', 'Developer', 'DEMO_ADMIN', 'Demo Admin', 'Read Only Admin', 'Read-Only Admin'],
  DemoViewer: ['DEMO_VIEWER'],
};

export const protectedNavRoutes = ['/standalone/qpms-test-tickets', '/standalone/site-master', '/standalone/tickets', '/dashboard', '/reliance-retail', '/crm', '/pre-sales', '/business-development', '/tender', '/site-survey-requests', '/sites', '/site-visit', '/site-monitoring', '/proposals', '/approvals', '/tasks', '/existing-business', '/fo-activities', '/tickets', '/hospital-ticketing', '/fault-tracker', '/deep-cleaning', '/assets', '/reports', '/employees', '/store-master', '/settings', '/hospital-feedback', '/operations/hospital-feedback'];

function normalizedRoleKey(role = '') {
  return String(role || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

const PLATFORM_ADMIN_ROLE_KEYS = new Set([
  'ADMIN',
  'QPMSADMIN',
  'DEVELOPER',
  'DEV',
  'ITADMIN',
  'MANAGEMENTITADMIN',
]);

export function isPlatformAdmin(roleOrUser = '') {
  const role = typeof roleOrUser === 'object' && roleOrUser !== null
    ? roleOrUser.rawRole || roleOrUser.raw_role || roleOrUser.role
    : roleOrUser;
  return PLATFORM_ADMIN_ROLE_KEYS.has(normalizedRoleKey(role));
}

export function hasCooWebVisibility(roleOrUser = '') {
  const role = typeof roleOrUser === 'object' && roleOrUser !== null
    ? roleOrUser.rawRole || roleOrUser.role
    : roleOrUser;
  return new Set(['COO', 'EXECUTIVEASSISTANT']).has(normalizedRoleKey(role));
}

export function hasCooAuthority(roleOrUser = '') {
  const role = typeof roleOrUser === 'object' && roleOrUser !== null
    ? roleOrUser.rawRole || roleOrUser.role
    : roleOrUser;
  return normalizedRoleKey(role) === 'COO';
}

export function normalizeCanonicalRole(role = '') {
  const aliases = {
    BDEXECUTIVE: 'BD Executive',
    BUSINESSDEVELOPMENTEXECUTIVE: 'BD Executive',
    BDHEAD: 'BD Head',
    BUSINESSDEVELOPMENTHEAD: 'BD Head',
    PRESALES: 'Pre-Sales',
    PRESALESEXECUTIVE: 'Pre-Sales',
    PRESALESMANAGER: 'Pre-Sales',
    TENDER: 'Tender',
    BUSINESSHEAD: 'Business Head',
    BRANCHHEAD: 'Branch Head',
    BH: 'Branch Head',
    SOUTHHEAD: 'South Head',
    IFMSSOUTHHEAD: 'South Head',
    ADMIN: 'Admin',
    QPMSADMIN: 'QPMS Admin',
    DEVELOPER: 'Developer',
    DEV: 'Developer',
    ITADMIN: 'Developer',
    MANAGEMENTITADMIN: 'Developer',
    DEMOADMIN: 'DEMO_ADMIN',
    TENDERDEMO: 'DEMO_ADMIN',
    READONLYADMIN: 'DEMO_ADMIN',
    DEMOVIEWER: 'DEMO_VIEWER',
    COO: 'COO',
    EXECUTIVEASSISTANT: EXECUTIVE_ASSISTANT_ROLE,
    EXECUTIVEASSISTANTTOCOO: EXECUTIVE_ASSISTANT_ROLE,
    GM: 'GM',
    GENERALMANAGER: 'GM',
    GMTOPMANAGEMENT: 'GM',
    MD: 'MD',
  };
  return aliases[normalizedRoleKey(role)] || String(role || '').trim();
}

export function normalizeAppRole(role = '') {
  const canonical = normalizeCanonicalRole(role);
  const match = Object.entries(roleGroups).find(([, aliases]) => aliases.includes(canonical));
  return match?.[0] || canonical || 'BD';
}

export function hasAnyRole(user, allowedRoles = []) {
  if (!allowedRoles.length) return true;
  if (!user) return false;
  const normalized = normalizeAppRole(user.role);
  return allowedRoles.some((role) => normalizeAppRole(role) === normalized || role === user.role);
}

export function usesOperationsSidebar(user) {
  return new Set([
    'Business Head',
    'Branch Head',
    'South Head',
  ]).has(normalizeCanonicalRole(user?.rawRole || user?.role));
}

export function canAccessFoCommandCenter(user) {
  if (!user) return false;
  return new Set([
    'Admin',
    'QPMS Admin',
    'Developer',
    'DEMO_ADMIN',
    'DEMO_VIEWER',
    'Management',
    'MD',
    'COO',
    EXECUTIVE_ASSISTANT_ROLE,
    'GM',
    'Top Management',
    'Business Head',
    'South Head',
    'Branch Head',
  ]).has(normalizeCanonicalRole(user.rawRole || user.role));
}

export function routeAllowedRoles(pathname = '') {
  if (pathname.startsWith('/dashboard')) return [];
  if (pathname.startsWith('/store-master')) return ['StoreMasterAdmin'];
  if (pathname.startsWith('/settings/user-management')) {
    return ['Admin', 'Management', 'HR', 'FinanceLeadership'];
  }
  if (pathname.startsWith('/settings/hospital-feedback')) {
    return ['Admin', 'Management', 'FinanceLeadership', 'ExistingOperations', 'Operations'];
  }
  if (pathname.startsWith('/operations/hospital-feedback')) {
    return ['Admin', 'Management', 'FinanceLeadership', 'ExistingOperations', 'Operations', 'DemoViewer'];
  }
  if (pathname.startsWith('/settings')) return [];
  if (pathname.startsWith('/crm')) return ['Admin', 'Management', 'FinanceLeadership', 'BD', 'DemoViewer'];
  if (pathname.startsWith('/pre-sales')) return ['Admin', 'Management', 'BD', 'PreSales', 'DemoViewer'];
  if (pathname.startsWith('/business-development')) return ['Admin', 'BD'];
  if (pathname.startsWith('/tender')) return ['Admin', 'Tender', 'BD', 'HR', 'Commercial', 'Finance', 'FinanceLeadership'];
  if (pathname.startsWith('/site-survey-requests')) return ['Admin', 'Operations'];
  if (pathname.startsWith('/sites') || pathname.startsWith('/site-visit')) return ['Admin', 'BD', 'Operations', 'DemoViewer'];
  if (pathname.startsWith('/site-monitoring')) return ['Admin', 'Management', 'FinanceLeadership', 'ExistingOperations', 'Operations', 'DemoViewer'];
  if (pathname.startsWith('/proposals')) return ['Admin', 'Management', 'FinanceLeadership', 'BD', 'DemoViewer'];
  if (pathname.startsWith('/approvals')) return ['Admin', 'Management', 'FinanceLeadership', 'DemoViewer'];
  if (pathname.startsWith('/tasks')) return ['Admin', 'Management', 'FinanceLeadership', 'Operations', 'Coordinator', 'HR', 'Commercial', 'Finance', 'DemoViewer'];
  if (pathname.startsWith('/existing-business')) return ['Admin', 'Management', 'FinanceLeadership', 'ExistingOperations', 'Operations', 'DemoViewer'];
  if (pathname.startsWith('/fo-activities')) return ['Admin', 'Management', 'FinanceLeadership', 'ExistingOperations', 'Operations', 'FieldOfficer', 'DemoViewer'];
  if (pathname.startsWith('/fault-tracker')) return ['FaultTracker', 'DemoViewer'];
  if (pathname.startsWith('/deep-cleaning')) return ['Admin', 'Management', 'FinanceLeadership', 'ExistingOperations', 'Operations', 'DemoViewer'];
  if (pathname.startsWith('/assets')) return ['Admin', 'Management', 'FinanceLeadership', 'ExistingOperations', 'Operations', 'DemoViewer'];
  if (pathname.startsWith('/employees')) return ['Admin', 'Management'];
  if (pathname.startsWith('/reports')) return ['Admin', 'Management', 'FinanceLeadership', 'ExistingOperations', 'Operations', 'DemoViewer'];
  if (pathname.startsWith('/tickets')) return ['Admin', 'Management', 'FinanceLeadership', 'ExistingOperations', 'Operations', 'FieldOfficer', 'DemoViewer'];
  return [];
}

function normalizeRawRole(role = '') {
  return String(role || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

function canonicalUserRole(user) {
  return normalizeCanonicalRole(user?.rawRole || user?.role || user);
}

export function canCreateLead(user) {
  if (normalizeAppRole(user?.rawRole || user?.role) === 'DemoViewer') return false;
  return new Set(['BD Executive', 'Pre-Sales', 'Admin', 'COO', 'GM', 'MD']).has(canonicalUserRole(user));
}

export function canAssignLead(user) {
  if (normalizeAppRole(user?.rawRole || user?.role) === 'DemoViewer') return false;
  return new Set(['Admin', 'COO', 'GM', 'MD']).has(canonicalUserRole(user));
}

export function canEditPreSalesLead(user) {
  if (!user || normalizeAppRole(user?.rawRole || user?.role) === 'DemoViewer') return false;
  return new Set([
    'BD Executive',
    'Pre-Sales',
    'BD Head',
    'Business Head',
    'Branch Head',
    'Admin',
    'QPMS Admin',
    'Developer',
    'COO',
    'GM',
    'MD',
  ]).has(canonicalUserRole(user));
}

export function canSendLeadMom(user) {
  if (normalizeAppRole(user?.rawRole || user?.role) === 'DemoViewer') return false;
  return new Set(['BD Executive', 'Admin', 'COO', 'GM', 'MD']).has(canonicalUserRole(user));
}

export function canAccessFaultTracker(user) {
  if (!user) return false;
  if (hasCooWebVisibility(user)) return true;
  return new Set([
    'ADMIN',
    'QPMSADMIN',
    'DEVELOPER',
    'DEMOADMIN',
    'TENDERDEMO',
    'READONLYADMIN',
    'DEMOVIEWER',
    'COO',
    'IFMSSOUTHHEAD',
    'SOUTHHEAD',
    'OPERATIONMANAGER',
    'OPERATIONSMANAGER',
    'OPSMANAGER',
    'BRANCHHEAD',
    'PROJECTCOORDINATOR',
    'MIS',
  ]).has(normalizeRawRole(user.rawRole || user.role));
}

export function canAccessStoreMaster(user) {
  if (!user) return false;
  if (normalizeAppRole(user.rawRole || user.role) === 'DemoViewer') return false;
  return hasCooWebVisibility(user) || new Set(['DEVELOPER', 'ADMIN', 'QPMSADMIN', 'MD', 'DEMOADMIN', 'TENDERDEMO', 'READONLYADMIN']).has(
    normalizeRawRole(user.rawRole || user.role),
  );
}

export function canAccessUserManagementAdmin(user) {
  if (!user) return false;
  if (hasCooWebVisibility(user) && !hasCooAuthority(user)) return false;
  return hasAnyRole(user, ['Admin', 'Management', 'HR', 'FinanceLeadership']);
}

export function canManageStoreMaster(user) {
  if (!user) return false;
  if (normalizeAppRole(user.rawRole || user.role) === 'DemoViewer') return false;
  return new Set(['DEVELOPER', 'ADMIN', 'QPMSADMIN', 'MD', 'COO', 'DEMOADMIN', 'TENDERDEMO', 'READONLYADMIN']).has(
    normalizeRawRole(user.rawRole || user.role),
  );
}

export function canManageHospitalFeedbackQr(user) {
  if (!user) return false;
  return new Set(['ADMIN', 'QPMSADMIN', 'DEVELOPER', 'DEV', 'MD', 'COO', 'GM', 'GMTOPMANAGEMENT', 'DEMOVIEWER']).has(
    normalizeRawRole(user.rawRole || user.role),
  );
}

export function retailWebAccess(user) {
  if (!user) return { dashboard: false };
  if (isCooRetailViewer(user)) return { dashboard:true, master:false, hk:true, technical:true, oos:false, kam:false, operations:true };
  const mis=retailMisRole(user.rawRole||user.role);
  if(mis)return {dashboard:mis==='CENTRAL_MIS',master:mis!=='MIS_OOS',hk:['CENTRAL_MIS','MIS_HK'].includes(mis),technical:['CENTRAL_MIS','MIS_MEPC'].includes(mis),oos:['CENTRAL_MIS','MIS_OOS'].includes(mis),mis:true};
  if (isPlatformAdmin(user)) return { dashboard: true, master: true, hk: true, technical: true, oos: true, kam: true };
  const business = normalizeRawRole(user.business);
  const keys = [user.rawRole, user.role, user.designation, user.department].map(normalizeRawRole);
  const retail = ['RELIANCE', 'RELIANCERETAIL'].includes(business);
  const leader = retail && isRetailLeadership(user);
  return {
    // Navigation only; database state grants determine every unified data/action permission.
    master: retail,
    dashboard: leader || retail && keys.some((key) => ['HKMIS', 'HOUSEKEEPINGMIS', 'TECHNICALMIS', 'TECHMIS', 'KAM', 'MIS'].includes(key)),
    hk: leader || retail && keys.some((key) => ['HKMIS', 'HOUSEKEEPINGMIS'].includes(key)),
    technical: leader || retail && keys.some((key) => ['TECHNICALMIS', 'TECHMIS'].includes(key)),
    oos: leader || retail && keys.some(key=>['OOSMIS','OUTOFSCOPEMIS','TECHNICALMIS','TECHMIS'].includes(key)),
    kam: retail && keys.includes('KAM'),
    operations: leader || retail && keys.some(key=>['HKMIS','HOUSEKEEPINGMIS','TECHNICALMIS','TECHMIS','KAM','MIS'].includes(key)),
  };
}

export function canSeeStandaloneTickets(user, enabled) {
  return enabled === true && user?.authProvider === 'supabase' && !!user.profileId &&
    user.isActive === true && String(user.status).trim().toLowerCase() === 'active' &&
    user.webAccessEnabled === true && user.is_demo !== true && user.isDemoReadOnly !== true && user.read_only !== true &&
    user.business === 'Standalone' && user.state === 'TN' && ['FO', 'Operations Manager'].includes(user.rawRole);
}

export function canAccessRoute(user, pathname) {
  if (!user) return false;
  const mis=retailMisRole(user.rawRole||user.role);
  if(mis)return pathname==='/profile'||(mis==='CENTRAL_MIS'&&['/reliance-retail','/reliance-retail/attendance','/reliance-retail/deep-cleaning','/reliance-retail/training','/reliance-retail/cmpm','/reliance-retail/thermography','/reliance-retail/store-master','/reliance-retail/manpower','/reliance-retail/operations','/reliance-retail/fault-tracker','/fault-tracker'].includes(pathname))||(mis==='CENTRAL_MIS'&&pathname.replace(/\/$/,'')==='/reliance-retail/mis/manpower')||Boolean(RETAIL_MIS_MODULES[mis].includes(retailMisRouteModule(pathname)))||(isHkStandardView(user)&&Object.values(hkMisStandardRoutes).includes(pathname));
  if(pathname==='/settings/retail-mis-access')return isPlatformAdmin(user)&&RETAIL_MIS_ONBOARDING_ADMINS.some(a=>user.profileId===a.profile_id&&user.id===a.auth_user_id&&user.employeeCode===a.employee_code);
  if (pathname.replace(/\/$/, '') === '/standalone/qpms-test-tickets') return viteEnv.VITE_STANDALONE_SITE_MASTER_ENABLED==='true' && viteEnv.VITE_STANDALONE_TICKET_OPERATIONS_ENABLED==='true' && viteEnv.VITE_STANDALONE_QR_TICKETS_ENABLED==='true' && isPlatformAdmin(user);
  if (pathname.replace(/\/$/, '') === '/standalone/tickets') return canSeeStandaloneTickets(user, viteEnv.VITE_STANDALONE_TICKET_OPERATIONS_ENABLED === 'true');
  if (pathname.replace(/\/$/, '') === '/standalone/site-master') return viteEnv.VITE_STANDALONE_SITE_MASTER_ENABLED === 'true' && isPlatformAdmin(user);
  if (isPlatformAdmin(user)) return true;
  // Navigation only. Verified database role plus explicit state grants decide access.
  if (pathname==='/reliance-retail/mis/oos'&&isOos12Specialist({role:user.rawRole||user.role,business:user.business})) return true;
  if (pathname.startsWith('/reliance-retail')) {
    if (isCooRetailViewer(user)) return isCooRetailReportPath(pathname);
    const access = retailWebAccess(user);
    if (pathname.startsWith('/reliance-retail/store-master')) return Boolean(access.master);
    if (pathname.startsWith('/reliance-retail/deep-cleaning') || pathname.startsWith('/reliance-retail/training') || pathname.startsWith('/reliance-retail/manpower')) return Boolean(access.hk);
    if (pathname.startsWith('/reliance-retail/fault-tracker')) return Boolean(access.technical || access.hk);
    if (pathname.startsWith('/reliance-retail/oos')) return Boolean(access.oos);
    if (pathname.startsWith('/reliance-retail/cmpm') || pathname.startsWith('/reliance-retail/thermography')) return Boolean(access.operations || access.kam);
    return Boolean(access.dashboard);
  }

  if (normalizeAppRole(user?.rawRole || user?.role) === 'PreSales') {
    return pathname.startsWith('/dashboard') || pathname.startsWith('/pre-sales');
  }
  if (normalizeAppRole(user?.rawRole || user?.role) === 'DemoViewer') {
    if (pathname.startsWith('/store-master') || pathname.startsWith('/settings') || pathname.startsWith('/employees')) return false;
  }
  if (pathname.startsWith('/settings/access-management')) return canAccessUserManagementAdmin(user);
  if (pathname.startsWith('/settings/user-management')) return canAccessUserManagementAdmin(user);
  if (pathname.startsWith('/store-master')) return canAccessStoreMaster(user);
  if (pathname.startsWith('/fault-tracker')) return canAccessFaultTracker(user);
  if (pathname.startsWith('/fo-activities')) return canAccessFoCommandCenter(user);
  if (pathname.startsWith('/tender') && hasCooAuthority(user)) return true;
  if (pathname.startsWith('/hospital-ticketing') || pathname.startsWith('/tickets')) return Boolean(user);
  if (pathname.startsWith('/crm') && ['Business Head', 'Branch Head'].includes(normalizeCanonicalRole(user?.rawRole || user?.role))) return true;
  return hasAnyRole(user, routeAllowedRoles(pathname));
}

export function canAccessNavRoute(user, pathname) {
  if (!protectedNavRoutes.some((route) => pathname === route || pathname.startsWith(`${route}/`))) return true;
  return canAccessRoute(user, pathname);
}
