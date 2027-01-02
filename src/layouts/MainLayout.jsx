import {isCooRetailViewer,isCooRetailReportPath} from '../../backend/shared/retailCooViewer.js';
import { useState } from 'react';
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import Navbar from '../components/Navbar.jsx';
import Sidebar from '../components/Sidebar.jsx';
import { useAuth } from '../context/auth-context.js';
import { useGurukulamFoTrackingAccess } from '../hooks/useGurukulamFoTrackingAccess.js';
import { gurukulamFoTrackingPath, isGurukulamFoTrackingPath } from '../utils/gurukulamFoTracking.js';
import { canAccessRoute } from '../utils/authRoles.js';
import { isDemoUser } from '../utils/demoAccess.js';
import { isGurukulamHeadOffice } from '../pages/client-ticketing/GurukulamTicketingPage.jsx';
import { canViewGurukulamChecklist, gurukulamChecklistPath, gurukulamQueuePath, isGurukulamChecklistView, isGurukulamTicketRoute, isGurukulamTicketsOnly } from '../utils/gurukulamWebWorkspace.js';
import {retailMisRole,retailMisHome} from '../../backend/shared/retailMisAccess.js';

export default function MainLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [operationsNavCollapsed, setOperationsNavCollapsed] = useState(true);
  const [theme, setTheme] = useState('light');
  const { user, session, authStatus, authError, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const trackingAccess = useGurukulamFoTrackingAccess(user);
  const tracking = isGurukulamFoTrackingPath(location.pathname);

  if (authStatus === 'loading') {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-50 text-sm font-semibold text-slate-500">
        Verifying secure access...
      </div>
    );
  }

  if (!user || (!session && !user.isDemoReadOnly)) {
    return <Navigate to="/login" state={{ from: location, sessionMessage: authError || '' }} replace />;
  }

  if (user.requiresPasswordChange) {
    return <Navigate to="/set-password" replace />;
  }

  // This separate route is admitted by its own verified server grant. It does
  // not grant access to Tickets, Checklist or any general workspace route.
  if (tracking && trackingAccess.pending) {
    return <p className="p-6 text-sm" role="status">Checking Gurukulam FO Tracking access…</p>;
  }
  if (tracking && !trackingAccess.allowed) {
    return <Navigate to={isGurukulamTicketsOnly(user) || isGurukulamHeadOffice(user) ? gurukulamQueuePath : '/dashboard'} replace />;
  }

  if (isGurukulamTicketsOnly(user)) {
    if (!tracking && !isGurukulamTicketRoute(location.pathname)) {
      return <Navigate to={gurukulamQueuePath} replace />;
    }
    // Keep the limited workspace independent of the general sidebar/search.
    const showChecklistNav = canViewGurukulamChecklist(user);
    const showGurukulamNav = showChecklistNav || trackingAccess.allowed;
    const checklist = isGurukulamChecklistView(location.pathname, location.search, user);
    const linkClass = (active) => 'block rounded-lg px-3 py-2 text-sm font-semibold ' +
      (active ? 'bg-blue-50 text-blue-800' : 'text-slate-700 hover:bg-slate-100');
    return (
      <div className="min-h-screen bg-slate-50">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
          <Link to={gurukulamQueuePath} className="font-bold text-qpms-700">myQPMS · Gurukulam</Link>
          <div className="flex items-center gap-4">
            <span className="text-sm text-slate-600">{user.name}</span>
            <button className="focus-ring rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold" onClick={async () => { await logout({ localOnly: true }); navigate('/login', { replace: true }); }} type="button">Sign out</button>
          </div>
        </header>
        <div className={showGurukulamNav ? 'md:flex' : undefined}>
          {showGurukulamNav && <aside className="border-b border-slate-200 bg-white p-3 md:min-h-screen md:w-56 md:flex-none md:border-b-0 md:border-r">
            <nav aria-label="Gurukulam workspace" className="flex flex-wrap gap-2 md:block md:space-y-1">
              <Link className={linkClass(!checklist && !tracking)} aria-current={!checklist && !tracking ? 'page' : undefined}
                to={gurukulamQueuePath}>Gurukulam Tickets</Link>
              {showChecklistNav && <Link className={linkClass(checklist)} aria-current={checklist ? 'page' : undefined}
                to={gurukulamChecklistPath}>Gurukulam Checklist</Link>}
              {showChecklistNav && trackingAccess.allowed && user?.employeeCode === 'QPMSAPC17012' && <Link className={linkClass(false)} to={gurukulamChecklistPath+'&demo=1'}>Demo Checklist</Link>}
              {trackingAccess.allowed && <Link className={linkClass(tracking)} aria-current={tracking ? 'page' : undefined}
                to={gurukulamFoTrackingPath}>Gurukulam FO Tracking</Link>}
            </nav>
          </aside>}
          <main className="w-full min-w-0 px-3 py-4 sm:px-4 lg:px-5 xl:px-6">
            <Outlet context={{ theme: 'light' }} />
          </main>
        </div>
      </div>
    );
  }

  if (isGurukulamHeadOffice(user) && !tracking &&
      location.pathname !== gurukulamQueuePath &&
      !location.pathname.startsWith(`${gurukulamQueuePath}/tickets/`)) {
    return <Navigate to={gurukulamQueuePath} replace />;
  }

  if (!tracking && !canAccessRoute(user, location.pathname)) {
    return <Navigate to={retailMisRole(user.rawRole||user.role)?retailMisHome(user.rawRole||user.role):'/dashboard'} replace />;
  }

  const cooRetailWorkspace = isCooRetailViewer(user) && isCooRetailReportPath(location.pathname);
  const cooRetailHome = location.pathname.replace(/\/$/,'') === '/reliance-retail';
  const operationsWorkspace = ['/fo-activities', '/reliance-retail/operations', '/reliance-retail/mis/operations'].includes(location.pathname.replace(/\/$/, ''));
  const standaloneWorkspace = ['/standalone/site-master', '/standalone/tickets', '/standalone/qpms-test-tickets'].includes(location.pathname.replace(/\/$/, ''));
  const usesWideWorkspace = operationsWorkspace || ['/fo-activities', '/dashboard', '/existing-business', '/tickets', '/hospital-ticketing', '/store-master', '/operations/hospital-feedback'].some((path) => location.pathname.startsWith(path));

  return (
    <div className={`min-h-screen ${standaloneWorkspace ? 'bg-[#e6ecf4] dark:bg-[#11131b]' : 'bg-slate-50 dark:bg-slate-950'} transition-colors ${theme === 'dark' ? 'dark' : ''}`}>
      <div className="flex min-h-screen">
        {!cooRetailWorkspace && <Sidebar gurukulamTrackingAllowed={trackingAccess.allowed} isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} collapsed={operationsWorkspace && operationsNavCollapsed} onToggleCollapse={operationsWorkspace ? () => setOperationsNavCollapsed(value => !value) : undefined} />}
        <div className="min-w-0 flex-1">
          <Navbar onMenuClick={cooRetailWorkspace ? undefined : () => setSidebarOpen(true)} theme={theme} compact={operationsWorkspace} onThemeToggle={() => setTheme((value) => (value === 'dark' ? 'light' : 'dark'))} />
          <main className={operationsWorkspace ? 'ops-main w-full px-3 py-3 sm:px-4 lg:px-5' : standaloneWorkspace ? 'mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6 lg:p-8' : usesWideWorkspace ? 'w-full px-3 py-4 sm:px-4 lg:px-5 xl:px-6' : 'mx-auto w-full max-w-[1560px] px-4 py-6 sm:px-6 lg:px-8'}>
            {cooRetailWorkspace && <div className="mb-4"><Link to={cooRetailHome ? '/dashboard' : '/reliance-retail'} className="focus-ring inline-flex rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 dark:bg-slate-900 dark:text-slate-100">← {cooRetailHome ? 'Back to QPMS' : 'Back to Retail Dashboard'}</Link></div>}
            {isDemoUser(user) ? (
              <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-900 shadow-sm">
                <span className="mr-2 rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-black uppercase tracking-wide text-amber-800">
                  Demo Viewer
                </span>
                Read-only demonstration access
              </div>
            ) : null}
            <Outlet context={{ theme }} />
          </main>
        </div>
      </div>
    </div>
  );
}
