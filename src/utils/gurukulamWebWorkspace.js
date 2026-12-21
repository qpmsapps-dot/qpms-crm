// Web navigation only. The Gurukulam API independently checks the live DB grant.
export const gurukulamQueuePath = '/hospital-ticketing/gurukulam';

export const gurukulamChecklistEnabled = import.meta.env?.VITE_ENABLE_GURUKULAM_VISIT_CHECKLIST === 'true';
export const gurukulamChecklistPath = gurukulamQueuePath + '?view=checklist';

// Read-only, synthetic meeting demo. This grants no API or school permissions.
export function isGurukulamChecklistMeetingDemo(user, now = Date.now()) {
  return isGurukulamTicketsOnly(user) && user?.employeeCode === 'QPMSAPC17012'
    && now < Date.parse('2027-01-01T00:00:00+05:30');
}

export function canViewGurukulamChecklist(user) {
  return isGurukulamTicketsOnly(user) && (gurukulamChecklistEnabled || isGurukulamChecklistMeetingDemo(user));
}

export function gurukulamChecklistMapsUrl(latitude, longitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return 'https://www.google.com/maps/search/?' + new URLSearchParams({api: '1', query: latitude + ',' + longitude});
}

export function isGurukulamChecklistView(pathname, search, user) {
  return canViewGurukulamChecklist(user)
    && pathname.replace(/\/$/, '') === gurukulamQueuePath
    && new URLSearchParams(search).get('view') === 'checklist';
}

export function isGurukulamTicketsOnly(user) {
  return user?.authProvider === 'supabase' &&
    user?.isDemoReadOnly !== true && user?.gurukulamTicketsOnly === true;
}

export function isGurukulamTicketRoute(pathname) {
  const path = pathname.replace(/\/$/, '');
  return path === gurukulamQueuePath ||
    /^\/hospital-ticketing\/gurukulam\/tickets\/[a-z0-9-]+$/i.test(path);
}
