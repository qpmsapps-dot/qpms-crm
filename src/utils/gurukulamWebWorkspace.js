// Web navigation only. The Gurukulam API independently checks the live DB grant.
export const gurukulamQueuePath = '/hospital-ticketing/gurukulam';

export const gurukulamChecklistEnabled = import.meta.env?.VITE_ENABLE_GURUKULAM_VISIT_CHECKLIST === 'true';
export const gurukulamChecklistPath = gurukulamQueuePath + '?view=checklist';

export function isGurukulamChecklistView(pathname, search, user) {
  return gurukulamChecklistEnabled && isGurukulamTicketsOnly(user)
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
