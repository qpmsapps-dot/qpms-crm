import { assertRetailMis, retailMisState, retailOperationsRoles, retailOperationsProfileStates, centralOperationsProfileAllowed, isCentralOperationsAccess } from '../shared/retailMisAccess.js';
import { indiaToday } from '../shared/retailAttendance.js';

// Return current operational fields only. Verified HK officer viewers can read today's
// recorded actual travel; never select payable KM, rates, claims or GPS history.
function requireRows(result, source) {
  if (result.error) throw Object.assign(Error(source + ' unavailable.'), { statusCode: 503 });
  return result.data || [];
}
const key = value => String(value || '').trim().toUpperCase();
const distinctSites = visits => new Set(visits.map(v => key(v.site_name || v.site_code)).filter(Boolean)).size;
const numericReading=value=>(typeof value==='number'||typeof value==='string'&&value.trim())
  ? Number(value) : null;
export const storedAllowanceColumns='eligible_km,rate_per_km,petrol_amount,travel_mode';
export function storedOfficerAllowance(attendance) {
  const stored=value=>{
    const reading=numericReading(value);
    return Number.isFinite(reading)?reading:null;
  };
  const mode=key(attendance?.travel_mode).toLowerCase();
  return {
    travel_mode:['bike','own_vehicle','car','auto','bus','train','other'].includes(mode)?mode:null,
    payable_km:stored(attendance?.eligible_km),
    rate_per_km:stored(attendance?.rate_per_km),
    petrol_amount:stored(attendance?.petrol_amount),
  };
}
const matchesCurrentAttendance=(a,live)=>!a?.id||!live.attendance_id||live.attendance_id===a.id;
const VERIFIED_SITE_LIST_LIMIT=20;
const checkinNotCancelled=visit=>![visit.status,visit.visit_status]
  .some(value=>/CANCELLED|CANCELED|VOIDED|DELETED|REJECTED/i.test(String(value||'')));

const validWorkCoordinates = (latitude, longitude, accuracy) =>
  Number.isFinite(latitude) && Number.isFinite(longitude) && Number.isFinite(accuracy) &&
  Math.abs(latitude)<=90 && Math.abs(longitude)<=180 && !(latitude===0 && longitude===0) &&
  accuracy>0 && accuracy<=1000;

// Read only one usable historical work fix per authorized officer. The roster is
// enforced before any GPS read. Never expose the log, session or device payload.
async function lastKnownWorkPins(client, codes, now) {
  const pinned=new Map();
  const today=indiaToday(new Date(now));
  for(let offset=0;offset<codes.length;offset+=5){
    const batch=codes.slice(offset,offset+5);
    const candidateGroups=await Promise.all(batch.map(async code=>{
      const result=await client.from('fo_location_logs')
        .select('id,employee_code,fo_user_id,attendance_id,latitude,longitude,accuracy,captured_at,source,is_mocked')
        .eq('fo_user_id',code).eq('source','mobile').eq('is_mocked',false)
        .not('attendance_id','is',null).lte('captured_at',new Date(now).toISOString())
        .gt('accuracy',0).lte('accuracy',1000)
        .order('captured_at',{ascending:false}).order('id',{ascending:false}).limit(32);
      return requireRows(result,'Last work locations').filter(row=>key(row.employee_code)===code &&
        row.attendance_id && key(row.source)==='MOBILE' && row.is_mocked===false &&
        validWorkCoordinates(numericReading(row.latitude),numericReading(row.longitude),numericReading(row.accuracy)));
    }));
    const candidates=candidateGroups.flat();
    const ids=[...new Set(candidates.map(row=>row.attendance_id))];
    if(!ids.length)continue;
    const sessions=requireRows(await client.from('fo_attendance')
      .select('id,employee_code,fo_user_id,attendance_date,login_time,logout_time,status,metadata')
      .in('employee_code',batch).in('id',ids),'Last work location sessions');
    const byId=new Map(sessions.map(row=>[row.id,row]));
    for(const row of candidates){
      const code=key(row.employee_code),session=byId.get(row.attendance_id),time=Date.parse(row.captured_at);
      const owner=key(row.fo_user_id);
      if(pinned.has(code)||!session||key(session.employee_code)!==code||!owner ||
          ![code,key(session.fo_user_id)].includes(owner))continue;
      const login=Date.parse(session.login_time),closed=Date.parse(session.logout_time);
      const status=key(session.status),reopen=session.metadata;
      if(/CANCELL?ED|REJECT|VOID|DELET/.test(status) ||
          (!Number.isFinite(closed)&&(session.logout_time!=null||session.attendance_date!==today||status!=='ACTIVE')))continue;
      const end=Math.min(Number.isFinite(closed)?closed:now,now);
      if(!(time>=login && time<=end))continue;
      if(reopen?.reopened_after_end_day===true||reopen?.reopen_count>0||reopen?.last_reopened_at||reopen?.previous_logout_time){
        const previousEnd=Date.parse(reopen.previous_logout_time),restart=Date.parse(reopen.last_reopened_at);
        if(!(previousEnd>=login&&restart>previousEnd&&restart<end) ||
            !(time>=restart || Number(reopen.reopen_count)===1&&time<=previousEnd))continue;
      }
      pinned.set(code,{latitude:Number(row.latitude),longitude:Number(row.longitude),pin_observed_at:row.captured_at});
    }
  }
  return pinned;
}

export async function retailHkMisOperations(client, access, input = {}) {
  const central=isCentralOperationsAccess(access);
  if (!central && access?.role !== 'MIS_HK') {
    throw Object.assign(Error('HK MIS access required.'), { statusCode: 403 });
  }
  assertRetailMis(access, 'attendance-hk');
  const grantedStates = [...new Set((access.states || []).map(retailMisState).filter(Boolean))];
  const apStates=['AP-1','AP-2'];
  const combined=input.mapScope==='ap-combined', all=central&&input.mapScope==='all';
  if(all&&input.state!=null || input.mapScope!=null && !combined && !all || combined && (input.state!=null || input.presenceOnly!==true ||
      !apStates.every(state=>grantedStates.includes(state)))) {
    throw Object.assign(Error('AP Combined requires both AP Operations grants.'),{statusCode:403});
  }
  const requestedState = input.state ? retailMisState(input.state) : null;
  if(input.state && (!requestedState || !grantedStates.includes(requestedState))) {
    throw Object.assign(Error('Outside assigned Operations state.'), {statusCode:403});
  }
  const states = combined ? apStates : requestedState ? [requestedState] : grantedStates;
  const rosterView=central || combined || input.presenceOnly===true && Boolean(requestedState);
  // AP HK MIS is a presence-only view, including on the legacy URL.
  const presenceOnly = input.presenceOnly===true || grantedStates.some(state=>['AP-1','AP-2'].includes(state));
  if (!states.length) throw Object.assign(Error('No authorized state.'), { statusCode: 403 });

  // Employee business must be explicitly Reliance Retail, never generic
  // Standalone/Hospital/IFMS or an unverified client-name match.
  const columns='id,employee_code,full_name,display_name,state,business,role,is_active,status';
  const direct = central ? requireRows(await client.from('profiles').select(columns).in('role',retailOperationsRoles(access)).eq('business','Reliance Retail').eq('is_active',true), 'Reliance Retail field users') : requireRows(await client.from('profiles').select(columns)
    .eq('role','FO').eq('business','Reliance Retail').eq('is_active',true).in('state',states.includes('KA')?[...states,'KN']:states), 'Reliance Retail officers');
  const regionalStates=states.filter(state=>['AP-1','AP-2'].includes(state));
  // Business-owner approval effective 2026-12-02: AP-1/AP-2 share AP FO operations.
  // MIS report/state grants and all existing module permissions remain separate.
  // AP-coded Retail FOs are visible in either authorized AP region; their
  // presence in a single region still requires that region's Store Master
  // match. Dual-grant Combined follows only these same assigned FO profiles.
  const apProfiles=!central&&regionalStates.length?requireRows(await client.from('profiles').select(columns)
    .eq('role','FO').eq('business','Reliance Retail').eq('is_active',true).eq('state','AP'),
    'Andhra Pradesh Retail officers'):[];
  const officerStates=profile=>central?retailOperationsProfileStates(profile).filter(s=>states.includes(s)):key(profile.state)==='AP'
    ?regionalStates
    :states.includes(retailMisState(profile.state))?[retailMisState(profile.state)]:[];
  const unique=new Map([...direct,...apProfiles].map(profile=>[profile.id||key(profile.employee_code),profile]));
  const profiles=[...unique.values()].filter(profile=>profile.is_active===true&&(central?centralOperationsProfileAllowed(access,profile,states):key(profile.role)==='FO')
    &&key(profile.business)==='RELIANCE RETAIL'&&key(profile.status)==='ACTIVE'
    &&key(profile.employee_code)&&officerStates(profile).length);

  const mayViewDetails=profile=>central || combined || rosterView && retailMisState(profile.state)===requestedState;
  const date = indiaToday();
  const scope = {date,states,read_only:true,presence_only:presenceOnly,...(combined?{map_scope:'ap-combined'}:all?{map_scope:'all'}:{})};
  if (!profiles.length) return {...scope,officers:[]};
  const codes = [...new Set(profiles.map(p => key(p.employee_code)))];
  if(central&&codes.length!==profiles.length)throw Object.assign(Error('Central Operations roster contains a duplicate employee identity.'),{statusCode:409});
  const start = new Date(date + 'T00:00:00+05:30');
  const end = new Date(start.getTime() + 86400000);
  const visitQuery=client.from('fo_site_visits')
    .select('id,attendance_id,employee_code,state,business,site_name,site_code,store_code,retail_store_id,check_in_time,check_out_time,checkout_time,status,visit_status')
    .in('employee_code',codes).in('business',['Retail','Reliance Retail'])
    .gte('check_in_time',start.toISOString()).lt('check_in_time',end.toISOString());
  if(!rosterView)visitQuery.in('state',regionalStates.length?[...states,'AP']:states);
  const allowanceCodes=new Set(profiles.filter(mayViewDetails).map(profile=>key(profile.employee_code)));
  const nonAllowanceCodes=codes.filter(code=>!allowanceCodes.has(code));
  const attendanceQuery=(selectedCodes, includeAllowance)=>selectedCodes.length
    ?client.from('fo_attendance')
      .select('id,employee_code,attendance_date,login_time,logout_time,status,updated_at'
        +(rosterView?',actual_travel_km':'')+(includeAllowance?','+storedAllowanceColumns:''))
      .in('employee_code', selectedCodes).eq('attendance_date', date)
      .order('updated_at', { ascending: false })
    :{data:[]};
  const [scopedAttendances, otherAttendances, statuses, visits] = await Promise.all([
    attendanceQuery([...allowanceCodes],true),
    attendanceQuery(nonAllowanceCodes,false),
    client.from('fo_live_status')
      .select('fo_user_id,attendance_id,active_site_visit_id,latitude,longitude,last_seen_at,is_online,is_tracking,accuracy')
      .in('fo_user_id', codes)
      .order('last_seen_at', { ascending: false }),
    visitQuery.order('check_in_time',{ascending:false}),
  ]);
  const attendanceRows = [...requireRows(scopedAttendances, 'FO attendance'), ...requireRows(otherAttendances, 'FO attendance')];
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
  const ownTodayAttendanceByCode = new Map();
  const liveByCode = new Map();
  const visitByCode = new Map();
  for (const row of attendanceRows) {
    const code = key(row.employee_code);
    if(row.attendance_date!==date)continue;
    if (!attendanceByCode.has(code)) attendanceByCode.set(code, row);
    if(rosterView && row.id){
      const own=ownTodayAttendanceByCode.get(code)||new Map();
      own.set(row.id,row);ownTodayAttendanceByCode.set(code,own);
    }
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
    // Generic AP profiles can be followed away from a site only in dual-grant
    // Combined. A single AP subgroup hasn't verified their home assignment.
    const officerViewer=mayViewDetails(profile);
    const ownVisits = (visitByCode.get(code) || []).filter(v=>{
      const region=visitState(v);
      return ['RETAIL','RELIANCE RETAIL'].includes(key(v.business)) && Boolean(region) &&
        (officerViewer || officerStates(profile).includes(region));
    });
    const ended = Boolean(a?.logout_time) || /END|CLOS|STOP/i.test(a?.status || '');
    const started = Boolean(a?.login_time);
    const active_today = started && !ended;
    const lastSeen = live?.last_seen_at || null;
    const signalAge=lastSeen?Date.now()-new Date(lastSeen).getTime():Infinity;
    const recentlySeen = signalAge>=0 && signalAge<10*60000;
    const now=Date.now();
    const currentSessionSignal=!officerViewer || (live && matchesCurrentAttendance(a,live) &&
      Date.parse(lastSeen)>=Date.parse(a?.login_time));
    const online = Boolean(active_today && live?.is_online && recentlySeen && currentSessionSignal);
    const latitude=numericReading(live?.latitude),longitude=numericReading(live?.longitude);
    // Single-region views still require the existing exact, current site match.
    // The verified roster viewer follows its officers on duty across regions.
    const currentVisit = online && live?.active_site_visit_id
      ? ownVisits.find(visit=>visit.id===live.active_site_visit_id &&
        matchesCurrentAttendance(a,live) && (!a?.id || !visit.attendance_id || visit.attendance_id===a.id) &&
        (key(visit.status)==='CHECKED IN'||key(visit.visit_status)==='CHECKED IN') &&
        !visit.check_out_time && !visit.checkout_time &&
        ![visit.status,visit.visit_status].some(value=>/CHECKED[ _-]*OUT|COMPLETED|CLOSED|CANCELLED|ENDED/i.test(String(value||''))) &&
        Date.parse(visit.check_in_time)>=Date.parse(a.login_time) && Date.parse(visit.check_in_time)<=now) : null;
    const currentStore=currentVisit?canonicalVisitStore(currentVisit):null;
    const accuracy=numericReading(live?.accuracy);
    const viewerPin=online && live?.is_tracking===true && Number.isFinite(accuracy) &&
      accuracy>0 && accuracy<=1000 && !(latitude===0 && longitude===0);
    const locationInScope = officerViewer ? viewerPin : !presenceOnly || Boolean(currentVisit);
    const validCoordinates = locationInScope && Number.isFinite(latitude) && Number.isFinite(longitude)
      && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
    const summary = {
      employee_code: code,
      name: profile.full_name || profile.display_name || code,
      ...(central?{role:profile.role}:{}),
      state: officerStates(profile).sort().join(' / '),
      active_today,
      online,
      day_status: ended ? 'Ended Day' : started ? 'Active Today' : 'Not Started',
      last_seen_at: lastSeen,
      latitude: validCoordinates ? latitude : null,
      longitude: validCoordinates ? longitude : null,
    };
    const actual=numericReading(a?.actual_travel_km);
    const verifiedToday=officerViewer?ownVisits.filter(visit=>{
      const checked=Date.parse(visit.check_in_time);
      if(!visit.id||!checkinNotCancelled(visit)||!(checked>=+start && checked<+end && checked<=now))return false;
      const session=visit.attendance_id ? ownTodayAttendanceByCode.get(code)?.get(visit.attendance_id) : a;
      if(!session || !(checked>=Date.parse(session.login_time)) ||
        (session.logout_time&&!(checked<=Date.parse(session.logout_time))))return false;
      return [visit.status,visit.visit_status]
        .some(value=>['CHECKED IN','CHECKED OUT','COMPLETED','CLOSED'].includes(key(value)));
    }).sort((first,second)=>Date.parse(first.check_in_time)-Date.parse(second.check_in_time) ||
      String(first.id).localeCompare(String(second.id))):[];
    const uniqueVerifiedToday=[...new Map(verifiedToday.map(visit=>[visit.id,visit])).values()];
    const verifiedSites=uniqueVerifiedToday.slice(-VERIFIED_SITE_LIST_LIMIT).map(visit=>{
      const store=canonicalVisitStore(visit);
      const closed=Boolean(visit.check_out_time||visit.checkout_time)||[visit.status,visit.visit_status]
        .some(value=>['CHECKED OUT','COMPLETED','CLOSED'].includes(key(value)));
      return {site_name:store.store_name?.trim()||store.store_code,site_code:store.store_code,
        status:closed?'Checked Out':'Checked In'};
    });
    if (presenceOnly) return {...summary,current_site:currentStore?.store_name?.trim()||currentStore?.store_code||null,
      current_site_code:currentStore?.store_code||null,
      pin_kind:validCoordinates?(currentStore?'verified_site':officerViewer?'live_gps':null):null,
      ...(officerViewer?{viewer_details_allowed:true,...storedOfficerAllowance(a),actual_travel_km:Number.isFinite(actual)&&actual>=0?actual:null,
        verified_visits_today:uniqueVerifiedToday.length,verified_sites_today:verifiedSites}:{})};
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
  // Explicit last-known pins supplement, never replace, a qualified live pin.
  if(presenceOnly){
    const fallbackCodes=officers.filter(officer=>officer.viewer_details_allowed && officer.latitude===null)
      .map(officer=>officer.employee_code);
    const lastKnown=await lastKnownWorkPins(client,fallbackCodes,Date.now());
    for(const officer of officers){
      const fallback=lastKnown.get(officer.employee_code);
      if(fallback)Object.assign(officer,fallback,{pin_kind:'last_known_gps'});
    }
  }
  return {...scope,officers,location_type:'last_known'};
}
