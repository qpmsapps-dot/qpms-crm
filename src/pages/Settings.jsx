import { Bell, Building, QrCode, ShieldCheck, UserCog, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import PageHeader from '../components/PageHeader.jsx';
import { useAuth } from '../context/auth-context.js';
import { usePageTitle } from '../hooks/usePageTitle.js';
import { canAccessUserManagementAdmin,canAccessRoute,isPlatformAdmin } from '../utils/authRoles.js';

const settings = [
  ...(import.meta.env.VITE_STANDALONE_SITE_MASTER_ENABLED === 'true' ? [{
    title:'Standalone Site Master',description:'Create Standalone sites and assign Field Officers and Operations Managers.',icon:Building,to:'/settings/standalone-site-master',
  }] : []),
  {title:'Retail MIS Access',description:'Assign verified Retail MIS roles and geographic states with immutable audit.',icon:ShieldCheck,to:'/settings/retail-mis-access'},
  { title: 'Company profile', description: 'Manage myQPMS identity, logo, address, and workspace details.', icon: Building },
  { title: 'Field Operations Access', description: 'Preview current Command Center permissions, business scope, and visible employee coverage.', icon: ShieldCheck, to: '/settings/access-management/field-operations' },
  { title: 'User roles', description: 'Configure access levels for administrators, managers, and agents.', icon: UserCog },
  { title: 'User Management', description: 'Preview employee hierarchy, HOD mapping, imports, and app account onboarding.', icon: Users, to: '/settings/user-management' },
  { title: 'Client Ticketing - Client Management', description: 'Prepare inactive CGE client, blocks, staff scopes and Client Persons.', icon: Building, to: '/settings/user-management/client-ticketing' },
  { title: 'Client Feedback QR', description: 'Generate secure public QR codes for client hospital locations.', icon: QrCode, to: '/settings/hospital-feedback/qr-generator' },
  { title: 'Notifications', description: 'Set ticket, task, SLA, and approval notification preferences.', icon: Bell },
  { title: 'Security', description: 'Prepare authentication, session, and audit settings for backend integration.', icon: ShieldCheck },
];

export default function Settings() {
  usePageTitle('Settings');
  const { user } = useAuth();
  const visibleSettings = settings.filter((item) => {
    if(item.to==='/settings/standalone-site-master')return isPlatformAdmin(user);
    if(item.to==='/settings/retail-mis-access')return canAccessRoute(user,item.to);
    if (item.to?.startsWith('/settings/access-management')) return canAccessUserManagementAdmin(user);
    if (item.to === '/settings/user-management/client-ticketing') return ['ADMIN','QPMSADMIN','DEVELOPER','DEV'].includes(String(user?.rawRole || user?.raw_role || user?.role || '').toUpperCase().replace(/[^A-Z0-9]/g,''));
    if (item.to === '/settings/user-management') return canAccessUserManagementAdmin(user);
    return true;
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
      />

      <section className="grid gap-4 md:grid-cols-2">
        {visibleSettings.map((item) => {
          const content = (
            <div className="flex gap-4">
              <div className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-qpms-50 text-qpms-600">
                <item.icon className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-950">{item.title}</h2>
                <p className="mt-2 text-sm leading-6 text-slate-600">{item.description}</p>
              </div>
            </div>
          );

          return item.to ? (
            <Link key={item.title} to={item.to} className="enterprise-card-compact block p-5 focus-ring">
              {content}
            </Link>
          ) : (
            <article key={item.title} className="enterprise-card-compact p-5">
              {content}
            </article>
          );
        })}
      </section>
    </div>
  );
}
