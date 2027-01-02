import {isCooRetailViewer} from '../../backend/shared/retailCooViewer.js';
import { useAuth } from '../context/auth-context.js';
import {isHkStandardView} from '../utils/retailHkMisStandardRoutes.js';
import { createBrowserRouter, Navigate, useLocation } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import App from '../App.jsx';
import MainLayout from '../layouts/MainLayout.jsx';
import TenderDemoLayout from '../layouts/TenderDemoLayout.jsx';
import AccountDeletion from '../pages/AccountDeletion.jsx';
import Login from '../pages/Login.jsx';
import Profile from '../pages/Profile.jsx';
import SetPassword from '../pages/SetPassword.jsx';
import TenderDemoLogin from '../pages/TenderDemoLogin.jsx';
import TenderDemoWorkspace from '../pages/TenderDemoWorkspace.jsx';
import Dashboard from '../pages/Dashboard.jsx';
import LegacyCrmRoute from './LegacyCrmRoute.jsx';
import PreSalesDashboard from '../pages/preSales/PreSalesDashboard.jsx';
import PreSalesLeads from '../pages/preSales/PreSalesLeads.jsx';
import PreSalesLeadDetails from '../pages/preSales/PreSalesLeadDetails.jsx';
import PreSalesLeadCreate from '../pages/preSales/PreSalesLeadCreate.jsx';
import PreSalesLeadEdit from '../pages/preSales/PreSalesLeadEdit.jsx';
import PreSalesWorkQueue from '../pages/preSales/PreSalesWorkQueue.jsx';
import BusinessDevelopment from '../pages/BusinessDevelopment.jsx';
import TenderWorkspace from '../pages/TenderWorkspace.jsx';
import Sites from '../pages/Sites.jsx';
import SiteSurveyRequests from '../pages/SiteSurveyRequests.jsx';
import Tasks from '../pages/Tasks.jsx';
import Employees from '../pages/Employees.jsx';
import Settings from '../pages/Settings.jsx';
import StoreMaster from '../pages/StoreMaster.jsx';
import HospitalTicketRouteGuard from '../components/hospital-ticketing/HospitalTicketRouteGuard.jsx';
import NimsTicketingPage, { LegacyHospitalTicketsRedirect } from '../pages/hospital-ticketing/NimsTicketingPage.jsx';
import GurukulamTicketingPage from '../pages/client-ticketing/GurukulamTicketingPage.jsx';
import GurukulamFoTrackingPage from '../pages/client-ticketing/GurukulamFoTrackingPage.jsx';
import RetailLoadingOverlay from '../components/reliance-retail/RetailLoadingOverlay.jsx';
import DeepCleaning from '../pages/DeepCleaning.jsx';
import UserManagement from '../pages/settings/UserManagement.jsx';
import ClientTicketingManagement from '../pages/settings/ClientTicketingManagement.jsx';
import FieldOperationsAccess from '../pages/settings/FieldOperationsAccess.jsx';
import HospitalFeedbackQrGenerator from '../pages/HospitalFeedbackQrGenerator.jsx';
import HospitalFeedbackDashboard from '../pages/HospitalFeedbackDashboard.jsx';
import PublicFeedbackQrPage, { PublicFeedbackScanInstruction } from '../pages/PublicFeedbackQrPage.jsx';
import { isDemoMode } from '../config/demoMode.js';
import { isSiteVisitV2Enabled } from '../config/siteVisitFeature.js';
import { isTenderDemoModeEnabled } from '../config/tenderDemo.js';
import {
  AssetCenterPage,
  ApprovalCenterPage,
  ExistingBusinessPage,
  ProposalCenterPage,
  ReportingCenterPage,
  SiteMonitoringPage,
} from '../pages/OperationalModules.jsx';

function retailPage(load) {
  const Page = lazy(load);
  return function RetailPage(props) {
    return <Suspense fallback={<RetailLoadingOverlay />}><Page {...props} /></Suspense>;
  };
}

const StandalonePublicTicket = retailPage(() => import('../pages/StandalonePublicTicket.jsx'));
const StandaloneTickets = retailPage(() => import('../pages/StandaloneTickets.jsx'));
const StandaloneSiteMaster = retailPage(() => import('../pages/settings/StandaloneSiteMaster.jsx'));
const RetailDashboard = retailPage(() => import('../pages/reliance-retail/RetailDashboard.jsx'));
const RetailMisWorkspace = retailPage(() => import('../pages/reliance-retail/RetailMisWorkspace.jsx'));
const RetailOosWorkspace = retailPage(() => import('../pages/reliance-retail/RetailOosWorkspace.jsx'));
const RetailMisAssignments = retailPage(() => import('../pages/settings/RetailMisAssignments.jsx'));
const RetailStoreMaster = retailPage(() => import('../pages/reliance-retail/RetailStoreMaster.jsx'));
const RetailOperationalTrackers = retailPage(() => import('../pages/reliance-retail/RetailOperationalTrackers.jsx'));
const RetailScopedDeepCleaning = retailPage(() => import('../pages/reliance-retail/RetailScopedDeepCleaning.jsx'));
const RetailTraining = retailPage(() => import('../pages/reliance-retail/RetailTraining.jsx'));
const RetailAttendance = retailPage(() => import('../pages/reliance-retail/RetailAttendance.jsx'));
const RetailOperations = retailPage(() => import('../pages/reliance-retail/RetailOperations.jsx'));
const RetailManpowerHistory = retailPage(() => import('../pages/reliance-retail/RetailManpowerHistory.jsx'));
const FaultTracker = retailPage(() => import('../pages/FaultTracker.jsx'));

const FOActivities = lazy(() => import('../pages/FOActivities.jsx'));
const HkMisOperationsPresence = lazy(() => import('../pages/FOActivities.jsx').then(module => ({default:module.HkMisOperationsPresence})));

const tenderDemoRoutes = [
  {
    path: '/',
    element: <App />,
    children: [
      { index: true, element: <Navigate to="/demo-login" replace /> },
      { path: 'demo-login', element: <TenderDemoLogin /> },
      {
        path: 'demo',
        element: <TenderDemoLayout />,
        children: [
          { index: true, element: <Navigate to="/demo/dashboard" replace /> },
          { path: ':moduleKey', element: <TenderDemoWorkspace /> },
        ],
      },
      { path: '*', element: <Navigate to="/demo-login" replace /> },
    ],
  },
];

const productionRoutes = [
  {
    path: '/',
    element: <App />,
    children: [
      { index: true, element: <Navigate to="/login" replace /> },
      { path: 'login', element: <Login /> },
      { path: 'set-password', element: <SetPassword /> },
      { path: 'account-deletion', element: <AccountDeletion /> },
      ...(import.meta.env.VITE_STANDALONE_QR_TICKETS_ENABLED === 'true' ? [
        {path:'standalone/q/:token/verify',element:<StandalonePublicTicket verify key="verify"/>},
        {path:'standalone/q/:token/raise-ticket',element:<StandalonePublicTicket key="raise"/>},
      ] : []),
      { path: 'public-feedback', element: <PublicFeedbackScanInstruction /> },
      { path: 'public-feedback/q/:token', element: <PublicFeedbackQrPage /> },
      {
        element: <MainLayout />,
        children: [
          { path: 'dashboard', element: <Dashboard /> },
          { path: 'crm', element: <LegacyCrmRoute /> },
          { path: 'pre-sales', element: <PreSalesDashboard /> },
          { path: 'pre-sales/leads', element: <PreSalesLeads /> },
          { path: 'pre-sales/leads/new', element: <PreSalesLeadCreate /> },
          { path: 'pre-sales/leads/:leadId/edit', element: <PreSalesLeadEdit /> },
          { path: 'pre-sales/leads/:leadId', element: <PreSalesLeadDetails /> },
          { path: 'pre-sales/followups', element: <PreSalesWorkQueue /> },
          { path: 'pre-sales/meetings', element: <PreSalesWorkQueue /> },
          { path: 'pre-sales/handover', element: <PreSalesWorkQueue /> },
          { path: 'pre-sales/reports', element: <PreSalesWorkQueue /> },
          { path: 'business-development', element: <BusinessDevelopment /> },
          { path: 'tender', element: <TenderWorkspace /> },
          { path: 'site-survey-requests', element: <SiteSurveyRequests /> },
          { path: 'sites', element: isSiteVisitV2Enabled ? <Sites /> : <Navigate to="/dashboard" replace /> },
          { path: 'site-visit/:id', element: isSiteVisitV2Enabled ? <Sites /> : <Navigate to="/dashboard" replace /> },
          { path: 'site-monitoring', element: <SiteMonitoringPage /> },
          { path: 'proposals', element: <ProposalCenterPage /> },
          { path: 'approvals', element: <ApprovalCenterPage /> },
          { path: 'existing-business', element: <ExistingBusinessPage /> },
          { path: 'hospital-ticketing', element: <Navigate to="/hospital-ticketing/nims/qpms" replace /> },
          { path: 'hospital-ticketing/gurukulam', element: <GurukulamTicketingPage /> },
          { path: 'hospital-ticketing/gurukulam/tickets/:ticketId', element: <GurukulamTicketingPage /> },
          { path: 'hospital-ticketing/gurukulam/fo-tracking', element: <GurukulamFoTrackingPage /> },
          { path: 'hospital-ticketing/nims', element: <Navigate to="/hospital-ticketing/nims/qpms" replace /> },
          { path: 'hospital-ticketing/nims/qpms', element: <HospitalTicketRouteGuard><NimsTicketingPage /></HospitalTicketRouteGuard> },
          { path: 'hospital-ticketing/nims/client', element: <HospitalTicketRouteGuard><NimsTicketingPage /></HospitalTicketRouteGuard> },
          { path: 'hospital-ticketing/nims/qpms/tickets/:ticketId', element: <HospitalTicketRouteGuard><NimsTicketingPage /></HospitalTicketRouteGuard> },
          { path: 'hospital-ticketing/nims/client/tickets/:ticketId', element: <HospitalTicketRouteGuard><NimsTicketingPage /></HospitalTicketRouteGuard> },
          { path: 'hospital-ticketing/nims/*', element: <Navigate to="/hospital-ticketing/nims/qpms" replace /> },
          { path: 'tickets', element: <HospitalTicketRouteGuard><LegacyHospitalTicketsRedirect /></HospitalTicketRouteGuard> },
          { path: 'tickets/:ticketId', element: <HospitalTicketRouteGuard><LegacyHospitalTicketsRedirect /></HospitalTicketRouteGuard> },
          { path: 'fault-tracker', element: <CentralMisAlias module="fault"><FaultTracker /></CentralMisAlias> },
          { path: 'deep-cleaning', element: <DeepCleaning /> },
          { path: 'reliance-retail', element: <CentralMisAlias module="dashboard"><RetailDashboard /></CentralMisAlias> },
          { path: 'reliance-retail/mis/oos', element: <RetailOosWorkspace /> },
          { path: 'reliance-retail/mis/:module', element: <RetailMisWorkspace /> },
          { path: 'settings/retail-mis-access', element: <RetailMisAssignments /> },
          { path: 'reliance-retail/store-master', element: <CentralMisAlias module="stores"><RetailStoreMaster /></CentralMisAlias> },
          { path: 'reliance-retail/deep-cleaning', element: <CentralMisAlias module="cleaning"><RetailScopedDeepCleaning /></CentralMisAlias> },
          { path: 'reliance-retail/fault-tracker', element: <RetailFaultDrilldown /> },
          { path: 'reliance-retail/training', element: <CentralMisAlias module="training-hk"><RetailTraining /></CentralMisAlias> },
          { path: 'reliance-retail/operations', element: <CentralMisAlias module="operations"><RetailSharedOperationsRoute /></CentralMisAlias> },
          { path: 'reliance-retail/attendance', element: <CentralMisAlias module="attendance-hk"><RetailAttendance /></CentralMisAlias> },
          { path: 'reliance-retail/m-here-attendance', element: <Navigate to="/reliance-retail/attendance" replace /> },
          { path: 'reliance-retail/oos', element: <RetailOperationalTrackers kind="OOS" /> },
          { path: 'reliance-retail/cmpm', element: <CentralMisAlias module="maintenance"><RetailOperations kind="maintenance" /></CentralMisAlias> },
          { path: 'reliance-retail/thermography', element: <CentralMisAlias module="thermography"><RetailOperations kind="thermography" /></CentralMisAlias> },
          { path: 'reliance-retail/manpower', element: <CentralMisAlias module="manpower"><RetailManpowerHistory /></CentralMisAlias> },
          { path: 'assets', element: <AssetCenterPage /> },
          { path: 'tasks', element: <Tasks /> },
          {
            path: 'fo-activities',
            element: (
              <Suspense fallback={<RetailLoadingOverlay label="Loading field operations map…" />}>
                <FOActivities />
              </Suspense>
            ),
          },
          { path: 'reports', element: <ReportingCenterPage /> },
          { path: 'store-master', element: <StoreMaster /> },
          { path: 'employees', element: isDemoMode ? <Navigate to="/dashboard" replace /> : <Employees /> },
          { path: 'settings', element: <Settings /> },
          { path: 'settings/access-management/field-operations', element: <FieldOperationsAccess /> },
          { path: 'settings/user-management', element: <UserManagement /> },
          ...(import.meta.env.VITE_STANDALONE_TICKET_OPERATIONS_ENABLED === 'true' ? [{path:'standalone/tickets',element:<StandaloneTickets/>}, ...(import.meta.env.VITE_STANDALONE_SITE_MASTER_ENABLED==='true' && import.meta.env.VITE_STANDALONE_QR_TICKETS_ENABLED==='true' ? [{path:'standalone/qpms-test-tickets',element:<StandaloneTickets key="qpms-test-tickets" pilotAdmin/>}] : [])] : []),
          ...(import.meta.env.VITE_STANDALONE_SITE_MASTER_ENABLED === 'true' ? [{path:'standalone/site-master',element:<StandaloneSiteMaster/>}] : []),
          { path: 'settings/user-management/client-ticketing', element: <ClientTicketingManagement /> },
          { path: 'settings/hospital-feedback/qr-generator', element: <HospitalFeedbackQrGenerator /> },
          { path: 'operations/hospital-feedback/dashboard', element: <HospitalFeedbackDashboard /> },
          { path: 'profile', element: <Profile /> },
        ],
      },
      { path: '*', element: <Navigate to="/login" replace /> },
    ],
  },
];

export const router = createBrowserRouter(isTenderDemoModeEnabled() ? tenderDemoRoutes : productionRoutes);

function RetailSharedOperationsRoute(){
 const {user}=useAuth();
 return isHkStandardView(user) ? <Suspense fallback={<RetailLoadingOverlay label="Loading Operations…" />}><HkMisOperationsPresence /></Suspense> : <Navigate to="/fo-activities" replace/>;
}

function CentralMisAlias({module,children}){
 const {user}=useAuth();
 const location=useLocation();
 return (user?.rawRole||user?.role)==='CENTRAL_MIS'?<Navigate to={'/reliance-retail/mis/'+module} replace state={location.state}/>:children;
}

function RetailFaultDrilldown(){
 const {user}=useAuth();
 return isCooRetailViewer(user)?<FaultTracker retailScope/>:<Navigate to="/fault-tracker" replace/>;
}
