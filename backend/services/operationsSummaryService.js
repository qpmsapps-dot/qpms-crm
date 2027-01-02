import { loadApprovedOctoberRecoveries, overlayRecoveryRows } from './foOctoberRecoveryReportingService.js';
import {
  canAccessOperationsCommandCenter,
  operationsCommandCenterAllowedEmployeeCodes,
} from './foOperationalAccessService.js';

export const TRAVEL_CLAIM_REPORT_INCLUDED_STATUSES = Object.freeze([
  'submitted',
  'pending_review',
  'approved',
]);

const STATE_ALIASES = new Map([
  ['KL', { state_name: 'Kerala', state_code: 'KL' }],
  ['KERALA', { state_name: 'Kerala', state_code: 'KL' }],
  ['KA', { state_name: 'Karnataka', state_code: 'KA' }],
  ['KARNATAKA', { state_name: 'Karnataka', state_code: 'KA' }],
  ['TN', { state_name: 'Tamil Nadu', state_code: 'TN' }],
  ['TAMILNADU', { state_name: 'Tamil Nadu', state_code: 'TN' }],
  ['TAMIL NADU', { state_name: 'Tamil Nadu', state_code: 'TN' }],
  ['TG', { state_name: 'Telangana', state_code: 'TG' }],
  ['TS', { state_name: 'Telangana', state_code: 'TG' }],
  ['TELANGANA', { state_name: 'Telangana', state_code: 'TG' }],
  ['AP', { state_name: 'Andhra Pradesh', state_code: 'AP' }],
  ['ANDHRAPRADESH', { state_name: 'Andhra Pradesh', state_code: 'AP' }],
  ['ANDHRA PRADESH', { state_name: 'Andhra Pradesh', state_code: 'AP' }],
]);

function text(value) {
  return String(value || '').trim();
}

function comparable(value) {
  return text(value).toLowerCase();
}

function businessGroup(value) {
  const key = comparable(value);
  if (key === 'retail' || key === 'reliance retail') return 'reliance_retail';
  if (key === 'standalone') return 'standalone';
  return key;
}

function compactKey(value) {
  return text(value).toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

function employeeKey(row = {}) {
  return text(row.employee_code || row.fo_user_id || row.username).toUpperCase();
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function hasStoredValue(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

function rounded(value) {
  return Number(number(value).toFixed(2));
}

const PRIVATE_TRAVEL_RATE_BY_MODE = Object.freeze({
  bike: 4,
  own_vehicle: 4,
  car: 8,
});

function normalizedTravelMode(value) {
  return comparable(value).replace(/[\s-]+/g, '_');
}

function payableKmExplicitlyAllowed(row = {}) {
  return row.payable_km_allowed === true || comparable(row.payable_km_allowed) === 'true';
}

function canonicalRecalculationPending(row = {}) {
  const metadata = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
    ? row.metadata
    : {};
  return comparable(row.route_sync_status) === 'pending_canonical_end_day_recalculation' ||
    metadata.canonical_recalculation_pending === true ||
    comparable(metadata.km_recalculation_status) === 'pending';
}

function privateTravelRate(row = {}) {
  const mode = normalizedTravelMode(row.travel_mode);
  const configuredRate = Number(row.rate_per_km);
  if (Number.isFinite(configuredRate) && configuredRate > 0) return configuredRate;
  return PRIVATE_TRAVEL_RATE_BY_MODE[mode] || 0;
}

export function attendanceReimbursementConsistency(
  row = {},
  payableKm = storedAttendancePayableKm(row),
) {
  const mode = normalizedTravelMode(row.travel_mode);
  const rate = privateTravelRate(row);
  const storedPresent = hasStoredValue(row.petrol_amount);
  const storedAmount = Number(row.petrol_amount);
  const expectedAmount = rounded(Math.max(0, payableKm) * rate);
  const privateMode = Object.hasOwn(PRIVATE_TRAVEL_RATE_BY_MODE, mode);

  if (!payableKmExplicitlyAllowed(row) || payableKm <= 0 || !privateMode || rate <= 0) {
    return {
      status: 'not_applicable',
      expected_amount: expectedAmount,
      stored_amount: storedPresent && Number.isFinite(storedAmount) ? Math.max(0, storedAmount) : null,
      effective_amount: storedPresent && Number.isFinite(storedAmount) ? Math.max(0, storedAmount) : 0,
      derived_for_pending_recalculation: false,
    };
  }

  const pending = canonicalRecalculationPending(row);
  if (pending && (!storedPresent || !Number.isFinite(storedAmount) || storedAmount <= 0)) {
    return {
      status: 'pending_recalculation_amount_derived',
      expected_amount: expectedAmount,
      stored_amount: storedPresent && Number.isFinite(storedAmount) ? Math.max(0, storedAmount) : null,
      effective_amount: expectedAmount,
      derived_for_pending_recalculation: true,
    };
  }

  if (!storedPresent || !Number.isFinite(storedAmount)) {
    return {
      status: 'missing_stored_amount_derived',
      expected_amount: expectedAmount,
      stored_amount: null,
      effective_amount: expectedAmount,
      derived_for_pending_recalculation: false,
    };
  }

  const normalizedStoredAmount = rounded(Math.max(0, storedAmount));
  return {
    status: normalizedStoredAmount === expectedAmount
      ? 'consistent'
      : 'stored_amount_variance',
    expected_amount: expectedAmount,
    stored_amount: normalizedStoredAmount,
    effective_amount: normalizedStoredAmount,
    derived_for_pending_recalculation: false,
  };
}

export function normalizeTravelClaimReportState(value) {
  const raw = text(value);
  if (!raw) return { state_name: 'Unknown', state_code: 'Unknown', state_key: 'UNKNOWN' };
  const upper = raw.toUpperCase().replace(/\s+/g, ' ');
  const compact = upper.replace(/[^A-Z0-9]+/g, '');
  const apSplit = upper.match(/^AP[\s-]*(\d+)$/);
  if (apSplit) {
    const code = `AP-${apSplit[1]}`;
    return { state_name: code, state_code: code, state_key: code };
  }
  const alias = STATE_ALIASES.get(upper) || STATE_ALIASES.get(compact);
  if (alias) {
    return { ...alias, state_key: alias.state_code };
  }
  return { state_name: raw, state_code: raw, state_key: raw.toUpperCase() };
}

function stateMatchesFilter(profile, filterState) {
  if (!filterState) return true;
  return normalizeTravelClaimReportState(profileValue(profile, 'state')).state_key ===
    normalizeTravelClaimReportState(filterState).state_key;
}

function emptyTravelClaimTotals() {
  return {
    employee_count: 0,
    site_visit_count: 0,
    total_km_travelled: 0,
    distance_reimbursement: 0,
    other_transport_mode_amount: 0,
    parking_amount: 0,
    total_claim: 0,
    calculated_claim: 0,
    finance_adjustment: 0,
    final_payable: 0,
  };
}

function addTravelClaimTotals(summary, row) {
  return {
    employee_count: summary.employee_count + 1,
    site_visit_count: summary.site_visit_count + row.site_visit_count,
    total_km_travelled: rounded(summary.total_km_travelled + row.total_km_travelled),
    distance_reimbursement: rounded(summary.distance_reimbursement + row.distance_reimbursement),
    other_transport_mode_amount: rounded(summary.other_transport_mode_amount + row.other_transport_mode_amount),
    parking_amount: rounded(summary.parking_amount + row.parking_amount),
    total_claim: rounded(summary.total_claim + row.total_claim),
    calculated_claim: rounded(summary.calculated_claim + row.calculated_claim),
    finance_adjustment: rounded(summary.finance_adjustment + row.finance_adjustment),
    final_payable: rounded(summary.final_payable + row.final_payable),
  };
}

function finalizeTravelClaimTotals(totals) {
  return {
    ...totals,
    total_claim: rounded(
      totals.distance_reimbursement +
      totals.other_transport_mode_amount +
      totals.parking_amount,
    ),
    calculated_claim: rounded(totals.calculated_claim),
    finance_adjustment: rounded(totals.finance_adjustment),
    final_payable: rounded(totals.final_payable),
  };
}

function profileValue(profile = {}, field) {
  return text(profile[field] || profile.metadata?.[field]);
}

function validDateInput(value, fallback) {
  const candidate = text(value || fallback);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return null;
  const [year, month, day] = candidate.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) return null;
  return candidate;
}

function allValue(value) {
  const normalized = comparable(value);
  return !normalized || normalized.startsWith('all ') || normalized === 'all';
}

function selectedRoles(value) {
  const values = Array.isArray(value) ? value : [value];
  return [...new Set(values
    .flatMap((item) => String(item || '').split(','))
    .map(text)
    .filter((item) => item && !allValue(item))
    .slice(0, 50))];
}

function roleMatchesFilter(profile = {}, roles = []) {
  if (!roles.length) return true;
  const role = comparable(profile.role);
  return role ? roles.some((selectedRole) => comparable(selectedRole) === role) : false;
}

export function normalizeOperationsSummaryFilters(query = {}, today) {
  const dateFrom = validDateInput(query.date_from || query.from_date, today);
  const dateTo = validDateInput(query.date_to || query.to_date, today);
  if (!dateFrom || !dateTo) {
    const error = new Error('date_from and date_to must use YYYY-MM-DD.');
    error.statusCode = 400;
    throw error;
  }
  if (dateFrom > dateTo) {
    const error = new Error('date_from cannot be after date_to.');
    error.statusCode = 400;
    throw error;
  }
  return {
    date_from: dateFrom,
    date_to: dateTo,
    state: allValue(query.state) ? null : text(query.state),
    business: allValue(query.business) ? null : text(query.business),
    status: allValue(query.status) ? null : text(query.status),
    roles: selectedRoles(query.roles ?? query.role),
  };
}

export function canAccessOperationsSummary(profile) {
  return canAccessOperationsCommandCenter(profile);
}

export function operationsSummaryAllowedEmployeeCodes(actor, profiles = [], hierarchyRows = []) {
  return operationsCommandCenterAllowedEmployeeCodes(actor, profiles, hierarchyRows);
}

// The incremental executor verifies recorded segment modes/windows and writes
// these totals atomically with its immutable receipt. The attendance mode is
// only the day's final label; applying it again would hide approved Bike/Car
// segments. Do not extend this to raw route KM or derive a mixed day's amount
// from its final mode/rate.
function hasCanonicalIncrementalTotals(row) {
  return row.route_sync_status === 'canonical_v2_incremental_persisted' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.metadata?.shared_km_last_receipt || '') &&
    [row.total_approved_km, row.petrol_amount].every(value =>
      hasStoredValue(value) && Number.isFinite(Number(value)) && Number(value) >= 0);
}

export function storedAttendancePayableKm(row = {}) {
  if (Number(row.recovery_approved_km) > 0) return rounded(storedAttendancePayableKm({ ...row, recovery_approved_km: 0 }) + Number(row.recovery_approved_km));
  if (hasCanonicalIncrementalTotals(row)) return rounded(row.total_approved_km);
  if (row.payable_km_allowed === false || String(row.payable_km_allowed).toLowerCase() === 'false') {
    return 0;
  }
  for (const value of [row.total_approved_km, row.eligible_km, row.total_route_km]) {
    if (!hasStoredValue(value)) continue;
    const number = Number(value);
    if (Number.isFinite(number)) return Math.max(0, number);
  }
  return 0;
}

export function storedAttendancePetrolAmount(row = {}, payableKm = storedAttendancePayableKm(row)) {
  if (Number(row.recovery_additional_amount) > 0) return rounded(storedAttendancePetrolAmount({ ...row, recovery_additional_amount: 0, recovery_approved_km: 0 }, payableKm - Number(row.recovery_approved_km || 0)) + Number(row.recovery_additional_amount));
  if (hasCanonicalIncrementalTotals(row)) return rounded(row.petrol_amount);
  if (row.payable_km_allowed === false || String(row.payable_km_allowed).toLowerCase() === 'false') {
    return 0;
  }
  const consistency = attendanceReimbursementConsistency(row, payableKm);
  if (consistency.derived_for_pending_recalculation) return consistency.effective_amount;
  const hasStoredAmount = hasStoredValue(row.petrol_amount);
  const stored = Number(row.petrol_amount);
  if (hasStoredAmount && Number.isFinite(stored)) return Math.max(0, stored);
  const mode = normalizedTravelMode(row.travel_mode);
  if (mode && !Object.hasOwn(PRIVATE_TRAVEL_RATE_BY_MODE, mode)) return 0;
  const rate = privateTravelRate(row) || 4;
  return rounded(Math.max(0, payableKm) * rate);
}

function liveStatusKey(row = {}, employeeCodeByProfileId = new Map()) {
  const foUserId = text(row.fo_user_id);
  return employeeCodeByProfileId.get(foUserId) || foUserId.toUpperCase();
}

function statusMatches(row, requestedStatus, liveByEmployee) {
  if (!requestedStatus) return true;
  const requested = compactKey(requestedStatus);
  if (requested === 'NOTSTARTED') return false;
  const attendanceActive = comparable(row.status || 'active') === 'active' && !row.logout_time;
  if (requested === 'ACTIVE') return attendanceActive;
  if (requested === 'ENDED' || requested === 'OFFLINE') return !attendanceActive;
  const live = liveByEmployee.get(employeeKey(row)) || {};
  const hasSite = Boolean(live.active_site_visit_id) || comparable(live.current_status).includes('site');
  const tracking = live.is_tracking === true || comparable(live.current_status).includes('travel');
  if (requested === 'ONSITE') return attendanceActive && hasSite;
  if (requested === 'ONTRAVEL') return attendanceActive && !hasSite && tracking;
  if (requested === 'ACTIVESTATIONARY') return attendanceActive && !hasSite && !tracking;
  return comparable(row.status) === comparable(requestedStatus);
}

export function summarizeOperationsRows({
  attendances = [],
  profiles = [],
  hierarchyRows = [],
  liveRows = [],
  actor,
  filters,
}) {
  const allowedCodes = operationsSummaryAllowedEmployeeCodes(actor, profiles, hierarchyRows);
  const profilesByCode = new Map(profiles.map((profile) => [employeeKey(profile), profile]));
  const employeeCodeByProfileId = new Map(
    profiles
      .map((profile) => [text(profile.id), employeeKey(profile)])
      .filter(([profileId, employeeCode]) => profileId && employeeCode),
  );
  const liveByEmployee = new Map(
    liveRows.map((row) => [liveStatusKey(row, employeeCodeByProfileId), row]),
  );
  const matchingEmployeeCodes = new Set();
  let payableKm = 0;
  let petrolAmount = 0;
  let matchingAttendanceCount = 0;

  for (const attendance of attendances) {
    const code = employeeKey(attendance);
    if (!code || !allowedCodes.has(code)) continue;
    const date = text(attendance.attendance_date).slice(0, 10);
    if (date < filters.date_from || date > filters.date_to) continue;
    const profile = profilesByCode.get(code) || {};
    if (filters.state && comparable(profileValue(profile, 'state')) !== comparable(filters.state)) continue;
    if (filters.business && businessGroup(profileValue(profile, 'business')) !== businessGroup(filters.business)) continue;
    if (!roleMatchesFilter(profile, filters.roles)) continue;
    if (!statusMatches(attendance, filters.status, liveByEmployee)) continue;
    const rowPayableKm = storedAttendancePayableKm(attendance);
    payableKm += rowPayableKm;
    petrolAmount += storedAttendancePetrolAmount(attendance, rowPayableKm);
    if (!attendance.recovery_only) matchingAttendanceCount += 1;
    matchingEmployeeCodes.add(code);
  }

  return {
    payable_km: Number(payableKm.toFixed(2)),
    petrol_amount: Number(petrolAmount.toFixed(2)),
    matching_attendance_count: matchingAttendanceCount,
    matching_employee_count: matchingEmployeeCodes.size,
    applied_filters: {
      ...filters,
      state: filters.state || 'All States',
      business: filters.business || 'All Business',
      status: filters.status || 'All Status',
      roles: filters.roles || [],
      timezone: 'Asia/Kolkata',
    },
  };
}

async function fetchPaged(queryFactory, pageSize = 1000) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await queryFactory().range(from, from + pageSize - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return rows;
}

async function fetchAuthorizedLiveStatusRows(client, identifiers, chunkSize = 200) {
  const uniqueIdentifiers = [...new Set(identifiers.map(text).filter(Boolean))];
  if (!uniqueIdentifiers.length) return [];
  const rows = [];
  for (let index = 0; index < uniqueIdentifiers.length; index += chunkSize) {
    const chunk = uniqueIdentifiers.slice(index, index + chunkSize);
    rows.push(...await fetchPaged(() => client
      .from('fo_live_status')
      .select('fo_user_id,current_status,is_tracking,active_site_visit_id')
      .in('fo_user_id', chunk)));
  }
  return rows;
}

function chunks(values, size = 100) {
  const result = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

export function classifyTravelClaim(row = {}) {
  const claimType = comparable(row.claim_type);
  if (claimType === 'parking') return 'parking';
  if (claimType === 'transport') return 'transport';
  if (comparable(row.remarks).includes('parking')) return 'parking';
  return 'transport';
}

function displayNameForEmployee(attendance = {}, profile = {}) {
  return text(
    profile.full_name ||
    profile.display_name ||
    attendance.display_name ||
    attendance.full_name ||
    attendance.employee_name ||
    attendance.username ||
    attendance.employee_code,
  );
}

export function buildConsolidatedTravelClaimReportDataset({
  attendances = [],
  profiles = [],
  hierarchyRows = [],
  liveRows = [],
  claims = [],
  siteVisits = [],
  settlements = [],
  actor,
  filters,
  generatedBy = {},
  generatedAt = new Date(),
}) {
  const allowedCodes = operationsSummaryAllowedEmployeeCodes(actor, profiles, hierarchyRows);
  const profilesByCode = new Map(profiles.map((profile) => [employeeKey(profile), profile]));
  const employeeCodeByProfileId = new Map(
    profiles
      .map((profile) => [text(profile.id), employeeKey(profile)])
      .filter(([profileId, employeeCode]) => profileId && employeeCode),
  );
  const liveByEmployee = new Map(
    liveRows.map((row) => [liveStatusKey(row, employeeCodeByProfileId), row]),
  );
  const attendanceIdToEmployeeCode = new Map();
  const rowsByEmployee = new Map();

  for (const attendance of attendances) {
    const code = employeeKey(attendance);
    if (!code || !allowedCodes.has(code)) continue;
    const date = text(attendance.attendance_date).slice(0, 10);
    if (date < filters.date_from || date > filters.date_to) continue;
    const profile = profilesByCode.get(code) || {};
    if (filters.state && !stateMatchesFilter(profile, filters.state)) continue;
    if (filters.business && businessGroup(profileValue(profile, 'business')) !== businessGroup(filters.business)) continue;
    if (!roleMatchesFilter(profile, filters.roles)) continue;
    if (!statusMatches(attendance, filters.status, liveByEmployee)) continue;

    const payableKm = storedAttendancePayableKm(attendance);
    const distanceReimbursement = storedAttendancePetrolAmount(attendance, payableKm);
    const normalizedState = normalizeTravelClaimReportState(profileValue(profile, 'state'));
    const row = rowsByEmployee.get(code) || {
      profile_id: text(profile.id) || null,
      employee_code: code,
      employee_name: displayNameForEmployee(attendance, profile),
      state_name: normalizedState.state_name,
      state_code: normalizedState.state_code,
      state_key: normalizedState.state_key,
      total_km_travelled: 0,
      distance_reimbursement: 0,
      other_transport_mode_amount: 0,
      parking_amount: 0,
      total_claim: 0,
      attendance_count: 0,
      site_visit_count: 0,
      recovery_additional_km: 0,
      recovery_additional_amount: 0,
      recovery_records: [],
    };
    if (!row.employee_name) row.employee_name = displayNameForEmployee(attendance, profile);
    row.total_km_travelled += payableKm;
    row.distance_reimbursement += distanceReimbursement;
    row.recovery_additional_km += Number(attendance.recovery_approved_km || 0);
    row.recovery_additional_amount += Number(attendance.recovery_additional_amount || 0);
    row.recovery_records.push(...(attendance.recovery_records || []));
    if (!attendance.recovery_only) row.attendance_count += 1;
    rowsByEmployee.set(code, row);
    if (attendance.id) attendanceIdToEmployeeCode.set(text(attendance.id), code);
  }

  // Count actual completed visits linked to the same authorized, filtered duties.
  // Repeated visits to the same site count separately; repeated records do not.
  const seenVisitIds = new Set();
  for (const visit of siteVisits) {
    const visitId = text(visit.id);
    const code = attendanceIdToEmployeeCode.get(text(visit.attendance_id));
    if (!visitId || seenVisitIds.has(visitId) || !code || !text(visit.check_out_time)) continue;
    if (text(visit.employee_code).toUpperCase() !== code) continue;
    const row = rowsByEmployee.get(code);
    if (!row) continue;
    seenVisitIds.add(visitId);
    row.site_visit_count += 1;
  }

  const seenClaimIds = new Set();
  for (const claim of claims) {
    const claimId = text(claim.id);
    if (claimId && seenClaimIds.has(claimId)) continue;
    if (claimId) seenClaimIds.add(claimId);
    const code = attendanceIdToEmployeeCode.get(text(claim.attendance_id));
    if (!code) continue;
    const row = rowsByEmployee.get(code);
    if (!row) continue;
    const amount = Math.max(0, number(claim.fare_amount));
    if (classifyTravelClaim(claim) === 'parking') {
      row.parking_amount += amount;
    } else {
      row.other_transport_mode_amount += amount;
    }
  }

  const settlementsByProfile = new Map();
  for (const settlement of settlements) {
    const profileId = text(settlement.profile_id);
    const employeeCode = text(settlement.employee_code).toUpperCase();
    if (!profileId || !employeeCode) continue;
    if (text(settlement.period_start).slice(0, 10) !== filters.date_from) continue;
    if (text(settlement.period_end).slice(0, 10) !== filters.date_to) continue;
    const settlementState = normalizeTravelClaimReportState(settlement.state).state_key;
    settlementsByProfile.set(profileId, { ...settlement, employee_code: employeeCode, settlement_state: settlementState });
  }

  const rows = [...rowsByEmployee.values()]
    .map((row) => {
      const distance = rounded(row.distance_reimbursement);
      const transport = rounded(row.other_transport_mode_amount);
      const parking = rounded(row.parking_amount);
      const calculatedClaim = rounded(distance + transport + parking);
      const settlement = settlementsByProfile.get(text(row.profile_id));
      const settlementMatches = settlement &&
        settlement.employee_code === text(row.employee_code).toUpperCase() &&
        settlement.settlement_state === row.state_key;
      const approvedPayable = Number(settlement?.approved_payable_amount);
      const finalPayable = settlementMatches && Number.isFinite(approvedPayable)
        ? rounded(Math.max(0, approvedPayable))
        : calculatedClaim;
      const supplementUnsettledKnown = !settlementMatches || row.recovery_records.every(recovery => {
        const prior = recovery.before_state?.settlements?.find(item => text(item.id) === text(settlement.id));
        return prior && prior.updated_at && settlement.updated_at &&
          new Date(prior.updated_at).getTime() === new Date(settlement.updated_at).getTime() &&
          Number(prior.approved_payable_amount) === approvedPayable;
      });
      return {
        ...row,
        employee_name: row.employee_name || row.employee_code,
        total_km_travelled: rounded(row.total_km_travelled),
        distance_reimbursement: distance,
        other_transport_mode_amount: transport,
        parking_amount: parking,
        total_claim: calculatedClaim,
        calculated_claim: calculatedClaim,
        finance_adjustment: rounded(finalPayable - calculatedClaim),
        final_payable: finalPayable,
        finance_settlement_id: settlementMatches ? text(settlement.id) || null : null,
        finance_settlement_source: settlementMatches ? text(settlement.source_reference) || null : null,
        recovery_settlement_review_required: Boolean(settlementMatches && row.recovery_additional_amount > 0),
        existing_payable_km: rounded(row.total_km_travelled - row.recovery_additional_km),
        approved_additional_km: rounded(row.recovery_additional_km),
        final_payable_km: rounded(row.total_km_travelled),
        settled_amount: settlementMatches && Number.isFinite(approvedPayable) ? approvedPayable : null,
        unsettled_approved_supplement: supplementUnsettledKnown ? rounded(row.recovery_additional_amount) : null,
      };
    })
    .sort((left, right) =>
      comparable(left.state_name).localeCompare(comparable(right.state_name)) ||
      comparable(left.state_code).localeCompare(comparable(right.state_code)) ||
      comparable(left.employee_name).localeCompare(comparable(right.employee_name)) ||
      comparable(left.employee_code).localeCompare(comparable(right.employee_code)));

  const sectionsByState = new Map();
  for (const row of rows) {
    const section = sectionsByState.get(row.state_key) || {
      state_name: row.state_name,
      state_code: row.state_code,
      state_key: row.state_key,
      rows: [],
      totals: emptyTravelClaimTotals(),
    };
    section.rows.push(row);
    section.totals = addTravelClaimTotals(section.totals, row);
    sectionsByState.set(row.state_key, section);
  }

  const state_sections = [...sectionsByState.values()]
    .map((section) => ({
      ...section,
      totals: finalizeTravelClaimTotals(section.totals),
    }))
    .sort((left, right) =>
      comparable(left.state_name).localeCompare(comparable(right.state_name)) ||
      comparable(left.state_code).localeCompare(comparable(right.state_code)));

  const totals = finalizeTravelClaimTotals(
    rows.reduce((summary, row) => addTravelClaimTotals(summary, row), emptyTravelClaimTotals()),
  );

  return {
    rows,
    state_sections,
    totals,
    applied_filters: {
      ...filters,
      state: filters.state || 'All States',
      business: filters.business || 'All Business',
      status: filters.status || 'All Status',
      roles: filters.roles || [],
      timezone: 'Asia/Kolkata',
    },
    claim_statuses_included: TRAVEL_CLAIM_REPORT_INCLUDED_STATUSES,
    generated_by: {
      name: text(generatedBy.full_name || generatedBy.display_name || generatedBy.email || generatedBy.employee_code) || 'Authenticated user',
      employee_code: text(generatedBy.employee_code) || null,
    },
    generated_at: generatedAt.toISOString(),
  };
}

async function fetchClaimsForAttendanceIds(client, attendanceIds) {
  const rows = [];
  for (const attendanceIdChunk of chunks(attendanceIds)) {
    rows.push(...await fetchPaged(() => client
      .from('fo_travel_expense_claims')
      .select('id,attendance_id,employee_code,travel_mode,fare_amount,remarks,status,claim_type,created_at,reviewed_at,metadata')
      .in('attendance_id', attendanceIdChunk)
      .in('status', TRAVEL_CLAIM_REPORT_INCLUDED_STATUSES)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })));
  }
  return rows;
}

async function fetchSiteVisitsForAttendanceIds(client, attendanceIds) {
  const rows = [];
  for (const attendanceIdChunk of chunks([...new Set(attendanceIds)])) {
    rows.push(...await fetchPaged(() => client
      .from('fo_site_visits')
      .select('id,attendance_id,employee_code,check_out_time')
      .in('attendance_id', attendanceIdChunk)
      .order('id', { ascending: true })));
  }
  return rows;
}

async function fetchMonthlyTravelSettlements(client, filters) {
  return fetchPaged(() => client
    .from('fo_monthly_travel_settlements')
    .select('id,profile_id,employee_code,state,period_start,period_end,calculated_claim_amount,finance_reviewed_amount,approved_payable_amount,adjustment_amount,adjustment_type,adjustment_reason,remarks,source_reference,approved_by,approved_at,updated_at')
    .eq('period_start', filters.date_from)
    .eq('period_end', filters.date_to)
    .order('employee_code', { ascending: true }));
}

export async function buildConsolidatedTravelClaimReport(client, actor, query, today, generatedAt = new Date()) {
  if (!canAccessOperationsSummary(actor)) {
    const error = new Error('Your role cannot access Operations travel claim reports.');
    error.statusCode = 403;
    throw error;
  }
  const filters = normalizeOperationsSummaryFilters(query, today);
  const [profiles, hierarchyRows, rawAttendances, settlements] = await Promise.all([
    fetchPaged(() => client.from('profiles').select('*').eq('is_active', true)),
    fetchPaged(() => client.from('employee_hierarchy').select('*').eq('is_active', true)),
    fetchPaged(() => client
      .from('fo_attendance')
      .select('id,fo_user_id,employee_code,display_name,username,attendance_date,status,logout_time,total_approved_km,eligible_km,total_route_km,actual_km,petrol_amount,rate_per_km,travel_mode,payable_km_allowed,route_sync_status,metadata')
      .gte('attendance_date', filters.date_from)
      .lte('attendance_date', filters.date_to)
      .order('attendance_date', { ascending: true })
      .order('id', { ascending: true })),
    fetchMonthlyTravelSettlements(client, filters),
  ]);
  const allowedCodes = operationsSummaryAllowedEmployeeCodes(actor, profiles, hierarchyRows);
  const attendances = overlayRecoveryRows(rawAttendances, await loadApprovedOctoberRecoveries(client, [...allowedCodes], filters.date_from, filters.date_to));
  const authorizedLiveIdentifiers = profiles.flatMap((profile) => {
    const code = employeeKey(profile);
    if (!code || !allowedCodes.has(code)) return [];
    return [profile.id, code];
  });
  const liveRows = await fetchAuthorizedLiveStatusRows(client, authorizedLiveIdentifiers);
  const prelim = buildConsolidatedTravelClaimReportDataset({
    attendances,
    profiles,
    hierarchyRows,
    liveRows,
    claims: [],
    settlements,
    actor,
    filters,
    generatedBy: actor,
    generatedAt,
  });
  const includedEmployeeCodes = new Set(prelim.rows.map((row) => row.employee_code));
  const attendanceIds = attendances
    .filter((attendance) => includedEmployeeCodes.has(employeeKey(attendance)))
    .map((attendance) => text(attendance.id))
    .filter(Boolean);
  const [claims, siteVisits] = attendanceIds.length
    ? await Promise.all([
      fetchClaimsForAttendanceIds(client, attendanceIds),
      fetchSiteVisitsForAttendanceIds(client, attendanceIds),
    ])
    : [[], []];
  return buildConsolidatedTravelClaimReportDataset({
    attendances,
    profiles,
    hierarchyRows,
    liveRows,
    claims,
    siteVisits,
    settlements,
    actor,
    filters,
    generatedBy: actor,
    generatedAt,
  });
}

export async function buildOperationsSummary(client, actor, query, today) {
  if (!canAccessOperationsSummary(actor)) {
    const error = new Error('Your role cannot access Operations summary totals.');
    error.statusCode = 403;
    throw error;
  }
  const filters = normalizeOperationsSummaryFilters(query, today);
  const [profiles, hierarchyRows, rawAttendances] = await Promise.all([
    fetchPaged(() => client.from('profiles').select('*').eq('is_active', true)),
    fetchPaged(() => client.from('employee_hierarchy').select('*').eq('is_active', true)),
    fetchPaged(() => client
      .from('fo_attendance')
      .select('id,fo_user_id,employee_code,attendance_date,status,logout_time,total_approved_km,eligible_km,total_route_km,petrol_amount,rate_per_km,travel_mode,payable_km_allowed,route_sync_status,metadata')
      .gte('attendance_date', filters.date_from)
      .lte('attendance_date', filters.date_to)
      .order('attendance_date', { ascending: true })
      .order('id', { ascending: true })),
  ]);
  const allowedCodes = operationsSummaryAllowedEmployeeCodes(actor, profiles, hierarchyRows);
  const attendances = overlayRecoveryRows(rawAttendances, await loadApprovedOctoberRecoveries(client, [...allowedCodes], filters.date_from, filters.date_to));
  const authorizedLiveIdentifiers = profiles.flatMap((profile) => {
    const code = employeeKey(profile);
    if (!code || !allowedCodes.has(code)) return [];
    // Current rows reference profiles.id. Include employee_code as a read-only
    // compatibility key for older live rows that predate the profile-id link.
    return [profile.id, code];
  });
  const liveRows = await fetchAuthorizedLiveStatusRows(client, authorizedLiveIdentifiers);
  return summarizeOperationsRows({ attendances, profiles, hierarchyRows, liveRows, actor, filters });
}
