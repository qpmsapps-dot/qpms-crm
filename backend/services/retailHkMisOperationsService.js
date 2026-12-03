import { assertRetailMis, retailMisState } from '../shared/retailMisAccess.js';
import { isWithinAndhraPradeshInterior } from '../shared/andhraPradeshGps.js';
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
  const apStates=['AP-1','AP-2'];
  const combined=input.mapScope==='ap-combined';
  if(input.mapScope!=null && !combined || combined && (input.state!=null || input.presenceOnly!==true ||
      !apStates.every(state=>grantedStates.includes(state)))) {
    throw Object.assign(Error('AP Combined requires both AP Operations grants.'),{statusCode:403});
  }
  const requestedState = input.state ? retailMisState(input.state) : null;
  if(input.state && (!requestedState || !grantedStates.includes(requestedState))) {
    throw Object.assign(Error('Outside assigned Operations state.'), {statusCode:403});
  }
  const states = combined ? apStates : requestedState ? [requestedState] : grantedStates;
  // AP HK MIS is a presence-only view, including on the legacy URL.
  const presenceOnly = input.presenceOnly===true || grantedStates.some(state=>['AP-1','AP-2'].includes(state));
  if (!states.length) throw Object.assign(Error('No authorized state.'), { statusCode: 403 });

  // Employee business must be explicitly Reliance Retail, never generic
  // Standalone/Hospital/IFMS or an unverified client-name match.
  const columns='id,employee_code,full_name,display_name,state,business,role,is_active,status';
  const direct = requireRows(await client.from('profiles').select(columns)
    .eq('role','FO').eq('business','Reliance Retail').eq('is_active',true).in('state',states), 'Reliance Retail officers');
  const regionalStates=states.filter(state=>['AP-1','AP-2'].includes(state));
  // Business-owner approval effective 2026-12-02: AP-1/AP-2 share AP FO operations.
  // MIS report/state grants and all existing module permissions remain separate.
  // AP-coded Retail FOs are visible in either authorized AP region; their
  // visits still require the selected region's canonical Store Master match.
  const apProfiles=regionalStates.length?requireRows(await client.from('profiles').select(columns)
    .eq('role','FO').eq('business','Reliance Retail').eq('is_active',true).eq('state','AP'),
    'Andhra Pradesh Retail officers'):[];
  const officerStates=profile=>key(profile.state)==='AP'
    ?regionalStates
    :states.includes(retailMisState(profile.state))?[retailMisState(profile.state)]:[];
  const unique=new Map([...direct,...apProfiles].map(profile=>[profile.id||key(profile.employee_code),profile]));
  const profiles=[...unique.values()].filter(profile=>profile.is_active===true&&key(profile.role)==='FO'
    &&key(profile.business)==='RELIANCE RETAIL'&&key(profile.status)==='ACTIVE'
    &&key(profile.employee_code)&&officerStates(profile).length);

  const date = indiaToday();
  const scope = {date,states,read_only:true,presence_only:presenceOnly,...(combined?{map_scope:'ap-combined'}:{})};
  if (!profiles.length) return {...scope,officers:[]};
  const codes = [...new Set(profiles.map(p => key(p.employee_code)))];
  const start = new Date(date + 'T00:00:00+05:30');
  const end = new Date(start.getTime() + 86400000);
  const [attendances, statuses, visits] = await Promise.all([
    client.from('fo_attendance')
      .select('id,employee_code,attendance_date,login_time,logout_time,status,updated_at')
      .in('employee_code', codes).eq('attendance_date', date)
      .order('updated_at', { ascending: false }),
    client.from('fo_live_status')
      .select('fo_user_id,attendance_id,active_site_visit_id,latitude,longitude,last_seen_at,is_online,is_tracking,accuracy')
      .in('fo_user_id', codes)
      .order('last_seen_at', { ascending: false }),
    client.from('fo_site_visits')
      .select('id,attendance_id,employee_code,state,business,site_name,site_code,store_code,retail_store_id,check_in_time,check_out_time,checkout_time,status,visit_status')
      .in('employee_code', codes).in('state', regionalStates.length?[...states,'AP']:states)
      .in('business', ['Retail', 'Reliance Retail'])
      .gte('check_in_time', start.toISOString()).lt('check_in_time', end.toISOString())
      .order('check_in_time', { ascending: false }),
  ]);
  const attendanceRows = requireRows(attendances, 'FO attendance');
  const liveRows = requireRows(statuses, 'FO status');
  const visitRows = requireRows(visits, 'FO site visits');
  const isAp=value=>['AP','AP-1','AP-2'].includes(key(value));
  const visitCode=visit=>key(visit.store_code)||key(visit.site_code);
  // AP requires canonical mapping even for the legacy endpoint. The read-only
  // presence card requires the same canonical match in every allowed region.
  const storeCodes=[...new Set(visitRows.filter(row=>presenceOnly||isAp(row.state)).map(visitCode).filter(Boolean))];
  const catalog=storeCodes.length?requireRows(await client.from('reliance_retail_store_master')
    .select('id,store_code,store_name,state').in('store_code',storeCodes),'Visit Store Master'):[];
  const byStoreCode=new Map();
  for(const store of catalog){const code=key(store.store_code);if(!byStoreCode.has(code))byStoreCode.set(code,[]);byStoreCode.get(code).push(store);}
  const canonicalVisitStore=row=>{
    const matches=byStoreCode.get(visitCode(row))||[];
    if(matches.length!==1||row.retail_store_id&&row.retail_store_id!==matches[0].id)return null;
    const store=matches[0],region=retailMisState(store.state);
    if(!region)return null;
    const matchingRegion=key(row.state)==='AP'?['AP-1','AP-2'].includes(region):retailMisState(row.state)===region;
    return matchingRegion?store:null;
  };
  const visitState=row=>isAp(row.state)||presenceOnly
    ?retailMisState(canonicalVisitStore(row)?.state)
    :retailMisState(row.state);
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
    const signalAge=lastSeen?Date.now()-new Date(lastSeen).getTime():Infinity;
    const recentlySeen = signalAge>=0 && signalAge<10*60000;
    const online = Boolean(active_today && live?.is_online && recentlySeen);
    const latitude = live?.latitude == null ? null : Number(live.latitude);
    const longitude = live?.longitude == null ? null : Number(live.longitude);
    // Single-region views require the existing exact, current site match.
    // Only dual-grant Combined can display in-state GPS between site visits.
    const currentVisit = online && live?.active_site_visit_id
      ? ownVisits.find(visit=>visit.id===live.active_site_visit_id &&
        (!a?.id || (!live.attendance_id || live.attendance_id===a.id) && (!visit.attendance_id || visit.attendance_id===a.id)) &&
        (key(visit.status)==='CHECKED IN'||key(visit.visit_status)==='CHECKED IN') &&
        !visit.check_out_time && !visit.checkout_time &&
        ![visit.status,visit.visit_status].some(value=>/CHECKED[ _-]*OUT|COMPLETED|CLOSED|CANCELLED|ENDED/i.test(String(value||''))) &&
        Date.parse(visit.check_in_time)>=Date.parse(a.login_time) && Date.parse(visit.check_in_time)<=Date.now()) : null;
    const currentStore=currentVisit?canonicalVisitStore(currentVisit):null;
    const accuracy=live?.accuracy==null?null:Number(live.accuracy);
    const withinCombined=combined && online && live?.is_tracking===true && Number.isFinite(accuracy) &&
      accuracy>0 && accuracy<=1000 && isWithinAndhraPradeshInterior(latitude,longitude);
    const locationInScope = combined ? withinCombined : !presenceOnly || Boolean(currentVisit);
    const validCoordinates = locationInScope && Number.isFinite(latitude) && Number.isFinite(longitude)
      && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
    const summary = {
      employee_code: code,
      name: profile.full_name || profile.display_name || code,
      state: officerStates(profile).sort().join(' / '),
      active_today,
      online,
      day_status: ended ? 'Ended Day' : started ? 'Active Today' : 'Not Started',
      last_seen_at: lastSeen,
      latitude: validCoordinates ? latitude : null,
      longitude: validCoordinates ? longitude : null,
    };
    if (presenceOnly) return {...summary,current_site:currentStore?.store_name?.trim()||currentStore?.store_code||null,
      current_site_code:currentStore?.store_code||null,
      pin_kind:validCoordinates?(currentStore?'verified_site':combined?'live_gps':null):null};
    return {...summary,
      start_time: a?.login_time || null,
      end_time: a?.logout_time || null,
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
  return {...scope,officers,location_type:'last_known'};
}
