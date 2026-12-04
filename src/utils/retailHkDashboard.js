import { reportingState, storeKey } from '../../backend/shared/retailAttendance.js';
import { retailMisState } from '../../backend/shared/retailMisAccess.js';
import { loadHkMisTraining } from './retailHkMisTraining.js';

const root = '/api/reliance-retail/mis';
const emptyCleaning = { scheduled: 0, completed: 0, pending: 0, not_completed: 0 };
const invalid = () => Error('The server did not confirm a complete authorized HK MIS dashboard.');

export async function loadHkDashboard(request, range, signal) {
  const get = (path, params) => request({ url: root + path, params, signal });
  const { data } = await get('/access');
  const access = data?.result;
  if (access?.role !== 'MIS_HK' || access.active !== true || !Array.isArray(access.states) ||
      !Array.isArray(access.modules) || !['dashboard','attendance-hk','cleaning','training-hk'].every(key => access.modules.includes(key))) throw invalid();
  const states = [...new Set(access.states.map(retailMisState))];
  if (!states.length || states.includes(null)) throw invalid();
  const allowed = new Set(states);
  const projects = [get('/hk-standard/attendance', { cutoff: range.to, view: 'mtd' }), get('/cleaning/report', range),
    loadHkMisTraining(args => request({ ...args, signal }), range)];
  const [a, c, t] = await Promise.all(projects);
  const attendance = a.data?.result, cleaning = c.data?.report;
  if (attendance?.scope !== 'hk-mis' || attendance.requested_cutoff !== range.to || !Array.isArray(attendance.states) ||
      !Array.isArray(attendance.trend) || !Array.isArray(attendance.stores) || cleaning?.complete !== true ||
      cleaning.from !== range.from || cleaning.to !== range.to || !Array.isArray(cleaning.stores) ||
      !Array.isArray(cleaning.summary?.rows) || !Array.isArray(cleaning.summary?.stores)) throw invalid();
  const inventory = new Map();
  for (const source of [cleaning.stores, t.snapshot.stores]) {
    for (const s of source) {
      if (!s.id || !storeKey(s.store_code) || !allowed.has(retailMisState(s.state))) throw invalid();
      const previous = inventory.get(s.id);
      if (previous && (retailMisState(previous.state) !== retailMisState(s.state) || storeKey(previous.store_code) !== storeKey(s.store_code))) throw invalid();
      inventory.set(s.id, { id: s.id, state: s.state, store_code: s.store_code, store_name: s.store_name });
    }
  }
  const statesForReport = new Set(states.map(reportingState));
  for (const rows of [attendance.states, cleaning.summary.rows]) {
    if (rows.some(r => !statesForReport.has(reportingState(r.state))) || new Set(rows.map(r => reportingState(r.state))).size !== rows.length) throw invalid();
  }
  for (const r of attendance.stores) {
    if (!r.id || !storeKey(r.store_code) || !allowed.has(retailMisState(r.source_state || r.state))) throw invalid();
    if (!inventory.has(r.id)) inventory.set(r.id, { id: r.id, state: r.source_state || r.state, store_code: r.store_code, store_name: r.store_name });
    if (retailMisState(inventory.get(r.id).state) !== retailMisState(r.source_state || r.state)) throw invalid();
  }
  const stores = [...inventory.values()].sort((a,b) => a.store_code.localeCompare(b.store_code));
  const cleaningRows = new Map(cleaning.summary.rows.map(r => [reportingState(r.state), r]));
  const storeCleaning = new Map();
  for (const r of cleaning.summary.stores) {
    if (!inventory.has(r.store_id) || reportingState(r.state) !== reportingState(inventory.get(r.store_id).state) || storeCleaning.has(r.store_id)) throw invalid();
    storeCleaning.set(r.store_id,r);
  }
  const trainingCounts = new Map(), trainingStoreCounts = new Map();
  for (const row of t.rows) {
    const state = reportingState(row.state);
    trainingCounts.set(state, (trainingCounts.get(state) || 0) + 1);
    trainingStoreCounts.set(row.canonical_store_id, (trainingStoreCounts.get(row.canonical_store_id) || 0) + 1);
  }
  const attendanceRow = r => ({ state: r.state, store_id: r.id, complete: r.complete === true && Boolean(attendance.attendance_cutoff),
    hk_actual: r.hk_actual, hk_target: r.hk_target });
  return { ...range, stores, assignedStates: states, modules: {
    attendance: { status: 'ready', rows: attendance.states.map(attendanceRow), stores: attendance.stores.map(attendanceRow),
      trend: attendance.trend, attendance_cutoff: attendance.attendance_cutoff },
    cleaning: { status: 'ready', schedule_available: cleaning.summary.schedule_available,
      rows: [...statesForReport].map(state => ({ ...emptyCleaning, ...cleaningRows.get(state), state })),
      stores: stores.map(s => ({ ...emptyCleaning, ...storeCleaning.get(s.id), state: s.state, store_id: s.id })) },
    soft: { status: 'ready', rows: [...statesForReport].map(state => ({ state, completed: trainingCounts.get(state) || 0 })),
      stores: stores.map(s => ({ state: s.state, store_id: s.id, completed: trainingStoreCounts.get(s.id) || 0 })) },
  }};
}

export async function loadHkDashboardTrend(request, { cutoff, store, states, signal }) {
  const groups = store || !states?.length ? [''] : states;
  const reports = await Promise.all(groups.map(async state => {
    const { data } = await request({ url: root + '/hk-standard/attendance', params: { cutoff, store, state, view: 'mtd' }, signal });
    const r = data?.result;
    if (r?.scope !== 'hk-mis' || r.requested_cutoff !== cutoff || !Array.isArray(r.trend)) throw invalid();
    return r;
  }));
  if (reports.length === 1) return reports[0];
  const byDay = reports.map(r => new Map(r.trend.map(row => [row.date,row])));
  const dates = [...new Set(byDay.flatMap(m => [...m.keys()]))].sort();
  return {
    trend_latest_imported_date: reports.map(r => r.trend_latest_imported_date).filter(Boolean).sort().at(-1),
    trend: dates.map(date => {
      const points = byDay.map(m => m.get(date));
      const valid = points.every(p => p?.complete && Number.isFinite(p.hk_actual) && Number.isFinite(p.hk_target));
      const credits = valid ? points.reduce((v,p) => v+p.hk_actual,0) : 0;
      const target = valid ? points.reduce((v,p) => v+p.hk_target,0) : 0;
      return { date, complete: valid && target > 0, hk_pct: valid && target > 0 ? Math.round(credits/target*1000)/10 : null };
    }),
  };
}
