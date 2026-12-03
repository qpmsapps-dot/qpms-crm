import { assertRetailMis, retailMisState } from '../shared/retailMisAccess.js';
import { indiaToday } from '../shared/retailAttendance.js';
import { normalizeGpsEvidence, planGpsSegments } from './foCanonicalKmEngineV2.js';

const DAY = 86400000;
const AP = ['AP-1', 'AP-2'];
const MAX_SESSIONS = 8;
const MAX_LOGS = 6000;
const MAX_POINTS = 480;
const MAX_SEGMENTS = 40;
const PAGE = 250;
const norm = value => String(value ?? '').trim().toUpperCase();
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const unavailable = () => fail(503, 'HK MIS Operations route is temporarily unavailable.');
const iso = time => new Date(time).toISOString();

function rows(result) {
  if (result.error || !Array.isArray(result.data)) throw unavailable();
  return result.data;
}
function parseDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const date = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(date) && iso(date).slice(0, 10) === value ? date : NaN;
}
function position(point) {
  return [Number(point.latitude.toFixed(4)), Number(point.longitude.toFixed(4))];
}

// Failed, stationary, and discontinuous edges are not joined. No geocoding,
// inferred routes, raw evidence payloads, or raw GPS timestamps are returned.
function appendRoute(raw, attendance, now, result, budget) {
  const normalized = normalizeGpsEvidence({ rows: raw, attendance, now });
  const { segments } = planGpsSegments(normalized.points);
  let current = null;
  for (const edge of segments) {
    if (edge.status !== 'accepted_gps') {
      current = null;
      continue;
    }
    const from = position(edge.from), to = position(edge.to);
    if (from[0] === to[0] && from[1] === to[1]) continue;
    if (!current) {
      if (budget.points < 2 || result.length >= MAX_SEGMENTS) return;
      current = [from];
      result.push(current);
      budget.points--;
    }
    if (budget.points < 1) return;
    current.push(to);
    budget.points--;
  }
}

export async function retailHkMisOperationsRoute(client, access, input = {}, now = new Date()) {
  if (access?.role !== 'MIS_HK') throw fail(403, 'HK MIS Operations access required.');
  assertRetailMis(access, 'operations');
  const combined = input.map_scope === 'ap-combined';
  const selectedState = typeof input.state === 'string' ? retailMisState(input.state) : null;
  if (combined) {
    if (input.state != null) throw fail(400, 'Select one Operations scope.');
    for (const state of AP) assertRetailMis(access, 'operations', state);
  } else {
    if (input.map_scope != null || !selectedState) throw fail(400, 'Select one Operations scope.');
    assertRetailMis(access, 'operations', selectedState);
  }
  if (typeof input.employee_code !== 'string' || !/^[A-Z0-9_-]{1,64}$/i.test(input.employee_code)) {
    throw fail(400, 'Select a valid employee code.');
  }
  const employee_code = norm(input.employee_code);
  const today = indiaToday(now);
  const date = input.date === undefined ? today : input.date;
  const age = parseDay(today) - parseDay(date);
  if (!(age >= 0 && age < 31 * DAY)) throw fail(400, 'Choose one of the last 31 calendar days (IST).');

  const profiles = rows(await client.from('profiles')
    .select('id,auth_user_id,employee_code,state,business,role,is_active,status')
    .eq('employee_code', employee_code).limit(2));
  const profile = profiles[0];
  const homeState = combined && norm(profile?.state) === 'AP' ? 'AP' : retailMisState(profile?.state);
  if (profiles.length !== 1 || norm(profile.employee_code) !== employee_code ||
      profile.is_active !== true || norm(profile.status) !== 'ACTIVE' || norm(profile.role) !== 'FO' ||
      norm(profile.business) !== 'RELIANCE RETAIL' ||
      !(combined ? ['AP', ...AP].includes(homeState) : homeState === selectedState)) {
    throw fail(404, 'Assigned Reliance Retail field officer not found.');
  }

  const sameOwner = new Set([employee_code, profile.id, profile.auth_user_id].map(norm).filter(Boolean));
  const dayStart = Date.parse(date + 'T00:00:00+05:30');
  const dayEnd = dayStart + DAY;
  const route_segments = [];
  const result = { employee_code, state:selectedState, map_scope:combined ? 'ap-combined' : null, date, route_segments };
  const sessions = rows(await client.from('fo_attendance')
    .select('id,employee_code,fo_user_id,attendance_date,login_time,logout_time,status,metadata')
    .eq('employee_code', employee_code).eq('attendance_date', date)
    .order('login_time').order('id').limit(MAX_SESSIONS + 1));
  if (sessions.length > MAX_SESSIONS) throw unavailable();
  const budget = { points: MAX_POINTS, logs: MAX_LOGS };

  for (const session of sessions) {
    if (!session.id || norm(session.employee_code) !== employee_code || session.attendance_date !== date ||
        !sameOwner.has(norm(session.fo_user_id))) continue;
    const login = Date.parse(session.login_time);
    const logout = Date.parse(session.logout_time);
    const status = norm(session.status);
    if (!(login >= dayStart && login < dayEnd)) continue;
    if (!Number.isFinite(logout) && (session.logout_time != null || date !== today || status !== 'ACTIVE')) continue;
    if (/CANCELL?ED|REJECT|VOID|DELET/.test(status)) continue;
    const end = Math.min(Number.isFinite(logout) ? logout : +now, +now, dayEnd - 1);
    if (!(end > login)) continue;

    const windows = [[login, end]];
    const reopen = session.metadata;
    if (reopen?.reopened_after_end_day === true || reopen?.reopen_count > 0 || reopen?.last_reopened_at || reopen?.previous_logout_time) {
      const priorEnd = Date.parse(reopen.previous_logout_time);
      const latestStart = Date.parse(reopen.last_reopened_at);
      if (!(priorEnd >= login && latestStart > priorEnd && latestStart < end)) continue;
      // Mobile stores only the latest reopening boundary. With multiple
      // restarts the earlier on-duty intervals cannot safely be reconstructed.
      windows.splice(0, 1, ...(Number(reopen.reopen_count) === 1 && priorEnd > login ? [[login, priorEnd]] : []), [latestStart, end]);
    }
    for (const [start, finish] of windows) {
      const evidence = [];
      for (let offset = 0; ; offset += PAGE) {
        const page = rows(await client.from('fo_location_logs')
          .select('id,attendance_id,fo_user_id,employee_code,latitude,longitude,accuracy,is_mocked,source,captured_at,logged_at,metadata')
          .eq('attendance_id', session.id).eq('source', 'mobile')
          .gte('captured_at', iso(start)).lte('captured_at', iso(finish))
          .order('captured_at').order('id').range(offset, offset + PAGE - 1));
        budget.logs -= page.length;
        if (budget.logs < 0) throw unavailable();
        for (const row of page) {
          const time = Date.parse(row.captured_at);
          if (row.attendance_id !== session.id || !sameOwner.has(norm(row.fo_user_id)) ||
              (row.employee_code && norm(row.employee_code) !== employee_code) ||
              norm(row.source) !== 'MOBILE' || !(time >= start && time <= finish) ||
              !(Number(row.accuracy) > 0)) continue;
          evidence.push({...row, fo_user_id:session.fo_user_id});
        }
        if (page.length < PAGE) break;
      }
      appendRoute(evidence, session, now, route_segments, budget);
      if (budget.points < 2 || route_segments.length >= MAX_SEGMENTS) break;
    }
    if (budget.points < 2 || route_segments.length >= MAX_SEGMENTS) break;
  }
  return result;
}
