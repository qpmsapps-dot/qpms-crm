const number = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
const km = value => number(value) === null ? 'Not verified' : number(value).toFixed(2);
const coords = fix => number(fix?.latitude) === null || number(fix?.longitude) === null ? '' : `${number(fix.latitude).toFixed(6)}, ${number(fix.longitude).toFixed(6)}`;
export function endDayKmEvidenceRows(dataset) {
  return (dataset?.site_visit_summary || []).filter(r=>r.row_type==='end_day'||r.row_type==='end_day_pending').map(r => {
    const audit = r.end_day_report_audit;
    const fix = audit?.last_recognized_gps;
    const qualified = audit?.last_qualified_gps;
    const final = r.end_day_final_leg;
    const effective = r.effective_end_evidence;
    const dayKm = number(r.day_recorded_payable_km);
    const gpsKm = number(r.day_gps_audit_km);
    const creditedKm = number(audit?.all_receipt_added_km);
    return {
      date: r.attendance_date,
      attendanceId: r.attendance_id,
      endTime: r.check_out_time,
      status: r.row_type==='end_day_pending' ? 'End Day pending' :
        audit ? (final?.status === 'skipped' || final?.evidence_status === 'insufficient_evidence' ? 'Final leg unresolved' : 'Evidence available') : 'Evidence unavailable',
      observedCoordinates: coords(fix), observedTime: fix?.captured_at || null,
      accuracy: number(fix?.accuracy_m), age: number(fix?.age_minutes),
      quality: fix ? number(fix.accuracy_m) === null || number(fix.accuracy_m) < 0 || number(fix.accuracy_m) > (audit?.accuracy_limit_m ?? 50)
        ? 'Low/unknown accuracy; not verified endpoint' : 'Last observed fix; not proof of End Day' : 'No mobile fix available',
      qualifiedCoordinates: coords(qualified), qualifiedTime: qualified?.captured_at || null,
      qualifiedAge: number(qualified?.age_minutes),
      effectiveCoordinates: coords(effective), effectiveSource: effective?.source || '',
      journey: audit?.journey_type==='full_day_no_site' ? 'Full day (no visit)' : 'After last checkout',
      observedKm: km(audit?.observed_gps_km), points: audit?.observed_points ?? null,
      gaps: audit?.unresolved_gaps ?? null,
      // A skipped final leg stays unknown even when old display stores 0.
      finalCalculatedKm: final?.status==='skipped' ? 'Not verified' : km(final?.km ?? audit?.final_receipt_snapshot_km),
      finalPostedKm: audit?.final_receipt_count===0 ? 'No final credit receipt' : km(audit?.final_receipt_added_km),
      finalReason: final?.reason || final?.evidence_status || '',
      dailyPayableKm: km(dayKm), dailyGpsAuditKm: km(gpsKm),
      fullDayObservedGpsKm: km(audit?.full_day_observed_gps_km),
      fullDayGpsPoints: audit?.full_day_observed_points ?? null,
      fullDayGpsGaps: audit?.full_day_unresolved_gaps ?? null,
      gpsBasedCreditKm: km(audit?.credit_source_totals?.gps_based),
      routeSupportedCreditKm: km(audit?.credit_source_totals?.route_supported),
      googleFallbackCreditKm: km(audit?.credit_source_totals?.google_fallback),
      manualOtherCreditKm: km(audit?.credit_source_totals?.manual_other),
      deltaKm: dayKm===null||gpsKm===null?'Not verified':(dayKm-gpsKm).toFixed(2),
      receiptPostedKm: audit?.receipt_count===0 ? 'No applied receipts' : km(creditedKm),
      receiptResidualKm: dayKm===null||creditedKm===null?'Not verified':(dayKm-creditedKm).toFixed(2),
      recordedAmount: number(r.day_recorded_petrol_amount),
      receiptCount: audit?.receipt_count ?? null,
      receipts: (audit?.receipts || []).map(c=>({
        label: String(c.type||'unknown').replaceAll('_',' '), source:c.source||'',
        startedAt:c.started_at, endedAt:c.ended_at, posted:km(c.added_km),
        amount:number(c.amount), gps:km(c.accepted_gps_km), reconstructed:km(c.reconstructed_gap_km),
        snapshot:km(c.snapshot_payable_km), decision:c.decision||'', flags:(c.flags||[]).join(', '),
      })),
    };
  });
}
export function endDayKmExcelRows(dataset) {
  return endDayKmEvidenceRows(dataset).map(r=>({
    Date:r.date, 'Attendance ID':r.attendanceId, 'Administrative End Day':r.endTime||'', Status:r.status,
    'Last observed lat/long':r.observedCoordinates, 'Last observed time':r.observedTime||'', 'Accuracy (m)':r.accuracy??'', 'Age at End Day (min)':r.age??'', Quality:r.quality,
    'Last qualified lat/long':r.qualifiedCoordinates,'Last qualified time':r.qualifiedTime||'',
    'Effective end coordinates':r.effectiveCoordinates, 'Effective end source':r.effectiveSource, Journey:r.journey,
    'Observed GPS segment KM (not payable)':r.observedKm,'Unresolved gaps':r.gaps??'',
    'Final calculated KM':r.finalCalculatedKm,'Final receipt additions KM':r.finalPostedKm,'Final status/reason':r.finalReason,
    'Day payable KM':r.dailyPayableKm,'Day GPS audit KM':r.dailyGpsAuditKm,'Delta KM':r.deltaKm,
    'Full day observed GPS KM (unmeasured gaps excluded)':r.fullDayObservedGpsKm,
    'Full day GPS points':r.fullDayGpsPoints??'', 'Full day unresolved gaps':r.fullDayGpsGaps??'',
    'GPS-based credit KM (may include reconstructed gaps)':r.gpsBasedCreditKm,
    'Route-supported credit KM':r.routeSupportedCreditKm,'Google fallback credit KM':r.googleFallbackCreditKm,
    'Manual/other credit KM':r.manualOtherCreditKm,
    'All receipt additions KM':r.receiptPostedKm,'Unreconciled remainder KM':r.receiptResidualKm,'Recorded petrol amount':r.recordedAmount??'',
    'Credit receipt count':r.receiptCount??'',
    'Receipt breakdown (snapshot components are not additive)':r.receipts.map(c=>`${c.label}: +${c.posted} KM; GPS ${c.gps}; reconstructed ${c.reconstructed}; snapshot ${c.snapshot}; ${c.flags}`).join('\n'),
  }));
}

export function endDayReceiptExcelRows(dataset) {
  return endDayKmEvidenceRows(dataset).flatMap(r=>r.receipts.map(c=>({
    Date:r.date, 'Attendance ID':r.attendanceId, 'Journey type':c.label, Source:c.source,
    'From (UTC ISO)':c.startedAt||'', 'To (UTC ISO)':c.endedAt||'',
    'Posted credit KM':c.posted, 'Posted amount INR':c.amount??'',
    'Snapshot accepted GPS KM':c.gps, 'Snapshot reconstructed KM':c.reconstructed,
    'Snapshot payable KM (not additive)':c.snapshot, Decision:c.decision, 'Review flags':c.flags,
  })));
}
