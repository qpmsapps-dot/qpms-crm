import { loadKmEvidence, evidencePages } from './foKmEvidenceService.js';
import { resolveEffectiveAttendanceEnd } from '../foKmRecalculationService.js';
import { buildEndDayReportAudit } from './foEndDayReportAudit.js';

// Keep concurrent evidence lookups bounded to avoid overwhelming Supabase.
const EVIDENCE_CONCURRENCY = 4;

export async function attachEffectiveEndEvidence(client, attendances, environment = process.env, { includeEndDayAudit = false } = {}) {
  // Never trust a client/stored metadata field as a server-derived audit.
  for (const attendance of attendances) {
    if (attendance.metadata && Object.hasOwn(attendance.metadata, 'end_day_report_audit')) {
      const { end_day_report_audit: _ignored, ...metadata } = attendance.metadata;
      attendance.metadata = metadata;
    }
  }
  if (environment.KM_INCREMENTAL_REPORTING_ENABLED !== 'true') return attendances;
  // Independent attendance-day evidence can be retrieved concurrently, while
  // preserving each day's existing identity, GPS, KM and failure semantics.
  const candidates = attendances.filter(attendance => attendance.logout_time);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < candidates.length) {
      const attendance = candidates[nextIndex++];
    try {
      const snapshot = await loadKmEvidence(client, attendance.id);
      const end = await resolveEffectiveAttendanceEnd(client, attendance, { evidenceRows: snapshot.rows });
      const credits = await evidencePages(() => client.from('fo_km_incremental_credits').select(includeEndDayAudit ? 'id,created_at,evidence,started_at,ended_at,added_km,amount,applied_to_attendance' : 'id,created_at,evidence').eq('attendance_id',attendance.id).order('created_at').order('id'));
      const final = credits.filter(c => c.evidence?.type === 'last_checkout_to_end_day').at(-1)?.evidence;
      let endDayReportAudit = null;
      // Optional reporting detail must not invalidate the existing endpoint calculation.
      try { if (includeEndDayAudit) endDayReportAudit = buildEndDayReportAudit(snapshot, credits); } catch { /* show unavailable */ }
      attendance.metadata = { ...attendance.metadata, end_day_report_audit: endDayReportAudit, effective_end_evidence: {
        latitude: end.coordinate?.latitude ?? null, longitude: end.coordinate?.longitude ?? null,
        captured_at: end.time?.toISOString() ?? null, administrative_end_at: attendance.logout_time,
        source: end.source, age_minutes: end.ageMinutes, status: end.evidenceStatus,
      }, ...(final ? {shared_km_final_leg:final,final_return_leg_km:final.km,final_return_leg_provider:final.source} : {}) };
    } catch (error) {
      attendance.metadata = { ...attendance.metadata, end_day_report_audit: null, effective_end_evidence: { status: 'retrieval_failed', code: error.code || 'KM_EVIDENCE_FAILED', latitude: null, longitude: null, captured_at: null } };
    }
    }
  }
  await Promise.all(Array.from({ length: Math.min(EVIDENCE_CONCURRENCY, candidates.length) }, () => worker()));
  return attendances;
}
