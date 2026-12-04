import { misRpc } from './retailMisService.js';

const allowedPaths = new Map([
  ['/cleaning/plans/preview', 'preview'],
  ['/cleaning/plans/import', 'import'],
]);
const geographicStates = new Set(['AP-1', 'AP-2', 'KA', 'KL', 'TG', 'TN', 'PY']);
const cleanRowFields = new Set(['STATE', 'STORE_CODE', 'SCHEDULE_DATE', 'REMARKS', 'FO_EMPLOYEE_CODE']);
const error = (message, statusCode) => Object.assign(new Error(message), { statusCode });
const isTrue = value => value === true || value === 'true';

export function isHkMisScheduleImportRequest(req) {
  return req.method === 'POST' && allowedPaths.has(req.path);
}

function verifiedHkRequest(req, environment) {
  const { profile, authUser, retailMis } = req;
  return environment.RETAIL_HK_MIS_SCHEDULE_IMPORT_ENABLED === 'true'
    && !!profile?.id
    && !!authUser?.id
    && profile.auth_user_id === authUser.id
    && profile.role === 'MIS_HK'
    && profile.is_active === true
    && String(profile.status ?? '').trim().toUpperCase() === 'ACTIVE'
    && profile.web_access_enabled === true
    && ![profile.read_only, profile.is_demo, profile.metadata?.read_only,
      profile.metadata?.is_demo, retailMis?.read_only].some(isTrue)
    && retailMis?.role === 'MIS_HK'
    && retailMis.active === true
    && Array.isArray(retailMis.states)
    && retailMis.states.length > 0
    && retailMis.states.every(state => geographicStates.has(state));
}

// This is a separate flag, not an assertion that HK MIS is broadly writable.
// If SQL has not been installed, do not hide or break the rest of the HK workspace.
export async function hkMisScheduleImportCapability(client, req, environment = process.env) {
  if (!verifiedHkRequest(req, environment)) return false;
  try {
    return await misRpc(client, 'rpc_retail_hk_mis_schedule_access_v1', {
      p_actor: req.profile.id,
      p_auth: req.authUser.id,
    }) === true;
  } catch {
    return false;
  }
}

export async function hkMisScheduleImportCommand(client, req, environment, action, data) {
  if (!isHkMisScheduleImportRequest(req) || allowedPaths.get(req.path) !== action
    || !verifiedHkRequest(req, environment)) {
    throw error('Verified HK MIS monthly schedule import permission required.', 403);
  }
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(data?.month ?? '') || !Array.isArray(data.rows)
    || data.rows.length < 1 || data.rows.length > 500
    || data.rows.some(row => !row || Array.isArray(row) || typeof row !== 'object'
      || Object.entries(row).some(([field, value]) => !cleanRowFields.has(field) || typeof value !== 'string'))) {
    throw error('Use a valid month and a 1-500 row Deep Cleaning schedule workbook.', 400);
  }
  const payload = { month: data.month, rows: data.rows };
  if (action === 'import') {
    if (typeof data.request_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.request_id)) {
      throw error('Valid import request identity required. Preview the workbook again.', 400);
    }
    payload.request_id = data.request_id;
  }
  return misRpc(client, 'rpc_retail_hk_mis_cleaning_plan_v1', {
    p_actor: req.profile.id, p_auth: req.authUser.id, p_action: action, p_data: payload,
  });
}
