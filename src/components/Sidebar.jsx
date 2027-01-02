import {isCooRetailViewer} from '../../backend/shared/retailCooViewer.js';
import {hkMisStandardRoutes,isHkStandardView} from '../utils/retailHkMisStandardRoutes.js';
import {retailMisRole,RETAIL_MIS_MODULES,RETAIL_MIS_ROLES} from '../../backend/shared/retailMisAccess.js';
import {isOos12Specialist} from '../../backend/shared/retailOos12Workflow.js';
import {
  BarChart3,
  ClipboardCheck,
  ClipboardList,
  FileText,
  Home,
  ListChecks,
  MapPinned,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  ShieldCheck,
  Sparkles,
  Store,
  TicketCheck,
  Users,
  Wrench,
  Workflow,
} from 'lucide-react';
import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../context/auth-context.js';
import {
  isApprovalReviewer,
  isCoordinator,
  isExistingBusinessOperations,
  isFinanceLeadership,
  isFinanceTeam,
  isHrReviewer,
  isManagement,
  isOperationsTeam,
} from '../data/mockUsers.js';
import {
  canAccessNavRoute,
  isPlatformAdmin,
  normalizeAppRole,
  normalizeCanonicalRole,
  usesOperationsSidebar,
  retailWebAccess,
} from '../utils/authRoles.js';
import { isDemoUser } from '../utils/demoAccess.js';
import { useHospitalTicketAccess } from '../hooks/useHospitalTicketAccess.js';
import { standalonePilotTicketsPath, useStandalonePilotTicketsAccess } from '../hooks/useStandalonePilotTicketsAccess.js';
import { gurukulamQueuePath, isGurukulamHeadOffice, useGurukulamHeadOfficeAccess } from '../pages/client-ticketing/GurukulamTicketingPage.jsx';
import { gurukulamFoTrackingPath } from '../utils/gurukulamFoTracking.js';
import Logo from './Logo.jsx';

const TEMPORARILY_HIDDEN_NAV_ROUTES = new Set([
  '/existing-business',
  '/tickets',
  '/operations/hospital-feedback/dashboard',
  '/assets',
  '/reports',
]);

const hospitalTicketingNavGroup = {
  title: 'Hospital Ticketing System',
  items: [{ label: 'NIMS Ticketing System', to: '/hospital-ticketing/nims/qpms', icon: TicketCheck }],
};

const preSalesNavItem = { label: 'Pre-Sales', to: '/pre-sales', icon: Workflow, matchPrefix: true };
const businessDevelopmentNavItem = { label: 'Business Development', to: '/business-development', icon: Workflow, matchPrefix: true };
const tenderNavItem = { label: 'Tender', to: '/tender', icon: FileText, matchPrefix: true };

const relianceRetailNavGroup = {
  title: 'Reliance Retail',
  items: [
    { label: 'Dashboard', to: '/reliance-retail', icon: Home },
    { label: 'Attendance', to: '/reliance-retail/attendance', icon: ClipboardCheck },
    { label: 'Deep Cleaning', to: '/reliance-retail/deep-cleaning', icon: Sparkles },
    { label: 'Training', to: '/reliance-retail/training', icon: ListChecks },
    { label: 'CM/PM', to: '/reliance-retail/cmpm', icon: Wrench },
    { label: 'Thermography', to: '/reliance-retail/thermography', icon: BarChart3 },
    { label: 'Fault Tracker', to: '/fault-tracker', icon: ClipboardList },
    { label: 'OOS Tracker', to: '/reliance-retail/oos', icon: ClipboardList },
    { label: 'Manpower Vacancy', to: '/reliance-retail/manpower', icon: Users },
    { label: 'Reliance Retail Store Master', to: '/reliance-retail/store-master', icon: Store },
  ],
};

function insertHospitalTicketingGroup(groups, ticketingGroup = hospitalTicketingNavGroup) {
  const demoReviewsIndex = groups.findIndex((group) => group.title === 'Demo Reviews');
  const operationsIndex = groups.findIndex((group) => group.title === 'Operations');
  const insertionIndex = demoReviewsIndex >= 0
    ? demoReviewsIndex + 1
    : operationsIndex >= 0
      ? operationsIndex
      : groups.length;
  return [...groups.slice(0, insertionIndex), ticketingGroup, ...groups.slice(insertionIndex)];
}

const executiveNavGroups = [
  {
    title: 'Command Center',
    items: [
      { label: 'Dashboard', to: '/dashboard', icon: Home },
      preSalesNavItem,
      { label: 'Site Visit + Estimation', to: '/site-monitoring', icon: ClipboardCheck },
      { label: 'Proposals', to: '/proposals', icon: FileText },
      { label: 'Approvals', to: '/approvals', icon: ShieldCheck },
    ],
  },
  {
    title: 'Operations',
    items: [
      { label: 'Existing Business', to: '/existing-business', icon: ListChecks },
      { label: 'Operations', to: '/fo-activities', icon: MapPinned },
      { label: 'Tickets', to: '/tickets', icon: FileText },
      { label: 'Soft Services Feedback', to: '/operations/hospital-feedback/dashboard', icon: BarChart3 },
      { label: 'Fault Tracker', to: '/fault-tracker', icon: ClipboardList },
      { label: 'Deep Cleaning', to: '/deep-cleaning', icon: Sparkles },
      { label: 'Asset Management', to: '/assets', icon: Wrench },
      { label: 'Reports', to: '/reports', icon: BarChart3 },
    ],
  },
  {
    title: 'Administration',
    items: [
      { label: 'Store Master', to: '/store-master', icon: Store },
      { label: 'Settings', to: '/settings', icon: Settings },
    ],
  },
];

const adminDemoNavGroups = [
  {
    title: 'Workspace',
    items: [
      { label: 'Dashboard', to: '/dashboard', icon: Home },
      preSalesNavItem,
      businessDevelopmentNavItem,
      tenderNavItem,
      { label: 'Site Survey Requests', to: '/site-survey-requests', icon: ClipboardCheck },
      { label: 'Site Visit + Estimation', to: '/sites', icon: ClipboardCheck },
    ],
  },
  {
    title: 'Demo Reviews',
    items: [
      { label: 'HR Review', to: '/tasks?stage=HR%20Validation', icon: ShieldCheck },
      { label: 'Commercial Review', to: '/tasks?stage=Commercial%20Review', icon: ShieldCheck },
      { label: 'Finance Review', to: '/tasks?stage=Finance%20Review', icon: ShieldCheck },
      { label: 'Proposals', to: '/proposals', icon: FileText },
      { label: 'Approvals', to: '/approvals', icon: ShieldCheck },
    ],
  },
  {
    title: 'Operations',
    items: [
      { label: 'Existing Business', to: '/existing-business', icon: ListChecks },
      { label: 'Operations', to: '/fo-activities', icon: MapPinned },
      { label: 'Tickets', to: '/tickets', icon: FileText },
      { label: 'Soft Services Feedback', to: '/operations/hospital-feedback/dashboard', icon: BarChart3 },
      { label: 'Fault Tracker', to: '/fault-tracker', icon: ClipboardList },
      { label: 'Deep Cleaning', to: '/deep-cleaning', icon: Sparkles },
      { label: 'Asset Management', to: '/assets', icon: Wrench },
      { label: 'Reports', to: '/reports', icon: BarChart3 },
    ],
  },
  {
    title: 'Administration',
    items: [
      { label: 'Store Master', to: '/store-master', icon: Store },
      { label: 'Settings', to: '/settings', icon: Settings },
    ],
  },
];

const businessNavGroups = [
  {
    title: 'Workspace',
    items: [
      { label: 'Dashboard', to: '/dashboard', icon: Home },
      preSalesNavItem,
      { label: 'Site Visit + Estimation', to: '/sites', icon: ClipboardCheck },
      { label: 'Proposals', to: '/proposals', icon: FileText },
      { label: 'Settings', to: '/settings', icon: Settings },
    ],
  },
];

const reviewNavGroups = [
  {
    title: 'Review Workbench',
    items: [
      { label: 'Dashboard', to: '/dashboard', icon: Home },
      { label: 'Assigned Approvals', to: '/tasks', icon: ShieldCheck },
      { label: 'Settings', to: '/settings', icon: Settings },
    ],
  },
];

const operationsNavGroups = [
  {
    title: 'Operations',
    items: [
      { label: 'Dashboard', to: '/dashboard', icon: Home },
      { label: 'Site Survey Requests', to: '/site-survey-requests', icon: ClipboardCheck },
      { label: 'Existing Business', to: '/existing-business', icon: ListChecks },
      { label: 'Operations', to: '/fo-activities', icon: MapPinned },
      { label: 'Tickets', to: '/tickets', icon: FileText },
      { label: 'Soft Services Feedback', to: '/operations/hospital-feedback/dashboard', icon: BarChart3 },
      { label: 'Fault Tracker', to: '/fault-tracker', icon: ClipboardList },
      { label: 'Deep Cleaning', to: '/deep-cleaning', icon: Sparkles },
      { label: 'Asset Management', to: '/assets', icon: Wrench },
      { label: 'Reports', to: '/reports', icon: BarChart3 },
      { label: 'Settings', to: '/settings', icon: Settings },
    ],
  },
];

const tenderDemoNavGroups = [
  {
    title: 'Read-Only Demo',
    items: [
      { label: 'Dashboard', to: '/dashboard', icon: Home },
      { label: 'Lead Management', to: '/crm', icon: Workflow },
      { label: 'Site Visit + Estimation', to: '/sites', icon: ClipboardCheck },
      { label: 'HR Review', to: '/tasks?stage=HR%20Validation', icon: ShieldCheck },
      { label: 'Commercial Review', to: '/tasks?stage=Commercial%20Review', icon: ShieldCheck },
      { label: 'Finance Review', to: '/tasks?stage=Finance%20Review', icon: ShieldCheck },
      { label: 'Proposals', to: '/proposals', icon: FileText },
      { label: 'Approvals', to: '/approvals', icon: ShieldCheck },
      { label: 'Existing Business', to: '/existing-business', icon: ListChecks },
      { label: 'Operations', to: '/fo-activities', icon: MapPinned },
      { label: 'Tickets', to: '/tickets', icon: FileText },
      { label: 'Soft Services Feedback', to: '/operations/hospital-feedback/dashboard', icon: BarChart3 },
      { label: 'Fault Tracker', to: '/fault-tracker', icon: ClipboardList },
      { label: 'Deep Cleaning', to: '/deep-cleaning', icon: Sparkles },
      { label: 'Asset Management', to: '/assets', icon: Wrench },
      { label: 'Reports', to: '/reports', icon: BarChart3 },
    ],
  },
];

const businessDevelopmentNavGroups = [
  {
    title: 'Business Development',
    items: [
      { label: 'Dashboard', to: '/dashboard', icon: Home },
      businessDevelopmentNavItem,
      { label: 'Settings', to: '/settings', icon: Settings },
    ],
  },
];

const tenderNavGroups = [{ title: 'Tender', items: [
  { label: 'Dashboard', to: '/dashboard', icon: Home }, tenderNavItem,
  { label: 'Settings', to: '/settings', icon: Settings },
] }];

const operationsManagerNavGroups = [
  {
    title: 'Operations Workbench',
    items: [
      { label: 'Dashboard', to: '/dashboard', icon: Home },
      { label: 'Site Survey Requests', to: '/site-survey-requests', icon: ClipboardCheck },
      { label: 'Assigned Approvals', to: '/tasks', icon: ShieldCheck },
      { label: 'Settings', to: '/settings', icon: Settings },
    ],
  },
];

const preSalesOnlyNavGroups = [
  {
    title: 'Workspace',
    items: [
      { label: 'Dashboard', to: '/dashboard', icon: Home },
      preSalesNavItem,
    ],
  },
];

function navLabelForRole(item, user) {
  if (item.to !== '/tasks') return item.label;
  if (isFinanceTeam(user)) return 'Finance Review';
  if (isHrReviewer(user)) return 'HR Review';
  if (isOperationsTeam(user)) return 'Operations Review';
  if (isCoordinator(user)) return 'Coordinator Review';
  return 'Commercial Review';
}

export default function Sidebar({ isOpen, onClose, collapsed = false, onToggleCollapse, gurukulamTrackingAllowed = false }) {
  const { user } = useAuth();
  const gurukulamOnly = isGurukulamHeadOffice(user);
  const gurukulamAccess = useGurukulamHeadOfficeAccess();
  const hospitalAccess = useHospitalTicketAccess();
  const pilotTicketsAccess = useStandalonePilotTicketsAccess(user);
  const location = useLocation();
  const currentTarget = `${location.pathname}${location.search}`;
  const executiveViewer = isManagement(user) || isFinanceLeadership(user);
  const preSalesUser = normalizeAppRole(user?.rawRole || user?.role) === 'PreSales';
  const canonicalRole = normalizeCanonicalRole(user?.rawRole || user?.role);
  const baseNavGroups = preSalesUser
    ? preSalesOnlyNavGroups
    : isDemoUser(user)
    ? tenderDemoNavGroups
    : isPlatformAdmin(user)
    ? adminDemoNavGroups
    : ['BD Executive', 'BD Head'].includes(canonicalRole)
    ? businessDevelopmentNavGroups
    : canonicalRole === 'Tender'
    ? tenderNavGroups
    : executiveViewer
    ? executiveNavGroups
    : canonicalRole === 'Operations Manager'
      ? operationsManagerNavGroups
    : usesOperationsSidebar(user) || isExistingBusinessOperations(user)
        ? operationsNavGroups
      : isApprovalReviewer(user)
        ? reviewNavGroups
        : businessNavGroups;
  const platformAdmin = isPlatformAdmin(user);
  const hasStaticHospitalTicketingAccess = platformAdmin
    && canAccessNavRoute(user, '/hospital-ticketing/nims/qpms');
  const canShowHospitalTicketing = hospitalAccess.allowed || hasStaticHospitalTicketingAccess;
  const standaloneTicketsPath = pilotTicketsAccess ? standalonePilotTicketsPath : '/standalone/tickets';
  const adminTicketingGroup = {
    title: 'Ticketing System',
    items: [
      ...(canShowHospitalTicketing ? hospitalTicketingNavGroup.items : []),
      ...(canAccessNavRoute(user, standaloneTicketsPath)
        ? [{ label: 'Standalone Ticketing System', to: standaloneTicketsPath, icon: ClipboardList }]
        : []),
      { label: 'Gurukulam Ticketing System', to: gurukulamQueuePath, icon: TicketCheck,
        ...(gurukulamAccess ? { matchPrefix: true } : { disabledReason: 'Pilot not active' }) },
    ],
  };
  const roleNavGroups = platformAdmin && !isDemoUser(user)
    ? insertHospitalTicketingGroup(baseNavGroups, adminTicketingGroup)
    : canShowHospitalTicketing ? insertHospitalTicketingGroup(baseNavGroups) : baseNavGroups;
  const retailWorkspace = location.pathname.startsWith('/reliance-retail') || (location.pathname === '/fault-tracker' && retailWebAccess(user).dashboard);
  const misRole=retailMisRole(user?.rawRole||user?.role);
  const hkMisNavigation = {
    stores: { label: 'Store Master', icon: Store },
    dashboard: { label: 'Dashboard', icon: Home },
    operations: { label: 'Operations', icon: MapPinned },
    'attendance-hk': { label: 'Attendance', icon: ClipboardCheck },
    'training-hk': { label: 'Training', icon: ListChecks },
    cleaning: { label: 'Deep Cleaning', icon: Sparkles },
  };
  const mepcMisNavigation = {stores:{label:'Store Master',icon:Store},maintenance:{label:'CM/PM',icon:Wrench},thermography:{label:'Thermography',icon:BarChart3},'training-mepc':{label:'Training',icon:ListChecks},fault:{label:'Fault Tracker',icon:ClipboardList},'attendance-mepc':{label:'Attendance',icon:ClipboardCheck}};
  const centralModules=['dashboard','attendance-hk','cleaning','training-hk','maintenance','thermography','fault','oos','manpower','stores'];
  const centralNavItems=relianceRetailNavGroup.items.map((item,index)=>({...item,to:'/reliance-retail/mis/'+centralModules[index],...(centralModules[index]==='oos'?{disabledReason:'Under development'}:{}),...(centralModules[index]==='attendance-hk'||centralModules[index]==='training-hk'?{matchPrefix:false}: {})}));
  const authorizedNavGroups = misRole==='CENTRAL_MIS' ? [
    {title:'Reliance Retail',items:[...centralNavItems.slice(0,7),{label:'Operations',to:'/reliance-retail/mis/operations',icon:MapPinned}]},
    {title:'Retail tools',items:centralNavItems.slice(7)}
  ] : misRole ? [{
    title: misRole === 'MIS_HK' ? 'Reliance Retail' : RETAIL_MIS_ROLES[misRole],
    items: (misRole==='MIS_MEPC'?['attendance-mepc','training-mepc','maintenance','thermography','fault','stores'].filter(m=>RETAIL_MIS_MODULES[misRole].includes(m)):RETAIL_MIS_MODULES[misRole]).map(module => ({
      label: misRole === 'MIS_HK' ? hkMisNavigation[module]?.label || module : misRole==='MIS_MEPC'?mepcMisNavigation[module]?.label||module:module.replaceAll('-', ' '),
      to: (isHkStandardView(user) && hkMisStandardRoutes[module]) || '/reliance-retail/mis/' + module,
      icon: misRole === 'MIS_HK' ? hkMisNavigation[module]?.icon || ClipboardList : misRole==='MIS_MEPC'?mepcMisNavigation[module]?.icon||ClipboardList:ClipboardList,
    })),
  }] : isOos12Specialist({role:user?.rawRole||user?.role,business:user?.business}) ? [{title:'OOS workflow',items:[{label:'OOS Tracker',to:'/reliance-retail/mis/oos',icon:ClipboardList}]},...roleNavGroups] : retailWorkspace ? [
    {...relianceRetailNavGroup,items:relianceRetailNavGroup.items.slice(0,7)},
    {title:'Retail tools',items:relianceRetailNavGroup.items.slice(7)},
    {title:'Workspace',items:[{label:'Back to QPMS',to:'/dashboard',icon:Home}]},
  ] : isCooRetailViewer(user) ? [...roleNavGroups, {title:'Reliance Retail',items:[{label:'Operations Dashboard',to:'/reliance-retail',icon:Home}]}] : isDemoUser(user) ? roleNavGroups : [...roleNavGroups, ...((retailWebAccess(user).dashboard || retailWebAccess(user).master) ? [relianceRetailNavGroup] : [])];
  const canSeeFaultTracker = canAccessNavRoute(user, '/fault-tracker');
  const navGroups = canSeeFaultTracker && !authorizedNavGroups.some((group) => group.items.some((item) => item.to === '/fault-tracker'))
    ? [
      ...authorizedNavGroups,
      {
        title: 'Operations',
        items: [{ label: 'Fault Tracker', to: '/fault-tracker', icon: ClipboardList }],
      },
    ]
    : authorizedNavGroups;
  const standaloneItems = !retailWorkspace && !isDemoUser(user) ? [
    { label: 'Site Master', to: '/standalone/site-master', icon: Store },
    ...(!platformAdmin ? [{ label: 'Tickets', to: standaloneTicketsPath, icon: ClipboardList }] : []),
  ].filter(item => canAccessNavRoute(user, item.to)) : [];
  const workspaceNavGroups = standaloneItems.length ? [
    ...navGroups.slice(0, 1),
    { title: 'Standalone', items: standaloneItems },
    ...navGroups.slice(1),
  ] : navGroups;
  const visibleNavGroups = (gurukulamOnly ? [] : workspaceNavGroups).map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      const routePath = item.to.split('?')[0];
      if (isCooRetailViewer(user) && routePath === '/fault-tracker') return false;
      return (isPlatformAdmin(user) || !TEMPORARILY_HIDDEN_NAV_ROUTES.has(routePath))
        && canAccessNavRoute(user, routePath);
    }),
  })).filter((group) => group.items.length);
  const showHeadOfficeTickets = gurukulamAccess && (gurukulamOnly || !platformAdmin);
  if (showHeadOfficeTickets || gurukulamTrackingAllowed) visibleNavGroups.push({
    title: 'AP Gurukulam',
    items: [
      ...(showHeadOfficeTickets ? [{ label: 'Head Office Tickets', to: gurukulamQueuePath, icon: TicketCheck, matchPrefix: true }] : []),
      ...(gurukulamTrackingAllowed ? [{ label: 'Gurukulam FO Tracking', to: gurukulamFoTrackingPath, icon: MapPinned }] : []),
    ],
  });

  const visibleNavItems = visibleNavGroups.flatMap((group) => group.items);
  const hasVisibleNav = visibleNavItems.length > 0;
  if (!hasVisibleNav && !gurukulamOnly) {
    visibleNavGroups.push({
      title: 'Admin',
      items: [{ label: 'Settings', to: '/settings', icon: Settings }],
    });
  }

  return (
    <>
      <div
        className={`fixed inset-0 z-30 bg-slate-950/30 backdrop-blur-sm transition-opacity lg:hidden ${
          isOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 flex-col border-r border-slate-200 bg-white transition-transform duration-300 dark:border-slate-800 dark:bg-slate-950 lg:static lg:translate-x-0 ${
          isOpen ? 'translate-x-0' : '-translate-x-full'
        } ${collapsed ? 'lg:w-16 lg:shrink-0' : ''}`}
      >
        <div className={`border-b border-slate-100 px-5 py-4 dark:border-slate-800 ${collapsed ? "lg:px-2 lg:py-2" : ""}`}>
          <div className={`rounded-2xl border border-slate-100 bg-gradient-to-br from-white to-qpms-50/70 p-3 shadow-sm ring-1 ring-white/70 dark:border-slate-800 dark:from-slate-950 dark:to-qpms-900/10 dark:ring-white/5 ${collapsed ? "lg:grid lg:place-items-center lg:rounded-md lg:bg-none lg:p-1 lg:shadow-none" : ""}`}>
            <Logo className={collapsed ? "h-10 w-10 lg:h-8 lg:w-8" : "h-10 w-10"} textClassName={collapsed ? "lg:hidden" : ""} />
          </div>
          {onToggleCollapse ? (
            <button type="button" onClick={onToggleCollapse} aria-expanded={!collapsed} aria-controls="qpms-sidebar-nav"
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              className="focus-ring mt-2 hidden h-9 w-full items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-indigo-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 lg:flex">
              {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
            </button>
          ) : null}
          {isDemoUser(user) ? (
            <div className={`mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-black uppercase tracking-wide text-amber-800 ${collapsed ? "lg:hidden" : ""}`}>
              Read-only demonstration access
            </div>
          ) : null}
        </div>

        <nav id="qpms-sidebar-nav" className={`flex-1 space-y-5 overflow-y-auto px-4 py-5 ${collapsed ? "lg:space-y-2 lg:px-2 lg:py-2" : ""}`}>
          {visibleNavGroups.map((group) => (
            <div key={group.title} className="space-y-1">
              <p className={`px-3 pb-2 text-[11px] font-bold uppercase tracking-[0.14em] text-slate-400 dark:text-slate-500 ${collapsed ? "lg:hidden" : ""}`}>{group.title}</p>
              {group.items.map((item) => {
                if (item.disabledReason) {
                  return <div key={item.to} aria-disabled="true" title={`${item.label}: ${item.disabledReason}`}
                    aria-label={`${item.label}: ${item.disabledReason}`} className={`flex cursor-default items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-500 dark:text-slate-400 ${collapsed ? "lg:justify-center lg:px-0" : ""}`}>
                    <item.icon className="h-5 w-5 shrink-0" strokeWidth={2.2} aria-hidden="true" />
                    <span className={collapsed ? "lg:hidden" : undefined}>{item.label} <small className="block text-[11px] font-medium">{item.disabledReason}</small></span>
                  </div>;
                }
                // Preserve OOS routes and code, but do not navigate into the
                // incomplete tracker from the Retail sidebar.
                if (item.to==='/reliance-retail/oos'||item.to==='/reliance-retail/mis/oos') {
                  return <div key={item.to} aria-disabled="true" title="OOS Tracker — Under development"
                    aria-label="OOS Tracker — Under development" className={`flex cursor-default items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-400 dark:text-slate-600 ${collapsed ? "lg:justify-center lg:px-0" : ""}`}>
                    <item.icon className="h-5 w-5 shrink-0" strokeWidth={2.2}/>
                    <span className={collapsed ? "lg:hidden" : undefined}>OOS Tracker <small className="block text-[11px] font-medium">Under development</small></span>
                  </div>;
                }
                const active = item.matchPrefix
                  ? location.pathname === item.to
                    || location.pathname.startsWith(`${item.to}/`)
                    || (item.to === '/pre-sales' && currentTarget.startsWith('/crm?workspace=pre-sales'))
                  : item.to.includes('?')
                    ? currentTarget === item.to
                    : location.pathname === item.to && !currentTarget.startsWith(`${item.to}?workspace=`);
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    onClick={onClose}
                    aria-label={navLabelForRole(item, user)}
                    title={collapsed ? navLabelForRole(item, user) : undefined}
                    className={[
                      collapsed ? "lg:justify-center lg:rounded-md lg:px-0" : "",
                      'group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition',
                      active
                        ? (collapsed ? 'bg-indigo-700 text-white' : 'bg-gradient-to-r from-qpms-700 to-qpms-500 text-white shadow-lg shadow-qpms-600/20')
                        : 'text-slate-600 hover:bg-qpms-50 hover:text-qpms-700 dark:text-slate-400 dark:hover:bg-slate-900 dark:hover:text-white',
                    ].join(' ')}
                  >
                    <item.icon className="h-5 w-5 shrink-0" strokeWidth={2.2} />
                    <span className={collapsed ? "lg:hidden" : undefined}>{navLabelForRole(item, user)}</span>
                  </NavLink>
                );
              })}
            </div>
          ))}
        </nav>
      </aside>
    </>
  );
}
