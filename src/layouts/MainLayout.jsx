import { useState } from 'react';
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import Navbar from '../components/Navbar.jsx';
import Sidebar from '../components/Sidebar.jsx';
import { useAuth } from '../context/auth-context.js';
import { canAccessRoute } from '../utils/authRoles.js';
import { isDemoUser } from '../utils/demoAccess.js';
import { isGurukulamHeadOffice } from '../pages/client-ticketing/GurukulamTicketingPage.jsx';
import { gurukulamQueuePath, isGurukulamTicketRoute, isGurukulamTicketsOnly } from '../utils/gurukulamWebWorkspace.js';
import {retailMisRole,retailMisHome} from '../../backend/shared/retailMisAccess.js';

export default function MainLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [operationsNavCollapsed, setOperationsNavCollapsed] = useState(true);
  const [theme, setTheme] = useState('light');
  const { user, session, authStatus, authError, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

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

  if (isGurukulamTicketsOnly(user)) {
    if (!isGurukulamTicketRoute(location.pathname)) {
      return <Navigate to={gurukulamQueuePath} replace />;
    }
    // Do not mount the general workspace, sidebar, search, or its notification requests.
    return (
      <div className="min-h-screen bg-slate-50">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
          <Link to={gurukulamQueuePath} className="font-bold text-qpms-700">myQPMS · Gurukulam Tickets</Link>
          <div className="flex items-center gap-4">
            <span className="text-sm text-slate-600">{user.name}</span>
            <button className="focus-ring rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold" onClick={async () => { await logout({ localOnly: true }); navigate('/login', { replace: true }); }} type="button">Sign out</button>
          </div>
        </header>
        <main className="w-full px-3 py-4 sm:px-4 lg:px-5 xl:px-6">
          <Outlet context={{ theme: 'light' }} />
        </main>
      </div>
    );
  }

  if (isGurukulamHeadOffice(user) &&
      location.pathname !== gurukulamQueuePath &&
      !location.pathname.startsWith(`${gurukulamQueuePath}/tickets/`)) {
    return <Navigate to={gurukulamQueuePath} replace />;
  }

  if (!canAccessRoute(user, location.pathname)) {
    return <Navigate to={retailMisRole(user.rawRole||user.role)?retailMisHome(user.rawRole||user.role):'/dashboard'} replace />;
  }

  const operationsWorkspace = ['/fo-activities', '/reliance-retail/operations'].includes(location.pathname.replace(/\/$/, ''));
  const standaloneWorkspace = ['/standalone/site-master', '/standalone/tickets', '/standalone/qpms-test-tickets'].includes(location.pathname.replace(/\/$/, ''));
  const usesWideWorkspace = operationsWorkspace || ['/fo-activities', '/dashboard', '/existing-business', '/tickets', '/hospital-ticketing', '/store-master', '/operations/hospital-feedback'].some((path) => location.pathname.startsWith(path));

  return (
    <div className={`min-h-screen ${standaloneWorkspace ? 'bg-[#e6ecf4] dark:bg-[#11131b]' : 'bg-slate-50 dark:bg-slate-950'} transition-colors ${theme === 'dark' ? 'dark' : ''}`}>
      <div className="flex min-h-screen">
        <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} collapsed={operationsWorkspace && operationsNavCollapsed} onToggleCollapse={operationsWorkspace ? () => setOperationsNavCollapsed(value => !value) : undefined} />
        <div className="min-w-0 flex-1">
          <Navbar onMenuClick={() => setSidebarOpen(true)} theme={theme} compact={operationsWorkspace} onThemeToggle={() => setTheme((value) => (value === 'dark' ? 'light' : 'dark'))} />
          <main className={operationsWorkspace ? 'ops-main w-full px-3 py-3 sm:px-4 lg:px-5' : standaloneWorkspace ? 'mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6 lg:p-8' : usesWideWorkspace ? 'w-full px-3 py-4 sm:px-4 lg:px-5 xl:px-6' : 'mx-auto w-full max-w-[1560px] px-4 py-6 sm:px-6 lg:px-8'}>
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
