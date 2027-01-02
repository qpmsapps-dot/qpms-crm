import { DEFAULT_KM_V2_POLICY, normalizeGpsEvidence, planGpsSegments } from './foCanonicalKmEngineV2.js';

const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
const stamp = value => value ? Date.parse(value) : NaN;
const rounded = value => Math.round(value * 100) / 100;
const dateLabel = ms => Number.isFinite(ms) ? new Date(ms).toISOString() : null;

function displayFix(row, end) {
  if (!row) return null;
  const captured = stamp(row.captured_at);
  return {
    latitude: finite(row.latitude), longitude: finite(row.longitude),
    accuracy_m: finite(row.accuracy), captured_at: dateLabel(captured),
    age_minutes: rounded((end - captured) / 60000),
  };
}

// REPORT ONLY. Never turns a last known position into an End Day coordinate,
// invokes route reconstruction, or writes an attendance/receipt.
export function buildEndDayReportAudit(snapshot, credits = []) {
  const attendance = snapshot?.attendance || {};
  const start = stamp(attendance.login_time), end = stamp(attendance.logout_time);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  // loadKmEvidence has already enforced identity ownership and overlap.
  // Keep the stricter exact duty window for this display, including auto-ended days.
  const rows = (snapshot.rows || []).filter(row => {
    const ts = stamp(row.captured_at);
    const lat = finite(row.latitude), lng = finite(row.longitude);
    return ts >= start && ts <= end &&
      (!row.attendance_id || String(row.attendance_id) === String(attendance.id)) &&
      String(row.source || '').toLowerCase() === 'mobile' &&
      row.is_mocked !== true && row.metadata?.mock !== true && row.metadata?.is_mocked !== true &&
      lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 &&
      (lat !== 0 || lng !== 0);
  });
  const latest = [...rows].sort((a, b) => stamp(a.captured_at) - stamp(b.captured_at) || String(a.id).localeCompare(String(b.id))).at(-1);
  const normalized = normalizeGpsEvidence({ rows, attendance });
  const fullDayPoints = normalized.points.filter(p => finite(p.accuracy) !== null && p.accuracy >= 0);
  const fullPlan = planGpsSegments(fullDayPoints);
  const fullObservedSegments = fullPlan.segments.filter(s => ['accepted_gps','ignored'].includes(s.status));
  const fullObserved = fullObservedSegments.length
    ? rounded(fullObservedSegments.filter(s => s.status === 'accepted_gps').reduce((sum,s) => sum+s.straightLineKm,0))
    : null;
  const rejected = new Set(fullPlan.segments.filter(s => s.status === 'rejected').map(s => s.to));
  const qualified = normalized.points.filter(p => !rejected.has(p) && finite(p.accuracy) !== null && p.accuracy >= 0).at(-1);
  const visits = [...(snapshot.visits || [])].sort((a,b) => stamp(a.check_in_time) - stamp(b.check_in_time));
  const lastVisit = visits.at(-1);
  const checkout = lastVisit ? stamp(lastVisit.check_out_time || lastVisit.checkout_time) : start;
  const traceStart = Number.isFinite(checkout) && checkout >= start && checkout <= end ? checkout : null;
  const windowPoints = traceStart === null ? [] : normalized.points.filter(p => +p.capturedAt >= traceStart && +p.capturedAt <= end && p.accuracy >= 0);
  const segments = planGpsSegments(windowPoints).segments;
  const accepted = segments.filter(s => ['accepted_gps','ignored'].includes(s.status));
  // Unknown is not zero when there are no usable consecutive points.
  const observed = accepted.length ? rounded(accepted.filter(s => s.status === 'accepted_gps').reduce((sum,s) => sum + s.straightLineKm, 0)) : null;

  const applied = credits.filter(c => c.applied_to_attendance === true);
  const receipts = applied.map(c => {
    const e = c.evidence || {};
    return {
      type: e.type || 'unknown', source: e.source || null,
      started_at: c.started_at || null, ended_at: c.ended_at || null,
      added_km: finite(c.added_km), amount: finite(c.amount),
      accepted_gps_km: finite(e.accepted_gps_km),
      reconstructed_gap_km: finite(e.reconstructed_gap_km),
      snapshot_payable_km: finite(e.payable_km ?? e.km),
      decision: e.decision || null,
      flags: Array.isArray(e.review_flags) ? e.review_flags.filter(f => typeof f === 'string') : [],
    };
  });
  const finalReceipts = receipts.filter(c => c.type === 'last_checkout_to_end_day' || (!lastVisit && c.type === 'full_day_no_site'));
  const included = list => list.length && list.every(r => r.added_km !== null) ? rounded(list.reduce((s,r)=>s+r.added_km,0)) : null;
  const sourceTotals = receipts.length && receipts.every(c => c.added_km !== null)
    ? {
      gps_based: rounded(receipts.filter(c => ['GPS_BASED','FULL_DAY_GPS_NO_SITE'].includes(c.source)).reduce((s,c)=>s+c.added_km,0)),
      route_supported: rounded(receipts.filter(c => c.source === 'GPS_ROUTE_SUPPORTED').reduce((s,c)=>s+c.added_km,0)),
      google_fallback: rounded(receipts.filter(c => c.source === 'GOOGLE_ROUTE_FALLBACK').reduce((s,c)=>s+c.added_km,0)),
      manual_other: rounded(receipts.filter(c => !['GPS_BASED','FULL_DAY_GPS_NO_SITE','GPS_ROUTE_SUPPORTED','GOOGLE_ROUTE_FALLBACK'].includes(c.source)).reduce((s,c)=>s+c.added_km,0)),
    } : null;
  return {
    full_day_observed_gps_km: fullObserved,
    full_day_observed_points: fullDayPoints.length,
    full_day_unresolved_gaps: fullPlan.segments.filter(s => ['route_required','rejected'].includes(s.status)).length,
    credit_source_totals: sourceTotals,
    last_recognized_gps: displayFix(latest,end),
    last_qualified_gps: displayFix(qualified,end),
    accuracy_limit_m: DEFAULT_KM_V2_POLICY.maxAccuracyMeters,
    journey_type: lastVisit ? 'last_checkout_to_end_day' : 'full_day_no_site',
    trace_start_at: dateLabel(traceStart), observed_gps_km: observed,
    observed_points: windowPoints.length,
    unresolved_gaps: segments.filter(s => s.status === 'route_required' || s.status === 'rejected').length,
    final_receipt_added_km: included(finalReceipts),
    final_receipt_count: finalReceipts.length,
    final_receipt_snapshot_km: finalReceipts.at(-1)?.snapshot_payable_km ?? null,
    all_receipt_added_km: included(receipts),
    receipt_count: receipts.length, receipts,
  };
}
