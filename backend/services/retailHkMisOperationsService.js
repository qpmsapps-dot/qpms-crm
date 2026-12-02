import { assertRetailMis, retailMisState } from '../shared/retailMisAccess.js';
import { indiaToday } from '../shared/retailAttendance.js';

// Purposefully return operational fields only. Never select or serialize
// route distance, GPS history, conveyance, rates, financial or KM columns.
function requireRows(result, source) {
  if (result.error) throw Object.assign(Error(source + ' unavailable.'), { statusCode: 503 });
  return result.data || [];
}
const key = value => String(value || '').trim().toUpperCase();
const distinctSites = visits => new Set(visits.map(v => key(v.site_name || v.site_code)).filter(Boolean)).size;

export async function retailHkMisOperations(client, access, input = {}) {
  if (access?.role !== 'MIS_HK') {
    throw Object.assign(Error('HK MIS access required.'), { statusCode: 403 });
  }
  assertRetailMis(access, 'attendance-hk');
  const grantedStates = [...new Set((access.states || []).map(retailMisState).filter(Boolean))];
  const requestedState = input.state ? retailMisState(input.state) : null;
  if(input.state && (!requestedState || !grantedStates.includes(requestedState))) {
    throw Object.assign(Error('Outside assigned Operations state.'), {statusCode:403});
  }
  const states = requestedState ? [requestedState] : grantedStates;
  if (!states.length) throw Object.assign(Error('No authorized state.'), { statusCode: 403 });

  // Employee business must be explicitly Reliance Retail, never generic
  // Standalone/Hospital/IFMS or an unverified client-name match.
  const columns='id,employee_code,full_name,display_name,state,business,role,is_active,status';
  const direct = requireRows(await client.from('profiles').select(columns)
    .eq('role','FO').eq('business','Reliance Retail').eq('is_active',true).in('state',states), 'Reliance Retail officers');
  const regionalStates=states.filter(state=>['AP-1','AP-2'].includes(state));
  const membership=new Map();
  if(regionalStates.length){
    const zones=requireRows(await client.from('reliance_retail_zones').select('id,state,status')
      .in('state',regionalStates).eq('status','Active'),'Retail regional assignments')
      .filter(zone=>zone.status==='Active'&&regionalStates.includes(zone.state));
    const zoneStates=new Map(zones.map(zone=>[zone.id,zone.state]));
    if(zones.length){
      const assignments=requireRows(await client.from('reliance_retail_zone_fo_assignments')
        .select('zone_id,fo_profile_id,fo_employee_code,status,effective_from,effective_to')
        .in('zone_id',zones.map(zone=>zone.id)).eq('status','Active'),'Retail FO assignments');
      const now=Date.now();
      for(const row of assignments){
        if(row.status!=='Active'||!zoneStates.has(row.zone_id)||!row.fo_profile_id||!key(row.fo_employee_code)
          ||!Number.isFinite(Date.parse(row.effective_from))||Date.parse(row.effective_from)>now
          ||row.effective_to!=null&&(!Number.isFinite(Date.parse(row.effective_to))||Date.parse(row.effective_to)<=now))continue;
        const id=row.fo_profile_id+':'+key(row.fo_employee_code);
        if(!membership.has(id))membership.set(id,{code:key(row.fo_employee_code),states:new Set()});
        membership.get(id).states.add(zoneStates.get(row.zone_id));
      }
    }
  }
  // Generic AP is never itself a regional grant. Only effective, exact
  // profile/code-bound zone assignments admit an AP-coded officer.
  const assignedCodes=[...new Set([...membership.values()].map(row=>row.code))];
  const assigned=assignedCodes.length?requireRows(await client.from('profiles').select(columns)
    .eq('role','FO').eq('business','Reliance Retail').eq('is_active',true).eq('state','AP')
    .in('employee_code',assignedCodes),'Assigned Retail officers'):[];
  const officerStates=profile=>key(profile.state)==='AP'
    ?[...(membership.get(profile.id+':'+key(profile.employee_code))?.states||[])]
    :states.includes(retailMisState(profile.state))?[retailMisState(profile.state)]:[];
  const unique=new Map([...direct,...assigned].map(profile=>[profile.id||key(profile.employee_code),profile]));
  const profiles=[...unique.values()].filter(profile=>profile.is_active===true&&key(profile.role)==='FO'
    &&key(profile.business)==='RELIANCE RETAIL'&&key(profile.status)==='ACTIVE'
    &&key(profile.employee_code)&&officerStates(profile).length);

  const date = indiaToday();
  if (!profiles.length) return { date, states, officers: [], read_only: true };
  const codes = [...new Set(profiles.map(p => key(p.employee_code)))];
  const start = new Date(date + 'T00:00:00+05:30');
  const end = new Date(start.getTime() + 86400000);
  const [attendances, statuses, visits] = await Promise.all([
    client.from('fo_attendance')
      .select('employee_code,attendance_date,login_time,logout_time,status,updated_at')
      .in('employee_code', codes).eq('attendance_date', date)
      .order('updated_at', { ascending: false }),
    client.from('fo_live_status')
      .select('fo_user_id,latitude,longitude,last_seen_at,is_online,is_tracking,current_status')
      .in('fo_user_id', codes)
      .order('last_seen_at', { ascending: false }),
    client.from('fo_site_visits')
      .select('employee_code,state,business,site_name,site_code,store_code,retail_store_id,check_in_time,check_out_time,status')
      .in('employee_code', codes).in('state', regionalStates.length?[...states,'AP']:states)
      .in('business', ['Retail', 'Reliance Retail'])
      .gte('check_in_time', start.toISOString()).lt('check_in_time', end.toISOString())
      .order('check_in_time', { ascending: false }),
  ]);
  const attendanceRows = requireRows(attendances, 'FO attendance');
  const liveRows = requireRows(statuses, 'FO status');
  const visitRows = requireRows(visits, 'FO site visits');
  const isAp=value=>['AP','AP-1','AP-2'].includes(key(value));
  const apCodes=[...new Set(visitRows.filter(row=>isAp(row.state)).map(row=>key(row.store_code||row.site_code)).filter(Boolean))];
  const catalog=apCodes.length?requireRows(await client.from('reliance_retail_store_master')
    .select('id,store_code,state').in('store_code',apCodes),'Visit Store Master'):[];
  const byStoreCode=new Map();
  for(const store of catalog){const code=key(store.store_code);if(!byStoreCode.has(code))byStoreCode.set(code,[]);byStoreCode.get(code).push(store);}
  const visitState=row=>{
    if(!isAp(row.state))return retailMisState(row.state);
    const matches=byStoreCode.get(key(row.store_code||row.site_code))||[];
    if(matches.length!==1||row.retail_store_id&&row.retail_store_id!==matches[0].id)return null;
    const canonical=retailMisState(matches[0].state);
    return ['AP-1','AP-2'].includes(canonical)&&(key(row.state)==='AP'||key(row.state)===canonical)?canonical:null;
  };
  const attendanceByCode = new Map();
  const liveByCode = new Map();
  const visitByCode = new Map();
  for (const row of attendanceRows) {
    const code = key(row.employee_code);
    if(row.attendance_date!==date)continue;
    if (!attendanceByCode.has(code)) attendanceByCode.set(code, row);
  }
  for (const row of liveRows) {
    const code = key(row.fo_user_id);
    if (!liveByCode.has(code)) liveByCode.set(code, row);
  }
  for (const row of visitRows) {
    const code = key(row.employee_code);
    if (!visitByCode.has(code)) visitByCode.set(code, []);
    visitByCode.get(code).push(row);
  }

  const officers = profiles.map(profile => {
    const code = key(profile.employee_code);
    const a = attendanceByCode.get(code);
    const live = liveByCode.get(code);
    const ownVisits = (visitByCode.get(code) || []).filter(v =>
      ['RETAIL','RELIANCE RETAIL'].includes(key(v.business)) &&
      officerStates(profile).includes(visitState(v)));
    const ended = Boolean(a?.logout_time) || /END|CLOS|STOP/i.test(a?.status || '');
    const started = Boolean(a?.login_time);
    const active_today = started && !ended;
    const lastSeen = live?.last_seen_at || null;
    const recentlySeen = lastSeen && Date.now() - new Date(lastSeen).getTime() < 10 * 60000;
    const online = Boolean(active_today && live?.is_online && recentlySeen);
    const latitude = live?.latitude == null ? null : Number(live.latitude);
    const longitude = live?.longitude == null ? null : Number(live.longitude);
    const validCoordinates = Number.isFinite(latitude) && Number.isFinite(longitude)
      && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
    return {
      employee_code: code,
      name: profile.full_name || profile.display_name || code,
      state: officerStates(profile).sort().join(' / '),
      active_today,
      online,
      day_status: ended ? 'Ended Day' : started ? 'Active Today' : 'Not Started',
      start_time: a?.login_time || null,
      end_time: a?.logout_time || null,
      last_seen_at: lastSeen,
      latitude: validCoordinates ? latitude : null,
      longitude: validCoordinates ? longitude : null,
      visited_count: distinctSites(ownVisits),
      visits: ownVisits.map(v => ({
        site_name: v.site_name || 'Site not recorded',
        site_code: v.site_code || null,
        check_in_time: v.check_in_time,
        check_out_time: v.check_out_time,
        status: v.check_out_time ? 'Checked Out' : 'Checked In',
      })),
    };
  }).sort((a,b) => a.state.localeCompare(b.state) || a.name.localeCompare(b.name));
  return { date, states, officers, read_only: true, location_type: 'last_known' };
}
