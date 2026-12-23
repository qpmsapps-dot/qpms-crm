import {assertRetailMis, retailMisState} from '../../backend/shared/retailMisAccess.js';
import {retailStoreCodeIndex,alternateRetailStoreCodes} from '../../backend/shared/retailStoreCodes.js';

const storeKey = value => String(value ?? '').trim().toUpperCase();
const displayState = state => ({KA:'KN','AP-1':'AP1','AP-2':'AP2'})[state] || state;

export function mepcFaultDashboardRows(report, access) {
  assertRetailMis(access, 'fault');
  if (!['MIS_MEPC','CENTRAL_MIS'].includes(access.role) || !access.states?.length || report?.complete !== true
      || !Array.isArray(report.rows) || !Array.isArray(report.stores)) {
    throw Error('Verified MEPC MIS Fault Tracker report is unavailable.');
  }
  const states = new Set(access.states.map(retailMisState).filter(Boolean));
  if (!states.size) throw Error('No verified MEPC MIS states.');
  const stores = retailStoreCodeIndex(report.stores);
  const rows = report.rows.flatMap(row => {
    const code = storeKey(row.store_code), store = stores.get(code);
    const state = retailMisState(store?.state);
    if (!states.has(state) || store?.status !== 'Active' || row.is_active !== true) return [];
    return [{
      ...row,
      canonical_store_code:storeKey(store.store_code),alternate_store_codes:alternateRetailStoreCodes(store),
      operational_state_code:displayState(state),
      raw_row:undefined,
      can_update:row.can_update === true && report.read_only !== true && access.read_only !== true && Boolean(row.id && row.updated_at),
    }];
  });
  return {states:[...states].map(displayState), rows};
}
