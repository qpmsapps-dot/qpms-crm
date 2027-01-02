import {
  DEFAULT_KM_V2_POLICY,
  GPS_REJECTION_REASON,
  KM_DECISION,
  KM_ENGINE_VERSION,
  applyWholeLegSanityGate,
  calculateGpsCoverageTrace,
  calculateCanonicalKmV2,
  canonicalKmInputDigest,
  evaluateLegCoverage,
  finalizeGpsSegments,
  normalizeGpsEvidence,
  planGpsSegments,
} from './services/foCanonicalKmEngineV2.js';
import { trustworthyFixes, detectSiteDeparture } from './services/foKmEvidenceService.js';
import { resolveFinalLegEndpoint } from './services/foFinalLegEndpointService.js';
import { persistCanonicalKmV2 } from './services/foKmV2PersistenceService.js';
import { persistForwardFinalLeg } from './services/foForwardFinalLegPersistenceService.js';
import { assertKmFinancialWritesAvailable } from './services/kmFinancialWriteMaintenanceService.js';

const RATE_PER_KM = 4;
const CAR_RATE_PER_KM = 8;
const MAX_ACCURACY_METERS = 50;
const HIGH_CONFIDENCE_ACCURACY_METERS = 40;
const MIN_SEGMENT_METERS = 5;
const MAX_NORMAL_GAP_SECONDS = 600;
const MAX_NORMAL_SEGMENT_METERS = 2500;
const MAX_SPEED_KMPH = 120;
const DUPLICATE_WINDOW_SECONDS = 10;
const ANCHOR_DEDUP_WINDOW_SECONDS = 30;
const ANCHOR_DEDUP_DISTANCE_METERS = 50;
const OPEN_SITE_DEPARTURE_DISTANCE_METERS = 100;
const MIN_WINDOW_RAW_GPS_ROWS = 10;
const MIN_WINDOW_VALID_GPS_POINTS = 5;
const MIN_WINDOW_VALID_GPS_RATIO = 0.6;
const MIN_MEANINGFUL_FINAL_RETURN_LEG_KM = 0.05;
const DEFAULT_MAX_GOOGLE_DIRECTIONS_CALLS = 25;
// Conservative review defaults. They can be overridden per call or through
// environment configuration without changing the payable source rule.
const DEFAULT_FINAL_RETURN_MISMATCH_MIN_ROUTE_KM = 5;
const DEFAULT_FINAL_RETURN_MISMATCH_MAX_GPS_RATIO = 0.25;
const DEFAULT_FINAL_RETURN_MISMATCH_MIN_DIFFERENCE_KM = 5;
const SWITCH_TIME_ANCHOR_MAX_GAP_MINUTES = 60;
const DELAYED_CHECKOUT_WARNING_THRESHOLD_METERS = 100;
const DELAYED_CHECKOUT_REVIEW_THRESHOLD_METERS = 1000;
const MISSING_KM_REVIEW_TYPE = 'checkout_exception';
const MISSING_KM_APPROVAL_TOLERANCE_KM = 0.01;
const ATTENDANCE_SELECT_COLUMNS = [
  'id',
  'fo_user_id',
  'employee_code',
  'username',
  'display_name',
  'attendance_date',
  'login_time',
  'logout_time',
  'status',
  'start_latitude',
  'start_longitude',
  'end_latitude',
  'end_longitude',
  'actual_km',
  'eligible_km',
  'total_route_km',
  'total_approved_km',
  'rate_per_km',
  'petrol_amount',
  'travel_mode',
  'payable_km_allowed',
  'route_sync_status',
  'metadata',
  'updated_at',
].join(', ');
const SITE_VISIT_SELECT_COLUMNS = [
  'id',
  'attendance_id',
  'store_id',
  'employee_code',
  'full_name',
  'store_name',
  'site_name',
  'client_name',
  'check_in_time',
  'check_out_time',
  'checkout_time',
  'check_in_latitude',
  'check_in_longitude',
  'check_out_latitude',
  'check_out_longitude',
  'checkout_distance_meters',
  'petrol_eligible_after_checkout',
  'updated_at',
  'checkout_location_status',
  'checkout_note',
  'origin_lat',
  'origin_lng',
  'destination_lat',
  'destination_lng',
  'route_km',
  'status',
  'visit_status',
  'sync_status',
  'metadata',
].join(', ');
const LOCATION_LOG_SELECT_COLUMNS = [
  'id',
  'fo_user_id',
  'employee_code',
  'username',
  'attendance_id',
  'latitude',
  'longitude',
  'accuracy',
  'speed',
  'battery_percentage',
  'is_mocked',
  'logged_at',
  'captured_at',
  'source',
  'sync_status',
  'metadata',
  'created_at',
].join(', ');

const isDebugLoggingEnabled =
  process.env.NODE_ENV !== 'production' ||
  process.env.FO_KM_DEBUG_LOGS === 'true';

function debugLog(...args) {
  if (isDebugLoggingEnabled) {
    console.log(...args);
  }
}

function log(event, detail = {}) {
  debugLog(`[${event}]`, detail);
}

function requireServiceRoleClient(serviceRoleClient) {
  if (!serviceRoleClient || typeof serviceRoleClient.from !== 'function') {
    const error = new Error('Backend service-role client is not configured.');
    error.statusCode = 503;
    error.code = 'service_role_client_not_configured';
    error.diagnosticReason = 'service_role_client_not_configured';
    throw error;
  }
  return serviceRoleClient;
}

function redactForLog(value, secrets = []) {
  let text = value == null ? '' : String(value);
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join('[redacted]');
  }
  return text.replace(/([?&]key=)[^&\s]+/gi, '$1[redacted]');
}

function indiaDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function normalizeNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const number = Number(typeof value === 'string' ? value.trim() : value);
  return Number.isFinite(number) ? number : null;
}

function createGoogleDirectionsContext(options = {}) {
  const maxCalls = Number(options.maxGoogleDirectionsCalls ?? process.env.MAX_GOOGLE_DIRECTIONS_CALLS);
  return {
    enabled: process.env.ENABLE_GOOGLE_DIRECTIONS === 'true',
    disabledLogged: false,
    callsAttempted: 0,
    maxCalls: Number.isFinite(maxCalls) && maxCalls >= 0
      ? maxCalls
      : DEFAULT_MAX_GOOGLE_DIRECTIONS_CALLS,
  };
}

function googleDirectionsContext(options = {}) {
  if (options.googleDirectionsContext) return options.googleDirectionsContext;
  const context = createGoogleDirectionsContext(options);
  options.googleDirectionsContext = context;
  return context;
}

function pointTime(row) {
  const value = row?.captured_at || row?.logged_at || row?.created_at;
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

function isValidCoordinate(latitude, longitude) {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

function coordinateFrom(row, latKeys = [], lngKeys = []) {
  for (const latKey of latKeys) {
    for (const lngKey of lngKeys) {
      const latitude = normalizeNumber(row?.[latKey]);
      const longitude = normalizeNumber(row?.[lngKey]);
      if (isValidCoordinate(latitude, longitude)) {
        return { latitude, longitude };
      }
    }
  }
  return null;
}

function haversineKm(a, b) {
  const toRadians = (value) => (value * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRadians(b.latitude - a.latitude);
  const dLng = toRadians(b.longitude - a.longitude);
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);
  const haversine =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

function normalizeGpsLogs(rows = [], attendance = {}) {
  return normalizeGpsEvidence({
    rows,
    attendance,
    policy: {
      maxAccuracyMeters: MAX_ACCURACY_METERS,
      duplicateWindowSeconds: DUPLICATE_WINDOW_SECONDS,
    },
  });
}

function cleanGpsLogs(rows = [], attendance = {}) {
  const normalized = normalizeGpsLogs(rows, attendance);
  return normalized.points.map((point) => ({
    ...point,
    highConfidence:
      point.accuracy !== null && point.accuracy <= HIGH_CONFIDENCE_ACCURACY_METERS,
  }));
}

function mergeReasonCounts(...groups) {
  return groups.reduce((merged, group) => {
    for (const [reason, count] of Object.entries(group || {})) {
      merged[reason] = (merged[reason] || 0) + Number(count || 0);
    }
    return merged;
  }, {});
}

export async function estimateOctoberRecoveryRoute(start, end, options = {}) {
  // Callers supply only server-selected, quality-filtered GPS endpoints.
  if (![start, end].every(p => p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude) && Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180 && (p.latitude !== 0 || p.longitude !== 0))) return null;
  return googleDirectionsRoute(start, end, { ...options, maxGoogleDirectionsCalls: 1 });
}

async function googleDirectionsRoute(start, end, options = {}) {
  const context = googleDirectionsContext(options);
  // Preliminary and anchor-connected passes can request the same gap twice.
  // Reuse its result within this calculation; retain the original retry/budget
  // controls on actual requests, including concurrent identical lookups.
  context.routeCache ||= new Map();
  const key = JSON.stringify([start.latitude, start.longitude, end.latitude, end.longitude]);
  if (context.routeCache.has(key)) return context.routeCache.get(key);
  const pending = requestGoogleDirectionsRoute(start, end, options);
  context.routeCache.set(key, pending);
  try {
    const result = await pending;
    if (['google_call_limit', 'google_disabled', 'google_key_missing'].includes(result.errorCode)) context.routeCache.delete(key);
    return result;
  } catch (error) { context.routeCache.delete(key); throw error; }
}

async function requestGoogleDirectionsRoute(start, end, options = {}) {
  const context = googleDirectionsContext(options);
  if (!context.enabled) {
    if (!context.disabledLogged) {
      context.disabledLogged = true;
      log('GOOGLE_DIRECTIONS_DISABLED', {
        enable_google_directions: process.env.ENABLE_GOOGLE_DIRECTIONS || 'false',
      });
    }
    return { ok: false, errorCode: 'google_disabled' };
  }
  if (context.callsAttempted >= context.maxCalls) {
    log('GOOGLE_DIRECTIONS_LIMIT_REACHED', {
      calls_attempted: context.callsAttempted,
      max_calls: context.maxCalls,
    });
    return { ok: false, errorCode: 'google_call_limit' };
  }
  const keySource = options.googleMapsApiKey
    ? 'options.googleMapsApiKey'
    : process.env.GOOGLE_MAPS_API_KEY
      ? 'GOOGLE_MAPS_API_KEY'
      : process.env.VITE_GOOGLE_MAPS_API_KEY
        ? 'VITE_GOOGLE_MAPS_API_KEY'
        : null;
  const apiKey =
    options.googleMapsApiKey ||
    process.env.GOOGLE_MAPS_API_KEY ||
    process.env.VITE_GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    log('GOOGLE_MAPS_API_KEY_MISSING', {
      checked_env: ['GOOGLE_MAPS_API_KEY', 'VITE_GOOGLE_MAPS_API_KEY'],
      has_options_key: Boolean(options.googleMapsApiKey),
    });
    return { ok: false, errorCode: 'google_key_missing' };
  }
  const url = new URL('https://maps.googleapis.com/maps/api/directions/json');
  url.searchParams.set('origin', `${start.latitude},${start.longitude}`);
  url.searchParams.set('destination', `${end.latitude},${end.longitude}`);
  url.searchParams.set('mode', 'driving');
  url.searchParams.set('key', apiKey);

  const timeoutMs = Math.max(1000, Number(options.googleDirectionsTimeoutMs || 8000));
  const maxAttempts = Math.min(2, Math.max(1, Number(options.googleDirectionsMaxAttempts || 2)));
  let lastErrorCode = 'google_unavailable';
  for (let attempt = 1; attempt <= maxAttempts && context.callsAttempted < context.maxCalls; attempt += 1) {
    log('GOOGLE_DIRECTIONS_REQUEST_ATTEMPTED', {
      endpoint: 'https://maps.googleapis.com/maps/api/directions/json',
      mode: 'driving',
      key_source: keySource,
      calls_attempted: context.callsAttempted + 1,
      max_calls: context.maxCalls,
      attempt,
      has_origin: isValidCoordinate(start.latitude, start.longitude),
      has_destination: isValidCoordinate(end.latitude, end.longitude),
    });
    context.callsAttempted += 1;
    const remaining=options.deadlineAt?options.deadlineAt-Date.now():timeoutMs;
    if(remaining<=0)return {ok:false,errorCode:'google_deadline_exceeded'};
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.min(timeoutMs,remaining));
    try {
      const response = await fetch(url, { signal: controller.signal });
    log('GOOGLE_DIRECTIONS_HTTP_STATUS', {
      status: response.status,
      ok: response.ok,
      status_text: response.statusText,
    });
    if (!response.ok) {
      log('GOOGLE_DIRECTIONS_HTTP_FAILED', {
        status: response.status,
        status_text: response.statusText,
      });
        lastErrorCode = `google_http_${response.status}`;
        continue;
    }

    const payload = await response.json();
    log('GOOGLE_DIRECTIONS_PAYLOAD_STATUS', {
      status: payload.status,
      error_message: payload.error_message ? redactForLog(payload.error_message, [apiKey]) : null,
    });
      if (payload.status !== 'OK') {
        lastErrorCode = `google_${String(payload.status || 'unknown').toLowerCase()}`;
        if (payload.status === 'ZERO_RESULTS') break;
        continue;
      }

    const meters = payload.routes?.[0]?.legs?.reduce(
      (sum, leg) => sum + Number(leg.distance?.value || 0),
      0,
    );
      const seconds = payload.routes?.[0]?.legs?.reduce(
        (sum, leg) => sum + Number(leg.duration?.value || 0),
        0,
      );
      const km = Number.isFinite(meters) && meters > 0 ? meters / 1000 : null;
      if (km === null) {
      log('GOOGLE_DIRECTIONS_NO_DISTANCE', {
        status: payload.status,
        route_count: Array.isArray(payload.routes) ? payload.routes.length : 0,
      });
        lastErrorCode = 'google_no_distance';
        continue;
      }
      return {
        ok: true,
        distanceKm: km,
        durationSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null,
      };
    } catch (error) {
      clearTimeout(timeout);
      lastErrorCode = error?.name === 'AbortError' ? 'google_timeout' : 'google_fetch_error';
      log('GOOGLE_DIRECTIONS_FETCH_ERROR', {
        message: redactForLog(error?.message || String(error), [apiKey]),
        name: error?.name,
        error_code: lastErrorCode,
      });
    } finally { clearTimeout(timeout); }
  }
  return { ok: false, errorCode: lastErrorCode };
}

async function googleDirectionsKm(start, end, options = {}) {
  const route = await googleDirectionsRoute(start, end, options);
  return route.ok ? route.distanceKm : null;
}

export async function calculateActualTravelKm(points, options = {}) {
  const policy = {
    ...DEFAULT_KM_V2_POLICY,
    maxPhysicalSpeedKmph: MAX_SPEED_KMPH,
    maxNormalGapSeconds: MAX_NORMAL_GAP_SECONDS,
    maxNormalSegmentMeters: MAX_NORMAL_SEGMENT_METERS,
    minSegmentMeters: MIN_SEGMENT_METERS,
    ...(options.kmV2Policy || {}),
  };
  const plan = planGpsSegments(points, policy);
  const routeEvidence = new Map();
  for (const segment of plan.segments) {
    // Physics is resolved by planGpsSegments. Impossible transitions are never
    // eligible for Google, which closes the historical payable-gap defect.
    if (!segment.googleEligible) continue;
    routeEvidence.set(segment.index, await googleDirectionsRoute(segment.from, segment.to, options));
  }
  const finalized = finalizeGpsSegments(plan, routeEvidence, policy);
  const acceptedKm = finalized.acceptedGpsKm;
  const reconstructedKm = finalized.reconstructedGapKm;
  const segmentsAccepted = finalized.segments.filter((segment) => segment.status === 'accepted_gps').length;
  const segmentsReconstructed = finalized.segments.filter((segment) => segment.status === 'reconstructed_google').length;
  const segmentsRejected = finalized.segments.filter((segment) => ['rejected', 'manual_review'].includes(segment.status)).length;
  const segmentSummary = finalized.segments.map((segment) => ({
    index: segment.index,
    status: segment.status === 'accepted_gps' ? 'accepted' : segment.status,
    reason: segment.reason || null,
    distance_km: segment.routeKm ?? segment.straightLineKm,
    seconds_gap: segment.elapsedSeconds,
    speed_kmph: segment.impliedSpeedKmph,
    route_duration_seconds: segment.durationSeconds ?? null,
  }));
  const actualTravelKm = acceptedKm + reconstructedKm;
  return {
    actualTravelKm,
    acceptedKm,
    reconstructedKm,
    segmentsAccepted,
    segmentsRejected,
    segmentsReconstructed,
    segmentSummary,
    riskFlags: finalized.riskFlags,
    calculationVersion: KM_ENGINE_VERSION,
    rejectionReasonCounts: segmentSummary.reduce((counts, segment) => {
      if (segment.status === 'rejected' || segment.status === 'manual_review') {
        const reason = segment.reason || GPS_REJECTION_REASON.IMPOSSIBLE_SPEED;
        counts[reason] = (counts[reason] || 0) + 1;
      }
      return counts;
    }, {}),
  };
}

function calculateRawGpsKm(points = []) {
  let rawKm = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    const secondsGap = (current.capturedAt - previous.capturedAt) / 1000;
    const distanceKm = haversineKm(previous, current);
    if (secondsGap > 0 && distanceKm * 1000 >= MIN_SEGMENT_METERS) {
      rawKm += distanceKm;
    }
  }
  return rawKm;
}

function gpsWindowQuality(rows = [], cleanedPoints = [], calculatedKm = 0) {
  const rawCount = rows.length;
  const validCount = cleanedPoints.length;
  const validRatio = rawCount > 0 ? validCount / rawCount : 0;
  return {
    rawCount,
    validCount,
    validRatio,
    usable:
      rawCount >= MIN_WINDOW_RAW_GPS_ROWS &&
      validCount >= MIN_WINDOW_VALID_GPS_POINTS &&
      validRatio >= MIN_WINDOW_VALID_GPS_RATIO &&
      Number(calculatedKm) > 0,
  };
}

function deduplicateGpsRows(rows = []) {
  const seen = new Set();
  return rows.filter((row) => {
    const key = row?.id
      ? `id:${row.id}`
      : `point:${pointTime(row)?.toISOString() || ''}:${normalizeNumber(row?.latitude)}:${normalizeNumber(row?.longitude)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function indiaDayEndExclusive(attendanceDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(attendanceDate || ''));
  if (!match) return null;
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 18, 30, 0, 0);
  return new Date(utc);
}

function pointCoordinate(point) {
  const latitude = normalizeNumber(point?.latitude);
  const longitude = normalizeNumber(point?.longitude);
  return isValidCoordinate(latitude, longitude) ? { latitude, longitude } : null;
}

function addWindowAnchor(points, coordinate, time, position) {
  const anchorTime = parseValidDate(time);
  if (!coordinate || !anchorTime) return points;
  const duplicate = points.some((point) => {
    const capturedAt = point?.capturedAt || pointTime(point);
    const pointCoord = pointCoordinate(point);
    return capturedAt && pointCoord &&
      Math.abs(capturedAt - anchorTime) / 1000 <= ANCHOR_DEDUP_WINDOW_SECONDS &&
      haversineKm(pointCoord, coordinate) * 1000 <= ANCHOR_DEDUP_DISTANCE_METERS;
  });
  if (duplicate) return points;
  const anchor = {
    id: `anchor:${position}:${anchorTime.toISOString()}`,
    latitude: coordinate.latitude,
    longitude: coordinate.longitude,
    accuracy: 0,
    capturedAt: anchorTime,
    captured_at: anchorTime.toISOString(),
    highConfidence: true,
    isWindowAnchor: true,
  };
  return [...points, anchor].sort((a, b) => a.capturedAt - b.capturedAt);
}

function connectWindowAnchors(points, from, fromTime, to, toTime) {
  let connected = [...points];
  connected = addWindowAnchor(connected, from, fromTime, 'start');
  connected = addWindowAnchor(connected, to, toTime, 'end');
  return connected;
}

function isStaleAutoEndedAttendance(attendance) {
  const metadata = safeAttendanceMetadata(attendance);
  const status = String(attendance?.status || '').trim().toLowerCase();
  return (
    status === 'stale auto ended' ||
    status === 'auto ended' ||
    status === 'automatically ended' ||
    metadata.auto_ended === true ||
    String(metadata.auto_ended || '').toLowerCase() === 'true' ||
    metadata.stale_auto_ended === true ||
    String(metadata.stale_auto_ended || '').toLowerCase() === 'true'
  );
}

async function findAttendance(client, { attendance_id, fo_user_id, employee_code, date }) {
  if (attendance_id) {
    const { data, error } = await client
      .from('fo_attendance')
      .select(ATTENDANCE_SELECT_COLUMNS)
      .eq('id', attendance_id)
      .single();
    if (error) throw error;
    return data;
  }
  const employeeKey = String(fo_user_id || employee_code || '').trim();
  if (!employeeKey) {
    const error = new Error('fo_user_id, employee_code, or attendance_id is required.');
    error.statusCode = 400;
    throw error;
  }
  const attendanceDate = date || indiaDateKey();
  let query = client
    .from('fo_attendance')
    .select(ATTENDANCE_SELECT_COLUMNS)
    .eq('attendance_date', attendanceDate)
    .order('login_time', { ascending: false })
    .limit(1);
  query = fo_user_id
    ? query.eq('fo_user_id', fo_user_id)
    : query.eq('employee_code', employeeKey);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  if (!data) {
    const missing = new Error(`No attendance found for ${employeeKey} on ${attendanceDate}.`);
    missing.statusCode = 404;
    throw missing;
  }
  return data;
}

async function loadGpsLogs(client, attendance) {
  const { data: attendanceLogs, error: attendanceLogsError } = await client
    .from('fo_location_logs')
    .select(LOCATION_LOG_SELECT_COLUMNS)
    .eq('attendance_id', attendance.id)
    .order('captured_at', { ascending: true })
    .limit(20000);
  if (attendanceLogsError) throw attendanceLogsError;
  if (attendanceLogs?.length) return attendanceLogs;

  const start = attendance.login_time;
  const end = attendance.logout_time || new Date().toISOString();
  const { data, error } = await client
    .from('fo_location_logs')
    .select(LOCATION_LOG_SELECT_COLUMNS)
    .eq('fo_user_id', attendance.fo_user_id)
    .gte('captured_at', start)
    .lte('captured_at', end)
    .order('captured_at', { ascending: true })
    .limit(20000);
  if (error) throw error;
  return data || [];
}

async function loadSiteVisits(client, attendance) {
  const { data, error } = await client
    .from('fo_site_visits')
    .select(SITE_VISIT_SELECT_COLUMNS)
    .eq('attendance_id', attendance.id)
    .order('check_in_time', { ascending: true })
    .limit(500);
  if (error) throw error;
  return data || [];
}

async function loadGpsLogsForWindow(client, attendance, fromTime, toTime) {
  const start = parseValidDate(fromTime);
  const end = parseValidDate(toTime);
  if (!start || !end || end <= start) return [];

  let query = client
    .from('fo_location_logs')
    .select(LOCATION_LOG_SELECT_COLUMNS)
    .gte('captured_at', start.toISOString())
    .lte('captured_at', end.toISOString())
    .order('captured_at', { ascending: true })
    .limit(20000);
  query = attendance?.id
    ? query.eq('attendance_id', attendance.id)
    : query.eq('fo_user_id', attendance.fo_user_id);
  const { data: attendanceLogs, error: attendanceLogsError } = await query;
  if (attendanceLogsError) throw attendanceLogsError;
  if (attendanceLogs?.length || !attendance?.fo_user_id) return attendanceLogs || [];

  const { data, error } = await client
    .from('fo_location_logs')
    .select(LOCATION_LOG_SELECT_COLUMNS)
    .eq('fo_user_id', attendance.fo_user_id)
    .gte('captured_at', start.toISOString())
    .lte('captured_at', end.toISOString())
    .order('captured_at', { ascending: true })
    .limit(20000);
  if (error) throw error;
  return data || [];
}

async function loadGpsLogsForWindowWithBinding(client, attendance, fromTime, toTime) {
  const start = parseValidDate(fromTime);
  const end = parseValidDate(toTime);
  if (!start || !end || end <= start) {
    return { rows: [], bindingSource: 'none' };
  }

  let attendanceRows = [];
  if (attendance?.id) {
    const { data, error } = await client
      .from('fo_location_logs')
      .select(LOCATION_LOG_SELECT_COLUMNS)
      .eq('attendance_id', attendance.id)
      .gt('captured_at', start.toISOString())
      .lte('captured_at', end.toISOString())
      .order('captured_at', { ascending: true })
      .limit(20000);
    if (error) throw error;
    attendanceRows = data || [];
  }
  const attendanceCleaned = cleanGpsLogs(attendanceRows, attendance);
  const attendancePrecheck = attendanceCleaned.length >= 2
    ? await calculateActualTravelKm(attendanceCleaned, { maxGoogleDirectionsCalls: 0 })
    : { actualTravelKm: 0 };
  const attendanceQuality = gpsWindowQuality(
    attendanceRows,
    attendanceCleaned,
    attendancePrecheck.actualTravelKm,
  );
  if (attendanceQuality.usable || !attendance?.fo_user_id) {
    return {
      rows: deduplicateGpsRows(attendanceRows),
      bindingSource: attendance?.id ? 'attendance_id' : 'none',
    };
  }

  const { data: sameDayAttendances, error: overlapError } = await client
    .from('fo_attendance')
    .select('id, login_time, logout_time')
    .eq('fo_user_id', attendance.fo_user_id)
    .eq('attendance_date', attendance.attendance_date)
    .limit(20);
  if (overlapError) throw overlapError;
  const overlapsAnotherAttendance = (sameDayAttendances || []).some((row) => {
    if (row.id === attendance.id) return false;
    const otherStart = parseValidDate(row.login_time);
    const otherEnd = parseValidDate(row.logout_time) || indiaDayEndExclusive(attendance.attendance_date);
    return otherStart && otherEnd && otherStart < end && otherEnd > start;
  });
  if (overlapsAnotherAttendance) {
    return { rows: deduplicateGpsRows(attendanceRows), bindingSource: 'attendance_id' };
  }

  const { data: employeeRows, error: employeeError } = await client
    .from('fo_location_logs')
    .select(LOCATION_LOG_SELECT_COLUMNS)
    .eq('fo_user_id', attendance.fo_user_id)
    .gt('captured_at', start.toISOString())
    .lte('captured_at', end.toISOString())
    .order('captured_at', { ascending: true })
    .limit(20000);
  if (employeeError) throw employeeError;
  const fallbackRows = deduplicateGpsRows(employeeRows || []);
  const fallbackCleaned = cleanGpsLogs(fallbackRows, attendance);
  const fallbackPrecheck = fallbackCleaned.length >= 2
    ? await calculateActualTravelKm(fallbackCleaned, { maxGoogleDirectionsCalls: 0 })
    : { actualTravelKm: 0 };
  const fallbackQuality = gpsWindowQuality(fallbackRows, fallbackCleaned, fallbackPrecheck.actualTravelKm);
  if (
    fallbackQuality.usable ||
    fallbackQuality.validCount > attendanceQuality.validCount ||
    fallbackRows.length > attendanceRows.length
  ) {
    return { rows: fallbackRows, bindingSource: 'employee_time_window_fallback' };
  }
  return { rows: deduplicateGpsRows(attendanceRows), bindingSource: 'attendance_id' };
}

export async function resolveEffectiveAttendanceEnd(client, attendance, options = {}) {
  const manualEndTime = parseValidDate(attendance?.logout_time);
  let manualEndCoordinate = attendanceEndCoordinate(attendance);
  const endMetadata=safeAttendanceMetadata(attendance);
  const captured=parseValidDate(endMetadata.end_location_captured_at);
  const accuracy=normalizeNumber(endMetadata.end_location_accuracy);
  if (manualEndCoordinate && ((manualEndCoordinate.latitude===0&&manualEndCoordinate.longitude===0) ||
      endMetadata.end_location_is_mocked===true || (accuracy!==null&&accuracy>MAX_ACCURACY_METERS) ||
      (captured&&manualEndTime&&Math.abs(captured-manualEndTime)>120000))) manualEndCoordinate=null;
  if (!isStaleAutoEndedAttendance(attendance)) {
    if (!manualEndCoordinate && manualEndTime && options.evidenceRows) {
      const last = trustworthyFixes(options.evidenceRows, attendance).filter(p => p.capturedAt <= manualEndTime && manualEndTime - p.capturedAt <= 120000).at(-1);
      if (last) return { time:last.capturedAt,coordinate:{latitude:last.latitude,longitude:last.longitude},source:'verified_mobile_near_manual_end',bindingSource:'verified_attendance_evidence',rows:options.evidenceRows,administrativeEndAt:attendance.logout_time,ageMinutes:(manualEndTime-last.capturedAt)/60000,evidenceStatus:'observed' };
    }
    return {
      time: manualEndTime,
      coordinate: manualEndCoordinate,
      source: manualEndTime && manualEndCoordinate ? 'attendance_end_location' : 'missing_attendance_end',
      bindingSource: attendance?.id ? 'attendance_id' : 'none',
      rows: [],
    };
  }

  const start = parseValidDate(attendance?.login_time);
  const dayEnd = indiaDayEndExclusive(attendance?.attendance_date);
  if (!start || !dayEnd || dayEnd <= start) {
    return { time: null, coordinate: null, source: 'missing_auto_end_day_boundary', bindingSource: 'none', rows: [] };
  }
  const evidence = options.evidenceRows ? {rows: options.evidenceRows, bindingSource:'verified_attendance_evidence'} : await loadGpsLogsForWindowWithBinding(client, attendance, start, dayEnd);
  const validPoints = trustworthyFixes(evidence.rows, attendance)
    .filter((point) => String(point.source || '').trim().toLowerCase() === 'mobile')
    .filter((point) => point.capturedAt >= start && point.capturedAt < dayEnd)
    .sort((a, b) => a.capturedAt - b.capturedAt);
  const last = validPoints.at(-1) || null;
  return {
    time: last?.capturedAt || null,
    coordinate: last ? { latitude: last.latitude, longitude: last.longitude } : null,
    source: last ? 'last_mobile_gps_before_auto_end' : 'missing_valid_mobile_gps_before_auto_end',
    bindingSource: evidence.bindingSource,
    rows: evidence.rows,
    validPoints,
    administrativeEndAt:attendance.logout_time,
    ageMinutes:last && manualEndTime?Math.max(0,(manualEndTime-last.capturedAt)/60000):null,
    evidenceStatus:!last?'insufficient_evidence':manualEndTime-last.capturedAt>600000?'stale_last_observed_fix':'observed',
    ...(options.includeEvidence ? { evidenceRows: evidence.rows } : {}),
  };
}

function sumStoredRouteKm(visits = []) {
  return visits.reduce((sum, visit) => {
    const routeKm = normalizeNumber(visit.route_km);
    return Number.isFinite(routeKm) && routeKm > 0 ? sum + routeKm : sum;
  }, 0);
}

function completedSiteVisit(visit) {
  const status = String(visit?.status || visit?.visit_status || '').trim().toLowerCase();
  return Boolean(
    visit?.check_out_time ||
      visit?.checkout_time ||
      status.includes('checked out') ||
      status.includes('completed') ||
      status.includes('closed'),
  );
}

export function approvedMissingCheckoutKm(visits = []) {
  const seen = new Set();
  return visits.reduce((sum, visit, index) => {
    const key = String(
      visit?.id ||
        `${visit?.employee_code || visit?.fo_user_id || 'visit'}:${visit?.check_in_time || index}:${visit?.check_out_time || visit?.checkout_time || ''}`,
    );
    if (seen.has(key)) return sum;
    seen.add(key);
    const metadata = safeVisitMetadata(visit);
    if (delayedCheckoutReviewStatus(metadata) !== 'approved') return sum;
    const km = normalizeNumber(
      metadata.approved_missing_checkout_km ??
        metadata.approved_missing_checkout_adjustment_km ??
        metadata.approved_missing_km ??
        metadata.approved_missing_checkout ??
        visit?.approved_missing_checkout_km ??
        visit?.approved_missing_km,
    );
    return Number.isFinite(km) && km > 0 ? sum + km : sum;
  }, 0);
}

function finalReturnMismatchConfig(options = {}) {
  const positiveOrDefault = (value, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : fallback;
  };
  return {
    minRouteKm: positiveOrDefault(
      options.finalReturnMismatchMinRouteKm ?? process.env.FINAL_RETURN_MISMATCH_MIN_ROUTE_KM,
      DEFAULT_FINAL_RETURN_MISMATCH_MIN_ROUTE_KM,
    ),
    maxGpsRatio: positiveOrDefault(
      options.finalReturnMismatchMaxGpsRatio ?? process.env.FINAL_RETURN_MISMATCH_MAX_GPS_RATIO,
      DEFAULT_FINAL_RETURN_MISMATCH_MAX_GPS_RATIO,
    ),
    minDifferenceKm: positiveOrDefault(
      options.finalReturnMismatchMinDifferenceKm ?? process.env.FINAL_RETURN_MISMATCH_MIN_DIFFERENCE_KM,
      DEFAULT_FINAL_RETURN_MISMATCH_MIN_DIFFERENCE_KM,
    ),
  };
}

export function gpsLegPassesExistingQualityChecks(leg) {
  const gpsLogCount = Number(leg?.gps_log_count || 0);
  const validPoints = Number(leg?.valid_points || 0);
  const validRatio = gpsLogCount > 0 ? validPoints / gpsLogCount : 0;
  const km = normalizeNumber(leg?.km);
  return (
    leg?.status === 'calculated' &&
    ['GPS_BASED', 'GPS_ROUTE_SUPPORTED', 'PRE_SITE_GPS_SOURCING'].includes(String(leg?.source || '')) &&
    Number.isFinite(km) &&
    km > 0 &&
    gpsLogCount >= 10 &&
    validPoints >= 5 &&
    validRatio >= 0.6
  );
}

function adjustmentWindowMatchesLeg(adjustment, leg) {
  const from = parseValidDate(adjustment.from_time || adjustment.covered_from_time);
  const to = parseValidDate(adjustment.to_time || adjustment.covered_to_time);
  const legFrom = parseValidDate(leg?.from_time);
  const legTo = parseValidDate(leg?.to_time);
  if (!from || !to || !legFrom || !legTo) return false;
  return Math.abs(from - legFrom) <= 60000 && Math.abs(to - legTo) <= 60000;
}

function collectApprovedAdjustmentAudits(attendance = {}, visits = [], travelLegs = []) {
  const candidates = [];
  const addCandidate = (record, defaults = {}) => {
    if (!record || typeof record !== 'object') return;
    const status = String(record.approval_status || record.status || defaults.approval_status || '').trim().toLowerCase();
    const km = normalizeNumber(record.approved_km ?? record.km ?? defaults.approved_km);
    candidates.push({
      adjustment_type: record.adjustment_type || record.type || defaults.adjustment_type || 'manual_adjustment',
      covered_from_time: record.covered_from_time || record.from_time || defaults.covered_from_time || null,
      covered_to_time: record.covered_to_time || record.to_time || defaults.covered_to_time || null,
      approved_km: Number.isFinite(km) && km > 0 ? Number(km.toFixed(2)) : 0,
      approval_status: status || 'unknown',
    });
  };
  const attendanceMetadata = safeAttendanceMetadata(attendance);
  for (const key of ['approved_adjustments', 'km_adjustments', 'manual_km_adjustments']) {
    for (const record of Array.isArray(attendanceMetadata[key]) ? attendanceMetadata[key] : []) addCandidate(record);
  }
  for (const visit of visits) {
    const metadata = safeVisitMetadata(visit);
    for (const key of ['approved_adjustments', 'km_adjustments', 'manual_km_adjustments']) {
      for (const record of Array.isArray(metadata[key]) ? metadata[key] : []) addCandidate(record, {
        adjustment_type: 'missing_checkout_adjustment',
      });
    }
    const legacyKm = normalizeNumber(
      metadata.approved_missing_checkout_km ??
      metadata.approved_missing_checkout_adjustment_km ??
      metadata.approved_missing_km,
    );
    if (delayedCheckoutReviewStatus(metadata) === 'approved' && legacyKm > 0) {
      addCandidate({}, {
        adjustment_type: 'missing_checkout_adjustment',
        approved_km: legacyKm,
        approval_status: 'approved',
        covered_from_time: metadata.approved_adjustment_from_time || metadata.missing_checkout_from_time || null,
        covered_to_time: metadata.approved_adjustment_to_time || metadata.missing_checkout_to_time || null,
      });
    }
  }

  const seen = new Set();
  return candidates.map((adjustment) => {
    const key = JSON.stringify(adjustment);
    if (seen.has(key)) return { ...adjustment, included: false, exclusion_reason: 'duplicate_adjustment_record' };
    seen.add(key);
    if (adjustment.approval_status !== 'approved' || adjustment.approved_km <= 0) {
      return { ...adjustment, included: false, exclusion_reason: 'not_approved_or_zero' };
    }
    const matchingLeg = travelLegs.find((leg) => adjustmentWindowMatchesLeg(adjustment, leg));
    if (!matchingLeg) {
      return { ...adjustment, included: false, exclusion_reason: 'exact_travel_window_not_identified' };
    }
    if (matchingLeg.status === 'calculated' && matchingLeg.payable !== false) {
      return {
        ...adjustment,
        included: false,
        exclusion_reason: ['GPS_BASED', 'GPS_ROUTE_SUPPORTED', 'FULL_DAY_GPS_NO_SITE'].includes(matchingLeg.source)
          ? 'gps_already_covers_window'
          : 'route_fallback_already_covers_window',
      };
    }
    return { ...adjustment, included: true, exclusion_reason: null };
  });
}

/** Pure payable calculation. Travel-window legs are the only route authority. */
export function calculateCanonicalRoutePayableKm({
  attendance = {},
  visits = [],
  finalReturnLeg = {},
  gpsTravelLegs = [],
  ratePerKm = null,
  options = {},
} = {}) {
  const travelPolicy = travelModeAllowsPayableKm(attendance);
  const completedVisits = visits.filter(completedSiteVisit);
  const siteVisitRouteKm = Number(sumStoredRouteKm(completedVisits).toFixed(2));
  const payableTravelLegs = gpsTravelLegs.map((leg) => {
    const legMode = normalizeTravelMode(leg?.travel_mode || leg?.travelMode || travelPolicy.travelMode);
    const legPolicy = travelModeAllowsPayableKm({
      travel_mode: legMode,
      payable_km_allowed: leg?.payable_km_allowed,
      metadata: {},
    });
    const legRatePerKm = ratePerKmForTravelMode(
      legMode,
      leg?.persisted_rate_per_km ?? leg?.rate_per_km ?? leg?.ratePerKm ?? ratePerKm,
    );
    const payable = leg?.status === 'calculated' && legPolicy.payableKmAllowed && leg?.payable !== false;
    const payableKm = payable && Number.isFinite(Number(leg?.km))
      ? Number(Number(leg.km).toFixed(2))
      : 0;
    const payableAmount = Number((payableKm * legRatePerKm).toFixed(2));
    return {
      ...leg,
      travel_mode: legMode,
      payable_km_allowed: legPolicy.payableKmAllowed,
      rate_per_km: legRatePerKm,
      payable,
      payable_km: payableKm,
      payable_amount: payableAmount,
      fare_amount: leg?.fare_amount ?? payableAmount,
      payable_status: payable ? 'payable_travel_window' : 'non_payable_or_uncovered',
    };
  });
  const gpsTravelLegTotal = Number(payableTravelLegs.reduce((sum, leg) => (
    leg.payable && Number.isFinite(Number(leg?.payable_km))
      ? sum + Number(leg.payable_km)
      : sum
  ), 0).toFixed(2));
  const finalGpsLeg = payableTravelLegs.find((leg) => leg?.type === 'last_checkout_to_end_day') || null;
  const finalReturnPayableKm = finalGpsLeg?.payable ? Number(Number(finalGpsLeg.km || 0).toFixed(2)) : 0;
  const finalReturnPayableSource = finalGpsLeg?.payable ? finalGpsLeg.source : 'none';
  const finalReturnFallbackReason = finalGpsLeg?.fallback_reason || finalGpsLeg?.reason || null;
  const finalGpsAuditKm = normalizeNumber(
    ['GPS_BASED', 'GPS_ROUTE_SUPPORTED', 'FULL_DAY_GPS_NO_SITE'].includes(finalGpsLeg?.source)
      ? finalGpsLeg?.km
      : finalGpsLeg?.filtered_gps_km ?? finalGpsLeg?.accepted_gps_km,
  );
  const routeFinalKm = normalizeNumber(finalGpsLeg?.google_direct_route_km ?? finalReturnLeg?.km);
  const adjustmentAudits = collectApprovedAdjustmentAudits(attendance, visits, payableTravelLegs);
  const approvedAdjustmentKm = Number(adjustmentAudits.reduce((sum, item) => (
    item.included ? sum + item.approved_km : sum
  ), 0).toFixed(2));
  const routeBasedSelected = payableTravelLegs.some((leg) => leg.status === 'calculated') || approvedAdjustmentKm > 0;
  const mismatch = finalReturnMismatchConfig(options);
  const finalDifferenceKm = routeFinalKm !== null && Number.isFinite(finalGpsAuditKm)
    ? Number((finalGpsAuditKm - routeFinalKm).toFixed(2))
    : null;
  const finalGpsRatio = routeFinalKm > 0 && Number.isFinite(finalGpsAuditKm)
    ? Number((finalGpsAuditKm / routeFinalKm).toFixed(4))
    : null;
  const suspiciousFinalReturn = Boolean(
    routeFinalKm !== null &&
      routeFinalKm >= mismatch.minRouteKm &&
      Number.isFinite(finalGpsAuditKm) &&
      Math.abs(finalDifferenceKm) >= mismatch.minDifferenceKm,
  );

  const payableBeforeAdjustmentKm = gpsTravelLegTotal;
  const payableApprovedAdjustmentKm = travelPolicy.payableKmAllowed ? approvedAdjustmentKm : 0;
  const calculatedPayableKm = Number((payableBeforeAdjustmentKm + payableApprovedAdjustmentKm).toFixed(2));
  const approvedAdjustmentAmount = Number(
    (payableApprovedAdjustmentKm * ratePerKmForTravelMode(travelPolicy.travelMode, ratePerKm)).toFixed(2),
  );
  const petrolAmount = Number((
    payableTravelLegs.reduce((sum, leg) => sum + Number(leg.payable_amount || 0), 0) +
    approvedAdjustmentAmount
  ).toFixed(2));
  const finalReturnIncluded = Boolean(finalGpsLeg?.payable);

  return {
    routeBasedSelected,
    travelMode: travelPolicy.travelMode,
    payableKmAllowed: travelPolicy.payableKmAllowed,
    siteVisitRouteKm,
    finalReturnPayableKm,
    finalReturnPayableSource,
    finalReturnIncluded,
    finalReturnFallbackReason,
    finalReturnGoogleKm: routeFinalKm,
    finalReturnRouteEstimateKm: routeFinalKm,
    finalReturnGpsAuditKm: Number.isFinite(finalGpsAuditKm) ? Number(finalGpsAuditKm.toFixed(2)) : null,
    finalReturnSourceComparison: {
      route_km: routeFinalKm,
      gps_km: Number.isFinite(finalGpsAuditKm) ? Number(finalGpsAuditKm.toFixed(2)) : null,
      difference_km: finalDifferenceKm,
      gps_to_route_ratio: finalGpsRatio,
      suspicious: suspiciousFinalReturn,
      thresholds: {
        minimum_route_km: mismatch.minRouteKm,
        maximum_gps_ratio: mismatch.maxGpsRatio,
        minimum_difference_km: mismatch.minDifferenceKm,
      },
    },
    approvedAdjustmentKm,
    payableBeforeAdjustmentKm,
    calculatedPayableKm,
    petrolAmount,
    gpsTravelLegTotal,
    adjustmentAudits,
    auditTravelLegs: payableTravelLegs,
    reviewFlags: [
      ...(suspiciousFinalReturn ? ['FINAL_RETURN_GPS_ROUTE_MISMATCH_REVIEW'] : []),
      ...payableTravelLegs.flatMap((leg) => leg.review_flags || []),
    ],
    payableKmSource: routeBasedSelected ? 'gps_travel_leg_based' : null,
    payableKmFormula: routeBasedSelected ? 'sum_cleaned_gps_travel_windows' : null,
    selectedKmSourceReason: routeBasedSelected
      ? 'Eligible travel windows use cleaned GPS first; exact-window route fallbacks are used only when GPS is insufficient.'
      : 'No eligible travel window could be calculated.',
  };
}

export function calculateFoKmHistoricalImpact({
  attendance = {},
  visits = [],
  finalReturnLeg = {},
  gpsTravelLegs = [],
  ratePerKm,
  options = {},
} = {}) {
  const corrected = calculateCanonicalRoutePayableKm({
    attendance,
    visits,
    finalReturnLeg,
    gpsTravelLegs,
    ratePerKm: ratePerKm ?? attendance?.rate_per_km ?? RATE_PER_KM,
    options,
  });
  const currentStoredPayableKm = normalizeNumber(
    attendance?.eligible_km ?? attendance?.total_route_km ?? attendance?.total_approved_km,
  ) || 0;
  return {
    dry_run: true,
    attendance_id: attendance?.id || null,
    current_stored_payable_km: Number(currentStoredPayableKm.toFixed(2)),
    corrected_route_based_payable_km: corrected.routeBasedSelected
      ? corrected.calculatedPayableKm
      : Number(currentStoredPayableKm.toFixed(2)),
    difference_km: corrected.routeBasedSelected
      ? Number((corrected.calculatedPayableKm - currentStoredPayableKm).toFixed(2))
      : 0,
    corrected_petrol_amount: corrected.routeBasedSelected
      ? corrected.petrolAmount
      : Number((currentStoredPayableKm * Number(ratePerKm ?? attendance?.rate_per_km ?? RATE_PER_KM)).toFixed(2)),
    affected_reason: corrected.routeBasedSelected && Math.abs(corrected.calculatedPayableKm - currentStoredPayableKm) >= 0.01
      ? 'stored_payable_differs_from_canonical_route_based_formula'
      : null,
    calculation: corrected,
  };
}

function isOpenVisit(visit) {
  return !visit?.checkout_time && !visit?.check_out_time;
}

function hasAnySiteCheckIn(visits = []) {
  return visits.some((visit) => Boolean(visitTime(visit?.check_in_time)));
}

function visitTime(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

function latestCheckedOutVisit(visits = []) {
  return visits
    .filter((visit) => {
      const status = String(visit?.status || visit?.visit_status || '').toLowerCase();
      return Boolean(
        visit?.check_out_time ||
          visit?.checkout_time ||
          status.includes('checked out') ||
          status.includes('completed'),
      );
    })
    .sort((a, b) => {
      const aTime = visitTime(a.checkout_time || a.check_out_time || a.updated_at || a.check_in_time);
      const bTime = visitTime(b.checkout_time || b.check_out_time || b.updated_at || b.check_in_time);
      return (bTime?.getTime() || 0) - (aTime?.getTime() || 0);
    })[0] || null;
}

function latestCompletedVisit(visits = []) {
  return visits
    .filter((visit) => !isOpenVisit(visit))
    .sort((a, b) => {
      const aTime = visitTime(a.checkout_time || a.check_out_time || a.updated_at || a.check_in_time);
      const bTime = visitTime(b.checkout_time || b.check_out_time || b.updated_at || b.check_in_time);
      return (bTime?.getTime() || 0) - (aTime?.getTime() || 0);
    })[0] || null;
}

function finalReturnOriginFromVisit(visit) {
  if (!visit) return null;
  const candidates = [
    ['check_out_latitude', 'check_out_longitude', 'checkout_location'],
    ['destination_lat', 'destination_lng', 'site_destination'],
    ['check_in_latitude', 'check_in_longitude', 'site_checkin'],
  ];
  for (const [latKey, lngKey, source] of candidates) {
    const latitude = normalizeNumber(visit?.[latKey]);
    const longitude = normalizeNumber(visit?.[lngKey]);
    if (isValidCoordinate(latitude, longitude)) {
      return { latitude, longitude, source };
    }
  }
  return null;
}

function safeAttendanceMetadata(attendance) {
  return attendance?.metadata && typeof attendance.metadata === 'object' && !Array.isArray(attendance.metadata)
    ? attendance.metadata
    : {};
}

function safeVisitMetadata(visit) {
  return visit?.metadata && typeof visit.metadata === 'object' && !Array.isArray(visit.metadata)
    ? visit.metadata
    : {};
}

function missingKmReviewTableUnavailable(error) {
  return ['42P01', 'PGRST205'].includes(error?.code) ||
    /fo_missing_km_reviews|schema cache|does not exist/i.test(String(error?.message || ''));
}

function delayedCheckoutReviewStatus(metadata = {}) {
  return String(metadata.checkout_review_status || '').trim().toLowerCase();
}

function coordinateWithSource(row, candidates = []) {
  for (const [latKey, lngKey, source] of candidates) {
    const latitude = normalizeNumber(row?.[latKey]);
    const longitude = normalizeNumber(row?.[lngKey]);
    if (isValidCoordinate(latitude, longitude)) return { latitude, longitude, source };
  }
  return null;
}

async function loadStoreCoordinate(client, visit) {
  const storeId = String(visit?.store_id || '').trim();
  if (!storeId) return null;
  const { data, error } = await client
    .from('store_master')
    .select('id, latitude, longitude')
    .eq('id', storeId)
    .maybeSingle();
  if (error) throw error;
  const latitude = normalizeNumber(data?.latitude);
  const longitude = normalizeNumber(data?.longitude);
  return isValidCoordinate(latitude, longitude)
    ? { latitude, longitude, source: 'store_master' }
    : null;
}

function delayedCheckoutDestination(visit) {
  return coordinateWithSource(visit, [
    ['check_out_latitude', 'check_out_longitude', 'checkout_location'],
  ]);
}

async function delayedCheckoutOrigin(client, visit) {
  const visitOrigin = coordinateWithSource(visit, [
    ['check_in_latitude', 'check_in_longitude', 'site_checkin'],
    ['destination_lat', 'destination_lng', 'site_destination'],
  ]);
  if (visitOrigin) return visitOrigin;
  return loadStoreCoordinate(client, visit);
}

function checkoutDistanceMetersForReview(visit, origin, destination) {
  const metadata = safeVisitMetadata(visit);
  const mobileDistance = normalizeNumber(
    visit?.checkout_distance_meters ??
      metadata.checkout_distance_meters ??
      metadata.checkout_distance_from_site_meters ??
      metadata.distance_from_site_meters ??
      metadata.checkout_distance,
  );
  if (Number.isFinite(mobileDistance) && mobileDistance >= 0) {
    return { meters: mobileDistance, source: 'mobile' };
  }
  if (origin && destination) {
    return {
      meters: Number((haversineKm(origin, destination) * 1000).toFixed(1)),
      source: 'backend_haversine',
    };
  }
  return { meters: null, source: null };
}

function delayedCheckoutAuditAlreadyFinal(metadata = {}) {
  const status = delayedCheckoutReviewStatus(metadata);
  return status === 'approved' || status === 'rejected';
}

export async function auditDelayedCheckoutMissingKmForVisit(client, visit, options = {}) {
  const metadata = safeVisitMetadata(visit);
  if (!visit?.id) {
    return { audited: false, updated: false, reason: 'missing_visit_id' };
  }
  if (!visit?.checkout_time && !visit?.check_out_time) {
    return { audited: false, updated: false, reason: 'visit_not_checked_out' };
  }
  if (delayedCheckoutAuditAlreadyFinal(metadata) && options.force !== true) {
    return {
      audited: true,
      updated: false,
      reason: `review_already_${delayedCheckoutReviewStatus(metadata)}`,
    };
  }

  const origin = await delayedCheckoutOrigin(client, visit);
  const destination = delayedCheckoutDestination(visit);
  if (!origin || !destination) {
    return {
      audited: false,
      updated: false,
      reason: !origin ? 'missing_origin_coordinate' : 'missing_checkout_coordinate',
    };
  }

  const distance = checkoutDistanceMetersForReview(visit, origin, destination);
  if (!Number.isFinite(distance.meters)) {
    return { audited: false, updated: false, reason: 'missing_checkout_distance' };
  }

  const reviewRequired = distance.meters > DELAYED_CHECKOUT_REVIEW_THRESHOLD_METERS;
  const warningOnly =
    !reviewRequired && distance.meters > DELAYED_CHECKOUT_WARNING_THRESHOLD_METERS;
  if (!reviewRequired && !warningOnly && options.writeNormalAudit !== true) {
    return {
      audited: true,
      updated: false,
      review_required: false,
      checkout_distance_meters: distance.meters,
      reason: 'checkout_distance_within_threshold',
    };
  }

  const nowIso = new Date().toISOString();
  const metadataUpdate = {
    ...metadata,
    checkout_distance_meters: distance.meters,
    checkout_distance_source: distance.source,
    checkout_distance_audited_at: nowIso,
    checkout_distance_warning: warningOnly,
    checkout_review_reason: reviewRequired
      ? 'checkout_more_than_1000m_from_site_or_checkin'
      : 'checkout_100m_to_1000m_from_site_or_checkin',
  };

  let suggestedKm = null;
  let suggestedSource = null;
  let googleError = null;
  if (reviewRequired) {
    metadataUpdate.requires_checkout_review = true;
    metadataUpdate.checkout_exception_type =
      metadata.checkout_exception_type || 'delayed_far_checkout';
    metadataUpdate.checkout_review_status =
      delayedCheckoutReviewStatus(metadata) || 'pending';
    metadataUpdate.checkout_review_created_at =
      metadata.checkout_review_created_at || nowIso;

    const skipGoogleDirections =
      options.skipDelayedCheckoutGoogle === true ||
      options.skipDelayedCheckoutGoogleDirections === true;
    const googleKm = skipGoogleDirections
      ? null
      : await googleDirectionsKm(origin, destination, options);
    if (googleKm !== null) {
      suggestedKm = Number(googleKm.toFixed(2));
      suggestedSource = 'google_directions';
      metadataUpdate.suggested_missing_checkout_km = suggestedKm;
      metadataUpdate.suggested_missing_checkout_amount = Number((suggestedKm * RATE_PER_KM).toFixed(2));
      metadataUpdate.suggested_missing_checkout_source = suggestedSource;
      metadataUpdate.suggested_missing_checkout_calculated_at = nowIso;
      metadataUpdate.suggested_missing_checkout_google_error = null;
    } else {
      const haversineKmValue = Number((distance.meters / 1000).toFixed(2));
      suggestedKm = haversineKmValue;
      suggestedSource = 'haversine_fallback_review_only';
      googleError = skipGoogleDirections
        ? 'google_directions_skipped_for_batch_recalculation'
        : process.env.ENABLE_GOOGLE_DIRECTIONS === 'true'
        ? 'google_directions_unavailable'
        : 'google_directions_disabled';
      metadataUpdate.suggested_missing_checkout_haversine_km = haversineKmValue;
      metadataUpdate.suggested_missing_checkout_source = suggestedSource;
      metadataUpdate.suggested_missing_checkout_google_error = googleError;
    }
    metadataUpdate.suggested_missing_checkout_origin = {
      latitude: origin.latitude,
      longitude: origin.longitude,
      source: origin.source,
    };
    metadataUpdate.suggested_missing_checkout_destination = {
      latitude: destination.latitude,
      longitude: destination.longitude,
      source: destination.source,
    };
  }

  const { error } = await client
    .from('fo_site_visits')
    .update({
      metadata: metadataUpdate,
      updated_at: new Date().toISOString(),
    })
    .eq('id', visit.id);
  if (error) throw error;

  log('DELAYED_CHECKOUT_REVIEW_AUDITED', {
    visit_id: visit.id,
    employee_code: visit.employee_code || visit.fo_user_id || null,
    attendance_id: visit.attendance_id || null,
    checkout_distance_meters: distance.meters,
    checkout_distance_source: distance.source,
    suggested_missing_checkout_km: reviewRequired ? suggestedKm : null,
    suggested_missing_checkout_amount: reviewRequired && suggestedKm !== null
      ? Number((suggestedKm * RATE_PER_KM).toFixed(2))
      : null,
    review_required: reviewRequired,
    failure_reason: googleError,
  });

  return {
    audited: true,
    updated: true,
    review_required: reviewRequired,
    warning_only: warningOnly,
    checkout_distance_meters: distance.meters,
    suggested_missing_checkout_km: reviewRequired ? suggestedKm : null,
    suggested_missing_checkout_source: reviewRequired ? suggestedSource : null,
    suggested_missing_checkout_google_error: googleError,
  };
}

function normalizeTravelMode(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return ['bike', 'own_vehicle', 'car', 'auto', 'bus', 'train', 'other'].includes(normalized)
    ? normalized
    : 'unknown';
}

function isBikeTravelMode(value) {
  const mode = normalizeTravelMode(value);
  return mode === 'bike' || mode === 'own_vehicle';
}

export function ratePerKmForTravelMode(value, historicalRate = null) {
  const mode = normalizeTravelMode(value);
  if (!['bike', 'own_vehicle', 'car'].includes(mode)) return 0;
  const persistedRate = normalizeNumber(historicalRate);
  if (Number.isFinite(persistedRate) && persistedRate >= 0) return persistedRate;
  if (mode === 'car') return CAR_RATE_PER_KM;
  if (mode === 'bike' || mode === 'own_vehicle') return RATE_PER_KM;
  return 0;
}

function truthyMetadataFlag(value) {
  return value === true || String(value || '').trim().toLowerCase() === 'true';
}

function parseValidDate(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

function suspectsMultipleTravelModeSwitches(metadata = {}) {
  const historyKeys = [
    'travel_mode_history',
    'travel_mode_switch_history',
    'travel_mode_switches',
    'mode_switch_history',
    'mode_switches',
  ];
  if (historyKeys.some((key) => Array.isArray(metadata[key]) && metadata[key].length > 1)) {
    return true;
  }
  const countValues = [
    metadata.travel_mode_switch_count,
    metadata.travel_mode_change_count,
    metadata.mode_switch_count,
    metadata.mode_change_count,
  ];
  return countValues.some((value) => Number(value) > 1);
}

function emptySwitchFallbackMetadata({ manualReviewRequired = false, reason = null } = {}) {
  return {
    temporary_switch_time_km_fallback: false,
    temporary_switch_km_recalc_run: true,
    temporary_logic_remove_after_travel_legs: true,
    switch_time_fallback_direction: null,
    switch_time_changed_at: null,
    switch_time_anchor_log_id: null,
    switch_time_anchor_captured_at: null,
    switch_time_anchor_lat: null,
    switch_time_anchor_lng: null,
    switch_time_payable_window_start: null,
    switch_time_payable_window_end: null,
    switch_time_payable_km: null,
    manual_review_required: manualReviewRequired,
    manual_review_reason: reason,
  };
}

function switchFallbackManualReview(reason, extra = {}) {
  return {
    applicable: false,
    overridePayableKm: true,
    approvedKm: 0,
    routeSyncStatus: 'manual_review_required_switch_time_fallback',
    reviewFlag: 'SWITCH_TIME_FALLBACK_MANUAL_REVIEW',
    metadata: {
      ...emptySwitchFallbackMetadata({ manualReviewRequired: true, reason }),
      ...extra,
    },
  };
}

async function hasTravelLegRows(client, attendance) {
  const { data, error } = await client
    .from('fo_travel_legs')
    .select('id')
    .eq('attendance_id', attendance.id)
    .limit(1);
  if (error) {
    const message = String(error.message || '').toLowerCase();
    const missingTable =
      error.code === 'PGRST205' ||
      error.code === '42P01' ||
      message.includes('fo_travel_legs') ||
      message.includes('schema cache');
    if (missingTable) return false;
    throw error;
  }
  return Boolean(data?.length);
}

async function loadPersistedTravelLegSnapshots(client, attendance) {
  const { data, error } = await client
    .from('fo_travel_legs')
    .select('id,attendance_id,travel_mode,payable_km_allowed,started_at,ended_at,start_lat,start_lng,end_lat,end_lng,calculated_km,payable_km,rate_per_km,payable_amount,fare_amount,status')
    .eq('attendance_id', attendance.id)
    .order('started_at', { ascending: true })
    .limit(1000);
  if (error) {
    const message = String(error.message || '').toLowerCase();
    const unavailable =
      error.code === 'PGRST205' ||
      error.code === '42P01' ||
      error.code === '42703' ||
      message.includes('fo_travel_legs') ||
      message.includes('schema cache') ||
      message.includes('rate_per_km') ||
      message.includes('payable_amount');
    if (unavailable) return [];
    throw error;
  }
  return Array.isArray(data) ? data : [];
}

async function loadAppliedTravelCorrections(client, attendanceId) {
  try {
    const { data, error } = await client
      .from('fo_travel_reimbursement_corrections')
      .select('id,correction_key,correction_reason,status,before_state,proposed_state,applied_state,applied_at')
      .eq('attendance_id', attendanceId)
      .eq('status', 'applied')
      .order('applied_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    return data || [];
  } catch (error) {
    const message = String(error?.message || '').toLowerCase();
    if (
      error?.code === 'PGRST205' ||
      error?.code === '42P01' ||
      message.includes('fo_travel_reimbursement_corrections') ||
      message.includes('schema cache') ||
      message.includes('unexpected table')
    ) return [];
    throw error;
  }
}

function travelLegTimestamp(value) {
  const parsed = parseValidDate(value);
  return parsed ? parsed.getTime() : null;
}

function coveredIntervalMs(intervals = []) {
  const sorted = intervals
    .filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .sort((left, right) => left.start - right.start);
  if (!sorted.length) return 0;
  let covered = 0;
  let currentStart = sorted[0].start;
  let currentEnd = sorted[0].end;
  for (const interval of sorted.slice(1)) {
    if (interval.start <= currentEnd) {
      currentEnd = Math.max(currentEnd, interval.end);
      continue;
    }
    covered += currentEnd - currentStart;
    currentStart = interval.start;
    currentEnd = interval.end;
  }
  return covered + currentEnd - currentStart;
}

/**
 * Mobile mode changes can leave a legacy parent leg beside the finer mode
 * segments that supersede it. Keep the timestamped child chain and reject
 * unresolved overlaps so a day can never be paid twice.
 */
export function canonicalizePersistedTravelLegSnapshots(snapshots = []) {
  const normalized = snapshots
    .filter((snapshot) => snapshot && snapshot.status !== 'cancelled')
    .map((snapshot) => ({
      ...snapshot,
      _started_at_ms: travelLegTimestamp(snapshot.started_at),
      _ended_at_ms: travelLegTimestamp(snapshot.ended_at),
      _travel_mode: normalizeTravelMode(snapshot.travel_mode),
    }));
  const ignoredIds = new Set();
  for (const parent of normalized) {
    if (
      !Number.isFinite(parent._started_at_ms) ||
      !Number.isFinite(parent._ended_at_ms) ||
      parent._ended_at_ms <= parent._started_at_ms
    ) continue;
    const children = normalized.filter((candidate) => (
      candidate.id !== parent.id &&
      Number.isFinite(candidate._started_at_ms) &&
      Number.isFinite(candidate._ended_at_ms) &&
      candidate._ended_at_ms > candidate._started_at_ms &&
      candidate._started_at_ms >= parent._started_at_ms - 1000 &&
      candidate._ended_at_ms <= parent._ended_at_ms + 1000 &&
      (
        candidate._started_at_ms > parent._started_at_ms + 1 ||
        candidate._ended_at_ms < parent._ended_at_ms - 1
      )
    ));
    const childModes = new Set(children.map((candidate) => candidate._travel_mode));
    const parentDuration = parent._ended_at_ms - parent._started_at_ms;
    const coverage = coveredIntervalMs(children.map((candidate) => ({
      start: candidate._started_at_ms,
      end: candidate._ended_at_ms,
    })));
    if (children.length >= 2 && childModes.size >= 2 && coverage / parentDuration >= 0.95) {
      ignoredIds.add(parent.id);
    }
  }
  const canonical = normalized
    .filter((snapshot) => !ignoredIds.has(snapshot.id))
    .sort((left, right) => (left._started_at_ms || 0) - (right._started_at_ms || 0));
  const completed = canonical.filter((snapshot) => (
    Number.isFinite(snapshot._started_at_ms) &&
    Number.isFinite(snapshot._ended_at_ms) &&
    snapshot._ended_at_ms > snapshot._started_at_ms
  ));
  const active = canonical.filter((snapshot) => !Number.isFinite(snapshot._ended_at_ms));
  const invalid = canonical.filter((snapshot) => (
    Number.isFinite(snapshot._ended_at_ms) &&
    (
      !Number.isFinite(snapshot._started_at_ms) ||
      snapshot._ended_at_ms <= snapshot._started_at_ms
    )
  ));
  const overlaps = [];
  for (let index = 1; index < completed.length; index += 1) {
    const previous = completed[index - 1];
    const current = completed[index];
    const overlapMs = Math.min(previous._ended_at_ms, current._ended_at_ms) - current._started_at_ms;
    if (overlapMs > 60 * 1000) {
      overlaps.push({
        previous_id: previous.id || null,
        current_id: current.id || null,
        overlap_ms: overlapMs,
      });
    }
  }
  const clean = (snapshot) => {
    const row = { ...snapshot };
    delete row._started_at_ms;
    delete row._ended_at_ms;
    delete row._travel_mode;
    return row;
  };
  return {
    completed: completed.map(clean),
    active: active.map(clean),
    invalid: invalid.map(clean),
    ignored_superseded_ids: [...ignoredIds],
    overlaps,
  };
}

const PERSISTED_LEG_BOUNDARY_TOLERANCE_MS = 2 * 60 * 1000;

function coordinatesMatch(left, right, toleranceMeters = 150) {
  if (!left || !right) return false;
  return haversineKm(left, right) * 1000 <= toleranceMeters;
}

function trustedSiteRouteEvidenceForLeg(leg, visits = [], attendance = {}) {
  const legStart = parseValidDate(leg?.fromTime);
  const legEnd = parseValidDate(leg?.toTime);
  if (!legStart || !legEnd || !leg?.from || !leg?.to) return null;
  const visit = visits.find((candidate) => {
    const checkIn = visitCheckInTime(candidate);
    return candidate?.attendance_id === attendance?.id &&
      checkIn && Math.abs(checkIn - legEnd) <= PERSISTED_LEG_BOUNDARY_TOLERANCE_MS &&
      coordinatesMatch(visitCheckInCoordinate(candidate), leg.to);
  });
  if (!visit) return null;
  const metadata = safeVisitMetadata(visit);
  const routeKm = normalizeNumber(visit.route_km);
  const metadataMeters = normalizeNumber(metadata.distance_meters);
  const metadataKm = Number.isFinite(metadataMeters) ? metadataMeters / 1000 : null;
  const metadataOrigin = coordinateFrom(metadata, ['origin_lat'], ['origin_lng']);
  const metadataDestination = coordinateFrom(metadata, ['destination_lat'], ['destination_lng']);
  const calculatedAt = parseValidDate(metadata.route_calculated_at);
  const provider = String(metadata.route_provider || metadata.distance_source || '').trim().toLowerCase();
  const status = String(metadata.route_request_status || '').trim().toUpperCase();
  const originSource = String(metadata.route_origin_source || '').trim().toLowerCase();
  const expectedOriginSource = leg.type === 'start_to_first_checkin' ? 'start_day' : 'checkout';
  const exactWindow =
    Number.isFinite(routeKm) && routeKm > 0 &&
    Number.isFinite(metadataKm) && Math.abs(routeKm - metadataKm) <= 0.25 &&
    coordinatesMatch(metadataOrigin, leg.from) &&
    coordinatesMatch(metadataDestination, leg.to) &&
    (!calculatedAt || Math.abs(calculatedAt - legEnd) <= 5 * 60 * 1000) &&
    originSource === expectedOriginSource;
  const elapsedSeconds = (legEnd - legStart) / 1000;
  const physicallyPlausible = elapsedSeconds > 0 &&
    routeKm / (elapsedSeconds / 3600) <= DEFAULT_KM_V2_POLICY.maxPhysicalSpeedKmph;
  const providerAccepted = status === 'OK' && (provider.includes('google') || provider.includes('distance_matrix'));
  return {
    trusted: exactWindow && physicallyPlausible && providerAccepted,
    exactWindow,
    physicallyPlausible,
    distanceKm: routeKm,
    durationSeconds: null,
    source: 'site_visit_exact_window_route',
    siteVisitId: visit.id || null,
    provider,
    reason: exactWindow && physicallyPlausible && providerAccepted
      ? null
      : 'site_route_evidence_failed_exact_window_validation',
  };
}

function persistedLegMatchesExpected(snapshot, expectedLeg) {
  if (!snapshot || snapshot.status === 'cancelled' || !expectedLeg) return false;
  const startedAt = parseValidDate(snapshot.started_at);
  const endedAt = parseValidDate(snapshot.ended_at);
  const expectedStart = parseValidDate(expectedLeg.fromTime);
  const expectedEnd = parseValidDate(expectedLeg.toTime);
  if (!startedAt || !endedAt || !expectedStart || !expectedEnd) return false;
  if (
    Math.abs(startedAt.getTime() - expectedStart.getTime()) > PERSISTED_LEG_BOUNDARY_TOLERANCE_MS ||
    Math.abs(endedAt.getTime() - expectedEnd.getTime()) > PERSISTED_LEG_BOUNDARY_TOLERANCE_MS
  ) return false;
  const snapshotFrom = coordinateFrom(snapshot, ['start_lat'], ['start_lng']);
  const snapshotTo = coordinateFrom(snapshot, ['end_lat'], ['end_lng']);
  return coordinatesMatch(snapshotFrom, expectedLeg.from) && coordinatesMatch(snapshotTo, expectedLeg.to);
}

export function classifyPersistedTravelLeg(snapshot, expectedLegs = []) {
  const expected = expectedLegs.find((leg) => persistedLegMatchesExpected(snapshot, leg));
  return expected?.type || 'persisted_travel_leg';
}

function completedPersistedTravelLegs(snapshots = [], expectedLegs = []) {
  return snapshots
    .map((snapshot) => {
      const from = coordinateFrom(snapshot, ['start_lat'], ['start_lng']);
      const to = coordinateFrom(snapshot, ['end_lat'], ['end_lng']);
      return {
        snapshot,
        from,
        to,
        fromTime: parseValidDate(snapshot?.started_at),
        toTime: parseValidDate(snapshot?.ended_at),
      };
    })
    .filter(({ snapshot, from, to, fromTime, toTime }) => (
      snapshot &&
      snapshot.status !== 'cancelled' &&
      from &&
      to &&
      fromTime &&
      toTime
    ))
    .map(({ snapshot, from, to, fromTime, toTime }) => ({
      type: classifyPersistedTravelLeg(snapshot, expectedLegs),
      persisted_travel_leg_id: snapshot.id || null,
      fromTime,
      toTime,
      from,
      to,
      fromSource: 'fo_travel_legs',
      toSource: 'fo_travel_legs',
      travel_mode: snapshot.travel_mode,
      payable_km_allowed: snapshot.payable_km_allowed,
      persistedSnapshot: snapshot,
      reviewFlags: [],
    }));
}

export function reconcileTravelLegCandidates(expectedLegs = [], persistedSnapshots = []) {
  const usedSnapshotIds = new Set();
  const candidates = expectedLegs.map((expectedLeg) => {
    const snapshot = persistedSnapshots.find((candidate) => (
      !usedSnapshotIds.has(candidate?.id) && persistedLegMatchesExpected(candidate, expectedLeg)
    ));
    if (snapshot?.id) usedSnapshotIds.add(snapshot.id);
    return snapshot
      ? {
          ...expectedLeg,
          persistedSnapshot: snapshot,
          persisted_travel_leg_id: snapshot.id,
        }
      : expectedLeg;
  });
  const unmatchedPersisted = completedPersistedTravelLegs(
    persistedSnapshots.filter((snapshot) => !usedSnapshotIds.has(snapshot?.id)),
    expectedLegs,
  );
  return [...candidates, ...unmatchedPersisted];
}

function persistedSnapshotForLeg(leg, snapshots = []) {
  if (leg?.persistedSnapshot) return leg.persistedSnapshot;
  const legStart = parseValidDate(leg?.fromTime);
  const legEnd = parseValidDate(leg?.toTime);
  if (!legStart || !legEnd) return null;
  return snapshots.find((snapshot) => {
    if (!snapshot || snapshot.status === 'cancelled') return false;
    const startedAt = parseValidDate(snapshot.started_at);
    const endedAt = parseValidDate(snapshot.ended_at);
    if (!startedAt || !endedAt) return false;
    return Math.abs(startedAt.getTime() - legStart.getTime()) <= 60000 &&
      Math.abs(endedAt.getTime() - legEnd.getTime()) <= 60000;
  }) || null;
}

function closestPointAtOrBefore(points = [], switchTime) {
  return [...points]
    .filter((point) => point.capturedAt && point.capturedAt <= switchTime)
    .sort((a, b) => b.capturedAt - a.capturedAt)[0] || null;
}

function closestPointAtOrAfter(points = [], switchTime) {
  return [...points]
    .filter((point) => point.capturedAt && point.capturedAt >= switchTime)
    .sort((a, b) => a.capturedAt - b.capturedAt)[0] || null;
}

function minutesBetween(a, b) {
  if (!a || !b) return null;
  return Math.abs(a.getTime() - b.getTime()) / 60000;
}

function pointsInWindow(points = [], start, end) {
  return points.filter((point) => {
    if (!point.capturedAt) return false;
    if (start && point.capturedAt < start) return false;
    if (end && point.capturedAt > end) return false;
    return true;
  });
}

async function temporarySwitchTimeFallback(client, attendance, points, options = {}) {
  const metadata = safeAttendanceMetadata(attendance);
  const hasSwitchMetadata = Boolean(
    metadata.previous_travel_mode ||
      metadata.travel_mode_changed_at ||
      truthyMetadataFlag(metadata.phase2_travel_leg_todo),
  );
  if (!hasSwitchMetadata) {
    return options.requireSwitchTimeFallback
      ? switchFallbackManualReview('missing_switch_mode_metadata')
      : null;
  }

  if (await hasTravelLegRows(client, attendance)) {
    return options.requireSwitchTimeFallback
      ? switchFallbackManualReview('travel_legs_already_exist')
      : null;
  }

  const rawPreviousMode = String(metadata.previous_travel_mode || '').trim();
  const rawCurrentMode = String(attendance?.travel_mode || metadata.travel_mode || '').trim();
  if (!rawPreviousMode || !rawCurrentMode) {
    return switchFallbackManualReview('missing_previous_or_current_travel_mode', {});
  }

  const previousMode = normalizeTravelMode(rawPreviousMode);
  const currentMode = normalizeTravelMode(rawCurrentMode);
  const previousBike = isBikeTravelMode(previousMode);
  const currentBike = isBikeTravelMode(currentMode);
  const direction = previousBike && !currentBike
    ? 'bike_to_non_bike'
    : !previousBike && currentBike
      ? 'non_bike_to_bike'
      : null;

  if (suspectsMultipleTravelModeSwitches(metadata)) {
    return switchFallbackManualReview('multiple_switches_suspected', {
      switch_time_fallback_direction: direction,
    });
  }
  if (!direction) return null;

  const switchTime = parseValidDate(metadata.travel_mode_changed_at);
  if (!switchTime) {
    return switchFallbackManualReview('missing_or_invalid_travel_mode_changed_at', {
      switch_time_fallback_direction: direction,
    });
  }
  if (points.length < 5) {
    return switchFallbackManualReview('too_few_gps_logs_for_switch_time_fallback', {
      switch_time_fallback_direction: direction,
      switch_time_changed_at: switchTime.toISOString(),
    });
  }

  const anchor = direction === 'bike_to_non_bike'
    ? closestPointAtOrBefore(points, switchTime)
    : closestPointAtOrAfter(points, switchTime);
  if (!anchor) {
    return switchFallbackManualReview(
      direction === 'bike_to_non_bike'
        ? 'missing_gps_anchor_before_switch'
        : 'missing_gps_anchor_after_switch',
      {
        switch_time_fallback_direction: direction,
        switch_time_changed_at: switchTime.toISOString(),
      },
    );
  }

  const anchorGapMinutes = minutesBetween(anchor.capturedAt, switchTime);
  if (anchorGapMinutes !== null && anchorGapMinutes > SWITCH_TIME_ANCHOR_MAX_GAP_MINUTES) {
    return switchFallbackManualReview('switch_time_anchor_gap_too_large', {
      switch_time_fallback_direction: direction,
      switch_time_changed_at: switchTime.toISOString(),
      switch_time_anchor_log_id: anchor.id || null,
      switch_time_anchor_captured_at: anchor.capturedAt.toISOString(),
      switch_time_anchor_lat: anchor.latitude,
      switch_time_anchor_lng: anchor.longitude,
      switch_time_anchor_gap_minutes: Number(anchorGapMinutes.toFixed(1)),
    });
  }

  const windowStart = direction === 'bike_to_non_bike'
    ? parseValidDate(attendance.login_time)
    : anchor.capturedAt;
  const windowEnd = direction === 'bike_to_non_bike'
    ? anchor.capturedAt
    : parseValidDate(attendance.logout_time) || new Date();
  const windowPoints = pointsInWindow(points, windowStart, windowEnd);
  if (windowPoints.length < 2) {
    return switchFallbackManualReview('too_few_gps_points_in_payable_window', {
      switch_time_fallback_direction: direction,
      switch_time_changed_at: switchTime.toISOString(),
      switch_time_anchor_log_id: anchor.id || null,
      switch_time_anchor_captured_at: anchor.capturedAt.toISOString(),
      switch_time_anchor_lat: anchor.latitude,
      switch_time_anchor_lng: anchor.longitude,
      switch_time_payable_window_start: windowStart?.toISOString() || null,
      switch_time_payable_window_end: windowEnd?.toISOString() || null,
    });
  }

  const windowCalculation = await calculateActualTravelKm(windowPoints, options);
  const payableKm = Number(windowCalculation.actualTravelKm.toFixed(2));
  return {
    applicable: true,
    overridePayableKm: true,
    approvedKm: payableKm,
    routeSyncStatus: `temporary_switch_time_${direction}`,
    reviewFlag: 'TEMPORARY_SWITCH_TIME_KM_FALLBACK',
    metadata: {
      temporary_switch_time_km_fallback: true,
      temporary_switch_km_recalc_run: true,
      temporary_logic_remove_after_travel_legs: true,
      switch_time_fallback_direction: direction,
      switch_time_changed_at: switchTime.toISOString(),
      switch_time_anchor_log_id: anchor.id || null,
      switch_time_anchor_captured_at: anchor.capturedAt.toISOString(),
      switch_time_anchor_lat: anchor.latitude,
      switch_time_anchor_lng: anchor.longitude,
      switch_time_anchor_gap_minutes: anchorGapMinutes === null ? null : Number(anchorGapMinutes.toFixed(1)),
      switch_time_payable_window_start: windowStart?.toISOString() || null,
      switch_time_payable_window_end: windowEnd?.toISOString() || null,
      switch_time_payable_km: payableKm,
      switch_time_window_points_used: windowPoints.length,
      manual_review_required: false,
      manual_review_reason: null,
    },
  };
}

function travelModeAllowsPayableKm(attendance) {
  const metadata = safeAttendanceMetadata(attendance);
  const travelMode = normalizeTravelMode(attendance?.travel_mode || metadata.travel_mode);
  const explicitAllowed = attendance?.payable_km_allowed;
  if (explicitAllowed === false || String(explicitAllowed).toLowerCase() === 'false') {
    return { travelMode, payableKmAllowed: false };
  }
  return {
    travelMode,
    payableKmAllowed: travelMode === 'bike' || travelMode === 'own_vehicle' || travelMode === 'car',
  };
}

function suppliedLegEvidence(source, leg, index) {
  if (!source) return null;
  if (typeof source === 'function') return source(leg, index) || null;
  const keys = [
    leg.persisted_travel_leg_id,
    leg.persistedTravelLegId,
    leg.type,
    leg.startedAt,
    leg.from_time,
    String(index),
  ].filter(Boolean);
  if (source instanceof Map) {
    for (const key of keys) if (source.has(key)) return source.get(key);
    return null;
  }
  for (const key of keys) if (source[key]) return source[key];
  return null;
}

function correctionLegForCanonicalLeg(corrections = [], leg = {}) {
  const legId = leg.persisted_travel_leg_id || leg.persistedTravelLegId || null;
  const legStart = parseValidDate(leg.startedAt || leg.from_time);
  const legEnd = parseValidDate(leg.endedAt || leg.to_time);
  for (const correction of corrections) {
    const before = correction.before_state || correction.beforeState || {};
    const breakdown = before.leg_breakdown || before.legBreakdown || [];
    const match = breakdown.find((candidate) => {
      if (legId && String(candidate.id || candidate.travel_leg_id || '') === String(legId)) return true;
      const start = parseValidDate(candidate.started_at || candidate.startedAt);
      const end = parseValidDate(candidate.ended_at || candidate.endedAt);
      return legStart && legEnd && start && end &&
        Math.abs(start - legStart) <= 1000 && Math.abs(end - legEnd) <= 1000;
    });
    if (match) return { correction, leg: match };
  }
  return null;
}

function legOverlapsSitePause(leg = {}, visits = []) {
  const start = parseValidDate(leg.startedAt || leg.from_time);
  const end = parseValidDate(leg.endedAt || leg.to_time);
  if (!start || !end) return false;
  return visits.some((visit) => {
    const checkIn = visitCheckInTime(visit);
    const checkOut = visitCheckOutTime(visit);
    return checkIn && checkOut && checkIn < end && checkOut > start;
  });
}

export function buildTransportPolicyEvidenceForCanonicalLeg({
  leg = {},
  index = 0,
  visits = [],
  corrections = [],
  options = {},
} = {}) {
  const supplied = suppliedLegEvidence(options.railPolicyEvidenceByLeg || options.rail_policy_evidence_by_leg, leg, index) || {};
  const googleTransit = supplied.googleTransit || supplied.google_transit || suppliedLegEvidence(
    options.googleTransitEvidenceByLeg || options.google_transit_evidence_by_leg,
    leg,
    index,
  );
  const correctionMatch = correctionLegForCanonicalLeg(corrections, leg);
  const persistedRate = normalizeNumber(
    leg.persisted_rate_per_km ?? leg.persistedRatePerKm ??
      correctionMatch?.leg?.rate ?? correctionMatch?.leg?.rate_per_km ??
      leg.ratePerKm ?? leg.rate_per_km,
  );
  const persistedAmount = normalizeNumber(
    leg.persisted_payable_amount ?? leg.persistedPayableAmount ??
      correctionMatch?.leg?.amount ?? correctionMatch?.leg?.payable_amount ??
      leg.payableAmount ?? leg.payable_amount,
  );
  const local = supplied.localEvidence || supplied.local_evidence || {};
  return {
    selectedMode: leg.travelMode || leg.travel_mode || null,
    ratePerKm: persistedRate,
    payableAmount: persistedAmount,
    travelLegs: correctionMatch ? [correctionMatch.leg] : [{
      id: leg.persisted_travel_leg_id || leg.persistedTravelLegId || null,
      mode: leg.travelMode || leg.travel_mode || null,
      km: leg.calculatedKm ?? leg.calculated_km ?? leg.physicalKm ?? leg.physical_km ?? 0,
    }],
    localEvidence: {
      ...local,
      gpsCoverageClassification: leg.gpsCoverageClassification || leg.gps_coverage_classification || null,
      acceptedGpsKm: leg.acceptedGpsKm ?? leg.accepted_gps_km ?? 0,
      reconstructedGapKm: leg.reconstructedGapKm ?? leg.reconstructed_gap_km ?? 0,
      centralGpsLoss: local.centralGpsLoss === true || local.central_gps_loss === true ||
        (leg.gpsCoverageClassification || leg.gps_coverage_classification) === 'MANUAL_REVIEW',
      expectedSitePause: local.expectedSitePause === true || local.expected_site_pause === true ||
        legOverlapsSitePause(leg, visits),
    },
    googleTransit: googleTransit || null,
    appliedCorrectionReference: correctionMatch ? {
      id: correctionMatch.correction.id || null,
      reason: 'PRESERVE_APPLIED_CORRECTION',
    } : null,
  };
}

function isProtectedSharedTravelNonPayableAttendance(attendance = {}) {
  const metadata = safeAttendanceMetadata(attendance);
  return metadata.shared_travel_adjustment === true &&
    (attendance.payable_km_allowed === false ||
      String(attendance.payable_km_allowed).toLowerCase() === 'false');
}

function protectedSharedTravelResult(attendance = {}, dryRun = true) {
  const payableKm = normalizeNumber(attendance.total_approved_km) || 0;
  const petrolAmount = normalizeNumber(attendance.petrol_amount) || 0;
  return {
    ok: true,
    skipped: true,
    skip_reason: 'protected_shared_travel_non_payable_adjustment',
    status: 'skipped',
    attendance_id: attendance.id,
    fo_user_id: attendance.fo_user_id || null,
    employee_code: attendance.employee_code || null,
    total_approved_km: payableKm,
    eligible_km: normalizeNumber(attendance.eligible_km) || 0,
    petrol_amount: petrolAmount,
    new_total_approved_km: payableKm,
    new_petrol_amount: petrolAmount,
    payable_km_allowed: false,
    review_flags: ['PROTECTED_SHARED_TRAVEL_NON_PAYABLE_ADJUSTMENT'],
    dry_run: dryRun,
    updated: false,
  };
}

function attendanceEndCoordinate(attendance) {
  return coordinateFrom(
    attendance,
    ['end_latitude'],
    ['end_longitude'],
  );
}

function attendanceEndedWithOpenSite(attendance) {
  const metadata = safeAttendanceMetadata(attendance);
  return metadata.end_day_with_open_site === true || String(metadata.end_day_with_open_site || '').toLowerCase() === 'true';
}

export async function calculateFinalReturnLegKm(attendance, visits = [], options = {}) {
  if (!attendance?.logout_time) {
    const reason = 'skipped_missing_logout_time';
    log('FINAL_RETURN_LEG_SKIPPED', {
      attendance_id: attendance.id,
      reason,
    });
    return { km: null, calculated: false, includedInPayable: false, status: reason, reason };
  }
  if (!visits.length) {
    const reason = 'skipped_no_visits';
    log('FINAL_RETURN_LEG_SKIPPED', {
      attendance_id: attendance.id,
      reason,
    });
    return { km: null, calculated: false, includedInPayable: false, status: reason, reason };
  }
  if (attendanceEndedWithOpenSite(attendance)) {
    const reason = 'skipped_end_day_with_open_site';
    log('FINAL_RETURN_LEG_SKIPPED', {
      attendance_id: attendance.id,
      reason,
    });
    return { km: null, calculated: false, includedInPayable: false, status: reason, reason };
  }
  const checkedOutVisit = latestCheckedOutVisit(visits);
  const completedVisit = checkedOutVisit || latestCompletedVisit(visits);
  const origin = finalReturnOriginFromVisit(completedVisit);
  const destination = attendanceEndCoordinate(attendance);
  const lastSiteName = completedVisit?.store_name || completedVisit?.site_name || completedVisit?.client_name || null;

  log('FINAL_RETURN_LEG_CHECK', {
    attendance_id: attendance.id,
    site_visit_id: completedVisit?.id,
    origin_source: origin?.source || null,
    has_origin: Boolean(origin),
    has_destination: Boolean(destination),
  });
  debugLog('FINAL LEG INPUTS', {
    attendanceId: attendance.id,
    employeeCode: attendance.employee_code,
    endLatitude: attendance.end_latitude,
    endLongitude: attendance.end_longitude,
    visitsCount: visits.length,
    storedRouteKm: options.storedRouteKm ?? null,
    lastVisitId: completedVisit?.id || null,
    lastSiteName,
    originLat: origin?.latitude ?? null,
    originLng: origin?.longitude ?? null,
    originSource: origin?.source ?? null,
    destinationLat: destination?.latitude ?? null,
    destinationLng: destination?.longitude ?? null,
  });

  if (!completedVisit || !origin) {
    const reason = completedVisit ? 'skipped_missing_origin' : 'skipped_no_checked_out_visits';
    log('FINAL_RETURN_LEG_SKIPPED', { attendance_id: attendance.id, reason });
    return { km: null, calculated: false, includedInPayable: false, status: reason, reason };
  }
  if (!destination) {
    const reason = 'skipped_missing_end_location';
    log('FINAL_RETURN_LEG_SKIPPED', { attendance_id: attendance.id, site_visit_id: completedVisit.id, reason });
    return { km: null, calculated: false, includedInPayable: false, status: reason, reason };
  }

  const straightLineKm = haversineKm(origin, destination);
  if (!Number.isFinite(straightLineKm) || straightLineKm < MIN_MEANINGFUL_FINAL_RETURN_LEG_KM) {
    const reason = 'same_or_near_same_location';
    log('FINAL_RETURN_LEG_SKIPPED', {
      attendance_id: attendance.id,
      site_visit_id: completedVisit.id,
      reason,
      straight_line_km: Number((straightLineKm || 0).toFixed(3)),
    });
    return {
      km: 0,
      calculated: true,
      reason,
      status: 'calculated_same_location',
      includedInPayable: true,
      site_visit_id: completedVisit.id,
      site_name: lastSiteName,
      origin,
      destination,
      provider: 'none',
      origin_source: origin.source,
    };
  }

  const googleKm = await googleDirectionsKm(origin, destination, options);
  if (googleKm !== null) {
    const km = Number(googleKm.toFixed(2));
    log('FINAL_RETURN_LEG_GOOGLE_SUCCESS', {
      attendance_id: attendance.id,
      site_visit_id: completedVisit.id,
      route_km: km,
      straight_line_km: Number(straightLineKm.toFixed(3)),
    });
    return {
      km,
      calculated: true,
      reason: null,
      status: 'calculated',
      includedInPayable: true,
      site_visit_id: completedVisit.id,
      site_name: lastSiteName,
      origin,
      destination,
      provider: 'google_directions',
      origin_source: origin.source,
    };
  }

  return {km:null,straightLineSupportingKm:Number(straightLineKm.toFixed(2)),calculated:false,includedInPayable:false,
    reason:'road_route_unavailable',status:'insufficient_evidence',site_visit_id:completedVisit.id,site_name:lastSiteName,
    origin,destination,provider:'haversine_supporting_evidence_only',origin_source:origin.source};

}

export async function calculateRouteKmFromVisitAnchors(client, attendance, visits = [], options = {}) {
  const reviewFlags = [];
  let origin = coordinateFrom(
    attendance,
    ['start_latitude'],
    ['start_longitude'],
  );
  if (!origin) reviewFlags.push('MISSING_ANCHOR_COORDINATES');

  let routeKm = 0;
  let googleFailed = false;
  let calculatedLegs = 0;

  for (const visit of visits) {
    if (isOpenVisit(visit)) reviewFlags.push('OPEN_SITE_VISIT');
    const destination =
      coordinateFrom(visit, ['destination_lat', 'check_in_latitude', 'current_latitude'], ['destination_lng', 'check_in_longitude', 'current_longitude']);
    if (!origin || !destination) {
      reviewFlags.push('MISSING_ANCHOR_COORDINATES');
    } else {
      const legKm = await googleDirectionsKm(origin, destination, options);
      if (legKm === null) {
        googleFailed = true;
      } else {
        const roundedLegKm = Number(legKm.toFixed(2));
        routeKm += roundedLegKm;
        calculatedLegs += 1;
        const existingRouteKm = normalizeNumber(visit.route_km);
        if (!Number.isFinite(existingRouteKm) || existingRouteKm <= 0) {
          const { error } = await client
            .from('fo_site_visits')
            .update({
              route_km: roundedLegKm,
              distance_source: 'google_directions_recalculation',
              updated_at: new Date().toISOString(),
            })
            .eq('id', visit.id);
          if (error) throw error;
        }
      }
    }
    origin =
      coordinateFrom(visit, ['check_out_latitude', 'current_latitude', 'destination_lat'], ['check_out_longitude', 'current_longitude', 'destination_lng']) ||
      destination ||
      origin;
  }

  const end = coordinateFrom(
    attendance,
    ['end_latitude'],
    ['end_longitude'],
  );
  if (origin && end && attendance.logout_time) {
    const endLegKm = await googleDirectionsKm(origin, end, options);
    if (endLegKm === null) {
      googleFailed = true;
    } else {
      routeKm += Number(endLegKm.toFixed(2));
      calculatedLegs += 1;
    }
  } else if (attendance.logout_time && visits.length) {
    reviewFlags.push('MISSING_ANCHOR_COORDINATES');
  }

  if (googleFailed) reviewFlags.push('GOOGLE_ROUTE_FAILED');
  return {
    routeKm: Number(routeKm.toFixed(2)),
    calculatedLegs,
    reviewFlags: [...new Set(reviewFlags)],
  };
}

function isoOrNull(value) {
  const date = parseValidDate(value);
  return date ? date.toISOString() : null;
}

function visitCheckInTime(visit) {
  return visitTime(visit?.check_in_time);
}

function visitCheckOutTime(visit) {
  return visitTime(visit?.check_out_time || visit?.checkout_time);
}

function visitCheckInCoordinate(visit) {
  return coordinateFrom(
    visit,
    ['check_in_latitude', 'current_latitude', 'destination_lat'],
    ['check_in_longitude', 'current_longitude', 'destination_lng'],
  );
}

function visitCheckOutCoordinate(visit) {
  return coordinateFrom(
    visit,
    ['check_out_latitude', 'current_latitude', 'destination_lat', 'check_in_latitude'],
    ['check_out_longitude', 'current_longitude', 'destination_lng', 'check_in_longitude'],
  );
}

function attendanceStartCoordinate(attendance) {
  return coordinateFrom(
    attendance,
    ['start_latitude'],
    ['start_longitude'],
  );
}

function confirmedOpenSiteDeparture(validPoints = [], visit, effectiveEndTime) {
  const site = visitCheckInCoordinate(visit);
  const checkIn = visitCheckInTime(visit);
  if (!site || !checkIn) return null;
  const eligible = validPoints.filter((point) => (
    point.capturedAt >= checkIn && (!effectiveEndTime || point.capturedAt <= effectiveEndTime)
  ));
  for (let index = 1; index < eligible.length; index += 1) {
    const previous = eligible[index - 1];
    const current = eligible[index];
    if (
      haversineKm(site, pointCoordinate(previous)) * 1000 > OPEN_SITE_DEPARTURE_DISTANCE_METERS &&
      haversineKm(site, pointCoordinate(current)) * 1000 > OPEN_SITE_DEPARTURE_DISTANCE_METERS
    ) {
      return previous;
    }
  }
  return null;
}

function finalLegCheckoutEligibility(visits, leg) {
  const visit = visits.find(row => row.id === leg.fromVisitId);
  return { visit_id: visit?.id || null,
    snapshot: visit ? { visit_id: visit.id, attendance_id: visit.attendance_id,
      check_in_time: visit.check_in_time, check_out_time: visit.check_out_time || visit.checkout_time,
      latitude: visit.check_out_latitude, longitude: visit.check_out_longitude,
      updated_at: visit.updated_at, location_status: visit.checkout_location_status ?? null,
      distance_meters: visit.checkout_distance_meters ?? null,
      petrol_eligible_after_checkout: visit.petrol_eligible_after_checkout ?? null } : null,
    petrol_eligible_after_checkout: visit?.petrol_eligible_after_checkout ?? null,
    location_status: visit?.checkout_location_status || null,
    distance_meters: visit?.checkout_distance_meters ?? null };
}

async function finalLegOriginComparison(visits, leg, selectedKm, options) {
  const visit = visits.find(row => row.id === leg.fromVisitId);
  const site = visit ? visitCheckInCoordinate(visit) : null;
  const offsetKm = site ? haversineKm(site, leg.from) : null;
  // 100 m is a display threshold only; it never changes calculation policy.
  const route = site && offsetKm >= 0.1 ? await googleDirectionsRoute(site, leg.to, options) : null;
  return {
    selected_origin: leg.fromSource, recorded_checkout_km: selectedKm,
    policy_reason: 'Existing policy uses recorded checkout coordinates and time, with accepted GPS first and Google Directions driving fallback. Site/check-in routing is comparison only.',
    site_origin: site, origin_offset_meters: offsetKm == null ? null : Math.round(offsetKm * 1000),
    materially_different_origins: offsetKm != null && offsetKm >= 0.1,
    site_origin_km: route?.ok ? route.distanceKm : null,
    site_origin_source: route?.ok ? 'GOOGLE_DIRECTIONS_DRIVING' : null,
    site_origin_status: route?.ok ? 'available' : route?.errorCode || (site ? 'same_origin' : 'missing_site_coordinates'),
    comparison_only: true,
  };
}

async function recoverFinalLegEndpoints(client, attendance, visits, effectiveEnd) {
  if (!attendance.logout_time) return effectiveEnd;
  const last = [...visits].filter(visitCheckInTime).sort((a,b) => visitCheckInTime(a)-visitCheckInTime(b)).at(-1);
  const checkout = last && visitCheckOutTime(last);
  if (!checkout || !effectiveEnd.time) return effectiveEnd;
  const recordedFrom = coordinateFrom(last, ['check_out_latitude'], ['check_out_longitude']);
  if (recordedFrom && effectiveEnd.coordinate) return effectiveEnd;
  // Use the existing binding and quality filters; failed retrieval propagates.
  const evidence = await loadGpsLogsForWindowWithBinding(client, attendance,
    new Date(checkout.getTime()-120001), new Date(effectiveEnd.time.getTime()+120000));
  const points = cleanGpsLogs(evidence.rows, attendance);
  const from = resolveFinalLegEndpoint(recordedFrom, checkout, points, 'recorded_checkout');
  const to = resolveFinalLegEndpoint(effectiveEnd.coordinate, effectiveEnd.time, points, effectiveEnd.source);
  return { ...effectiveEnd, coordinate: to.coordinate, source: to.source,
    finalCheckout: from, endpointEvidence: { from, to }, recoveredFinalEndpoints: from.recovered || to.recovered };
}

// The new policy is limited to completed duty days and the shared, audited
// incremental path. Existing active-job and legacy financial guards stay intact.
function verifiedTravelScopeEnabled(attendance, options = {}) {
  const env = options.environment || process.env;
  const effectiveFrom = String(env.KM_VERIFIED_DUTY_TRAVEL_EFFECTIVE_FROM || '');
  const scope = String(env.KM_VERIFIED_DUTY_TRAVEL_SCOPE || '');
  return Boolean(attendance && options.evidenceOnly === true &&
    options.sharedRecovery === true && env.KM_VERIFIED_DUTY_TRAVEL_ENABLED === 'true' &&
    /^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) &&
    /^\d{4}-\d{2}-\d{2}$/.test(attendance.attendance_date || '') &&
    attendance.attendance_date >= effectiveFrom &&
    (scope === 'ALL' || (/^[0-9a-f-]{36}$/i.test(scope) && scope === attendance.id)));
}

export function verifiedTravelPolicyEnabled(attendance, options = {}) {
  return Boolean(attendance?.logout_time && verifiedTravelScopeEnabled(attendance, options));
}

// The same reviewed scope may protect closed journeys during an active duty,
// but must not enable the completed-duty wrong-checkout exception.
const SPARSE_GPS_CHAIN_EFFECTIVE_FROM = '2027-01-02';

export function sparseGpsChainPolicyEnabled(attendance, options = {}) {
  // Historical receipts are not repriced by the new rule. Previous policy
  // and any explicitly reviewed historical correction remain separate.
  return Boolean(attendance?.attendance_date >= SPARSE_GPS_CHAIN_EFFECTIVE_FROM &&
    verifiedTravelScopeEnabled(attendance, options));
}

export function activeGpsFirstPolicyEnabled(attendance, options = {}) {
  return Boolean(attendance && !attendance.logout_time &&
    String(attendance.status || '').toLowerCase() === 'active' &&
    sparseGpsChainPolicyEnabled(attendance, options));
}

function wrongCheckoutDeparture(visit, until, options) {
  if (!options.verifiedDutyTravel || visit?.checkout_location_status !== 'wrong_location' ||
      visit.petrol_eligible_after_checkout !== false) return null;
  const checkout = visitCheckOutTime(visit);
  const site = coordinateFrom(visit, ['check_in_latitude'], ['check_in_longitude']);
  if (!checkout || !until || !site) return null;
  const departure = detectSiteDeparture(options.validPoints || [], site, visit.check_in_time, until);
  // Only expand a window using real corroborated GPS prior to the recorded
  // wrong-location checkout, never synthetic travel from the school/store.
  return departure && departure.capturedAt < checkout ? departure : null;
}

// A mobile fix may be recorded a few seconds before the checkout request
// commits its matching lifecycle leg. Recalculate inside that exact saved
// window instead of relaxing the financial RPC's microsecond boundary check.
// Preserve longer/ambiguous departures and mode changes for review.
export function alignVerifiedCheckoutDeparture(leg, attendance, visits, snapshots, options) {
  if (!options.verifiedDutyTravel || !options.sharedRecovery ||
      !attendance.logout_time || !['site_checkout_to_next_checkin','last_checkout_to_end_day'].includes(leg.type) ||
      leg.fromSource !== 'corroborated_mobile_departure' ||
      !leg.reviewFlags?.includes('VERIFIED_PHYSICAL_DEPARTURE') ||
      safeAttendanceMetadata(attendance).previous_travel_mode ||
      safeAttendanceMetadata(attendance).travel_mode_changed_at) return leg;
  const visit = visits.find(v => v.id === leg.fromVisitId);
  if (!visit || visit.attendance_id !== attendance.id || visit.checkout_location_status !== 'wrong_location' ||
      visit.petrol_eligible_after_checkout !== false) return leg;
  const departure = travelLegTimestamp(leg.fromTime);
  const checkout = travelLegTimestamp(visitCheckOutTime(visit));
  const end = travelLegTimestamp(leg.toTime);
  if (departure == null || checkout == null || end == null ||
      checkout <= departure || checkout - departure > 6000 || end <= checkout) return leg;
  // There must be exactly one recorded interval overlapping this journey.
  // Do not align across other mode/attendance boundaries or active intervals.
  const overlapping = snapshots.filter(s => {
    const start = travelLegTimestamp(s.started_at), finish = travelLegTimestamp(s.ended_at);
    return start != null && start < end && (finish == null || finish > departure);
  });
  if (overlapping.length !== 1) return leg;
  const saved = overlapping[0];
  const from = coordinateFrom(saved, ['start_lat'], ['start_lng']);
  const to = coordinateFrom(saved, ['end_lat'], ['end_lng']);
  if (!saved.id || saved.status !== 'completed' || saved.superseded_at ||
      saved.attendance_id !== attendance.id ||
      normalizeTravelMode(saved.travel_mode) !== normalizeTravelMode(attendance.travel_mode) ||
      saved.payable_km_allowed !== true || !travelModeAllowsPayableKm(saved).payableKmAllowed ||
      travelLegTimestamp(saved.started_at) !== checkout || travelLegTimestamp(saved.ended_at) !== end ||
      !nonzeroCoordinate(from) || !nonzeroCoordinate(to) || !nonzeroCoordinate(leg.from) || !nonzeroCoordinate(leg.to) ||
      haversineKm(from, leg.from) > 0.02 || haversineKm(to, leg.to) > 0.02) return leg;
  return {...leg, fromTime: parseValidDate(saved.started_at), from,
    persistedSnapshot: saved, persisted_travel_leg_id: saved.id,
    endpointEvidence: {...(leg.endpointEvidence || {}), checkout_departure_alignment: {
      gps_departure_at: isoOrNull(leg.fromTime), recorded_start: saved.started_at,
      timestamp_difference_ms: checkout - departure, gps_anchor_distance_m: Math.round(haversineKm(from, leg.from)*1000)
    }},
    reviewFlags: [...leg.reviewFlags, 'VERIFIED_GPS_DEPARTURE_ALIGNED_TO_RECORDED_WINDOW']};
}

function nonzeroCoordinate(point) {
  return Boolean(point && isValidCoordinate(point.latitude,point.longitude) &&
    (Number(point.latitude)!==0 || Number(point.longitude)!==0));
}

function independentlyVerifiedRoadEndpoints(leg, origin, destination, attendance) {
  if (leg.mode_segment || !nonzeroCoordinate(leg.from) || !nonzeroCoordinate(leg.to)) return false;
  const from = leg.fromSource === 'attendance_start'
    ? nonzeroCoordinate(attendanceStartCoordinate(attendance))
    : origin?.petrol_eligible_after_checkout === true &&
      ['last_site_checkout','previous_site_checkout','verified_mobile_near_checkout'].includes(leg.fromSource) &&
      nonzeroCoordinate(coordinateFrom(origin,['check_out_latitude'],['check_out_longitude']));
  const to = ['attendance_end_location','verified_mobile_near_manual_end','last_mobile_gps_before_auto_end'].includes(leg.toSource)
    ? true
    : ['next_site_checkin','first_site_checkin'].includes(leg.toSource) &&
      nonzeroCoordinate(coordinateFrom(destination,['check_in_latitude'],['check_in_longitude']));
  return Boolean(from && to);
}

export function buildCompletedTravelLegs(attendance, visits = [], effectiveEnd = {}, options = {}) {
  const legs = [];
  const orderedVisits = [...visits]
    .filter((visit) => visitCheckInTime(visit))
    .sort((a, b) => visitCheckInTime(a) - visitCheckInTime(b));
  const endTime = effectiveEnd.time || parseValidDate(attendance?.logout_time);
  const endCoordinate = Object.hasOwn(effectiveEnd,'coordinate') ? effectiveEnd.coordinate : attendanceEndCoordinate(attendance);
  if (!orderedVisits.length) {
    legs.push({
      type: 'full_day_no_site',
      fromTime: parseValidDate(attendance?.login_time),
      toTime: endTime,
      from: attendanceStartCoordinate(attendance),
      to: endCoordinate,
      fromSource: 'attendance_start',
      toSource: effectiveEnd.source || 'attendance_end',
    });
    return legs;
  }

  const attendanceStart = attendanceStartCoordinate(attendance);
  const loginTime = parseValidDate(attendance?.login_time);
  const firstVisit = orderedVisits[0];
  const firstCheckIn = visitCheckInTime(firstVisit);
  const firstDestination = visitCheckInCoordinate(firstVisit) || firstVisit.km_store_coordinate;
  legs.push({
    type: 'start_to_first_checkin',
    fromTime: loginTime,
    toTime: firstCheckIn,
    from: attendanceStart,
    to: firstDestination,
    fromSource: 'attendance_start',
    toSource: 'first_site_checkin',
    toVisitId: firstVisit.id || null,
    toSiteName: firstVisit.store_name || firstVisit.site_name || firstVisit.client_name || null,
  });

  for (let index = 1; index < orderedVisits.length; index += 1) {
    const previousVisit = orderedVisits[index - 1];
    const nextVisit = orderedVisits[index];
    if (!visitCheckOutTime(previousVisit) && options.sharedRecovery) {
      const site=visitCheckInCoordinate(previousVisit)||previousVisit.km_store_coordinate;
      const departure=detectSiteDeparture(options.validPoints||[],site,previousVisit.check_in_time,nextVisit.check_in_time);
      legs.push({type:'site_checkout_to_next_checkin',fromTime:departure?.capturedAt||null,toTime:visitCheckInTime(nextVisit),from:departure||site,to:visitCheckInCoordinate(nextVisit)||nextVisit.km_store_coordinate,fromVisitId:previousVisit.id,toVisitId:nextVisit.id,fromSource:departure?'corroborated_mobile_departure':null,toSource:'next_site_checkin',forcedSkipReason:departure?null:'departure_evidence_unresolved',reviewFlags:departure?['RECOVERED_MISSING_CHECKOUT']:['MISSING_CHECKOUT_TRAVEL_WINDOW_REVIEW']});continue;
    }
    if (!visitCheckOutTime(previousVisit)) continue;
    const independentDeparture = wrongCheckoutDeparture(previousVisit, visitCheckInTime(nextVisit), options);
    if (independentDeparture) {
      legs.push({type:'site_checkout_to_next_checkin',fromTime:independentDeparture.capturedAt,toTime:visitCheckInTime(nextVisit),
        from:independentDeparture,to:visitCheckInCoordinate(nextVisit)||nextVisit.km_store_coordinate,
        fromVisitId:previousVisit.id,toVisitId:nextVisit.id,fromSource:'corroborated_mobile_departure',toSource:'next_site_checkin',
        reviewFlags:['WRONG_LOCATION_CHECKOUT_ATTENDANCE_ALERT','VERIFIED_PHYSICAL_DEPARTURE']});
      continue;
    }
    legs.push({
      type: 'site_checkout_to_next_checkin',
      fromTime: options.sharedRecovery ? previousVisit.km_checkout_time || visitCheckOutTime(previousVisit) : visitCheckOutTime(previousVisit),
      toTime: visitCheckInTime(nextVisit),
      from: options.sharedRecovery ? previousVisit.km_checkout_coordinate || coordinateFrom(previousVisit,['check_out_latitude'],['check_out_longitude']) || previousVisit.km_store_coordinate || visitCheckInCoordinate(previousVisit) : visitCheckOutCoordinate(previousVisit),
      to: visitCheckInCoordinate(nextVisit) || nextVisit.km_store_coordinate,
      fromSource: previousVisit.km_checkout_source || (previousVisit.check_out_latitude != null ? 'previous_site_checkout' : previousVisit.km_store_coordinate ? 'store_master' : 'recorded_site_checkin'),
      toSource: 'next_site_checkin',
      fromVisitId: previousVisit.id || null,
      toVisitId: nextVisit.id || null,
      fromSiteName: previousVisit.store_name || previousVisit.site_name || previousVisit.client_name || null,
      toSiteName: nextVisit.store_name || nextVisit.site_name || nextVisit.client_name || null,
    });
  }

  const lastVisit = orderedVisits.at(-1);
  if (!visitCheckOutTime(lastVisit) && options.sharedRecovery) {
    const site=visitCheckInCoordinate(lastVisit)||lastVisit.km_store_coordinate;
    const departure=endTime&&detectSiteDeparture(options.validPoints||[],site,lastVisit.check_in_time,endTime);
    legs.push({type:'last_checkout_to_end_day',fromTime:departure?.capturedAt||null,toTime:endTime,from:departure||site,to:endCoordinate,fromVisitId:lastVisit.id,fromSource:departure?'corroborated_mobile_departure':null,toSource:effectiveEnd.source,forcedSkipReason:departure?null:'departure_evidence_unresolved',reviewFlags:departure?['RECOVERED_MISSING_CHECKOUT']:['MISSING_CHECKOUT_TRAVEL_WINDOW_REVIEW']});return legs;
  }
  if (!visitCheckOutTime(lastVisit)) {
    if (isStaleAutoEndedAttendance(attendance)) {
      const departure = confirmedOpenSiteDeparture(effectiveEnd.validPoints || [], lastVisit, endTime);
      if (!departure) {
        legs.push({
          type: 'last_checkout_to_end_day',
          fromTime: null,
          toTime: endTime,
          from: visitCheckInCoordinate(lastVisit),
          to: endCoordinate,
          fromSource: 'open_site_no_confirmed_departure',
          toSource: effectiveEnd.source || 'attendance_end',
          fromVisitId: lastVisit.id || null,
          fromSiteName: lastVisit.store_name || lastVisit.site_name || lastVisit.client_name || null,
          forcedSkipReason: 'no_confirmed_departure_from_open_site',
          reviewFlags: ['AUTO_END_OPEN_SITE_NO_CONFIRMED_DEPARTURE_REVIEW'],
        });
        return legs;
      }
      legs.push({
        type: 'last_checkout_to_end_day',
        fromTime: departure.capturedAt,
        toTime: endTime,
        from: pointCoordinate(departure),
        to: endCoordinate,
        fromSource: 'confirmed_departure_from_open_site',
        toSource: effectiveEnd.source || 'attendance_end',
        fromVisitId: lastVisit.id || null,
        fromSiteName: lastVisit.store_name || lastVisit.site_name || lastVisit.client_name || null,
        reviewFlags: ['AUTO_END_OPEN_SITE_CONFIRMED_DEPARTURE'],
      });
    }
    return legs;
  }
  const independentDeparture = wrongCheckoutDeparture(lastVisit, endTime, options);
  if (independentDeparture) {
    legs.push({type:'last_checkout_to_end_day',fromTime:independentDeparture.capturedAt,toTime:endTime,
      from:independentDeparture,to:endCoordinate,fromVisitId:lastVisit.id,fromSource:'corroborated_mobile_departure',
      toSource:effectiveEnd.source,reviewFlags:['WRONG_LOCATION_CHECKOUT_ATTENDANCE_ALERT','VERIFIED_PHYSICAL_DEPARTURE']});
    return legs;
  }
  legs.push({
    type: 'last_checkout_to_end_day',
    fromTime: options.sharedRecovery ? lastVisit.km_checkout_time || visitCheckOutTime(lastVisit) : visitCheckOutTime(lastVisit),
    toTime: endTime,
    from: effectiveEnd.finalCheckout?.coordinate || coordinateFrom(lastVisit, ['check_out_latitude'], ['check_out_longitude']) || (options.sharedRecovery ? lastVisit.km_checkout_coordinate || lastVisit.km_store_coordinate || visitCheckInCoordinate(lastVisit) : null),
    to: endCoordinate,
    endpointEvidence: effectiveEnd.endpointEvidence || null,
    fromSource: effectiveEnd.finalCheckout?.source || lastVisit.km_checkout_source || (lastVisit.check_out_latitude != null ? 'last_site_checkout' : lastVisit.km_store_coordinate ? 'store_master' : 'recorded_site_checkin'),
    toSource: effectiveEnd.source || 'attendance_end',
    fromVisitId: lastVisit.id || null,
    fromSiteName: lastVisit.store_name || lastVisit.site_name || lastVisit.client_name || null,
  });

  return legs;
}

function skippedLegAudit(leg, reason) {
  return {
    type: leg.type,
    status: 'skipped',
    reason,
    from_time: isoOrNull(leg.fromTime),
    to_time: isoOrNull(leg.toTime),
    from_source: leg.fromSource || null,
    to_source: leg.toSource || null,
    from_visit_id: leg.fromVisitId || null,
    to_visit_id: leg.toVisitId || null,
    km: leg.type === 'last_checkout_to_end_day' && reason === 'missing_leg_coordinates' ? null : 0,
    evidence_classification: 'insufficient_evidence',
    endpoint_evidence: leg.endpointEvidence || null,
    source: 'SKIPPED',
    payable: false,
    fallback_reason: reason,
    review_flags: leg.reviewFlags || [],
    gps_log_count: 0,
    valid_points: 0,
    rejected_points: 0,
  };
}

export async function calculateTravelLegKm({
  client,
  attendance,
  fromTime,
  toTime,
  fromLat,
  fromLng,
  toLat,
  toLng,
  employeeCode,
  attendanceId,
  legType = null,
  routeEvidence = null,
  options = {},
}) {
  const legStart = parseValidDate(fromTime);
  const legEnd = parseValidDate(toTime);
  const fallbackBase = {
    employeeCode: employeeCode || attendance?.employee_code || attendance?.fo_user_id || null,
    attendanceId: attendanceId || attendance?.id || null,
    fromTime: isoOrNull(legStart),
    toTime: isoOrNull(legEnd),
    gpsLogCount: 0,
    validPoints: 0,
    rejectedPoints: 0,
  };
  if (!legStart || !legEnd || legEnd <= legStart) {
    return {
      ...fallbackBase,
      legKm: 0,
      legSource: 'SKIPPED',
      fallbackReason: 'missing_or_invalid_time_window',
    };
  }

  const evidence = options.evidenceRows?{rows:options.evidenceRows.filter(r=>new Date(r.captured_at)>legStart&&new Date(r.captured_at)<=legEnd),bindingSource:'verified_attendance_evidence'}:await loadGpsLogsForWindowWithBinding(client, attendance, legStart, legEnd);
  const gpsRows = evidence.rows;
  fallbackBase.sourceRowIds = gpsRows.map((row) => row.id).filter(Boolean).sort();
  const normalizedEvidence = normalizeGpsLogs(gpsRows, attendance);
  fallbackBase.rejectionReasonCounts = normalizedEvidence.rejectionCounts;
  const cleanedPoints = normalizedEvidence.points.map((point) => ({
    ...point,
    highConfidence:
      point.accuracy !== null && point.accuracy <= HIGH_CONFIDENCE_ACCURACY_METERS,
  }));
  const rawGpsKm = Number(calculateRawGpsKm(cleanedPoints).toFixed(2));
  const coverageTrace = calculateGpsCoverageTrace(cleanedPoints, {
    contaminated: (normalizedEvidence.riskFlags || []).includes('OSCILLATION'),
    policy: options.kmV2Policy,
  });
  const coverageTraceKm = Number(coverageTrace.distanceKm.toFixed(2));
  const preliminaryCalculation = cleanedPoints.length >= 2
    ? await calculateActualTravelKm(cleanedPoints, options)
    : {
        actualTravelKm: 0,
        acceptedKm: 0,
        reconstructedKm: 0,
        segmentsAccepted: 0,
        segmentsRejected: 0,
        segmentsReconstructed: 0,
        segmentSummary: [],
      };
  const preliminaryKm = Number(preliminaryCalculation.actualTravelKm.toFixed(2));
  const quality = gpsWindowQuality(gpsRows, cleanedPoints, preliminaryKm);
  // A small but clean chain of genuine GPS pings can corroborate intermediate
  // road gaps. Never turn a single fix, unverified anchors, or a contaminated
  // trace into an assumed full road route merely to meet a point-count threshold.
  const sparseCandidate = !quality.usable &&
    options.sparseGpsChain === true &&
    options.verifiedRoadEndpoints === true &&
    cleanedPoints.length >= 3 && quality.validRatio >= MIN_WINDOW_VALID_GPS_RATIO &&
    cleanedPoints.every(point => point.highConfidence && point.accuracy >= 0) &&
    (normalizedEvidence.riskFlags || []).length === 0;
  const connectedPoints = quality.usable || sparseCandidate
    ? connectWindowAnchors(cleanedPoints, {
        latitude: normalizeNumber(fromLat),
        longitude: normalizeNumber(fromLng),
      }, legStart, {
        latitude: normalizeNumber(toLat),
        longitude: normalizeNumber(toLng),
      }, legEnd)
    : cleanedPoints;
  const gpsCalculation = quality.usable || sparseCandidate
    ? await calculateActualTravelKm(connectedPoints, options)
    : preliminaryCalculation;
  // Sparse reconstruction must cover the complete chain without an unresolved
  // transition, and every road segment must have a plausible measured duration.
  const sparseChainVerified = sparseCandidate &&
    gpsCalculation.segmentsRejected === 0 && gpsCalculation.segmentSummary.length >= 2 &&
    (gpsCalculation.riskFlags || []).length === 0 &&
    gpsCalculation.segmentSummary.every(segment =>
      ['accepted', 'ignored'].includes(segment.status) ||
      (segment.status === 'reconstructed_google' &&
        Number(segment.route_duration_seconds) > 0 &&
        Number(segment.route_duration_seconds) <= segment.seconds_gap));
  const gpsBasedKm = Number(gpsCalculation.actualTravelKm.toFixed(2));
  const gpsLogCount = gpsRows.length;
  const validPoints = cleanedPoints.length;
  const rejectedPoints = Math.max(0, gpsLogCount - validPoints);
  const gpsUsable = (quality.usable || sparseChainVerified) && gpsBasedKm > 0;

  const from = {
    latitude: normalizeNumber(fromLat),
    longitude: normalizeNumber(fromLng),
  };
  const to = {
    latitude: normalizeNumber(toLat),
    longitude: normalizeNumber(toLng),
  };
  const hasRouteAnchors = isValidCoordinate(from.latitude, from.longitude) && isValidCoordinate(to.latitude, to.longitude);
  const legElapsedSeconds = (legEnd - legStart) / 1000;
  const legStraightLineKm = hasRouteAnchors ? haversineKm(from, to) : null;
  const shortWindowSpeedUncertain = hasRouteAnchors &&
    legElapsedSeconds > 0 &&
    legStraightLineKm < (options.kmV2Policy?.speedGateMinimumDistanceKm || DEFAULT_KM_V2_POLICY.speedGateMinimumDistanceKm) &&
    legStraightLineKm / (legElapsedSeconds / 3600) >
      (options.kmV2Policy?.maxPhysicalSpeedKmph || DEFAULT_KM_V2_POLICY.maxPhysicalSpeedKmph);
  if (
    hasRouteAnchors &&
    legElapsedSeconds > 0 &&
    legStraightLineKm >= (options.kmV2Policy?.speedGateMinimumDistanceKm || DEFAULT_KM_V2_POLICY.speedGateMinimumDistanceKm) &&
    legStraightLineKm / (legElapsedSeconds / 3600) >
      (options.kmV2Policy?.maxPhysicalSpeedKmph || DEFAULT_KM_V2_POLICY.maxPhysicalSpeedKmph)
  ) {
    return {
      ...fallbackBase,
      legKm: 0,
      legSource: 'SKIPPED',
      payable: false,
      decision: KM_DECISION.MANUAL_REVIEW,
      calculationVersion: KM_ENGINE_VERSION,
      gpsLogCount,
      validPoints,
      rejectedPoints,
      fallbackReason: GPS_REJECTION_REASON.IMPOSSIBLE_SPEED,
      rawGpsKm,
      filteredGpsKm: gpsBasedKm,
      acceptedGpsKm: Number(gpsCalculation.acceptedKm.toFixed(2)),
      reconstructedGapKm: Number(gpsCalculation.reconstructedKm.toFixed(2)),
      googleDirectRouteKm: null,
      gpsLogBindingSource: evidence.bindingSource,
      reviewFlags: ['IMPOSSIBLE_SPEED'],
      rejectionReasonCounts: { [GPS_REJECTION_REASON.IMPOSSIBLE_SPEED]: 1 },
    };
  }
  // A weak or rejected recorded trace is not the same as no GPS.
  // In the new policy a whole-leg road estimate is allowed only with a
  // genuinely empty evidence window and independently verified endpoints.
  if ((options.activeGpsFirst && !gpsUsable) ||
      (options.verifiedDutyTravel && !gpsUsable && (gpsLogCount > 0 || !options.verifiedRoadEndpoints))) {
    return {...fallbackBase,legKm:null,legSource:'UNRESOLVED',payable:false,
      decision:KM_DECISION.MANUAL_REVIEW,gpsLogCount,validPoints,rejectedPoints,
      rawGpsKm,filteredGpsKm:gpsBasedKm,gpsLogBindingSource:evidence.bindingSource,
      fallbackReason:gpsLogCount>0?'gps_present_but_insufficient_verified_movement':
        options.activeGpsFirst?'active_road_estimate_held_until_end_day':'road_endpoints_unverified',
      reviewFlags:['VERIFIED_DUTY_TRAVEL_REVIEW_REQUIRED']};
  }
  let googleDirectKm = null;
  let googleDirectRoute = null;
  if (hasRouteAnchors) {
    googleDirectRoute = routeEvidence?.trusted===true?{ok:true,distanceKm:routeEvidence.distanceKm,durationSeconds:routeEvidence.durationSeconds??null}:await googleDirectionsRoute(from, to, options);
    googleDirectKm = googleDirectRoute.ok
      ? Number(googleDirectRoute.distanceKm.toFixed(2))
      : null;
    if (googleDirectKm === null && routeEvidence?.trusted === true) {
      googleDirectKm = Number(Number(routeEvidence.distanceKm).toFixed(2));
    }
    if (googleDirectKm === null && gpsUsable && legType === 'last_checkout_to_end_day') {
      const metadata = safeAttendanceMetadata(attendance);
      const storedComparison = normalizeNumber(
        metadata.final_return_google_km ?? metadata.final_return_source_comparison?.route_km,
      );
      googleDirectKm = Number.isFinite(storedComparison) ? Number(storedComparison.toFixed(2)) : null;
    }
  }

  if (gpsUsable) {
    const coverage = evaluateLegCoverage({
      acceptedGpsKm: gpsCalculation.acceptedKm,
      reconstructedGapKm: gpsCalculation.reconstructedKm,
      coverageTraceKm,
      straightLineKm: legStraightLineKm,
      routeEvidence: routeEvidence?.trusted === true
        ? routeEvidence
        : googleDirectRoute?.ok
          ? {
              trusted: true,
              exactWindow: true,
              distanceKm: googleDirectRoute.distanceKm,
              durationSeconds: googleDirectRoute.durationSeconds,
              source: 'google_direct_exact_window',
            }
          : routeEvidence,
      elapsedSeconds: legElapsedSeconds,
      existingRiskFlags: [...(normalizedEvidence.riskFlags || []), ...(gpsCalculation.riskFlags || [])],
      policy: options.kmV2Policy,
    });
    const selectedKm = Number(coverage.selectedKm.toFixed(2));
    const routeSupportedGapKm = Number(coverage.reconstructedCoverageKm.toFixed(2));
    const wholeLegGate = applyWholeLegSanityGate({
      acceptedGpsKm: gpsCalculation.acceptedKm,
      reconstructedGapKm: gpsCalculation.reconstructedKm + routeSupportedGapKm,
      calculatedKm: selectedKm,
      straightLineKm: legStraightLineKm,
      directRouteKm: googleDirectKm,
      routeDurationSeconds: googleDirectRoute?.durationSeconds ?? null,
      elapsedSeconds: legElapsedSeconds,
      startedAt: legStart,
      endedAt: legEnd,
      existingRiskFlags: [
        ...coverage.riskFlags,
        ...(shortWindowSpeedUncertain ? ['SHORT_WINDOW_SPEED_UNCERTAIN'] : []),
        ...(sparseChainVerified ? ['SPARSE_GPS_SEGMENT_CHAIN'] : []),
      ],
      policy: options.kmV2Policy,
    });
    const decision = coverage.decision === KM_DECISION.MANUAL_REVIEW
      ? KM_DECISION.MANUAL_REVIEW
      : wholeLegGate.decision;
    return {
      ...fallbackBase,
      legKm: selectedKm,
      legSource: coverage.classification === 'ROUTE_SUPPORTED' || (sparseChainVerified && gpsCalculation.reconstructedKm > 0)
        ? 'GPS_ROUTE_SUPPORTED' : 'GPS_BASED',
      payable: [KM_DECISION.ACCEPTED, KM_DECISION.ACCEPTED_WITH_WARNING].includes(decision),
      decision,
      calculationVersion: KM_ENGINE_VERSION,
      gpsLogCount,
      validPoints,
      rejectedPoints,
      fallbackReason: null,
      rawGpsKm,
      filteredGpsKm: selectedKm,
      acceptedGpsKm: Number(gpsCalculation.acceptedKm.toFixed(2)),
      reconstructedGapKm: Number((gpsCalculation.reconstructedKm + routeSupportedGapKm).toFixed(2)),
      googleDirectRouteKm: googleDirectKm,
      gpsCoverageClassification: sparseChainVerified && gpsCalculation.reconstructedKm > 0
        ? 'ROUTE_SUPPORTED' : coverage.classification,
      gpsCoverageTraceKm: coverageTraceKm,
      routeEvidenceSource: routeEvidence?.source || (googleDirectRoute?.ok ? 'google_direct_exact_window' : null),
      gpsLogBindingSource: evidence.bindingSource,
      payableKmSourceReason: sparseChainVerified
        ? 'verified_sparse_gps_chain_with_segment_gap_reconstruction'
        : coverage.classification === 'ROUTE_SUPPORTED'
        ? 'cleaned_gps_trace_recovered_with_exact_window_route_support'
        : coverage.classification === 'MANUAL_REVIEW'
          ? 'gps_undercoverage_requires_manual_review'
          : 'gps_cleaned_reconstructed_route_used',
      reviewFlags: wholeLegGate.riskFlags,
      rejectionReasonCounts: mergeReasonCounts(
        normalizedEvidence.rejectionCounts,
        gpsCalculation.rejectionReasonCounts,
      ),
      segmentsAccepted: gpsCalculation.segmentsAccepted,
      segmentsReconstructed: gpsCalculation.segmentsReconstructed,
      segmentsRejected: gpsCalculation.segmentsRejected,
    };
  }

  if (!hasRouteAnchors) {
    return {
      ...fallbackBase,
      legKm: 0,
      legSource: 'SKIPPED',
      payable: false,
      gpsLogCount,
      validPoints,
      rejectedPoints,
      fallbackReason: 'gps_unusable_and_missing_route_anchors',
      rawGpsKm,
      filteredGpsKm: gpsBasedKm,
      gpsLogBindingSource: evidence.bindingSource,
    };
  }

  const googleRoute = googleDirectRoute?.ok
    ? googleDirectRoute
    : routeEvidence?.trusted === true
      ? { ok: true, distanceKm: routeEvidence.distanceKm, durationSeconds: routeEvidence.durationSeconds ?? null }
    : await googleDirectionsRoute(from, to, options);
  const googleKm = googleRoute.ok ? googleRoute.distanceKm : null;
  if (googleKm !== null) {
    const wholeLegGate = applyWholeLegSanityGate({
      calculatedKm: googleKm,
      straightLineKm: legStraightLineKm,
      directRouteKm: googleKm,
      routeDurationSeconds: googleRoute.durationSeconds ?? null,
      elapsedSeconds: legElapsedSeconds,
      startedAt: legStart,
      endedAt: legEnd,
      existingRiskFlags: shortWindowSpeedUncertain ? ['SHORT_WINDOW_SPEED_UNCERTAIN'] : [],
      policy: options.kmV2Policy,
    });
    return {
      ...fallbackBase,
      legKm: Number(googleKm.toFixed(2)),
      legSource: 'GOOGLE_ROUTE_FALLBACK',
      payable: [KM_DECISION.ACCEPTED, KM_DECISION.ACCEPTED_WITH_WARNING].includes(wholeLegGate.decision),
      decision: wholeLegGate.decision,
      calculationVersion: KM_ENGINE_VERSION,
      gpsLogCount,
      validPoints,
      rejectedPoints,
      rawGpsKm,
      filteredGpsKm: gpsBasedKm,
      googleDirectRouteKm: Number(googleKm.toFixed(2)),
      gpsLogBindingSource: evidence.bindingSource,
      payableKmSourceReason: 'google_route_used_because_gps_proof_did_not_pass_thresholds',
      reviewFlags: [...new Set(['INSUFFICIENT_GPS_USED_GOOGLE_FALLBACK', ...wholeLegGate.riskFlags])],
      fallbackReason: validPoints < 5
        ? 'gps_valid_points_below_threshold'
        : gpsLogCount < 10
          ? 'gps_log_count_below_threshold'
          : gpsBasedKm <= 0
            ? 'gps_based_km_zero'
            : 'gps_valid_ratio_below_threshold',
    };
  }

  return {...fallbackBase,legKm:null,legSource:'UNRESOLVED',payable:false,gpsLogCount,validPoints,rejectedPoints,rawGpsKm,filteredGpsKm:gpsBasedKm,
    straightLineSupportingKm:legStraightLineKm,fallbackReason:googleRoute.errorCode||'road_route_unavailable',reviewFlags:['ROAD_DISTANCE_UNRESOLVED']};

}

export async function recalculateAttendanceTravelLegs(serviceRoleClient, attendanceId, options = {}) {
  // Evidence mode never finalizes open travel or invokes review/persistence writes.
  if (options.evidenceOnly === true) options = { ...options, persist: false, persistLegResults: false, auditDelayedCheckout: false };
  const client = requireServiceRoleClient(serviceRoleClient);
  if (!attendanceId) {
    const error = new Error('attendanceId is required for travel-leg recalculation.');
    error.statusCode = 400;
    throw error;
  }
  const attendance=options.evidenceSnapshot?.attendance||await findAttendance(client,{attendance_id:attendanceId});
  const visits=options.evidenceSnapshot?.visits||await loadSiteVisits(client,attendance);
  const travelPolicy = travelModeAllowsPayableKm(attendance);
  const verifiedDutyTravel = verifiedTravelPolicyEnabled(attendance, options);
  const activeGpsFirst = activeGpsFirstPolicyEnabled(attendance, options);
  const sparseGpsChain = sparseGpsChainPolicyEnabled(attendance, options);
  if (verifiedDutyTravel || activeGpsFirst || sparseGpsChain) {
    options = {...options, verifiedDutyTravel, activeGpsFirst, sparseGpsChain};
  }
  let effectiveEnd = options.evidenceOnly === true && !attendance.logout_time
    ? { time: null, coordinate: null, source: 'active_attendance_closed_windows_only', bindingSource: 'none', rows: [] }
    : await resolveEffectiveAttendanceEnd(client, attendance, { includeEvidence:true,evidenceRows:options.evidenceRows });
  if (options.evidenceOnly === true && !options.sharedRecovery) effectiveEnd = await recoverFinalLegEndpoints(client, attendance, visits, effectiveEnd);
  const persistedLegSnapshots=options.evidenceSnapshot?.snapshots||await loadPersistedTravelLegSnapshots(client,attendance);
  const canonicalSnapshots = canonicalizePersistedTravelLegSnapshots(persistedLegSnapshots);
  const activePrivateLegs = canonicalSnapshots.active.filter((snapshot) => (
    travelModeAllowsPayableKm(snapshot).payableKmAllowed
  ));
  if (activePrivateLegs.length && options.evidenceOnly !== true) {
    const error = new Error(
      'A private-vehicle travel leg is still open. Close it before KM recalculation.',
    );
    error.statusCode = 409;
    error.code = 'travel_leg_closure_pending';
    throw error;
  }
  if (!options.sharedRecovery && (canonicalSnapshots.invalid.length || canonicalSnapshots.overlaps.length)) {
    const error = new Error(
      'Travel-leg boundaries overlap or are invalid. Manual review is required before recalculation.',
    );
    error.statusCode = 409;
    error.code = 'travel_leg_boundaries_ambiguous';
    error.details = {
      invalid_leg_ids: canonicalSnapshots.invalid.map((snapshot) => snapshot.id),
      overlaps: canonicalSnapshots.overlaps,
    };
    throw error;
  }
  const expectedLegs=buildCompletedTravelLegs(attendance,visits,effectiveEnd,{...options,validPoints:trustworthyFixes(options.evidenceRows||effectiveEnd.rows||[],attendance)})
    .filter(leg=>attendance.logout_time || !['last_checkout_to_end_day','full_day_no_site'].includes(leg.type)).map(leg=>alignVerifiedCheckoutDeparture(leg,attendance,visits,canonicalSnapshots.completed.concat(canonicalSnapshots.active,canonicalSnapshots.invalid),options));
  const persistedCandidateLegs = completedPersistedTravelLegs(canonicalSnapshots.completed, expectedLegs);
  let candidateLegs = persistedCandidateLegs.length > 0
    ? persistedCandidateLegs
    : buildCompletedTravelLegs(attendance, visits, effectiveEnd);
  if (options.evidenceOnly === true) {
    // Retain authoritative mode-split boundaries. Add only wholly missing
    // windows, rather than counting an expected parent over its persisted children.
    for (const expected of expectedLegs) {
      if (!expected.fromTime || !expected.toTime || expected.toTime <= expected.fromTime) continue;
      if (!candidateLegs.some(leg => leg.fromTime < expected.toTime && expected.fromTime < leg.toTime)) candidateLegs.push(expected);
    }
    candidateLegs = candidateLegs.filter(leg => leg.fromTime && leg.toTime && leg.toTime > leg.fromTime &&
      (attendance.logout_time || leg.type !== 'last_checkout_to_end_day'));
    candidateLegs.sort((a, b) => a.fromTime - b.fromTime);
  }
  if(options.sharedRecovery) {
    candidateLegs=[];
    for(const expected of expectedLegs) {
      const overlaps=persistedCandidateLegs.filter(p=>expected.fromTime&&expected.toTime&&p.fromTime<expected.toTime&&p.toTime>expected.fromTime).sort((a,b)=>a.fromTime-b.fromTime);
      const mixed=overlaps.some(p=>normalizeTravelMode(p.travel_mode)!==normalizeTravelMode(attendance.travel_mode));
      const historicalSwitch=Boolean(safeAttendanceMetadata(attendance).previous_travel_mode||safeAttendanceMetadata(attendance).travel_mode_changed_at);
      if(mixed||historicalSwitch) {
        const complete=overlaps.length>0&&+overlaps[0].fromTime===+expected.fromTime&&+overlaps.at(-1).toTime===+expected.toTime&&overlaps.every((p,i)=>i===0||+overlaps[i-1].toTime===+p.fromTime);
        if(complete)candidateLegs.push(...overlaps.map(p=>({...p,mode_segment:true,type:expected.type,fromVisitId:expected.fromVisitId,toVisitId:expected.toVisitId})));
        else candidateLegs.push({...expected,forcedSkipReason:'recorded_mode_requires_review'});
      } else candidateLegs.push(expected);
    }
  }
  const legAudit = [];
  const delayedCheckoutAudits = [];

  for (const visit of options.auditDelayedCheckout === false ? [] : visits) {
    try {
      const audit = await auditDelayedCheckoutMissingKmForVisit(client, visit, options);
      if (audit.audited || audit.updated) {
        delayedCheckoutAudits.push({
          visit_id: visit.id,
          ...audit,
        });
      }
    } catch (error) {
      delayedCheckoutAudits.push({
        visit_id: visit.id,
        audited: false,
        updated: false,
        reason: 'delayed_checkout_audit_failed',
        message: error.message,
      });
      log('DELAYED_CHECKOUT_REVIEW_AUDIT_FAILED', {
        visit_id: visit.id,
        employee_code: attendance.employee_code || attendance.fo_user_id || null,
        attendance_id: attendance.id,
        message: error.message,
      });
    }
  }

  // Give the final return its opportunity before previously paid inbound legs
  // consume the shared, bounded provider budget. Results remain chronological.
  const calculationOrder=options.sharedRecovery && attendance.logout_time
    ? [...candidateLegs].sort((a,b)=>Number(b.type==='last_checkout_to_end_day')-Number(a.type==='last_checkout_to_end_day')) : candidateLegs;
  for (const leg of calculationOrder) {
    if (options.deadlineAt && Date.now() >= options.deadlineAt) {
      const error = new Error('Travel evidence calculation exceeded its time budget. Retry this date.');
      error.statusCode = 504;
      error.code = 'KM_EVIDENCE_TIMEOUT';
      throw error;
    }
    if(options.sharedRecovery && canonicalSnapshots.overlaps.some(o=>[o.previous_id,o.current_id].some(id=>persistedLegSnapshots.some(p=>p.id===id&&leg.fromTime&&leg.toTime&&new Date(p.started_at)<leg.toTime&&new Date(p.ended_at)>leg.fromTime)))){legAudit.push(skippedLegAudit(leg,'persisted_boundaries_require_review'));continue;}
    if (leg.forcedSkipReason) {
      legAudit.push(skippedLegAudit(leg, leg.forcedSkipReason));
      continue;
    }
    if (!leg.fromTime || !leg.toTime || leg.toTime <= leg.fromTime) {
      legAudit.push(skippedLegAudit(leg, 'incomplete_time_window'));
      continue;
    }
    if (!leg.from || !leg.to) {
      legAudit.push(skippedLegAudit(leg, 'missing_leg_coordinates'));
      continue;
    }
    const persistedLegSnapshot = persistedSnapshotForLeg(leg, persistedLegSnapshots);
    const legMode = normalizeTravelMode(leg.travel_mode || persistedLegSnapshot?.travel_mode || attendance.travel_mode);
    const legPolicy = travelModeAllowsPayableKm({
      travel_mode: legMode,
      payable_km_allowed: leg.payable_km_allowed ?? persistedLegSnapshot?.payable_km_allowed ?? attendance.payable_km_allowed,
      metadata: {},
    });
    const expectedWindow = options.evidenceOnly === true ? expectedLegs.find(expected =>
      expected.fromTime && expected.toTime && expected.fromTime <= leg.fromTime && expected.toTime >= leg.toTime) : null;
    const originVisit = expectedWindow?.fromVisitId ? visits.find(visit => visit.id === expectedWindow.fromVisitId) : null;
    const destinationVisit = expectedWindow?.toVisitId ? visits.find(visit => visit.id === expectedWindow.toVisitId) : null;
    const policyOptions = verifiedDutyTravel || activeGpsFirst ? {...options,verifiedRoadEndpoints:
      independentlyVerifiedRoadEndpoints(leg,originVisit,destinationVisit,attendance)} : options;
    const calculationOptions = options.sharedRecovery && !legPolicy.payableKmAllowed
      ? { ...policyOptions, googleDirectionsContext: { enabled: false, callsAttempted: 0, maxCalls: 0 }, maxGoogleDirectionsCalls: 0 }
      : policyOptions;
    const routeEvidence = trustedSiteRouteEvidenceForLeg(leg, visits, attendance);
    const result = await calculateTravelLegKm({
      client,
      attendance,
      fromTime: leg.fromTime,
      toTime: leg.toTime,
      fromLat: leg.from.latitude,
      fromLng: leg.from.longitude,
      toLat: leg.to.latitude,
      toLng: leg.to.longitude,
      employeeCode: attendance.employee_code || attendance.fo_user_id,
      attendanceId: attendance.id,
      legType: leg.type,
      routeEvidence,
      options: calculationOptions,
    });
    const source = leg.type === 'full_day_no_site' && result.legSource === 'GPS_BASED'
      ? 'FULL_DAY_GPS_NO_SITE'
      : result.legSource;
    const legRatePerKm = ratePerKmForTravelMode(
      legMode,
      persistedLegSnapshot?.rate_per_km ?? leg.rate_per_km ?? attendance.rate_per_km,
    );
    // An absent checkout cannot have a successful-checkout eligibility flag.
    // Corroborated physical departure is separate evidence, never approval of
    // an actual wrong-location checkout or an explicit review restriction.
    const recoveredDeparture = options.sharedRecovery && leg.fromSource === 'corroborated_mobile_departure' && originVisit && !visitCheckOutTime(originVisit);
    const checkoutConcern = options.evidenceOnly === true && originVisit && (recoveredDeparture
      ? safeVisitMetadata(originVisit).requires_checkout_review === true || Number(originVisit.checkout_distance_meters) > 1000
      : originVisit.petrol_eligible_after_checkout !== true);
    // Explicit wrong-location checkout remains an attendance alert. Only
    // a completed, independently accepted GPS journey may bypass its KM
    // penalty. No road-only estimates, unknown eligibility, spoofed travel
    // or manual-review decisions are upgraded.
    const verifiedWrongCheckoutTravel = Boolean(verifiedDutyTravel && checkoutConcern &&
      originVisit.checkout_location_status === 'wrong_location' &&
      originVisit.petrol_eligible_after_checkout === false &&
      result.payable === true && ['GPS_BASED','GPS_ROUTE_SUPPORTED'].includes(result.legSource) &&
      ['GPS_COMPLETE','ROUTE_SUPPORTED'].includes(result.gpsCoverageClassification) &&
      result.gpsLogCount >= MIN_WINDOW_RAW_GPS_ROWS && result.validPoints >= MIN_WINDOW_VALID_GPS_POINTS &&
      result.validPoints / result.gpsLogCount >= MIN_WINDOW_VALID_GPS_RATIO && result.acceptedGpsKm > 0);
    const checkoutReview=checkoutConcern && !verifiedWrongCheckoutTravel;
    const legPayable = result.payable === true && legPolicy.payableKmAllowed && !checkoutReview;
    const legPayableKm = legPayable && Number.isFinite(Number(result.legKm))
      ? Number(Number(result.legKm).toFixed(2))
      : 0;
    const legPayableAmount = Number((legPayableKm * legRatePerKm).toFixed(2));
    const roundedKm = Number(Number(result.legKm || 0).toFixed(2));
    const roundedPayableKm = Number(Number(legPayableKm || 0).toFixed(2));
    const roundedPayableAmount = Number(Number(legPayableAmount || 0).toFixed(2));
    const persistenceAction = persistedLegSnapshot
      ? Number(persistedLegSnapshot.calculated_km ?? 0) === roundedKm &&
        Number(persistedLegSnapshot.payable_km ?? 0) === roundedPayableKm &&
        Number(persistedLegSnapshot.payable_amount ?? persistedLegSnapshot.fare_amount ?? 0) === roundedPayableAmount
        ? 'already_correct'
        : 'update'
      : 'insert';
    legAudit.push({
      mode_segment:leg.mode_segment===true,
      persisted_travel_leg_id: persistedLegSnapshot?.id || null,
      persistence_action: persistenceAction,
      endpoint_evidence: leg.endpointEvidence || null,
      evidence_classification: result.legSource === 'SKIPPED' ? 'insufficient_evidence' : persistedLegSnapshot && Number(persistedLegSnapshot.calculated_km) > 0 ? 'already_included' : !legPayable ? 'review_required' : 'calculated',
      persisted_calculated_km: persistedLegSnapshot?.calculated_km ?? null,
      persisted_rate_per_km: persistedLegSnapshot?.rate_per_km ?? null,
      persisted_payable_amount: persistedLegSnapshot?.payable_amount ?? persistedLegSnapshot?.fare_amount ?? null,
      type: leg.type,
      status:['SKIPPED','UNRESOLVED'].includes(result.legSource)?'skipped':'calculated',
      reason: result.fallbackReason || null,
      // Preserve the recorded boundary's precision when this is that exact
      // persisted window; the financial RPC compares its timestamps exactly.
      from_time: persistedLegSnapshot && travelLegTimestamp(persistedLegSnapshot.started_at) === travelLegTimestamp(leg.fromTime)
        ? persistedLegSnapshot.started_at : isoOrNull(leg.fromTime),
      to_time: persistedLegSnapshot && travelLegTimestamp(persistedLegSnapshot.ended_at) === travelLegTimestamp(leg.toTime)
        ? persistedLegSnapshot.ended_at : isoOrNull(leg.toTime),
      from_lat: leg.from.latitude,
      from_lng: leg.from.longitude,
      to_lat: leg.to.latitude,
      to_lng: leg.to.longitude,
      from_source: leg.fromSource || null,
      to_source: leg.toSource || null,
      from_visit_id: leg.fromVisitId || null,
      to_visit_id: leg.toVisitId || null,
      from_site_name: leg.fromSiteName || null,
      to_site_name: leg.toSiteName || null,
      km: options.sharedRecovery && result.legKm == null ? null : roundedKm,
      source,
      payable: legPayable,
      decision: result.decision || (result.payable === true ? KM_DECISION.ACCEPTED : KM_DECISION.REJECTED),
      calculation_version: result.calculationVersion || KM_ENGINE_VERSION,
      fallback_reason: result.fallbackReason || null,
      gps_log_count: result.gpsLogCount,
      valid_points: result.validPoints,
      rejected_points: result.rejectedPoints,
      raw_gps_km: result.rawGpsKm ?? null,
      filtered_gps_km: result.filteredGpsKm ?? null,
      google_direct_route_km: result.googleDirectRouteKm ?? null,
      gps_coverage_classification: result.gpsCoverageClassification || null,
      gps_coverage_trace_km: result.gpsCoverageTraceKm ?? null,
      route_evidence_source: result.routeEvidenceSource || null,
      accepted_gps_km: result.acceptedGpsKm ?? null,
      reconstructed_gap_km: result.reconstructedGapKm ?? null,
      gps_log_binding_source: result.gpsLogBindingSource || 'none',
      payable_km_source_reason: result.payableKmSourceReason || null,
      travel_mode: legMode,
      payable_km_allowed: legPolicy.payableKmAllowed,
      rate_per_km: legRatePerKm,
      payable_km: roundedPayableKm,
      payable_amount: roundedPayableAmount,
      fare_amount: roundedPayableAmount,
      ...(verifiedDutyTravel ? {verified_duty_travel_policy:'verified_duty_travel_v1',checkout_penalty_separated:verifiedWrongCheckoutTravel} : {}),
      ...(activeGpsFirst ? {verified_duty_travel_policy:'active_gps_first_v1'} : {}),
      review_flags: [...new Set([...(leg.reviewFlags || []), ...(result.reviewFlags || []),
        ...(verifiedWrongCheckoutTravel ? ['WRONG_LOCATION_CHECKOUT_ATTENDANCE_ALERT','VERIFIED_DUTY_TRAVEL_INDEPENDENT_CHECKOUT'] : []),
        ...(checkoutReview ? ['CHECKOUT_ELIGIBILITY_REVIEW_REQUIRED'] : [])])],
      rejected_point_reasons: result.rejectionReasonCounts || {},
      source_row_ids:result.sourceRowIds||[],
    });
  }

  if (options.persistLegResults === true) {
    const error = new Error('Direct travel-leg persistence is retired; use recalculateFoKm for atomic KM V2 persistence.');
    error.code = 'km_v2_canonical_persistence_required';
    error.statusCode = 409;
    throw error;
  }

  if(options.sharedRecovery)for(const leg of legAudit)if(leg.status==='skipped')leg.km=null;
  const totalLegKmBeforePolicy = Number(legAudit.reduce((sum, leg) => (
    leg.status === 'calculated' && Number.isFinite(Number(leg.payable_km)) ? sum + Number(leg.payable_km) : sum
  ), 0).toFixed(2));
  const totalKm = totalLegKmBeforePolicy;
  const petrolAmount = Number(legAudit.reduce((sum, leg) => (
    leg.status === 'calculated' ? sum + Number(leg.payable_amount || 0) : sum
  ), 0).toFixed(2));
  const gpsLogCountTotal = legAudit.reduce((sum, leg) => sum + Number(leg.gps_log_count || 0), 0);
  const validPointsTotal = legAudit.reduce((sum, leg) => sum + Number(leg.valid_points || 0), 0);
  const rejectedPointsTotal = legAudit.reduce((sum, leg) => sum + Number(leg.rejected_points || 0), 0);
  const calculatedSources = new Set(
    legAudit
      .filter((leg) => leg.status === 'calculated')
      .map((leg) => leg.source),
  );
  legAudit.sort((a,b)=>Date.parse(a.from_time)-Date.parse(b.from_time));
  const selectedKmSource = calculatedSources.size > 1
    ? 'MIXED_LEG_BASED'
    : calculatedSources.has('GPS_BASED') || calculatedSources.has('GPS_ROUTE_SUPPORTED') || calculatedSources.has('FULL_DAY_GPS_NO_SITE')
      ? 'GPS_BASED'
      : calculatedSources.has('GOOGLE_ROUTE_FALLBACK')
        ? 'GOOGLE_ROUTE_FALLBACK'
        : calculatedSources.has('HAVERSINE_ROUTE_FALLBACK')
          ? 'HAVERSINE_ROUTE_FALLBACK'
          : 'NO_COMPLETED_TRAVEL_LEGS';
  const reviewFlags = [];
  if (canonicalSnapshots.ignored_superseded_ids.length) {
    reviewFlags.push('SUPERSEDED_CONTAINER_TRAVEL_LEGS_IGNORED');
  }
  if (canonicalSnapshots.active.length) {
    reviewFlags.push('OPEN_NON_PAYABLE_TRAVEL_LEG_EXCLUDED');
  }
  if (
    persistedCandidateLegs.length === 0 &&
    (
      safeAttendanceMetadata(attendance).previous_travel_mode ||
      safeAttendanceMetadata(attendance).travel_mode_changed_at ||
      suspectsMultipleTravelModeSwitches(safeAttendanceMetadata(attendance))
    )
  ) {
    reviewFlags.push('LEGACY_MIXED_MODE_WITHOUT_TRAVEL_LEG_SNAPSHOTS');
  }
  if (!travelPolicy.payableKmAllowed) reviewFlags.push('NON_PAYABLE_TRAVEL_MODE');
  if (legAudit.some((leg) => leg.status === 'skipped')) reviewFlags.push('INCOMPLETE_TRAVEL_LEGS_SKIPPED');
  if (calculatedSources.has('HAVERSINE_ROUTE_FALLBACK')) reviewFlags.push('GOOGLE_ROUTE_FAILED_USED_HAVERSINE');
  if (delayedCheckoutAudits.some((audit) => audit.review_required === true)) {
    reviewFlags.push('DELAYED_CHECKOUT_REVIEW_REQUIRED');
  }
  for (const leg of legAudit) {
    for (const flag of leg.review_flags || []) reviewFlags.push(flag);
  }
  const routeSyncStatus = totalKm > 0
    ? 'gps_travel_leg_based'
    : travelPolicy.payableKmAllowed
      ? 'travel_leg_based_zero'
      : 'non_payable_travel_mode';

  const googleFallbackKm = Number(legAudit.reduce((sum, leg) => (
    leg.source === 'GOOGLE_ROUTE_FALLBACK' ? sum + Number(leg.km || 0) : sum
  ), 0).toFixed(2));
  const haversineFallbackKm = Number(legAudit.reduce((sum, leg) => (
    leg.source === 'HAVERSINE_ROUTE_FALLBACK' ? sum + Number(leg.km || 0) : sum
  ), 0).toFixed(2));
  const acceptedGpsKm = Number(legAudit.reduce((sum, leg) => (
    ['GPS_BASED', 'GPS_ROUTE_SUPPORTED', 'FULL_DAY_GPS_NO_SITE'].includes(leg.source)
      ? sum + Number(leg.accepted_gps_km || 0)
      : sum
  ), 0).toFixed(2));
  const reconstructedGapKm = Number(legAudit.reduce((sum, leg) => (
    sum + Number(leg.reconstructed_gap_km || 0)
  ), 0).toFixed(2));
  const bindingSources = new Set(legAudit.map((leg) => leg.gps_log_binding_source).filter(Boolean));
  const gpsLogBindingSource = bindingSources.has('employee_time_window_fallback')
    ? 'employee_time_window_fallback'
    : bindingSources.has('attendance_id')
      ? 'attendance_id'
      : effectiveEnd.bindingSource || 'none';

  return {
    ok: true,
    attendance,
    visits,
    attendance_id: attendance.id,
    fo_user_id: attendance.fo_user_id,
    employee_code: attendance.employee_code,
    total_route_km: totalKm,
    approved_km: totalKm,
    petrol_amount: petrolAmount,
    selected_km_source: selectedKmSource,
    travel_legs: legAudit,
    delayed_checkout_audits: delayedCheckoutAudits,
    gps_log_count: gpsLogCountTotal,
    valid_points: validPointsTotal,
    rejected_points: rejectedPointsTotal,
    review_flags: reviewFlags,
    route_sync_status: routeSyncStatus,
    effective_end_time: isoOrNull(effectiveEnd.time),
    effective_end_coordinate: effectiveEnd.coordinate,
    effective_end_source: effectiveEnd.source,
    effective_end_evidence:{source:effectiveEnd.source,captured_at:isoOrNull(effectiveEnd.time),latitude:effectiveEnd.coordinate?.latitude??null,longitude:effectiveEnd.coordinate?.longitude??null,administrative_end_at:attendance.logout_time,age_minutes:effectiveEnd.ageMinutes??null,status:effectiveEnd.evidenceStatus||null},
    gps_log_binding_source: gpsLogBindingSource,
    accepted_gps_km: acceptedGpsKm,
    reconstructed_gap_km: reconstructedGapKm,
    google_fallback_km: googleFallbackKm,
    haversine_fallback_km: haversineFallbackKm,
    updated: false,
  };
}

function confidenceFor({ usedPoints, segmentsRejected, segmentsReconstructed }) {
  if (usedPoints >= 100 && segmentsRejected <= 10) return 'HIGH';
  if (usedPoints >= 25 && segmentsRejected <= Math.max(10, usedPoints * 0.15)) return 'MEDIUM';
  if (segmentsReconstructed > 0 && usedPoints >= 10) return 'MEDIUM';
  return 'LOW';
}

function buildGpsFallbackReviewCandidate({
  approvedKm,
  actualTravelKm,
  filteredGpsKm,
  validPoints,
  siteVisitsCount,
  travelPolicy,
  routeSyncStatus,
  reviewFlags = [],
}) {
  const gpsAuditKm = Number(actualTravelKm);
  const fallbackGpsKm = Number.isFinite(gpsAuditKm) && gpsAuditKm > 0
    ? gpsAuditKm
    : Number(filteredGpsKm);
  const shouldSuggest =
    Number(approvedKm || 0) <= 0 &&
    Number.isFinite(fallbackGpsKm) &&
    fallbackGpsKm > 0 &&
    Number(validPoints || 0) > 0 &&
    Number(siteVisitsCount || 0) > 0;

  if (!shouldSuggest) {
    return {
      applicable: false,
      fallback_gps_km: null,
      suggested_review_km: null,
      reason: null,
      flags: [],
    };
  }

  const reason = travelPolicy?.payableKmAllowed === false
    ? 'payable_km_blocked_by_travel_mode_policy'
    : 'route_payable_zero_with_positive_gps_evidence';
  return {
    applicable: true,
    fallback_gps_km: Number(fallbackGpsKm.toFixed(2)),
    suggested_review_km: Number(fallbackGpsKm.toFixed(2)),
    reason,
    flags: [
      'GPS_FALLBACK_REVIEW_REQUIRED',
      ...(travelPolicy?.payableKmAllowed === false ? ['NON_PAYABLE_TRAVEL_MODE'] : []),
      ...(routeSyncStatus === 'travel_leg_based_zero' ? ['TRAVEL_LEG_PAYABLE_ZERO'] : []),
      ...reviewFlags,
    ],
  };
}

export async function calculateFullDayGpsNoSiteVisitKm(client, attendance, options = {}) {
  const warnings = [];
  const source = 'full_day_gps_no_site_visit';
  const base = {
    success: true,
    dry_run: options.dryRun !== false,
    applied: false,
    source,
    attendance_id: attendance?.id || null,
    employee_code: attendance?.employee_code || attendance?.fo_user_id || null,
    date: attendance?.attendance_date || null,
    eligible_km: 0,
    petrol_amount: 0,
    gps_points_total: 0,
    gps_points_used: 0,
    gps_points_rejected: 0,
    raw_gps_km: 0,
    filtered_gps_km: 0,
    accepted_gps_km: 0,
    google_gap_km: null,
    haversine_gap_km: null,
    reconstructed_gap_km: null,
    payable_km_formula: 'cleaned_gps_plus_reconstructed_gaps',
    payable_km_source_detail:
      'Full-day GPS route from Start Day to End Day, after rejecting bad GPS points and reconstructing valid gaps.',
    whole_route_google_fallback_used: false,
    whole_route_google_fallback_km: 0,
    manual_review_required: false,
    skipped_reason: null,
    warnings,
  };

  if (!attendance?.login_time || !attendance?.logout_time) {
    return {
      ...base,
      skipped_reason: !attendance?.login_time
        ? 'skipped_missing_login_time'
        : 'skipped_missing_logout_time',
      warnings: [...warnings, 'Attendance must have Start Day and End Day.'],
    };
  }

  const visits = await loadSiteVisits(client, attendance);
  if (hasAnySiteCheckIn(visits)) {
    return {
      ...base,
      skipped_reason: 'skipped_site_visits_exist',
      warnings: [
        ...warnings,
        'Site visits/check-ins exist; existing site-visit KM remains payable.',
      ],
    };
  }

  const rows = await loadGpsLogsForWindow(
    client,
    attendance,
    attendance.login_time,
    attendance.logout_time,
  );
  const points = cleanGpsLogs(rows, attendance);
  const gpsPointsTotal = rows.length;
  const gpsPointsUsed = points.length;
  const gpsPointsRejected = Math.max(0, gpsPointsTotal - gpsPointsUsed);
  const validRatio = gpsPointsTotal > 0 ? gpsPointsUsed / gpsPointsTotal : 0;
  const calculation = gpsPointsUsed >= 2
    ? await calculateActualTravelKm(points, options)
    : {
        actualTravelKm: 0,
        acceptedKm: 0,
        reconstructedKm: 0,
        segmentsAccepted: 0,
        segmentsRejected: 0,
        segmentsReconstructed: 0,
        segmentSummary: [],
      };
  const rawGpsKm = Number(calculateRawGpsKm(points).toFixed(2));
  const filteredGpsKm = Number(calculation.actualTravelKm.toFixed(2));
  const acceptedGpsKm = Number(calculation.acceptedKm.toFixed(2));
  const googleGapKm = Number(
    (calculation.segmentSummary || [])
      .filter((segment) => segment.status === 'reconstructed_google')
      .reduce((sum, segment) => sum + Number(segment.distance_km || 0), 0)
      .toFixed(2),
  );
  const haversineGapKm = Number(
    (calculation.segmentSummary || [])
      .filter((segment) => segment.status === 'reconstructed_haversine')
      .reduce((sum, segment) => sum + Number(segment.distance_km || 0), 0)
      .toFixed(2),
  );
  const reconstructedGapKm = Number(calculation.reconstructedKm.toFixed(2));
  const proofValid =
    gpsPointsTotal >= 10 &&
    gpsPointsUsed >= 5 &&
    validRatio >= 0.6 &&
    filteredGpsKm > 0;
  const manualReviewRequired = !proofValid;
  if (gpsPointsTotal < 10) warnings.push('GPS_LOG_COUNT_BELOW_THRESHOLD');
  if (gpsPointsUsed < 5) warnings.push('VALID_GPS_POINTS_BELOW_THRESHOLD');
  if (gpsPointsTotal > 0 && validRatio < 0.6) warnings.push('GPS_VALID_RATIO_BELOW_THRESHOLD');
  if (filteredGpsKm <= 0) warnings.push('FILTERED_GPS_KM_ZERO');

  const ratePerKm = ratePerKmForTravelMode(attendance.travel_mode, attendance.rate_per_km);
  const travelPolicy = travelModeAllowsPayableKm(attendance);
  if (!travelPolicy.payableKmAllowed) warnings.push('NON_PAYABLE_TRAVEL_MODE');
  const eligibleKm = proofValid && travelPolicy.payableKmAllowed ? filteredGpsKm : 0;
  const petrolAmount = proofValid && travelPolicy.payableKmAllowed
    ? Number((eligibleKm * ratePerKm).toFixed(2))
    : 0;

  return {
    ...base,
    eligible_km: eligibleKm,
    petrol_amount: petrolAmount,
    gps_points_total: gpsPointsTotal,
    gps_points_used: gpsPointsUsed,
    gps_points_rejected: gpsPointsRejected,
    raw_gps_km: rawGpsKm,
    filtered_gps_km: filteredGpsKm,
    accepted_gps_km: acceptedGpsKm,
    google_gap_km: googleGapKm,
    haversine_gap_km: haversineGapKm,
    reconstructed_gap_km: reconstructedGapKm,
    payable_km_formula: base.payable_km_formula,
    payable_km_source_detail: base.payable_km_source_detail,
    whole_route_google_fallback_used: false,
    whole_route_google_fallback_km: 0,
    manual_review_required: manualReviewRequired,
    warnings: [...new Set(warnings)],
    rate_per_km: ratePerKm,
    travel_mode: travelPolicy.travelMode,
    payable_km_allowed: travelPolicy.payableKmAllowed,
    valid_ratio: Number(validRatio.toFixed(3)),
    segments_accepted: calculation.segmentsAccepted,
    segments_reconstructed: calculation.segmentsReconstructed,
    segments_rejected: calculation.segmentsRejected,
  };
}

export async function recalculateFullDayGpsNoSiteVisitKm(serviceRoleClient, payload = {}, options = {}) {
  const client = requireServiceRoleClient(serviceRoleClient);
  const attendance = await findAttendance(client, {
    attendance_id: payload.attendance_id || payload.id || null,
    fo_user_id: payload.attendance_id || payload.id ? null : payload.fo_user_id || null,
    employee_code: payload.attendance_id || payload.id ? null : payload.employee_code || null,
    date: payload.date || payload.attendance_date || null,
  });
  const dryRun = payload.dry_run !== false;
  if (isProtectedSharedTravelNonPayableAttendance(attendance)) {
    return {
      ...protectedSharedTravelResult(attendance, dryRun),
      applied: false,
    };
  }
  const apply = payload.apply === true && !dryRun;
  const result = await calculateFullDayGpsNoSiteVisitKm(client, attendance, {
    ...options,
    dryRun,
  });

  if (!apply || result.skipped_reason || result.manual_review_required) {
    return {
      ...result,
      dry_run: dryRun,
      applied: false,
      petrol_amount: result.manual_review_required ? 0 : result.petrol_amount,
    };
  }

  const canonical = await recalculateFoKm(client, {
    attendance_id: attendance.id,
    dry_run: false,
    source_entry_point: 'no_site_recalculation',
  }, {
    ...options,
    sourceEntryPoint: 'no_site_recalculation',
    calculationReason: 'no_site_attendance_canonical_recalculation',
  });
  return { ...result, ...canonical, dry_run: false, applied: true };
}

export async function recalculateFoKm(serviceRoleClient, payload = {}, options = {}) {
  const client = requireServiceRoleClient(serviceRoleClient);
  const dryRun = payload.dry_run === true || payload.dryRun === true || options.persist === false || options.prepareOnly === true;
  assertKmFinancialWritesAvailable({ dryRun, environment: options.environment || process.env,
    authorizedAdminAction: Boolean(options.adminAuthorization?.userId) });
  const attendanceId = payload.attendance_id || payload.id || null;
  const foUserId = payload.fo_user_id || null;
  const employeeCode = payload.employee_code || null;
  const date = payload.date || payload.attendance_date || null;
  debugLog('KM RECALC REQUEST', {
    attendanceId,
    foUserId,
    employeeCode,
    date,
  });
  log('FO_KM_RECALC_STARTED', {
    attendance_id: attendanceId,
    fo_user_id: foUserId,
    employee_code: employeeCode,
    date,
  });
  const attendance = await findAttendance(client, {
    attendance_id: attendanceId,
    fo_user_id: foUserId,
    employee_code: employeeCode,
    date,
  });
  if (isProtectedSharedTravelNonPayableAttendance(attendance)) {
    log('FO_KM_RECALC_SKIPPED', {
      attendance_id: attendance.id,
      employee_code: attendance.employee_code || null,
      reason: 'protected_shared_travel_non_payable_adjustment',
    });
    return protectedSharedTravelResult(attendance, dryRun);
  }
  const rows = await loadGpsLogs(client, attendance);
  const visits = await loadSiteVisits(client, attendance);
  const appliedTravelCorrections = await loadAppliedTravelCorrections(client, attendance.id);
  log('FO_KM_GPS_LOGS_LOADED', {
    fo_user_id: attendance.fo_user_id,
    attendance_id: attendance.id,
    count: rows.length,
  });

  const points = cleanGpsLogs(rows, attendance);
  const calculation = await calculateActualTravelKm(points, options);
  const actualTravelKm = Number(calculation.actualTravelKm.toFixed(2));
  const storedRouteKm = Number(sumStoredRouteKm(visits).toFixed(2));
  const existingMetadata = safeAttendanceMetadata(attendance);
  const legRecalculation = await recalculateAttendanceTravelLegs(client, attendance.id, {
    ...options,
    persist: false,
    // V2 persists legs and attendance totals together in one database RPC.
    persistLegResults: false,
    auditDelayedCheckout: false,
  });
  const missingKmReviewResults = dryRun || options.adminAuthorization || options.refreshMissingKmReviews === false
    ? []
    : await refreshMissingKmReviewsForAttendance(
        client,
        attendance,
        visits,
        legRecalculation.travel_legs || [],
        {
          ...options,
          audit_label: 'canonical_fo_km_recalculation',
        },
      );
  const finalTravelLeg = (legRecalculation.travel_legs || []).find(
    (leg) => leg.type === 'last_checkout_to_end_day',
  ) || null;
  const finalReturnLeg = {
    km: Number.isFinite(Number(finalTravelLeg?.km))
      ? Number(Number(finalTravelLeg.km).toFixed(2))
      : null,
    calculated: finalTravelLeg?.status === 'calculated',
    includedInPayable: finalTravelLeg?.payable === true,
    provider: finalTravelLeg?.source || null,
    status: finalTravelLeg?.status || 'skipped',
    reason: finalTravelLeg?.fallback_reason || finalTravelLeg?.reason || null,
    site_visit_id: finalTravelLeg?.from_visit_id || null,
    site_name: finalTravelLeg?.from_site_name || null,
    origin: finalTravelLeg ? { latitude: finalTravelLeg.from_lat, longitude: finalTravelLeg.from_lng } : null,
    destination: finalTravelLeg ? { latitude: finalTravelLeg.to_lat, longitude: finalTravelLeg.to_lng } : null,
    origin_source: finalTravelLeg?.from_source || null,
  };
  const finalReturnLegKm = Number.isFinite(finalReturnLeg.km)
    ? Number(finalReturnLeg.km.toFixed(2))
    : 0;
  const finalReturnLegKmForMetadata = finalReturnLeg.calculated === true && Number.isFinite(finalReturnLeg.km)
    ? Number(finalReturnLeg.km.toFixed(2))
    : null;
  const reviewFlags = [];
  const visitsMissingRouteKm = visits.filter((visit) => {
    const routeKm = normalizeNumber(visit.route_km);
    return !Number.isFinite(routeKm) || routeKm <= 0;
  }).length;
  if (visitsMissingRouteKm > 0) reviewFlags.push('SITE_VISIT_ROUTE_KM_MISSING');
  if (storedRouteKm <= 0 && visits.length > 0 && finalReturnLegKm <= 0) reviewFlags.push('ROUTE_KM_ZERO_WITH_VISITS');
  if (finalReturnLeg.reason && finalReturnLegKm <= 0) {
    reviewFlags.push(`FINAL_RETURN_LEG_${finalReturnLeg.reason.toUpperCase()}`);
  }
  if (rows.length < 5) reviewFlags.push('LOW_GPS_LOG_COUNT');
  const ratePerKm = ratePerKmForTravelMode(attendance.travel_mode, attendance.rate_per_km);
  const travelPolicy = travelModeAllowsPayableKm(attendance);
  const fullDayGpsSourcing = null;
  const switchFallback = options.enableSwitchTimeFallback === true
    ? await temporarySwitchTimeFallback(client, attendance, points, options)
    : null;
  const canonicalRouteCalculation = calculateCanonicalRoutePayableKm({
    attendance,
    visits,
    finalReturnLeg,
    gpsTravelLegs: legRecalculation.travel_legs || [],
    ratePerKm,
    options,
  });
  for (const flag of canonicalRouteCalculation.reviewFlags) reviewFlags.push(flag);
  const calculatedPayableKm = canonicalRouteCalculation.routeBasedSelected
    ? canonicalRouteCalculation.calculatedPayableKm
    : Number((legRecalculation.total_route_km || 0).toFixed(2));
  const approvedMissingKm = await loadApprovedMissingKmSummary(client, attendance.id, options.missingKmReviewDecision);
  let approvedKm = calculatedPayableKm;
  if (
    switchFallback?.overridePayableKm &&
    (!canonicalRouteCalculation.routeBasedSelected || options.requireSwitchTimeFallback === true)
  ) {
    approvedKm = switchFallback.approvedKm;
  } else {
    approvedKm = Number((approvedKm + approvedMissingKm.approvedKm).toFixed(2));
  }
  let routeSyncStatus = canonicalRouteCalculation.routeBasedSelected
    ? 'gps_travel_leg_based'
    : legRecalculation.route_sync_status || (approvedKm > 0 ? 'travel_leg_based' : 'travel_leg_based_zero');
  if (
    switchFallback?.routeSyncStatus &&
    (!canonicalRouteCalculation.routeBasedSelected || options.requireSwitchTimeFallback === true)
  ) {
    routeSyncStatus = switchFallback.routeSyncStatus;
  } else if (!travelPolicy.payableKmAllowed) {
    reviewFlags.push('NON_PAYABLE_TRAVEL_MODE');
    routeSyncStatus = 'non_payable_travel_mode';
  } else if (approvedMissingKm.approvedKm > 0) {
    routeSyncStatus = 'canonical_with_approved_missing_km';
  }
  if (
    visits.length === 0 &&
    !canonicalRouteCalculation.routeBasedSelected &&
    switchFallback?.overridePayableKm !== true &&
    travelPolicy.payableKmAllowed &&
    Number(fullDayGpsSourcing?.eligible_km || 0) > 0
  ) {
    approvedKm = Number(Number(fullDayGpsSourcing.eligible_km).toFixed(2));
    routeSyncStatus = 'full_day_gps_sourcing';
    reviewFlags.push('FULL_DAY_NO_CHECKIN_GPS_PAYABLE');
    if (Number(fullDayGpsSourcing.gps_points_total || 0) < 10) {
      reviewFlags.push('LOW_GPS_LOG_COUNT');
    }
  } else if (visits.length === 0 && fullDayGpsSourcing?.warnings?.length) {
    for (const warning of fullDayGpsSourcing.warnings) reviewFlags.push(warning);
  }
  for (const flag of legRecalculation.review_flags || []) reviewFlags.push(flag);
  if (switchFallback?.metadata?.manual_review_required === true) {
    reviewFlags.push(switchFallback.reviewFlag || 'SWITCH_TIME_FALLBACK_MANUAL_REVIEW');
  }
  const petrolAmount = Number((
    (canonicalRouteCalculation.routeBasedSelected
      ? canonicalRouteCalculation.petrolAmount
      : Number((calculatedPayableKm * ratePerKm).toFixed(2))) +
    approvedMissingKm.approvedAmount
  ).toFixed(2));
  const filteredGpsKm = Number(calculation.acceptedKm.toFixed(2));
  const preSiteSourcingLeg = (legRecalculation.travel_legs || []).find((leg) => (
    leg.type === 'start_to_first_checkin' &&
    leg.status === 'calculated' &&
    (
      leg.source === 'PRE_SITE_GPS_SOURCING' ||
      (
        ['GPS_BASED', 'GPS_ROUTE_SUPPORTED'].includes(leg.source) &&
        (leg.review_flags || []).some((flag) => String(flag).includes('PRE_SITE_SOURCING'))
      )
    )
  ));
  const preSiteSourcingGpsUsed = Boolean(preSiteSourcingLeg);
  const gpsFallbackReview = buildGpsFallbackReviewCandidate({
    approvedKm,
    actualTravelKm,
    filteredGpsKm,
    validPoints: points.length,
    siteVisitsCount: visits.length,
    travelPolicy,
    routeSyncStatus,
    reviewFlags,
  });
  if (gpsFallbackReview.applicable) {
    reviewFlags.push('GPS_FALLBACK_REVIEW_REQUIRED');
  }
  log('FINAL_APPROVED_KM', {
    attendance_id: attendance.id,
    employee_code: attendance.employee_code || null,
    date: attendance.attendance_date || date || null,
    site_visit_route_km: storedRouteKm,
    final_return_leg_km: finalReturnLegKm,
    final_return_payable_km: canonicalRouteCalculation.routeBasedSelected
      ? canonicalRouteCalculation.finalReturnPayableKm
      : finalReturnLegKm,
    calculated_payable_km: calculatedPayableKm,
    travel_mode: travelPolicy.travelMode,
    payable_km_allowed: travelPolicy.payableKmAllowed,
    temporary_switch_time_km_fallback: switchFallback?.applicable === true,
    approved_km: approvedKm,
    approved_missing_km: approvedMissingKm.approvedKm,
    route_source: routeSyncStatus,
    gps_audit_km: actualTravelKm,
    filtered_gps_km: filteredGpsKm,
    accepted_gps_km: legRecalculation.accepted_gps_km || 0,
    valid_points: points.length,
    site_visit_count: visits.length,
    flags: [...new Set(reviewFlags)],
    failure_reason:
      gpsFallbackReview.reason ||
      finalReturnLeg.reason ||
      legRecalculation.review_flags?.join(',') ||
      null,
  });
  debugLog('FINAL LEG RESULT', {
    attendanceId: attendance.id,
    storedRouteKm,
    finalLegKm: finalReturnLegKm,
    finalReturnLegKm,
    provider: finalReturnLeg.provider || null,
    reason: finalReturnLeg.reason || null,
    calculatedPayableKm,
    travelMode: travelPolicy.travelMode,
    payableKmAllowed: travelPolicy.payableKmAllowed,
    approvedKm,
    petrolAmount,
    routeSyncStatus,
  });

  const switchFallbackMetadata = switchFallback?.metadata || {};
  const payableFinalReturnKm = canonicalRouteCalculation.routeBasedSelected
    ? canonicalRouteCalculation.finalReturnPayableKm
    : finalReturnLegKmForMetadata;
  const payableFinalReturnProvider = canonicalRouteCalculation.routeBasedSelected
    ? canonicalRouteCalculation.finalReturnPayableSource
    : finalReturnLeg.provider || null;
  const payableTravelLegAudit = canonicalRouteCalculation.routeBasedSelected
    ? canonicalRouteCalculation.auditTravelLegs
    : legRecalculation.travel_legs || [];
  const canonicalRouteSyncStatus = 'canonical_end_day_recalculation';
  const attendanceUpdate = {
    total_route_km: calculatedPayableKm,
    eligible_km: approvedKm,
    total_approved_km: approvedKm,
    petrol_amount: petrolAmount,
    travel_mode: travelPolicy.travelMode,
    payable_km_allowed: travelPolicy.payableKmAllowed,
    rate_per_km: ratePerKm,
    eligibility_status: reviewFlags.length ? [...new Set(reviewFlags)].join(',') : 'Approved',
    route_sync_status: canonicalRouteSyncStatus,
    metadata: {
      ...existingMetadata,
      final_return_leg_km: payableFinalReturnKm,
      final_return_leg_provider: payableFinalReturnProvider,
      final_return_leg_reason: canonicalRouteCalculation.routeBasedSelected
        ? canonicalRouteCalculation.finalReturnFallbackReason
        : finalReturnLeg.reason || null,
      final_return_leg_status: canonicalRouteCalculation.routeBasedSelected
        ? canonicalRouteCalculation.finalReturnIncluded
          ? canonicalRouteCalculation.finalReturnPayableSource === 'gps_quality_checked_fallback'
            ? 'calculated_gps_fallback'
            : 'calculated'
          : 'skipped'
        : finalReturnLeg.status || (finalReturnLegKm > 0 ? 'calculated' : 'skipped'),
      final_return_leg_from_site: finalReturnLeg.site_name || null,
      final_return_leg_from_visit_id: finalReturnLeg.site_visit_id || null,
      final_return_leg_origin_lat: finalReturnLeg.origin?.latitude ?? null,
      final_return_leg_origin_lng: finalReturnLeg.origin?.longitude ?? null,
      final_return_leg_origin_source: finalReturnLeg.origin_source || null,
      final_return_leg_destination_lat: finalReturnLeg.destination?.latitude ?? null,
      final_return_leg_destination_lng: finalReturnLeg.destination?.longitude ?? null,
      final_return_leg_destination_source: finalReturnLeg.destination ? 'attendance_end_location' : null,
      final_return_leg_calculated_at: new Date().toISOString(),
      final_return_leg_included_in_payable:
        canonicalRouteCalculation.routeBasedSelected
          ? canonicalRouteCalculation.finalReturnIncluded
          : finalReturnLeg.includedInPayable === true && travelPolicy.payableKmAllowed,
      final_return_google_km: canonicalRouteCalculation.finalReturnGoogleKm,
      final_return_gps_audit_km: canonicalRouteCalculation.finalReturnGpsAuditKm,
      final_return_source_comparison: canonicalRouteCalculation.finalReturnSourceComparison,
      final_return_fallback_reason: canonicalRouteCalculation.finalReturnFallbackReason,
      site_visit_route_km_sum: canonicalRouteCalculation.routeBasedSelected
        ? canonicalRouteCalculation.siteVisitRouteKm
        : storedRouteKm,
      site_visit_count: visits.length,
      calculated_payable_km_before_travel_mode_policy: calculatedPayableKm,
      calculated_payable_km: approvedKm,
      payable_km_formula: canonicalRouteCalculation.payableKmFormula || (
        routeSyncStatus === 'full_day_gps_sourcing'
          ? fullDayGpsSourcing?.payable_km_formula || 'cleaned_gps_plus_reconstructed_gaps'
          : existingMetadata.payable_km_formula || null
      ),
      gps_audit_km: actualTravelKm,
      gps_travel_leg_total: canonicalRouteCalculation.gpsTravelLegTotal,
      approved_adjustment_km: canonicalRouteCalculation.routeBasedSelected
        ? canonicalRouteCalculation.approvedAdjustmentKm
        : 0,
      approved_missing_km_total: approvedMissingKm.approvedKm,
      approved_missing_km_amount_total: approvedMissingKm.approvedAmount,
      approved_missing_km_review_count: approvedMissingKm.count,
      missing_km_review_results: missingKmReviewResults.map((item) => ({
        site_visit_id: item.review?.site_visit_id || item.site_visit_id || null,
        review_id: item.review?.id || null,
        action: item.action || item.status || null,
        status: item.review?.status || item.status || null,
        suggested_missing_km: item.review?.suggested_missing_km ?? null,
        reason: item.review?.reason_code || item.reason || null,
      })),
      total_approved_km_formula: 'canonical_travel_leg_payable_km_plus_approved_missing_km',
      approved_adjustment_included_in_payable: canonicalRouteCalculation.routeBasedSelected,
      approved_adjustments: canonicalRouteCalculation.adjustmentAudits || [],
      approved_adjustment_km_included: canonicalRouteCalculation.approvedAdjustmentKm,
      payable_km_source: routeSyncStatus,
      selected_km_source_reason: canonicalRouteCalculation.routeBasedSelected
        ? canonicalRouteCalculation.selectedKmSourceReason
        : routeSyncStatus === 'full_day_gps_sourcing'
          ? 'Full-day GPS movement accepted for sourcing / manpower follow-up without site check-ins'
          : preSiteSourcingGpsUsed
            ? 'GPS trail shows valid sourcing movement before first check-in'
            : legRecalculation.selected_km_source || routeSyncStatus,
      payable_km_source_reason: canonicalRouteCalculation.routeBasedSelected
        ? canonicalRouteCalculation.selectedKmSourceReason
        : routeSyncStatus === 'full_day_gps_sourcing'
        ? 'Full-day GPS movement accepted for sourcing / manpower follow-up without site check-ins'
        : preSiteSourcingGpsUsed
          ? 'GPS trail shows valid sourcing movement before first check-in'
          : legRecalculation.selected_km_source || routeSyncStatus,
      full_day_gps_sourcing_used: routeSyncStatus === 'full_day_gps_sourcing',
      full_day_gps_sourcing_km: routeSyncStatus === 'full_day_gps_sourcing' ? approvedKm : null,
      full_day_no_checkin_gps_payable: routeSyncStatus === 'full_day_gps_sourcing',
      full_day_gps_sourcing_result: fullDayGpsSourcing ? {
        skipped_reason: fullDayGpsSourcing.skipped_reason || null,
        manual_review_required: fullDayGpsSourcing.manual_review_required === true,
        gps_log_count: fullDayGpsSourcing.gps_points_total || 0,
        valid_gps_log_count: fullDayGpsSourcing.gps_points_used || 0,
        rejected_gps_log_count: fullDayGpsSourcing.gps_points_rejected || 0,
        raw_gps_km: fullDayGpsSourcing.raw_gps_km || 0,
        filtered_gps_km: fullDayGpsSourcing.filtered_gps_km || 0,
        accepted_gps_km: fullDayGpsSourcing.accepted_gps_km || 0,
        payable_km: fullDayGpsSourcing.eligible_km || 0,
        warnings: fullDayGpsSourcing.warnings || [],
      } : null,
      sourcing_gps_review_required:
        routeSyncStatus === 'full_day_gps_sourcing' &&
        (fullDayGpsSourcing?.warnings || []).length > 0,
      sourcing_gps_review_reason:
        routeSyncStatus === 'full_day_gps_sourcing' && (fullDayGpsSourcing?.warnings || []).length > 0
          ? (fullDayGpsSourcing.warnings || []).join(',')
          : null,
      accepted_gps_km: legRecalculation.accepted_gps_km || 0,
      rejected_gps_km: Number(Math.max(0, actualTravelKm - Number(calculation.acceptedKm || 0)).toFixed(2)),
      gps_log_count: rows.length,
      valid_gps_log_count: points.length,
      pre_site_sourcing_gps_used: preSiteSourcingGpsUsed,
      pre_site_sourcing_gps_km: preSiteSourcingGpsUsed ? Number(preSiteSourcingLeg.km || 0) : null,
      pre_site_direct_route_km: preSiteSourcingGpsUsed ? preSiteSourcingLeg.google_direct_route_km ?? null : null,
      pre_site_sourcing_reason: preSiteSourcingGpsUsed
        ? 'GPS trail shows valid sourcing movement before first check-in'
        : null,
      travel_legs: payableTravelLegAudit,
      travel_leg_recalculation_enabled: true,
      travel_leg_recalculated_at: new Date().toISOString(),
      travel_leg_selected_km_source: legRecalculation.selected_km_source || null,
      selected_km_source: legRecalculation.selected_km_source || null,
      travel_leg_payable_km: canonicalRouteCalculation.routeBasedSelected
        ? canonicalRouteCalculation.calculatedPayableKm
        : calculatedPayableKm,
      travel_leg_payable_role: canonicalRouteCalculation.routeBasedSelected
        ? 'canonical_payable_travel_windows'
        : 'payable',
      travel_leg_gps_log_count: legRecalculation.gps_log_count || 0,
      travel_leg_valid_points: legRecalculation.valid_points || 0,
      travel_leg_rejected_points: legRecalculation.rejected_points || 0,
      gps_fallback_review_required: gpsFallbackReview.applicable,
      fallback_gps_km: gpsFallbackReview.fallback_gps_km,
      suggested_review_km: gpsFallbackReview.suggested_review_km,
      gps_fallback_review_reason: gpsFallbackReview.reason,
      gps_fallback_review_flags: [...new Set(gpsFallbackReview.flags)],
      travel_mode: travelPolicy.travelMode,
      payable_km_allowed: travelPolicy.payableKmAllowed,
      recalculated_total_route_km: calculatedPayableKm,
      recalculated_total_approved_km: approvedKm,
      recalculated_petrol_amount: petrolAmount,
      canonical_recalculation_pending: false,
      km_recalculation_status: 'complete',
      ...switchFallbackMetadata,
      km_recalculated_at: new Date().toISOString(),
      checked_in_gps_excluded: true,
      gps_log_binding_source: legRecalculation.gps_log_binding_source,
      effective_end_source: legRecalculation.effective_end_source,
      effective_end_time: legRecalculation.effective_end_time,
      effective_end_latitude: legRecalculation.effective_end_coordinate?.latitude ?? null,
      effective_end_longitude: legRecalculation.effective_end_coordinate?.longitude ?? null,
      gps_points_total: legRecalculation.gps_log_count || 0,
      gps_points_used: legRecalculation.valid_points || 0,
      gps_points_rejected: legRecalculation.rejected_points || 0,
      reconstructed_gap_km: legRecalculation.reconstructed_gap_km || 0,
      google_fallback_km: legRecalculation.google_fallback_km || 0,
      haversine_fallback_km: legRecalculation.haversine_fallback_km || 0,
      final_return_leg_from: finalReturnLeg.origin
        ? {
            latitude: finalReturnLeg.origin.latitude,
            longitude: finalReturnLeg.origin.longitude,
            site_visit_id: finalReturnLeg.site_visit_id || null,
            site_name: finalReturnLeg.site_name || null,
            source: finalReturnLeg.origin_source || null,
          }
        : null,
      final_return_leg_to: finalReturnLeg.destination
        ? {
            latitude: finalReturnLeg.destination.latitude,
            longitude: finalReturnLeg.destination.longitude,
            attendance_id: attendance.id,
          }
        : null,
      final_return_leg_calculated: canonicalRouteCalculation.routeBasedSelected
        ? canonicalRouteCalculation.finalReturnIncluded
        : finalReturnLeg.calculated === true,
      final_return_leg_skip_reason: canonicalRouteCalculation.routeBasedSelected
        ? canonicalRouteCalculation.finalReturnIncluded
          ? null
          : canonicalRouteCalculation.finalReturnFallbackReason
        : finalReturnLegKm > 0
          ? null
          : finalReturnLeg.reason || null,
      final_return_leg_reused_existing: false,
      final_return_leg_updated_at: new Date().toISOString(),
    },
    updated_at: new Date().toISOString(),
  };
  const canonicalLegs = (legRecalculation.travel_legs || [])
    .filter((leg) => leg.status === 'calculated' && leg.from_time && leg.to_time)
    .map((leg, index) => {
      const canonicalLeg = {
        type: leg.type,
        persistedTravelLegId: leg.persisted_travel_leg_id || null,
        startedAt: leg.from_time,
        endedAt: leg.to_time,
        startLat: leg.from_lat,
        startLng: leg.from_lng,
        endLat: leg.to_lat,
        endLng: leg.to_lng,
        calculatedKm: Number(Number(leg.km || 0).toFixed(2)),
        acceptedGpsKm: Number(Number(leg.accepted_gps_km || 0).toFixed(2)),
        reconstructedGapKm: Number(Number(leg.reconstructed_gap_km || 0).toFixed(2)),
        directRouteKm: normalizeNumber(leg.google_direct_route_km),
        payableKm: Number(Number(leg.payable_km || 0).toFixed(2)),
        payableAmount: Number(Number(leg.payable_amount || 0).toFixed(2)),
        ratePerKm: Number(Number(leg.rate_per_km || 0).toFixed(2)),
        persistedRatePerKm: normalizeNumber(leg.persisted_rate_per_km),
        persistedPayableAmount: normalizeNumber(leg.persisted_payable_amount),
        travelMode: leg.travel_mode || travelPolicy.travelMode,
        payableKmAllowed: leg.payable_km_allowed === true,
        decision: leg.decision || (leg.payable ? KM_DECISION.ACCEPTED : KM_DECISION.REJECTED),
        riskFlags: [...new Set(leg.review_flags || [])].sort(),
        rejectedPointReasons: leg.rejected_point_reasons || {},
        gpsCoverageClassification: leg.gps_coverage_classification || null,
        source: leg.source || null,
        fromVisitId: leg.from_visit_id || null,
        toVisitId: leg.to_visit_id || null,
      };
      return {
        ...canonicalLeg,
        transportPolicyEvidence: buildTransportPolicyEvidenceForCanonicalLeg({
          leg: canonicalLeg,
          index,
          visits,
          corrections: appliedTravelCorrections,
          options,
        }),
      };
    });
  const canonicalCalculation = calculateCanonicalKmV2({
    legs: canonicalLegs,
    approvedMissingKm: approvedMissingKm.approvedKm,
    approvedMissingAmount: approvedMissingKm.approvedAmount,
    correctionLedger: appliedTravelCorrections,
  });
  canonicalCalculation.inputRowCount = rows.length;
  canonicalCalculation.acceptedPointCount = points.length;
  canonicalCalculation.sourceRowIds = rows.map((row) => row.id).filter(Boolean).sort();
  canonicalCalculation.directGoogleKm = Number(canonicalLegs.reduce(
    (sum, leg) => sum + Number(leg.directRouteKm || 0),
    0,
  ).toFixed(2));
  canonicalCalculation.modeRateSnapshot = canonicalLegs.map((leg) => ({
    startedAt: leg.startedAt,
    travelMode: leg.travelMode,
    ratePerKm: leg.ratePerKm,
    payableKmAllowed: leg.payableKmAllowed,
  }));
  canonicalCalculation.calculationReason = options.calculationReason || 'canonical_backend_recalculation';
  canonicalCalculation.attendanceMetadata = attendanceUpdate.metadata;
  canonicalCalculation.inputDigest = canonicalKmInputDigest({
    attendance: {
      id: attendance.id,
      startedAt: attendance.login_time || attendance.start_time || null,
      endedAt: attendance.logout_time || attendance.end_time || null,
      travelMode: attendance.travel_mode || null,
      ratePerKm: attendance.rate_per_km ?? null,
    },
    gps: rows.map((row) => ({
      id: row.id || null,
      latitude: row.latitude,
      longitude: row.longitude,
      accuracy: row.accuracy,
      capturedAt: row.captured_at || null,
      receivedAt: row.logged_at || row.created_at || null,
      mocked: row.is_mocked === true,
    })),
    visits: visits.map((visit) => ({
      id: visit.id,
      checkInAt: visit.check_in_at || null,
      checkOutAt: visit.check_out_at || null,
      routeKm: visit.route_km ?? null,
      travelMode: visit.travel_mode || null,
      updatedAt: visit.updated_at || null,
    })),
    canonicalLegs,
    approvedMissingKm: approvedMissingKm.approvedKm,
    approvedMissingAmount: approvedMissingKm.approvedAmount,
    appliedTravelCorrections: appliedTravelCorrections.map((correction) => ({
      id: correction.id || null,
      correctionKey: correction.correction_key || null,
      status: correction.status || null,
      appliedAt: correction.applied_at || null,
      appliedState: correction.applied_state || null,
    })),
    ...(options.missingKmReviewDecision ? { missingKmReviewDecision: {
      reviewId: options.missingKmReviewDecision.reviewId,
      expectedUpdatedAt: options.missingKmReviewDecision.expectedUpdatedAt,
      approvedKm: options.missingKmReviewDecision.update.approved_missing_km,
      approvedAmount: options.missingKmReviewDecision.update.approved_amount,
    } } : {}),
  });

  let liveStatusUpdated = false;
  let persistenceResult = null;
  if (!dryRun) {
    persistenceResult = await persistCanonicalKmV2(client, {
      attendanceId: attendance.id,
      expectedAttendanceUpdatedAt: attendance.updated_at,
      calculation: canonicalCalculation,
      sourceEntryPoint: options.sourceEntryPoint || payload.source_entry_point || 'backend_recalculation',
      actorSource: options.actor?.employee_code || options.actor || null,
      environment: options.environment || process.env,
      adminAuthorization: options.adminAuthorization || null,
    });
    log('FO_KM_ATTENDANCE_UPDATED', { attendance_id: attendance.id, actualTravelKm });

    if (attendance.attendance_date === indiaDateKey() && attendance.fo_user_id) {
      const { data: liveStatus, error: liveStatusLoadError } = await client
        .from('fo_live_status')
        .select('fo_user_id, attendance_id')
        .eq('fo_user_id', attendance.fo_user_id)
        .maybeSingle();
      if (liveStatusLoadError) throw liveStatusLoadError;
      if (liveStatus?.attendance_id === attendance.id) {
        const { error: liveStatusError } = await client
          .from('fo_live_status')
          .update({
            route_km_today: Number(persistenceResult?.payable_km ?? canonicalCalculation.payableKm),
            travel_mode: travelPolicy.travelMode,
            rate_per_km: ratePerKm,
            last_seen_at: new Date().toISOString(),
            source: 'backend_km_recalculation',
            sync_status: 'synced',
            updated_at: new Date().toISOString(),
          })
          .eq('fo_user_id', attendance.fo_user_id)
          .eq('attendance_id', attendance.id);
        if (liveStatusError) throw liveStatusError;
        liveStatusUpdated = true;
        log('FO_KM_LIVE_STATUS_UPDATED', { fo_user_id: attendance.fo_user_id, route_km_today: approvedKm });
      }
    }
  }

  const result = {
    ok: true,
    fo_user_id: attendance.fo_user_id,
    employee_code: attendance.employee_code,
    attendance_id: attendance.id,
    ...(options.prepareOnly === true ? {
      canonical_calculation: canonicalCalculation,
      expected_attendance_updated_at: attendance.updated_at,
    } : {}),
    old_total_route_km: normalizeNumber(attendance.total_route_km),
    old_petrol_amount: normalizeNumber(attendance.petrol_amount),
    actual_travel_km: actualTravelKm,
    approved_km: approvedKm,
    approved_missing_km: approvedMissingKm.approvedKm,
    new_total_route_km: calculatedPayableKm,
    new_total_approved_km: approvedKm,
    new_petrol_amount: petrolAmount,
    total_route_km: calculatedPayableKm,
    total_approved_km: approvedKm,
    petrol_amount: petrolAmount,
    gps_points_total: rows.length,
    gps_points_used: points.length,
    site_visits_count: visits.length,
    stored_route_km: storedRouteKm,
    stored_site_visit_route_km: storedRouteKm,
    final_return_leg_km: payableFinalReturnKm,
    final_return_leg_provider: payableFinalReturnProvider,
    final_return_leg_status: canonicalRouteCalculation.routeBasedSelected
      ? canonicalRouteCalculation.finalReturnIncluded
        ? canonicalRouteCalculation.finalReturnPayableSource === 'gps_quality_checked_fallback'
          ? 'calculated_gps_fallback'
          : 'calculated'
        : 'skipped'
      : finalReturnLeg.status || (finalReturnLegKm > 0 ? 'calculated' : 'skipped'),
    final_return_leg_reason: canonicalRouteCalculation.routeBasedSelected
      ? canonicalRouteCalculation.finalReturnFallbackReason
      : finalReturnLeg.reason || null,
    final_return_leg_calculated: canonicalRouteCalculation.routeBasedSelected
      ? canonicalRouteCalculation.finalReturnIncluded
      : finalReturnLeg.calculated,
    final_return_leg_reused_existing: false,
    final_return_leg_skip_reason: canonicalRouteCalculation.routeBasedSelected
      ? canonicalRouteCalculation.finalReturnIncluded
        ? null
        : canonicalRouteCalculation.finalReturnFallbackReason
      : finalReturnLegKm > 0
        ? null
        : finalReturnLeg.reason,
    final_return_leg_site_visit_id: finalReturnLeg.site_visit_id || existingMetadata.final_return_leg_from?.site_visit_id || null,
    backend_route_legs_calculated: finalReturnLeg.calculated ? 1 : 0,
    travel_leg_selected_km_source: legRecalculation.selected_km_source || null,
    travel_leg_count: legRecalculation.travel_legs?.filter((leg) => leg.status === 'calculated').length || 0,
    travel_leg_skipped_count: legRecalculation.travel_legs?.filter((leg) => leg.status === 'skipped').length || 0,
    travel_leg_gps_log_count: legRecalculation.gps_log_count || 0,
    travel_leg_valid_points: legRecalculation.valid_points || 0,
    travel_leg_rejected_points: legRecalculation.rejected_points || 0,
    travel_legs: payableTravelLegAudit,
    missing_km_reviews: missingKmReviewResults,
    gps_log_binding_source: legRecalculation.gps_log_binding_source,
    effective_end_source: legRecalculation.effective_end_source,
    effective_end_time: legRecalculation.effective_end_time,
    google_fallback_km: legRecalculation.google_fallback_km || 0,
    haversine_fallback_km: legRecalculation.haversine_fallback_km || 0,
    site_visits_missing_route_km: visitsMissingRouteKm,
    review_flags: [...new Set(reviewFlags)],
    route_sync_status: canonicalRouteSyncStatus,
    canonical_km_source: routeSyncStatus,
    payable_km_source: routeSyncStatus,
    payable_km_formula: canonicalRouteCalculation.payableKmFormula,
    site_visit_route_km_sum: canonicalRouteCalculation.routeBasedSelected
      ? canonicalRouteCalculation.siteVisitRouteKm
      : storedRouteKm,
    gps_audit_km: actualTravelKm,
    gps_travel_leg_total: canonicalRouteCalculation.gpsTravelLegTotal,
    approved_adjustment_km: canonicalRouteCalculation.routeBasedSelected
      ? canonicalRouteCalculation.approvedAdjustmentKm
      : 0,
    approved_adjustments: canonicalRouteCalculation.adjustmentAudits || [],
    calculated_payable_km: approvedKm,
    gps_fallback_review_required: gpsFallbackReview.applicable,
    fallback_gps_km: gpsFallbackReview.fallback_gps_km,
    suggested_review_km: gpsFallbackReview.suggested_review_km,
    gps_fallback_review_reason: gpsFallbackReview.reason,
    temporary_switch_time_km_fallback: switchFallback?.metadata?.temporary_switch_time_km_fallback === true,
    switch_time_fallback_direction: switchFallback?.metadata?.switch_time_fallback_direction || null,
    switch_time_payable_km: switchFallback?.metadata?.switch_time_payable_km ?? null,
    manual_review_required: switchFallback?.metadata?.manual_review_required === true,
    manual_review_reason: switchFallback?.metadata?.manual_review_reason || null,
    segments_accepted: calculation.segmentsAccepted,
    segments_reconstructed: calculation.segmentsReconstructed,
    segments_rejected: calculation.segmentsRejected,
    confidence: confidenceFor({
      usedPoints: points.length,
      totalPoints: rows.length,
      segmentsRejected: calculation.segmentsRejected,
      segmentsReconstructed: calculation.segmentsReconstructed,
    }),
    accepted_gps_km: Number(calculation.acceptedKm.toFixed(2)),
    reconstructed_gap_km: Number(calculation.reconstructedKm.toFixed(2)),
    calculation_version: canonicalCalculation.calculationVersion,
    input_digest: canonicalCalculation.inputDigest,
    decision: canonicalCalculation.decision,
    risk_flags: canonicalCalculation.riskFlags,
    rejected_point_reasons: canonicalCalculation.rejectedPointReasons,
    calculation_run_id: persistenceResult?.calculation_run_id || null,
    persistence_idempotent_replay: persistenceResult?.idempotent_replay === true,
    dry_run: dryRun,
    live_status_updated: liveStatusUpdated,
    updated: !dryRun,
    skipped: !canonicalRouteCalculation.routeBasedSelected,
    skip_reason: canonicalRouteCalculation.routeBasedSelected
      ? null
      : legRecalculation.review_flags?.join(',') || 'no_eligible_travel_window',
  };
  log('FO_KM_RECALC_SUMMARY', {
    attendance_id: attendance.id,
    employee_code: attendance.employee_code || null,
    date: attendance.attendance_date || date || null,
    route_source: routeSyncStatus,
    gps_audit_km: actualTravelKm,
    filtered_gps_km: filteredGpsKm,
    accepted_gps_km: Number(calculation.acceptedKm.toFixed(2)),
    payable_km: approvedKm,
    site_visit_count: visits.length,
    source: routeSyncStatus === 'full_day_gps_sourcing'
      ? 'full_day_gps_sourcing'
      : preSiteSourcingGpsUsed
        ? 'pre_site_sourcing_gps'
        : routeSyncStatus,
    flags: result.review_flags,
    failure_reason:
      gpsFallbackReview.reason ||
      finalReturnLeg.reason ||
      legRecalculation.review_flags?.join(',') ||
      null,
    suggested_review_km: gpsFallbackReview.suggested_review_km,
  });
  log('FO_KM_RECALC_COMPLETED', result);
  return result;
}

function finalLegBoundaryMatches(snapshot, expectedLeg) {
  if (!snapshot || !expectedLeg) return false;
  const startedAt = parseValidDate(snapshot.started_at);
  const expectedStart = parseValidDate(expectedLeg.fromTime);
  if (!startedAt || !expectedStart) return false;
  if (Math.abs(startedAt.getTime() - expectedStart.getTime()) > PERSISTED_LEG_BOUNDARY_TOLERANCE_MS) return false;
  const snapshotFrom = coordinateFrom(snapshot, ['start_lat'], ['start_lng']);
  if (!coordinatesMatch(snapshotFrom, expectedLeg.from)) return false;
  const snapshotEnd = coordinateFrom(snapshot, ['end_lat'], ['end_lng']);
  const expectedEnd = expectedLeg.to;
  if (snapshotEnd && expectedEnd && !coordinatesMatch(snapshotEnd, expectedEnd)) return false;
  const endedAt = parseValidDate(snapshot.ended_at);
  const expectedEndTime = parseValidDate(expectedLeg.toTime);
  return !endedAt || !expectedEndTime || Math.abs(endedAt.getTime() - expectedEndTime.getTime()) <= PERSISTED_LEG_BOUNDARY_TOLERANCE_MS;
}

export function previousFinalLegContribution(snapshot, metadata = {}) {
  const persisted = normalizeNumber(snapshot?.calculated_km);
  if (Number.isFinite(persisted) && persisted >= 0) return Number(persisted.toFixed(2));
  const stored = normalizeNumber(metadata?.final_return_leg_km);
  return Number.isFinite(stored) && stored >= 0 ? Number(stored.toFixed(2)) : 0;
}

function roundMoney(value) {
  return Number(Number(value || 0).toFixed(2));
}

export async function reconcileFinalLegOnly(serviceRoleClient, payload = {}, options = {}) {
  const client = requireServiceRoleClient(serviceRoleClient);
  const attendance = await findAttendance(client, {
    attendance_id: payload.attendance_id || payload.id || null,
    fo_user_id: payload.attendance_id || payload.id ? null : payload.fo_user_id || null,
    employee_code: payload.attendance_id || payload.id ? null : payload.employee_code || null,
    date: payload.date || payload.attendance_date || null,
  });
  const dryRun = payload.dry_run !== false && payload.dryRun !== false && options.persist !== true;
  if (isProtectedSharedTravelNonPayableAttendance(attendance)) {
    return protectedSharedTravelResult(attendance, dryRun);
  }
  const effectiveFrom = String(
    options.forwardFinalLegEffectiveFrom || process.env.END_DAY_KM_AUTO_RECALC_EFFECTIVE_FROM || '2026-10-16',
  ).slice(0, 10);
  if (!dryRun && String(attendance.attendance_date || '').slice(0, 10) < effectiveFrom) {
    return {
      ok: true,
      skipped: true,
      skip_reason: 'FORWARD_FINAL_LEG_BEFORE_EFFECTIVE_DATE',
      status: 'protected_historical',
      attendance_id: attendance.id,
      employee_code: attendance.employee_code,
      dry_run: dryRun,
      updated: false,
    };
  }
  const graceMinutes = Math.max(1, Math.min(60, Number(
    options.endDayGpsSyncGraceMinutes || process.env.END_DAY_KM_AUTO_RECALC_GRACE_MINUTES || 5,
  ) || 5));
  const logoutTime = parseValidDate(attendance.logout_time);
  if (!dryRun && options.enforceEndDayGpsSyncGrace !== false && logoutTime &&
      Date.now() - logoutTime.getTime() < graceMinutes * 60 * 1000) {
    return {
      ok: true,
      skipped: true,
      skip_reason: 'END_DAY_GPS_SYNC_GRACE_PENDING',
      status: 'pending',
      attendance_id: attendance.id,
      employee_code: attendance.employee_code,
      retry_after_seconds: Math.ceil((graceMinutes * 60 * 1000 - (Date.now() - logoutTime.getTime())) / 1000),
      dry_run: false,
      updated: false,
    };
  }
  const visits = await loadSiteVisits(client, attendance);
  let effectiveEnd = await resolveEffectiveAttendanceEnd(client, attendance, { includeEvidence: true });
  if (dryRun) effectiveEnd = await recoverFinalLegEndpoints(client, attendance, visits, effectiveEnd);
  const snapshots = await loadPersistedTravelLegSnapshots(client, attendance);
  const expectedFinal = buildCompletedTravelLegs(attendance, visits, effectiveEnd)
    .find((leg) => leg.type === 'last_checkout_to_end_day');
  const matching = snapshots.filter((snapshot) => finalLegBoundaryMatches(snapshot, expectedFinal));
  const activeMatch = matching.find((snapshot) => snapshot.status === 'active' || !snapshot.ended_at);
  const oldTotal = normalizeNumber(attendance.total_route_km) || 0;
  const metadata = safeAttendanceMetadata(attendance);

  if (activeMatch) {
    return {
      ok: true,
      skipped: true,
      skip_reason: 'FINAL_LEG_CLOSURE_PENDING',
      status: 'skipped',
      attendance_id: attendance.id,
      employee_code: attendance.employee_code,
      old_total_route_km: roundMoney(oldTotal),
      new_total_route_km: roundMoney(oldTotal),
      final_leg_action: 'skipped',
      final_leg_status: 'closure_pending',
      final_leg_id: activeMatch.id || null,
      final_leg_review_flags: ['FINAL_LEG_CLOSURE_PENDING'],
    };
  }
  if (!expectedFinal || !expectedFinal.fromTime || !expectedFinal.toTime || !expectedFinal.from || !expectedFinal.to) {
    return {
      ok: true,
      skipped: true,
      skip_reason: !expectedFinal ? 'FINAL_LEG_NO_COMPLETED_SITE_VISIT' : 'FINAL_LEG_MISSING_ANCHORS',
      status: 'skipped',
      attendance_id: attendance.id,
      employee_code: attendance.employee_code,
      old_total_route_km: roundMoney(oldTotal),
      new_total_route_km: roundMoney(oldTotal),
      final_leg_action: 'skipped',
      final_leg_status: 'insufficient_evidence',
      final_leg_classification: 'insufficient_evidence',
      endpoint_evidence: effectiveEnd.endpointEvidence || null,
      final_leg_id: matching[0]?.id || null,
    };
  }

  const persisted = matching.find((snapshot) => snapshot.status !== 'cancelled') || null;
  const calculation = await calculateTravelLegKm({
    client,
    attendance,
    fromTime: expectedFinal.fromTime,
    toTime: expectedFinal.toTime,
    fromLat: expectedFinal.from.latitude,
    fromLng: expectedFinal.from.longitude,
    toLat: expectedFinal.to.latitude,
    toLng: expectedFinal.to.longitude,
    employeeCode: attendance.employee_code || attendance.fo_user_id,
    attendanceId: attendance.id,
    legType: 'last_checkout_to_end_day',
    options,
  });
  const calculatedKm = roundMoney(calculation.legKm);
  if (calculation.legSource === 'SKIPPED' || calculatedKm < MIN_MEANINGFUL_FINAL_RETURN_LEG_KM) {
    return {
      ok: true,
      skipped: true,
      skip_reason: calculation.fallbackReason || 'FINAL_LEG_IMMATERIAL_MOVEMENT',
      status: 'skipped',
      attendance_id: attendance.id,
      employee_code: attendance.employee_code,
      old_total_route_km: roundMoney(oldTotal),
      new_total_route_km: roundMoney(oldTotal),
      final_leg_action: 'skipped',
      final_leg_status: 'skipped',
      final_leg_id: persisted?.id || null,
      final_return_leg_km: calculatedKm,
      provider: calculation.legSource,
      review_flags: calculation.reviewFlags || [],
    };
  }

  const travelMode = normalizeTravelMode(persisted?.travel_mode || attendance.travel_mode);
  const policy = travelModeAllowsPayableKm({
    travel_mode: travelMode,
    payable_km_allowed: persisted?.payable_km_allowed ?? attendance.payable_km_allowed,
    metadata: {},
  });
  const rate = normalizeNumber(persisted?.rate_per_km) || ratePerKmForTravelMode(travelMode, attendance.rate_per_km);
  const payableKm = calculation.payable === true && policy.payableKmAllowed ? calculatedKm : 0;
  const payableAmount = roundMoney(payableKm * rate);
  const previousCalculatedKm = previousFinalLegContribution(persisted, metadata);
  const previousPayableKm = normalizeNumber(persisted?.payable_km) ?? 0;
  const previousPayableAmount = normalizeNumber(persisted?.payable_amount ?? persisted?.fare_amount)
    ?? roundMoney(previousPayableKm * rate);
  const calculatedDelta = roundMoney(calculatedKm - previousCalculatedKm);
  const payableDelta = roundMoney(payableKm - previousPayableKm);
  const amountDelta = roundMoney(payableAmount - previousPayableAmount);
  const reviewFlags = [...new Set(calculation.reviewFlags || [])];
  const now = new Date().toISOString();
  const finalLegValues = {
    attendance_id: attendance.id,
    employee_code: attendance.employee_code || null,
    fo_user_id: attendance.fo_user_id || null,
    travel_mode: travelMode || null,
    payable_km_allowed: policy.payableKmAllowed,
    started_at: expectedFinal.fromTime.toISOString(),
    ended_at: expectedFinal.toTime.toISOString(),
    start_lat: expectedFinal.from.latitude,
    start_lng: expectedFinal.from.longitude,
    end_lat: expectedFinal.to.latitude,
    end_lng: expectedFinal.to.longitude,
    calculated_km: calculatedKm,
    payable_km: payableKm,
    payable_amount: payableAmount,
    fare_amount: payableAmount,
    status: 'completed',
    rate_per_km: rate,
    updated_at: now,
  };
  const nextMetadata = {
    ...metadata,
    final_return_leg_km: calculatedKm,
    final_return_leg_calculated_km: calculatedKm,
    final_return_leg_provider: calculation.legSource,
    final_return_leg_status: payableKm > 0 ? 'calculated' : 'review_required',
    final_return_leg_reason: calculation.fallbackReason || null,
    final_return_leg_review_flags: reviewFlags,
    final_return_leg_from_site: expectedFinal.fromSiteName || null,
    final_return_leg_from_visit_id: expectedFinal.fromVisitId || null,
    final_return_leg_origin_lat: expectedFinal.from.latitude,
    final_return_leg_origin_lng: expectedFinal.from.longitude,
    final_return_leg_destination_lat: expectedFinal.to.latitude,
    final_return_leg_destination_lng: expectedFinal.to.longitude,
    final_return_leg_calculated_at: now,
    final_return_leg_included_in_payable: payableKm > 0,
    final_return_leg_only_reconciliation: true,
  };
  const attendanceUpdate = {
    total_route_km: roundMoney(Math.max(0, oldTotal + calculatedDelta)),
    eligible_km: roundMoney(Math.max(0, (normalizeNumber(attendance.eligible_km) || 0) + payableDelta)),
    total_approved_km: roundMoney(Math.max(0, (normalizeNumber(attendance.total_approved_km) || 0) + payableDelta)),
    petrol_amount: roundMoney(Math.max(0, (normalizeNumber(attendance.petrol_amount) || 0) + amountDelta)),
    metadata: nextMetadata,
    updated_at: now,
  };
  const action = persisted ? 'update' : 'insert';
  let finalLegId = persisted?.id || null;
  if (!dryRun) {
    if (
      !['GPS_BASED', 'GPS_ROUTE_SUPPORTED', 'GOOGLE_ROUTE_FALLBACK'].includes(calculation.legSource) ||
      ![KM_DECISION.ACCEPTED, KM_DECISION.ACCEPTED_WITH_WARNING].includes(calculation.decision)
    ) {
      return {
        ok: true,
        skipped: true,
        skip_reason: 'FORWARD_FINAL_LEG_RELIABLE_EVIDENCE_PENDING',
        status: 'pending_review',
        attendance_id: attendance.id,
        employee_code: attendance.employee_code,
        final_leg_id: finalLegId,
        final_return_leg_km: calculatedKm,
        source: calculation.legSource,
        review_flags: reviewFlags,
        dry_run: false,
        updated: false,
      };
    }
    const finalLeg = {
      type: 'last_checkout_to_end_day',
      startedAt: expectedFinal.fromTime.toISOString(),
      endedAt: expectedFinal.toTime.toISOString(),
      startLat: expectedFinal.from.latitude,
      startLng: expectedFinal.from.longitude,
      endLat: expectedFinal.to.latitude,
      endLng: expectedFinal.to.longitude,
      calculatedKm,
      payableKm,
      ratePerKm: rate,
      payableAmount,
      travelMode,
      source: calculation.legSource,
      decision: calculation.decision || (calculation.payable === true
        ? KM_DECISION.ACCEPTED
        : KM_DECISION.ACCEPTED_WITH_WARNING),
    };
    const forwardCalculation = {
      calculationVersion: KM_ENGINE_VERSION,
      inputRowCount: calculation.gpsLogCount || 0,
      acceptedPointCount: calculation.validPoints || 0,
      rejectedPointReasons: calculation.rejectionReasonCounts || {},
      acceptedGpsKm: Number(Number(calculation.acceptedGpsKm || 0).toFixed(2)),
      reconstructedGapKm: Number(Number(calculation.reconstructedGapKm || 0).toFixed(2)),
      directGoogleKm: normalizeNumber(calculation.googleDirectRouteKm),
      riskFlags: reviewFlags,
      decision: finalLeg.decision,
      sourceRowIds: calculation.sourceRowIds || [],
      finalLeg,
      before: {
        totalRouteKm: roundMoney(attendance.total_route_km),
        eligibleKm: roundMoney(attendance.eligible_km),
        totalApprovedKm: roundMoney(attendance.total_approved_km),
        petrolAmount: roundMoney(attendance.petrol_amount),
      },
    };
    forwardCalculation.inputDigest = canonicalKmInputDigest(forwardCalculation);
    const sourceEntryPoint = options.sourceEntryPoint || payload.source_entry_point || 'forward_final_leg_retry';
    const persistence = await persistForwardFinalLeg(client, {
      attendanceId: attendance.id,
      expectedAttendanceUpdatedAt: attendance.updated_at,
      calculation: forwardCalculation,
      sourceEntryPoint,
      actorSource: options.actor?.employee_code || options.actor || null,
    });
    finalLegId = persistence?.final_leg_id || finalLegId;
    return {
      ok: true,
      skipped: false,
      status: 'updated',
      attendance_id: attendance.id,
      employee_code: attendance.employee_code,
      old_total_route_km: roundMoney(persistence?.old_total_route_km ?? oldTotal),
      new_total_route_km: roundMoney(persistence?.total_route_km),
      total_route_km: roundMoney(persistence?.total_route_km),
      total_approved_km: roundMoney(persistence?.total_approved_km ?? persistence?.payable_km),
      petrol_amount: roundMoney(persistence?.reimbursement),
      final_leg_id: finalLegId,
      final_leg_action: persistence?.idempotent_replay === true ? 'idempotent_replay' : action,
      final_leg_status: 'calculated',
      previous_final_leg_km: previousCalculatedKm,
      final_return_leg_km: calculatedKm,
      final_leg_delta_km: calculatedDelta,
      previous_payable_km: previousPayableKm,
      proposed_payable_km: payableKm,
      proposed_payable_amount: payableAmount,
      source: calculation.legSource,
      provider: calculation.legSource,
      reason: calculation.fallbackReason || null,
      review_flags: reviewFlags,
      final_leg_gps_log_count: calculation.gpsLogCount || 0,
      final_leg_valid_points: calculation.validPoints || 0,
      route_sync_status: persistence?.route_sync_status || 'canonical_v2_persisted',
      calculation_run_id: persistence?.calculation_run_id || null,
      input_digest: forwardCalculation.inputDigest,
      persistence_idempotent_replay: persistence?.idempotent_replay === true,
      dry_run: false,
      updated: true,
    };
  }
  return {
    ok: true,
    skipped: false,
    status: dryRun ? 'preview' : 'updated',
    attendance_id: attendance.id,
    employee_code: attendance.employee_code,
    old_total_route_km: roundMoney(oldTotal),
    new_total_route_km: attendanceUpdate.total_route_km,
    final_leg_id: finalLegId,
    final_leg_action: action,
    final_leg_classification: previousCalculatedKm > 0 ? 'already_included' : calculation.payable === true ? 'calculated' : 'review_required',
    final_leg_status: payableKm > 0 ? 'calculated' : 'review_required',
    final_leg_evidence: { from: expectedFinal.from, to: expectedFinal.to,
      endpoint_evidence: expectedFinal.endpointEvidence || null,
      requires_endpoint_review: effectiveEnd.recoveredFinalEndpoints === true,
      origin_comparison: dryRun && options.includeOriginComparison === true
        ? await finalLegOriginComparison(visits, expectedFinal, calculatedKm, options) : null,
      checkout_eligibility: finalLegCheckoutEligibility(visits, expectedFinal),
      from_time: expectedFinal.fromTime.toISOString(), to_time: expectedFinal.toTime.toISOString(),
      gps_log_count: calculation.gpsLogCount, valid_points: calculation.validPoints,
      rejected_point_reasons: calculation.rejectionReasonCounts || {},
      filtered_gps_km: calculation.filteredGpsKm, decision: calculation.decision },
    previous_final_leg_km: previousCalculatedKm,
    final_return_leg_km: calculatedKm,
    final_leg_delta_km: calculatedDelta,
    previous_payable_km: previousPayableKm,
    proposed_payable_km: payableKm,
    proposed_payable_amount: payableAmount,
    source: calculation.legSource,
    provider: calculation.legSource,
    reason: calculation.fallbackReason || null,
    review_flags: reviewFlags,
    final_leg_gps_log_count: calculation.gpsLogCount || 0,
    final_leg_valid_points: calculation.validPoints || 0,
    dry_run: dryRun,
  };
}

function checkoutExceptionRequiresReview(visit) {
  const metadata = safeVisitMetadata(visit);
  const distance = normalizeNumber(
    visit?.checkout_distance_meters ??
      metadata.checkout_distance_meters ??
      metadata.checkout_distance_from_site_meters ??
      metadata.distance_from_site_meters,
  );
  return Number.isFinite(distance) && distance > DELAYED_CHECKOUT_REVIEW_THRESHOLD_METERS;
}

function missingKmOriginForVisit(visit) {
  const checkIn = visitCheckInCoordinate(visit);
  if (checkIn) return { ...checkIn, source: 'check_in_coordinate' };
  const site = coordinateFrom(visit, ['destination_lat', 'origin_lat'], ['destination_lng', 'origin_lng']);
  return site ? { ...site, source: 'site_coordinate' } : null;
}

function missingKmDestinationForVisit(visit) {
  const checkout = visitCheckOutCoordinate(visit);
  return checkout ? { ...checkout, source: 'checkout_coordinate' } : null;
}

function windowsOverlap(startA, endA, startB, endB) {
  const a1 = parseValidDate(startA);
  const a2 = parseValidDate(endA);
  const b1 = parseValidDate(startB);
  const b2 = parseValidDate(endB);
  return Boolean(a1 && a2 && b1 && b2 && a1 < b2 && b1 < a2);
}

function canonicalLegOverlapEvidence(windowStart, windowEnd, travelLegs = []) {
  const overlappingLegs = travelLegs.filter((leg) => {
    const status = String(leg?.status || '').trim().toLowerCase();
    return ['calculated', 'completed'].includes(status) && windowsOverlap(
      windowStart,
      windowEnd,
      leg.from_time || leg.started_at,
      leg.to_time || leg.ended_at,
    );
  });
  const alreadyIncludedKm = Number(overlappingLegs.reduce(
    (sum, leg) => sum + Math.max(0, normalizeNumber(leg.payable_km) || 0),
    0,
  ).toFixed(2));
  return {
    overlaps: overlappingLegs.length > 0,
    alreadyIncludedKm,
    legIds: overlappingLegs.map((leg) => leg.id).filter(Boolean),
  };
}

function checkoutReviewBaselineAmbiguous(attendance, overlapEvidence = {}) {
  if (overlapEvidence.overlaps) return false;
  const storedRouteKm = normalizeNumber(attendance?.total_route_km);
  return Boolean(Number.isFinite(storedRouteKm) && storedRouteKm > 0);
}

export function calculateIncrementalMissingKm(detectedKm, overlapEvidence = {}) {
  const detected = Math.max(0, normalizeNumber(detectedKm) || 0);
  const included = Math.max(0, normalizeNumber(overlapEvidence.alreadyIncludedKm) || 0);
  return {
    detectedMissingKm: Number(detected.toFixed(2)),
    alreadyIncludedKm: Number(Math.min(detected, included).toFixed(2)),
    approvalMissingKm: Number(Math.max(0, detected - included).toFixed(2)),
  };
}

function missingKmReviewPayloadFromCalculation({
  attendance,
  visit,
  origin,
  destination,
  windowStart,
  windowEnd,
  rows = [],
  calculation = {},
  googleKm = null,
  straightLineKm = null,
  overlapEvidence = {},
  options = {},
}) {
  const points = cleanGpsLogs(rows, attendance);
  const rawGpsKm = Number(calculateRawGpsKm(points).toFixed(2));
  const filteredGpsKm = Number(Number(calculation.actualTravelKm || 0).toFixed(2));
  const acceptedKm = Number(Number(calculation.acceptedKm || 0).toFixed(2));
  const reconstructedKm = Number(Number(calculation.reconstructedKm || 0).toFixed(2));
  const validRatio = rows.length > 0 ? points.length / rows.length : 0;
  const gpsUsable =
    rows.length >= MIN_WINDOW_RAW_GPS_ROWS &&
    points.length >= MIN_WINDOW_VALID_GPS_POINTS &&
    validRatio >= MIN_WINDOW_VALID_GPS_RATIO &&
    filteredGpsKm > 0;
  let detectedMissingKm = 0;
  let calculationSource = 'no_reliable_route_evidence';
  let evidenceQuality = 'manual_review_required';
  const reasonCodes = [];

  if (overlapEvidence.overlaps) reasonCodes.push('CHECKOUT_WINDOW_OVERLAPS_CANONICAL_TRAVEL_LEG');
  if (checkoutExceptionRequiresReview(visit)) reasonCodes.push('CHECKOUT_AWAY_FROM_SITE');
  if (rows.length < MIN_WINDOW_RAW_GPS_ROWS) reasonCodes.push('CHECKOUT_GPS_INCOMPLETE');

  if (gpsUsable) {
    detectedMissingKm = filteredGpsKm;
    calculationSource = reconstructedKm > 0 ? 'gps_reconstructed_path' : 'gps_path';
    evidenceQuality = reconstructedKm > 0 ? 'medium' : 'high';
  } else if (Number.isFinite(googleKm) && googleKm > 0) {
    detectedMissingKm = Number(googleKm.toFixed(2));
    calculationSource = 'google_route';
    evidenceQuality = 'medium';
    reasonCodes.push('CHECKOUT_GOOGLE_FALLBACK');
  } else {
    calculationSource = Number.isFinite(straightLineKm) && straightLineKm > 0
      ? 'straight_line_supporting_evidence'
      : 'no_reliable_route_evidence';
    evidenceQuality = 'manual_review_required';
    reasonCodes.push('CHECKOUT_NO_RELIABLE_EVIDENCE');
  }

  const incremental = calculateIncrementalMissingKm(detectedMissingKm, overlapEvidence);
  const overlapIsAuditable = !overlapEvidence.baselineAmbiguous && (
    !overlapEvidence.overlaps || overlapEvidence.legIds?.length > 0
  );
  const suggestedMissingKm = overlapIsAuditable ? incremental.approvalMissingKm : 0;
  if (incremental.alreadyIncludedKm > 0) reasonCodes.push('PAYABLE_KM_ALREADY_INCLUDED_IN_OVERLAPPING_LEG');
  if (suggestedMissingKm <= 0 && incremental.detectedMissingKm > 0) {
    reasonCodes.push('NO_INCREMENTAL_MISSING_KM');
  }
  if (overlapEvidence.baselineAmbiguous) reasonCodes.push('ALREADY_INCLUDED_KM_CANNOT_BE_DETERMINED');

  const ratePerKm = ratePerKmForTravelMode(visit?.travel_mode || attendance?.travel_mode, attendance?.rate_per_km);
  const roundedSuggestedKm = Number(Number(suggestedMissingKm || 0).toFixed(2));
  return {
    attendance_id: attendance.id,
    site_visit_id: visit.id,
    employee_code: visit.employee_code || attendance.employee_code || attendance.fo_user_id,
    review_type: MISSING_KM_REVIEW_TYPE,
    window_start_time: isoOrNull(windowStart),
    window_end_time: isoOrNull(windowEnd),
    origin_latitude: origin?.latitude ?? null,
    origin_longitude: origin?.longitude ?? null,
    destination_latitude: destination?.latitude ?? null,
    destination_longitude: destination?.longitude ?? null,
    checkout_distance_meters: normalizeNumber(visit.checkout_distance_meters ?? safeVisitMetadata(visit).checkout_distance_meters),
    raw_gps_km: rawGpsKm,
    filtered_gps_km: filteredGpsKm,
    google_route_km: Number.isFinite(googleKm) ? Number(googleKm.toFixed(2)) : null,
    straight_line_km: Number.isFinite(straightLineKm) ? Number(straightLineKm.toFixed(2)) : null,
    suggested_missing_km: roundedSuggestedKm,
    rate_per_km: ratePerKm,
    suggested_amount: Number((roundedSuggestedKm * ratePerKm).toFixed(2)),
    calculation_source: calculationSource,
    evidence_quality: evidenceQuality,
    status: overlapIsAuditable ? 'pending' : 'clarification_required',
    reason_code: [...new Set(reasonCodes)].join(',') || 'CHECKOUT_DISTANCE_REVIEW_REQUIRED',
    metadata: {
      origin_source: origin?.source || null,
      destination_source: destination?.source || null,
      gps_log_count: rows.length,
      valid_gps_count: points.length,
      valid_gps_ratio: Number(validRatio.toFixed(4)),
      accepted_gps_km: acceptedKm,
      reconstructed_gap_km: reconstructedKm,
      overlap_with_canonical_travel_leg: Boolean(overlapEvidence.overlaps),
      overlapping_travel_leg_ids: overlapEvidence.legIds || [],
      detected_missing_km: incremental.detectedMissingKm,
      already_included_km: overlapIsAuditable ? incremental.alreadyIncludedKm : null,
      approval_missing_km: suggestedMissingKm,
      incremental_formula: 'max(0, detected_missing_km - already_included_km)',
      incremental_determination: overlapIsAuditable ? 'defensible' : 'requires_review',
      calculated_at: new Date().toISOString(),
      ...(options.audit_label ? { audit_label: options.audit_label } : {}),
    },
  };
}

async function writeMissingKmReviewSummaryToVisit(client, visitId, review, existingMetadata = {}) {
  const nextMetadata = {
    ...existingMetadata,
    requires_checkout_review: true,
    checkout_exception_type: existingMetadata.checkout_exception_type || 'delayed_far_checkout',
    checkout_review_status: review.status,
    checkout_review_id: review.id || existingMetadata.checkout_review_id || null,
    missing_checkout_review_id: review.id || existingMetadata.missing_checkout_review_id || null,
    suggested_missing_checkout_km: normalizeNumber(review.suggested_missing_km) || 0,
    suggested_missing_checkout_amount: normalizeNumber(review.suggested_amount) || 0,
    suggested_missing_checkout_source: review.calculation_source || null,
    suggested_missing_checkout_evidence_quality: review.evidence_quality || null,
    suggested_missing_checkout_reason_code: review.reason_code || null,
    detected_missing_checkout_km: normalizeNumber(review.metadata?.detected_missing_km),
    already_included_checkout_km: normalizeNumber(review.metadata?.already_included_km),
    incremental_missing_km_determination: review.metadata?.incremental_determination || null,
    suggested_missing_checkout_calculated_at: review.updated_at || review.created_at || new Date().toISOString(),
    suggested_missing_checkout_origin: {
      latitude: normalizeNumber(review.origin_latitude),
      longitude: normalizeNumber(review.origin_longitude),
    },
    suggested_missing_checkout_destination: {
      latitude: normalizeNumber(review.destination_latitude),
      longitude: normalizeNumber(review.destination_longitude),
    },
    missing_checkout_window_start_time: review.window_start_time || null,
    missing_checkout_window_end_time: review.window_end_time || null,
    raw_missing_checkout_gps_km: normalizeNumber(review.raw_gps_km) || 0,
    filtered_missing_checkout_gps_km: normalizeNumber(review.filtered_gps_km) || 0,
    google_missing_checkout_route_km: normalizeNumber(review.google_route_km),
    straight_line_missing_checkout_km: normalizeNumber(review.straight_line_km),
    approved_missing_checkout_km: normalizeNumber(review.approved_missing_km) || 0,
    approved_missing_checkout_amount: normalizeNumber(review.approved_amount) || 0,
    approved_missing_checkout_adjustment_km: normalizeNumber(review.approved_missing_km) || 0,
    approved_missing_checkout_adjustment_amount: normalizeNumber(review.approved_amount) || 0,
    checkout_review_last_action_at: review.reviewed_at || existingMetadata.checkout_review_last_action_at || null,
    checkout_review_remarks: review.review_remarks || existingMetadata.checkout_review_remarks || null,
    checkout_review_clarification: review.requested_clarification || existingMetadata.checkout_review_clarification || null,
  };
  const { error } = await client
    .from('fo_site_visits')
    .update({ metadata: nextMetadata, updated_at: new Date().toISOString() })
    .eq('id', visitId);
  if (error) throw error;
}

async function upsertMissingKmReview(client, payload, visit) {
  const metadata = safeVisitMetadata(visit);
  const { data: existing, error: lookupError } = await client
    .from('fo_missing_km_reviews')
    .select('*')
    .eq('attendance_id', payload.attendance_id)
    .eq('site_visit_id', payload.site_visit_id)
    .eq('review_type', payload.review_type)
    .maybeSingle();
  if (lookupError) throw lookupError;

  if (existing && String(existing.status || '').toLowerCase() !== 'pending') {
    await writeMissingKmReviewSummaryToVisit(client, visit.id, existing, metadata);
    return { review: existing, action: 'preserved_final_review' };
  }

  const values = existing
    ? {
        ...payload,
        approved_missing_km: existing.approved_missing_km || 0,
        approved_amount: existing.approved_amount || 0,
        updated_at: new Date().toISOString(),
        metadata: { ...(existing.metadata || {}), ...(payload.metadata || {}) },
      }
    : payload;
  const query = existing
    ? client
        .from('fo_missing_km_reviews')
        .update(values)
        .eq('id', existing.id)
        .select('*')
        .single()
    : client
        .from('fo_missing_km_reviews')
        .insert(values)
        .select('*')
        .single();
  const { data, error } = await query;
  if (error) throw error;
  await writeMissingKmReviewSummaryToVisit(client, visit.id, data, metadata);
  return { review: data, action: existing ? 'updated_pending_review' : 'created_pending_review' };
}

export async function refreshMissingKmReviewsForAttendance(client, attendance, visits = [], travelLegs = [], options = {}) {
  const results = [];
  for (const visit of visits) {
    if (!visit?.id || !checkoutExceptionRequiresReview(visit)) continue;
    const windowStart = visitCheckInTime(visit);
    const windowEnd = visitCheckOutTime(visit);
    const origin = missingKmOriginForVisit(visit);
    const destination = missingKmDestinationForVisit(visit);
    if (!windowStart || !windowEnd || !origin || !destination || windowEnd <= windowStart) {
      results.push({ site_visit_id: visit.id, status: 'skipped', reason: 'missing_review_window_or_coordinates' });
      continue;
    }
    const evidence = await loadGpsLogsForWindowWithBinding(client, attendance, windowStart, windowEnd);
    const points = cleanGpsLogs(evidence.rows, attendance);
    const calculation = points.length >= 2
      ? await calculateActualTravelKm(points, options)
      : { actualTravelKm: 0, acceptedKm: 0, reconstructedKm: 0, segmentSummary: [] };
    const straightLineKm = haversineKm(origin, destination);
    let googleKm = null;
    try {
      googleKm = await googleDirectionsKm(origin, destination, options);
    } catch {
      googleKm = null;
    }
    const overlapEvidence = canonicalLegOverlapEvidence(windowStart, windowEnd, travelLegs);
    overlapEvidence.baselineAmbiguous = checkoutReviewBaselineAmbiguous(attendance, overlapEvidence);
    const payload = missingKmReviewPayloadFromCalculation({
      attendance,
      visit,
      origin,
      destination,
      windowStart,
      windowEnd,
      rows: evidence.rows,
      calculation,
      googleKm,
      straightLineKm,
      overlapEvidence,
      options,
    });
    try {
      results.push(await upsertMissingKmReview(client, payload, visit));
    } catch (error) {
      if (missingKmReviewTableUnavailable(error)) {
        results.push({ site_visit_id: visit.id, status: 'skipped', reason: 'missing_km_review_table_unavailable' });
        continue;
      }
      throw error;
    }
  }
  return results;
}

export async function loadApprovedMissingKmSummary(client, attendanceId, reviewDecision = null) {
  try {
    const { data, error } = await client
      .from('fo_missing_km_reviews')
      .select('id, approved_missing_km, approved_amount, status')
      .eq('attendance_id', attendanceId)
      .eq('status', 'approved');
    if (error) throw error;
    const approvedRows = (data || []).filter((row) => !reviewDecision || row.id !== reviewDecision.reviewId);
    if (reviewDecision?.update?.status === 'approved') approvedRows.push(reviewDecision.update);
    return approvedRows.reduce((summary, row) => ({
      approvedKm: Number((summary.approvedKm + Number(row.approved_missing_km || 0)).toFixed(2)),
      approvedAmount: Number((summary.approvedAmount + Number(row.approved_amount || 0)).toFixed(2)),
      count: summary.count + 1,
    }), { approvedKm: 0, approvedAmount: 0, count: 0 });
  } catch (error) {
    if (missingKmReviewTableUnavailable(error)) return { approvedKm: 0, approvedAmount: 0, count: 0 };
    throw error;
  }
}

export async function syncAttendanceApprovedKmTotals(client, attendanceId) {
  const attendance = await findAttendance(client, { attendance_id: attendanceId });
  if (isProtectedSharedTravelNonPayableAttendance(attendance)) {
    return {
      attendance_id: attendanceId,
      canonical_travel_leg_payable_km: 0,
      approved_missing_km: 0,
      total_approved_km: normalizeNumber(attendance.total_approved_km) || 0,
      petrol_amount: normalizeNumber(attendance.petrol_amount) || 0,
      approved_missing_review_count: 0,
      skipped: true,
      skip_reason: 'protected_shared_travel_non_payable_adjustment',
    };
  }
  const result = await recalculateFoKm(client, {
    attendance_id: attendanceId,
    source_entry_point: 'missing_km_approval',
  }, {
    persist: true,
    refreshMissingKmReviews: false,
    sourceEntryPoint: 'missing_km_approval',
    calculationReason: 'approved_missing_km_canonical_aggregation',
  });
  return {
    attendance_id: attendanceId,
    canonical_travel_leg_payable_km: result.total_route_km,
    approved_missing_km: result.approved_missing_km,
    total_approved_km: result.total_approved_km,
    petrol_amount: result.petrol_amount,
    approved_missing_review_count: result.missing_km_reviews?.length || 0,
    calculation_run_id: result.calculation_run_id,
  };
}

function manualApprovalRoleKey(value) {
  return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

export function missingKmFinancialApprovalRole(value) {
  return ['ADMIN', 'QPMSADMIN', 'SUPERADMIN', 'DEVELOPER'].includes(manualApprovalRoleKey(value));
}

export function missingKmManualApprovalUpperBound(review = {}) {
  const metadata = review.metadata && typeof review.metadata === 'object' && !Array.isArray(review.metadata)
    ? review.metadata
    : {};
  const candidates = [
    metadata.detected_missing_km,
    review.filtered_gps_km,
    review.google_route_km,
    review.suggested_missing_km,
  ]
    .map(normalizeNumber)
    .filter((value) => Number.isFinite(value) && value >= 0);
  return candidates.length ? Number(Math.max(...candidates).toFixed(2)) : null;
}

export function validateMissingKmManualApproval(review = {}, payload = {}, actor = {}) {
  if (!missingKmFinancialApprovalRole(actor.role)) {
    const error = new Error('An authorized Admin or Developer is required for manual Missing KM approval.');
    error.statusCode = 403;
    throw error;
  }
  const remarks = String(payload.remarks || payload.review_remarks || '').trim();
  if (!remarks) {
    const error = new Error('Approval remarks are required for manual Missing KM approval.');
    error.statusCode = 400;
    throw error;
  }
  if (!actor.employee_code || !(actor.full_name || actor.display_name || actor.email)) {
    const error = new Error('Authorized reviewer identity is required for manual Missing KM approval.');
    error.statusCode = 400;
    throw error;
  }
  const approvedKm = normalizeNumber(payload.approved_missing_km ?? payload.approved_km);
  if (!Number.isFinite(approvedKm) || approvedKm < 0) {
    const error = new Error('approved_missing_km must be a non-negative number.');
    error.statusCode = 400;
    throw error;
  }
  const upperBoundKm = missingKmManualApprovalUpperBound(review);
  if (!Number.isFinite(upperBoundKm)) {
    const error = new Error('Manual approval is unavailable because no defensible route evidence is recorded.');
    error.statusCode = 409;
    throw error;
  }
  if (approvedKm > upperBoundKm + 0.001) {
    const error = new Error(`Approved Missing KM cannot exceed the defensible evidence limit of ${upperBoundKm.toFixed(2)} km.`);
    error.statusCode = 400;
    throw error;
  }
  const rate = normalizeNumber(review.rate_per_km);
  if (![RATE_PER_KM, CAR_RATE_PER_KM].includes(rate)) {
    const error = new Error('Missing KM cannot be approved because its transport mode rate is unavailable.');
    error.statusCode = 409;
    throw error;
  }
  return { approvedKm: Number(approvedKm.toFixed(2)), remarks, rate, upperBoundKm };
}

export function missingKmApprovedAmount(approvedKm, rate) {
  return Number((Number(approvedKm) * Number(rate)).toFixed(2));
}

export function classifyMissingKmApprovalRetry(review = {}, payload = {}) {
  if (String(review.status || '').trim().toLowerCase() !== 'approved') return 'new_decision';
  const requestedKm = normalizeNumber(payload.approved_missing_km ?? payload.approved_km);
  const existingKm = normalizeNumber(review.metadata?.missing_km_approval_requested_km ?? review.approved_missing_km) || 0;
  return Number.isFinite(requestedKm) && Math.abs(requestedKm - existingKm) <= 0.001
    ? 'same_value_retry'
    : 'financial_adjustment';
}

export function assertMissingKmReviewerNotTarget(review = {}, actor = {}) {
  const reviewerEmployeeCode = String(actor.employee_code || actor.username || '').trim().toUpperCase();
  const targetEmployeeCode = String(review.employee_code || '').trim().toUpperCase();
  if (reviewerEmployeeCode && targetEmployeeCode && reviewerEmployeeCode === targetEmployeeCode) {
    const error = new Error('You cannot approve your own Missing KM review.');
    error.statusCode = 403;
    throw error;
  }
}

export async function decideMissingKmReview(client, reviewId, action, payload = {}, actor = {}) {
  const normalizedAction = String(action || '').trim().toLowerCase();
  if (!['approve', 'reject', 'clarification'].includes(normalizedAction)) {
    const error = new Error('action must be approve, reject, or clarification.');
    error.statusCode = 400;
    throw error;
  }
  if (normalizedAction === 'approve') {
    // Only the dedicated service RPC can admit this exact reviewed increment.
    // Full recalculation, legacy Admin corrections and workers retain their guards.
    if (!actor.auth_user_id || !missingKmFinancialApprovalRole(actor.role)) {
      const error = new Error('Authenticated Admin or Developer identity is required for Missing KM approval.');
      error.statusCode = 403;
      throw error;
    }
  }
  const { data: review, error: reviewError } = await client
    .from('fo_missing_km_reviews')
    .select('*')
    .eq('id', reviewId)
    .single();
  if (reviewError) throw reviewError;
  const remarks = String(payload.remarks || payload.review_remarks || '').trim();
  const clarification = String(payload.requested_clarification || payload.clarification || '').trim();
  const now = new Date().toISOString();
  const manualOverride = payload.manual_override === true;
  const persistedRate = normalizeNumber(review.rate_per_km);
  const rate = persistedRate;
  let approvedKm = 0;
  let status = 'rejected';
  if (normalizedAction === 'approve') {
    assertMissingKmReviewerNotTarget(review, actor);
    const retryClassification = classifyMissingKmApprovalRetry(review, payload);
    if (retryClassification !== 'new_decision') {
      if (retryClassification === 'financial_adjustment') {
        const error = new Error('This review is already approved. Financial adjustments require a separate review.');
        error.statusCode = 409;
        throw error;
      }
      // Same-value retries use the transactional RPC's persisted receipt below.
    }
    if (review.metadata?.incremental_determination === 'requires_review' && !manualOverride) {
      const error = new Error('Incremental Missing KM is not defensible yet. Request clarification before approval.');
      error.statusCode = 409;
      throw error;
    }
    if (manualOverride) {
      const manual = validateMissingKmManualApproval(review, payload, actor);
      approvedKm = manual.approvedKm;
    } else {
      approvedKm = normalizeNumber(payload.approved_missing_km ?? payload.approved_km);
      if (!Number.isFinite(approvedKm) || approvedKm < 0) {
        const error = new Error('approved_missing_km must be a non-negative number.');
        error.statusCode = 400;
        throw error;
      }
      if (![RATE_PER_KM, CAR_RATE_PER_KM].includes(rate)) {
        const error = new Error('Missing KM cannot be approved because its transport mode rate is unavailable.');
        error.statusCode = 409;
        throw error;
      }
    }
    const suggestedKm = normalizeNumber(review.suggested_missing_km) || 0;
    if (!manualOverride && approvedKm > suggestedKm + MISSING_KM_APPROVAL_TOLERANCE_KM && !payload.elevated_override) {
      const error = new Error('Approved KM above suggestion requires elevated_override and justification.');
      error.statusCode = 400;
      throw error;
    }
    if (approvedKm > suggestedKm + MISSING_KM_APPROVAL_TOLERANCE_KM && !remarks) {
      const error = new Error('Remarks are required when approving above suggested KM.');
      error.statusCode = 400;
      throw error;
    }
    status = 'approved';
  } else if (normalizedAction === 'reject') {
    if (!remarks) {
      const error = new Error('Remarks are required when rejecting Missing KM.');
      error.statusCode = 400;
      throw error;
    }
    status = 'rejected';
  } else {
    if (!clarification) {
      const error = new Error('Clarification message is required.');
      error.statusCode = 400;
      throw error;
    }
    status = 'clarification_required';
  }
  const update = {
    status,
    approved_missing_km: status === 'approved' ? Number(approvedKm.toFixed(2)) : 0,
    approved_amount: status === 'approved' ? missingKmApprovedAmount(approvedKm, rate) : 0,
    requested_clarification: status === 'clarification_required' ? clarification : null,
    reviewer_employee_code: actor.employee_code || null,
    reviewer_name: actor.full_name || actor.display_name || actor.email || null,
    reviewed_at: now,
    review_remarks: remarks || null,
    updated_at: now,
    metadata: {
      ...(review.metadata || {}),
      review_action: normalizedAction,
      reviewed_by_role: actor.role || null,
      manual_override: manualOverride,
      elevated_override: payload.elevated_override === true,
      approval_source: manualOverride ? 'MANUAL_REVIEW' : 'CALCULATED_REVIEW',
      ...(manualOverride ? { manual_approval_upper_bound_km: missingKmManualApprovalUpperBound(review) } : {}),
    },
  };
  if (normalizedAction === 'approve') {
    if (!remarks) {
      const error = new Error('Approval remarks are required for Missing KM approval.');
      error.statusCode = 400;
      throw error;
    }
    const { data: persistence, error: approvalError } = await client.rpc('rpc_approve_fo_missing_km_v1', {
      p_review_id: review.id, p_expected_review_updated_at: review.updated_at,
      p_admin_user_id: actor.auth_user_id, p_approved_km: Number(approvedKm.toFixed(2)),
      p_reason: remarks, p_manual_override: manualOverride, p_elevated_override: payload.elevated_override === true,
    });
    if (approvalError) throw Object.assign(new Error(
      approvalError.message === 'km_missing_partial_overlap_requires_review'
        ? 'Part of this visit window is already covered by an existing KM credit. Review the credited journey and approve only an independently verified unpaid interval; no KM was added.'
        : approvalError.message), {
      code: approvalError.code, statusCode: approvalError.code === '42501' ? 403 : approvalError.code === '22023' ? 400
        : ['40001','55000','P0002'].includes(approvalError.code) ? 409 : 500,
    });
    if (!persistence?.receipt_id) throw Object.assign(new Error('Missing KM approval returned no immutable receipt.'), {code:'KM_APPROVAL_RECEIPT_MISSING',statusCode:503});
    return {
      review: persistence.review,
      totals: { attendance_id: review.attendance_id,
        total_approved_km: persistence.payable_km, petrol_amount: persistence.reimbursement,
        canonical_travel_leg_payable_km: persistence.total_route_km,
        approved_missing_km: persistence.approved_missing_km,
        approved_missing_review_count: persistence.approved_missing_review_count,
        calculation_run_id: persistence.calculation_run_id || null },
      receipt_id: persistence.receipt_id, additionalKm: persistence.additionalKm, additionalAmount: persistence.additionalAmount,
      no_change: review.status === 'approved' || persistence.idempotent_replay === true,
    };
  }
  if (review.status === 'approved') {
    const error = new Error('An approved Missing KM decision requires a separate financial correction.');
    error.statusCode = 409;
    throw error;
  }
  const { data: updated, error: updateError } = await client
    .from('fo_missing_km_reviews')
    .update(update)
    .eq('id', reviewId)
    .eq('status', review.status)
    .eq('updated_at', review.updated_at)
    .select('*')
    .single();
  if (updateError) throw updateError;
  const { data: visit } = await client
    .from('fo_site_visits')
    .select('id, metadata')
    .eq('id', updated.site_visit_id)
    .maybeSingle();
  if (visit?.id) await writeMissingKmReviewSummaryToVisit(client, visit.id, updated, safeVisitMetadata(visit));
  // A rejection/clarification is nonfinancial. Preserve already payable travel
  // rather than invoking a full recalculation under the general financial hold.
  const attendance = await findAttendance(client, {attendance_id:updated.attendance_id});
  const approved = await loadApprovedMissingKmSummary(client, updated.attendance_id);
  const totals = {attendance_id:updated.attendance_id,total_approved_km:attendance.total_approved_km,
    petrol_amount:attendance.petrol_amount,canonical_travel_leg_payable_km:attendance.total_route_km,
    approved_missing_km:approved.approvedKm,approved_missing_review_count:approved.count};
  return { review: updated, totals };
}

export async function reconcileFinalLegOnlyBatch(serviceRoleClient, payload = {}, options = {}) {
  const client = requireServiceRoleClient(serviceRoleClient);
  const fromDate = normalizeDateInput(payload.fromDate || payload.from_date || payload.date);
  const toDate = normalizeDateInput(payload.toDate || payload.to_date || payload.date || fromDate, fromDate);
  let query = client.from('fo_attendance')
    .select(ATTENDANCE_SELECT_COLUMNS)
    .gte('attendance_date', fromDate)
    .lte('attendance_date', toDate)
    .not('logout_time', 'is', null)
    .order('attendance_date', { ascending: true })
    .order('id', { ascending: true })
    .limit(1000);
  if (payload.employee_code) query = query.eq('employee_code', payload.employee_code);
  const { data, error } = await query;
  if (error) throw error;
  const results = [];
  for (const row of data || []) {
    try {
      results.push(await reconcileFinalLegOnly(client, { attendance_id: row.id, dry_run: payload.dryRun !== false }, options));
    } catch (failure) {
      results.push({ attendance_id: row.id, employee_code: row.employee_code, status: 'failed', message: failure.message });
    }
  }
  return { fromDate, toDate, processed: results.length, results };
}

export async function recalculateSwitchModeKmTemporary(serviceRoleClient, payload = {}, options = {}) {
  return recalculateFoKm(serviceRoleClient, payload, {
    ...options,
    enableSwitchTimeFallback: true,
    requireSwitchTimeFallback: true,
  });
}

function normalizeDateInput(value, fallback = indiaDateKey()) {
  const text = String(value || fallback || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const error = new Error('Date must be in YYYY-MM-DD format.');
    error.statusCode = 400;
    throw error;
  }
  return text;
}

function decodeBatchCursor(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(parsed.date) || !parsed.id) throw new Error('invalid');
    return parsed;
  } catch {
    const error = new Error('Invalid batch cursor.');
    error.statusCode = 400;
    throw error;
  }
}

function encodeBatchCursor(row) {
  return Buffer.from(JSON.stringify({ date: row.attendance_date, id: row.id }), 'utf8').toString('base64url');
}

function normalizedBatchFilter(value, allLabel) {
  const text = String(value || '').trim();
  return !text || text.toLowerCase() === allLabel.toLowerCase() ? null : text;
}

async function loadBatchProfileScope(client, payload) {
  const state = normalizedBatchFilter(payload.state, 'All States');
  const business = normalizedBatchFilter(payload.business, 'All Business');
  if (!state && !business) return null;
  let query = client.from('profiles').select('id, employee_code, state, business');
  if (state) query = query.eq('state', state);
  if (business) query = query.eq('business', business);
  const { data, error } = await query.limit(10000);
  if (error) throw error;
  return {
    profileIds: [...new Set((data || []).map((row) => String(row.id || '').trim()).filter(Boolean))],
    employeeCodes: [...new Set((data || []).map((row) => String(row.employee_code || '').trim()).filter(Boolean))],
  };
}

function postgrestInValues(values = []) {
  return values.map((value) => `"${String(value).replaceAll('"', '')}"`).join(',');
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function recalculateFoKmBatch(serviceRoleClient, payload = {}, options = {}) {
  const client = requireServiceRoleClient(serviceRoleClient);
  const dryRun = payload.dryRun === true || payload.dry_run === true || options.persist === false;
  assertKmFinancialWritesAvailable({ dryRun, environment: options.environment || process.env });
  const fromDate = normalizeDateInput(payload.fromDate || payload.from_date || payload.date);
  const toDate = normalizeDateInput(payload.toDate || payload.to_date || payload.date || fromDate, fromDate);
  if (fromDate > toDate) {
    const error = new Error('fromDate must be before or equal to toDate.');
    error.statusCode = 400;
    throw error;
  }

  const requestedBatchSize = Number(payload.batchSize || payload.batch_size || 50);
  const batchSize = Math.min(100, Math.max(1, Number.isFinite(requestedBatchSize) ? Math.floor(requestedBatchSize) : 50));
  const cursor = decodeBatchCursor(payload.cursor);
  const profileScope = await loadBatchProfileScope(client, payload);
  if (profileScope && profileScope.profileIds.length === 0 && profileScope.employeeCodes.length === 0) {
    return {
      fromDate,
      toDate,
      processed: 0,
      updated: 0,
      skipped: 0,
      failed: 0,
      nextCursor: null,
      done: true,
      counters: {
        gps_recalculated: 0,
        google_fallback_used: 0,
        haversine_fallback_used: 0,
        auto_end_last_gps_used: 0,
        historical_log_binding_used: 0,
        insufficient_gps: 0,
      },
      results: [],
    };
  }

  let query = client
    .from('fo_attendance')
    .select(ATTENDANCE_SELECT_COLUMNS)
    .gte('attendance_date', fromDate)
    .lte('attendance_date', toDate)
    .not('logout_time', 'is', null)
    .order('attendance_date', { ascending: true })
    .order('id', { ascending: true })
    .limit(batchSize + 1);
  if (cursor) {
    query = query.or(`attendance_date.gt.${cursor.date},and(attendance_date.eq.${cursor.date},id.gt.${cursor.id})`);
  }
  if (payload.fo_user_id) query = query.eq('fo_user_id', payload.fo_user_id);
  if (payload.employee_code) query = query.eq('employee_code', payload.employee_code);
  if (profileScope) {
    const clauses = [];
    if (profileScope.employeeCodes.length) clauses.push(`employee_code.in.(${postgrestInValues(profileScope.employeeCodes)})`);
    if (profileScope.profileIds.length) clauses.push(`fo_user_id.in.(${postgrestInValues(profileScope.profileIds)})`);
    query = query.or(clauses.join(','));
  }
  const status = normalizedBatchFilter(payload.status, 'All Status');
  if (status && status.toUpperCase() !== 'ENDED') {
    query = query.ilike('status', status);
  }
  const { data, error } = await query;
  if (error) throw error;

  const pageRows = (data || []).slice(0, batchSize);
  const hasMore = (data || []).length > batchSize;
  const results = await runWithConcurrency(pageRows, 4, async (attendance) => {
    try {
      const result = await recalculateFoKm(client, {
        attendance_id: attendance.id,
        dry_run: dryRun,
      }, options);
      const finalLeg = result.travel_legs?.find((leg) => leg.type === 'last_checkout_to_end_day') || null;
      return {
        attendance_id: result.attendance_id,
        employee_code: result.employee_code,
        status: result.skipped ? 'skipped' : 'updated',
        old_total_route_km: result.old_total_route_km,
        stored_route_km: result.stored_route_km,
        final_return_leg_km: result.final_return_leg_km,
        new_total_route_km: result.new_total_route_km,
        old_petrol_amount: result.old_petrol_amount,
        new_petrol_amount: result.new_petrol_amount,
        provider: result.final_return_leg_provider,
        reason: result.skip_reason || result.final_return_leg_reason,
        route_sync_status: result.route_sync_status,
        gps_log_binding_source: result.gps_log_binding_source,
        effective_end_source: result.effective_end_source,
        final_leg_id: finalLeg?.persisted_travel_leg_id || null,
        final_leg_action: finalLeg?.status === 'calculated'
          ? finalLeg.persistence_action || (finalLeg.persisted_travel_leg_id ? 'update' : 'insert')
          : 'manual_review_or_skip',
        final_leg_status: finalLeg?.status || null,
        final_leg_gps_log_count: finalLeg?.gps_log_count || 0,
        final_leg_valid_points: finalLeg?.valid_points || 0,
        final_leg_review_flags: finalLeg?.review_flags || [],
        counters: {
          gps_recalculated: result.travel_legs?.some((leg) => ['GPS_BASED', 'GPS_ROUTE_SUPPORTED', 'FULL_DAY_GPS_NO_SITE'].includes(leg.source)) ? 1 : 0,
          google_fallback_used: Number(result.google_fallback_km || 0) > 0 ? 1 : 0,
          haversine_fallback_used: Number(result.haversine_fallback_km || 0) > 0 ? 1 : 0,
          auto_end_last_gps_used: result.effective_end_source === 'last_mobile_gps_before_auto_end' ? 1 : 0,
          historical_log_binding_used: result.gps_log_binding_source === 'employee_time_window_fallback' ? 1 : 0,
          insufficient_gps: result.review_flags?.some((flag) => String(flag).includes('INSUFFICIENT_GPS')) ? 1 : 0,
        },
      };
    } catch (error) {
      return {
        fo_user_id: attendance.fo_user_id,
        employee_code: attendance.employee_code,
        attendance_id: attendance.id,
        status: 'failed',
        message: error.message,
        counters: {},
      };
    }
  });
  const counterNames = [
    'gps_recalculated',
    'google_fallback_used',
    'haversine_fallback_used',
    'auto_end_last_gps_used',
    'historical_log_binding_used',
    'insufficient_gps',
  ];
  const counters = Object.fromEntries(counterNames.map((name) => [
    name,
    results.reduce((sum, result) => sum + Number(result.counters?.[name] || 0), 0),
  ]));
  const updated = results.filter((result) => result.status === 'updated').length;
  const skipped = results.filter((result) => result.status === 'skipped').length;
  const failed = results.filter((result) => result.status === 'failed').length;
  const nextCursor = hasMore && pageRows.length ? encodeBatchCursor(pageRows.at(-1)) : null;
  return {
    fromDate,
    toDate,
    state: payload.state || null,
    business: payload.business || null,
    status: payload.status || null,
    processed: results.length,
    updated,
    skipped,
    failed,
    nextCursor,
    done: !nextCursor,
    counters,
    results: results.map((result) => {
      const responseResult = { ...result };
      delete responseResult.counters;
      return responseResult;
    }),
  };
}

export async function recalculateFoKmForToday(serviceRoleClient, payload = {}, options = {}) {
  const date = payload.date || indiaDateKey();
  return recalculateFoKmBatch(serviceRoleClient, { ...payload, fromDate: date, toDate: date }, options);
}
