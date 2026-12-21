export const CHECKLIST_TZ = 'Asia/Kolkata';
const indiaDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: CHECKLIST_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
});
const monthPattern = /^20\d{2}-(?:0[1-9]|1[0-2])$/;

export function checklistDate(value = new Date()) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = Object.fromEntries(indiaDay.formatToParts(date).map(({type, value}) => [type, value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
}
export const isChecklistMonth = (value) => typeof value === 'string' && monthPattern.test(value);
export function checklistCalendar(month, visits) {
  if (!isChecklistMonth(month)) return [];
  const [year, number] = month.split('-').map(Number);
  const days = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const grouped = new Map();
  for (const visit of visits) {
    const date = visit.submitted_at && checklistDate(visit.submitted_at);
    if (!date || date.slice(0, 7) !== month) continue;
    if (!grouped.has(date)) grouped.set(date, []);
    grouped.get(date).push(visit);
  }
  return Array.from({length: days}, (_, i) => {
    const date = month + '-' + String(i + 1).padStart(2, '0');
    return {date, visits: grouped.get(date) || []};
  });
}
