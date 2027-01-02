// Account-specific, read-only Retail reporting for the verified COO. Never change role.
export const RETAIL_COO_PROFILE = '163511d6-932b-49cc-91d5-de94d0095655';
export const RETAIL_COO_CODE = 'QPMSTN16278';
const normalized = value => String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g,'');
export function isCooRetailViewer(profile) {
  return (profile?.profileId || profile?.id) === RETAIL_COO_PROFILE
    && normalized(profile?.employeeCode || profile?.employee_code) === RETAIL_COO_CODE
    && normalized(profile?.rawRole || profile?.role) === 'COO'
    && (profile?.isActive ?? profile?.is_active) === true
    && normalized(profile?.status) === 'ACTIVE'
    && (profile?.webAccessEnabled ?? profile?.web_access_enabled) === true;
}
export const COO_RETAIL_REPORT_PATHS = [
  '/reliance-retail', '/reliance-retail/attendance', '/reliance-retail/deep-cleaning',
  '/reliance-retail/training', '/reliance-retail/cmpm', '/reliance-retail/thermography',
  '/reliance-retail/fault-tracker',
];
export function isCooRetailReportPath(path) {
  return COO_RETAIL_REPORT_PATHS.includes(String(path || '').replace(/\/$/,''));
}
export function guardCooRetailWrites(req,res,next) {
  if(isCooRetailViewer(req.profile) && !['GET','HEAD','OPTIONS'].includes(req.method))
    return res.status(403).json({ok:false,code:'retail_coo_read_only',message:'COO Retail reports are read-only.'});
  return next();
}
