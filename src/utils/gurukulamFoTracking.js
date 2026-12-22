export const gurukulamFoTrackingEnabled =
  import.meta.env?.VITE_ENABLE_GURUKULAM_FO_TRACKING === 'true';

export const gurukulamFoTrackingPath = '/hospital-ticketing/gurukulam/fo-tracking';
export const gurukulamFoTrackingApi = '/api/client-ticketing/gurukulam/head-office/fo-tracking';

export function isGurukulamFoTrackingPath(path = '') {
  return path.replace(/\/$/, '') === gurukulamFoTrackingPath;
}

export function canCheckGurukulamFoTracking(user) {
  return Boolean(user?.id && user.authProvider === 'supabase' && !user.isDemoReadOnly);
}

const ist = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});
export function gurukulamTrackingDate(now = new Date()) {
  const date = Object.fromEntries(ist.formatToParts(now).map(({ type, value }) => [type, value]));
  return date.year + '-' + date.month + '-' + date.day;
}

export const trackingStates = {
  not_started: 'Not started',
  on_duty: 'On duty',
  ended: 'Ended',
};

export function validTrackingLocation(location) {
  return location && Number.isFinite(location.latitude) && Number.isFinite(location.longitude)
    && Math.abs(location.latitude) <= 90 && Math.abs(location.longitude) <= 180
    && !(location.latitude === 0 && location.longitude === 0) && Number.isFinite(Date.parse(location.recorded_at));
}

const validTimestamp = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));

export function readTrackingOfficers(data) {
  if (!Array.isArray(data?.officers)) throw new Error('Invalid tracking response.');
  return data.officers.map((officer) => {
    if (!officer || typeof officer.id !== 'string' || !officer.id || typeof officer.name !== 'string'
      || !officer.name.trim() || !Object.hasOwn(trackingStates, officer.status) || !Array.isArray(officer.school_visits)) {
      throw new Error('Invalid Field Officer record.');
    }
    const visits = officer.school_visits.map((visit) => {
      if (!visit || typeof visit.id !== 'string' || !visit.id || typeof visit.school !== 'string'
        || !visit.school.trim() || !validTimestamp(visit.checked_in_at)
        || (visit.checked_out_at != null && (!validTimestamp(visit.checked_out_at)
          || Date.parse(visit.checked_out_at) < Date.parse(visit.checked_in_at)))) {
        throw new Error('Invalid school visit record.');
      }
      return { ...visit, checked_out_at: visit.checked_out_at ?? null,
        interrupted_at: validTimestamp(visit.interrupted_at) ? visit.interrupted_at : null,
        checklist_submitted: typeof visit.checklist_submitted==='boolean' ? visit.checklist_submitted : null };
    }).sort((left, right) => Date.parse(right.checked_in_at) - Date.parse(left.checked_in_at));
    return {
      id: officer.id,
      name: officer.name,
      status: officer.status,
      restart_count: Number.isSafeInteger(officer.restart_count) && officer.restart_count>=0 ? officer.restart_count : 0,
      tracking_enabled: officer.tracking_enabled === true,
      started_at: validTimestamp(officer.started_at) ? officer.started_at : null,
      ended_at: validTimestamp(officer.ended_at) ? officer.ended_at : null,
      last_location: validTrackingLocation(officer.last_location) ? officer.last_location : null,
      measured_km: Number.isFinite(officer.measured_km) && officer.measured_km>=0 ? officer.measured_km : null,
      distance_status: ['measured','partial','pending'].includes(officer.distance_status) ? officer.distance_status : 'pending',
      school_visits: visits,
    };
  });
}
