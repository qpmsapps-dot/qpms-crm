// Attendance is a single payment-free reporting month, not a rolling range.
export function retailMisAttendanceMonth(month, today) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > today.slice(0, 7)) return null;
  const [year, number] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
  return { from: month + '-01', to: last < today ? last : today };
}
