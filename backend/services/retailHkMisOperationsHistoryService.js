import { assertRetailMis, retailMisState, centralOperationsProfileAllowed, isCentralOperationsAccess } from '../shared/retailMisAccess.js';
import { storedAllowanceColumns, storedOfficerAllowance } from './retailHkMisOperationsService.js';
import { indiaToday } from '../shared/retailAttendance.js';

const DAY = 86400000;
const AP = ['AP-1', 'AP-2'];
const norm = value => String(value ?? '').trim().toUpperCase();
const error = (statusCode, message) => Object.assign(Error(message), {statusCode});
function rows(result) {
  if (result.error) throw error(503, 'HK MIS Operations History unavailable.');
  return result.data || [];
}
function parseDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const date = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === value ? date : NaN;
}
const iso = date => new Date(date).toISOString();
const istMidnight = date => Date.parse(date + 'T00:00:00+05:30');
const km = value => {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};
const visitCode = visit => norm(visit.store_code) || norm(visit.site_code);
const closedStatuses = ['CHECKED OUT','COMPLETED','CLOSED'];

async function allRows(createQuery) {
  const result = [];
  // Explicit deterministic pagination avoids a silent PostgREST max-row cut.
  for (let offset = 0; offset <= 5000; offset += 250) {
    const page = rows(await createQuery().range(offset, offset + 249));
    result.push(...page);
    if (result.length > 5000) break;
    if (page.length < 250) return result;
  }
  throw error(503, 'Operations History data volume exceeds the safe read limit.');
}

export async function retailHkMisOperationsHistory(client, access, input = {}, now = new Date()) {
  const central=isCentralOperationsAccess(access);
  if (!central && access?.role !== 'MIS_HK') throw error(403, 'HK MIS Operations access required.');
  assertRetailMis(access, 'operations');
  const combined = input.map_scope === 'ap-combined',all=central&&input.map_scope==='all';
  const selectedState = typeof input.state === 'string' ? retailMisState(input.state) : null;
  if (all) {if(input.state!=null)throw error(400,'Select one Operations scope.');} else if (combined) {
    if (input.state != null) throw error(400, 'Select one Operations scope.');
    for (const state of AP) assertRetailMis(access, 'operations', state);
  } else {
    if (input.map_scope != null || !selectedState) throw error(400, 'Select one Operations scope.');
    assertRetailMis(access, 'operations', selectedState);
  }
  const allowedStates = all ? access.states : combined ? ['AP', ...AP] : [selectedState];
  if (typeof input.employee_code !== 'string' || !/^[A-Z0-9_-]{1,64}$/i.test(input.employee_code)) {
    throw error(400, 'Select a valid employee code.');
  }
  const employee_code = norm(input.employee_code);
  const today = indiaToday(now);
  const from = input.from === undefined ? today : input.from;
  const to = input.to === undefined ? today : input.to;
  const fromDate = parseDay(from), toDate = parseDay(to);
  if (!Number.isFinite(fromDate) || !Number.isFinite(toDate) || toDate < fromDate ||
      toDate > parseDay(today) || toDate - fromDate >= 31 * DAY) {
    throw error(400, 'Choose up to 31 calendar days, ending no later than today (IST).');
  }

  // Do not select attendance or visits until the exact roster identity is confirmed.
  const profiles = rows(await client.from('profiles')
    .select('employee_code,state,business,role,is_active,status')
    .eq('employee_code', employee_code).limit(2));
  const profile = profiles[0];
  const homeState = combined && norm(profile?.state) === 'AP' ? 'AP' : retailMisState(profile?.state);
  if (profiles.length !== 1 || norm(profile.employee_code) !== employee_code ||
      profile.is_active !== true || norm(profile.status) !== 'ACTIVE' || norm(profile.business) !== 'RELIANCE RETAIL' || (central ? !centralOperationsProfileAllowed(access,profile,allowedStates) : norm(profile.role) !== 'FO' || !allowedStates.includes(homeState))) {
    throw error(404, 'Assigned Reliance Retail field officer not found.');
  }

  const start = istMidnight(from), end = istMidnight(to) + DAY;
  const [attendance, visits] = await Promise.all([
    allRows(() => client.from('fo_attendance')
      .select('id,employee_code,attendance_date,login_time,logout_time,actual_travel_km,updated_at,'+storedAllowanceColumns)
      .eq('employee_code', employee_code).gte('attendance_date', from).lte('attendance_date', to)
      .order('updated_at', {ascending:false, nullsFirst:false}).order('id')),
    allRows(() => client.from('fo_site_visits')
      .select('id,employee_code,attendance_id,business,state,site_code,store_code,retail_store_id,check_in_time,check_out_time,checkout_time,status,visit_status')
      .eq('employee_code', employee_code).in('business', ['Retail','Reliance Retail'])
      .gte('check_in_time', iso(start)).lt('check_in_time', iso(end))
      .order('check_in_time').order('id')),
  ]);
  const sessions = new Map();
  for (const session of attendance) {
    if (norm(session.employee_code) !== employee_code || !session.id ||
        !(parseDay(session.attendance_date) >= fromDate && parseDay(session.attendance_date) <= toDate)) continue;
    const day = sessions.get(session.attendance_date) || [];
    day.push(session);
    sessions.set(session.attendance_date, day);
  }
  const verified = [];
  const ids = new Set();
  for (const visit of visits) {
    const checked = Date.parse(visit.check_in_time);
    if (!visit.id || ids.has(visit.id) || norm(visit.employee_code) !== employee_code ||
        !['RETAIL','RELIANCE RETAIL'].includes(norm(visit.business)) ||
        !(checked >= start && checked < end && checked <= +now) || !visitCode(visit)) continue;
    const flags = [visit.status, visit.visit_status].map(norm);
    if (flags.some(flag => /CANCEL(L)?ED|VOID|DELET|REJECT/.test(flag)) ||
        !flags.some(flag => flag === 'CHECKED IN' || closedStatuses.includes(flag))) continue;
    const date = indiaToday(new Date(checked));
    const validSessions = (sessions.get(date) || []).filter(session =>
      (!visit.attendance_id || session.id === visit.attendance_id) &&
      checked >= Date.parse(session.login_time) &&
      (!session.logout_time || checked <= Date.parse(session.logout_time)));
    if (validSessions.length !== 1) continue;
    ids.add(visit.id);
    verified.push({visit, checked, date, flags});
  }

  const codes = [...new Set(verified.map(({visit}) => visitCode(visit)))];
  const catalog = new Map();
  // Bound in-filter length even for users visiting many distinct stores.
  for (let offset = 0; offset < codes.length; offset += 100) {
    const stores = await allRows(() => client.from('reliance_retail_store_master')
      .select('id,store_code,store_name,state').in('store_code', codes.slice(offset, offset + 100)).order('id'));
    for (const store of stores) {
      const code = norm(store.store_code);
      const candidates = catalog.get(code) || [];
      candidates.push(store);
      catalog.set(code, candidates);
    }
  }

  const days = [];
  const byDate = new Map();
  for (let date = fromDate; date <= toDate; date += DAY) {
    const key = iso(date).slice(0, 10);
    const session = sessions.get(key)?.[0];
    const row = {date:key, actual_travel_km:km(session?.actual_travel_km), ...storedOfficerAllowance(session), visits:[]};
    byDate.set(key, row);
    days.push(row);
  }
  for (const {visit, checked, date, flags} of verified) {
    const matches = catalog.get(visitCode(visit)) || [];
    const store = matches[0];
    if (matches.length !== 1 || (visit.retail_store_id && store.id !== visit.retail_store_id)) continue;
    const storeState = retailMisState(store.state);
    if (!storeState || (norm(visit.state) === 'AP' ? !AP.includes(storeState) : retailMisState(visit.state) !== storeState)) continue;
    const out = Date.parse(visit.check_out_time || visit.checkout_time);
    const validOut = out >= checked && out <= +now;
    byDate.get(date).visits.push({
      site_name: store.store_name?.trim() || store.store_code,
      site_code: store.store_code,
      status: validOut || flags.some(flag => closedStatuses.includes(flag)) ? 'Checked Out' : 'Checked In',
      check_in_time: iso(checked),
      check_out_time: validOut ? iso(out) : null,
    });
  }
  return {employee_code, state:selectedState, map_scope:all?'all':combined ? 'ap-combined' : null, from, to, days};
}
