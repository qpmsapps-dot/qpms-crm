import test from 'node:test';
import assert from 'node:assert/strict';
import {recalculateAttendanceTravelLegs,calculateTravelLegKm,verifiedTravelPolicyEnabled,activeGpsFirstPolicyEnabled,sparseGpsChainPolicyEnabled,alignVerifiedCheckoutDeparture} from '../foKmRecalculationService.js';
import {buildIncrementalKmPlan} from '../services/foKmIncrementalReconciliationService.js';

const time=n=>new Date(Date.parse('2026-12-21T03:00:00Z')+n*60000).toISOString();
const a={id:'a',employee_code:'FO1',fo_user_id:'FO1',attendance_date:'2026-12-21',login_time:time(0),logout_time:time(60),status:'Completed',travel_mode:'bike',payable_km_allowed:true,rate_per_km:4,total_approved_km:0,petrol_amount:0,start_latitude:12,start_longitude:75,end_latitude:12,end_longitude:75,metadata:{}};
const rows=Array.from({length:61},(_,i)=>({id:'g'+i,attendance_id:'a',employee_code:'FO1',fo_user_id:'FO1',source:'mobile',latitude:12,longitude:i<=20?75+i*.001:i<=30?75.02:75.02-(i-30)*.02/30,accuracy:8,is_mocked:false,captured_at:time(i),logged_at:time(i)}));
const visit={id:'v1',attendance_id:'a',check_in_time:time(20),check_out_time:time(45),check_in_latitude:12,check_in_longitude:75.02,check_out_latitude:12,check_out_longitude:75.01,checkout_location_status:'wrong_location',petrol_eligible_after_checkout:false,checkout_distance_meters:1100};
const db={from(){throw Error('Unexpected database or financial write');}};
const options=(attendance,visits,gps,enabled=true)=>({evidenceOnly:true,sharedRecovery:true,evidenceSnapshot:{attendance,visits,snapshots:[]},evidenceRows:gps,auditDelayedCheckout:false,environment:{KM_VERIFIED_DUTY_TRAVEL_ENABLED:enabled?'true':'false',KM_VERIFIED_DUTY_TRAVEL_EFFECTIVE_FROM:'2026-12-01',KM_VERIFIED_DUTY_TRAVEL_SCOPE:'ALL'},googleDirectionsContext:{enabled:false,maxCalls:0,callsAttempted:0}});
const final=r=>r.travel_legs.find(l=>l.type==='last_checkout_to_end_day');
test('wrong checkout remains a recorded attendance violation but accepted completed duty GPS pays the return',async()=>{
 const old=await recalculateAttendanceTravelLegs(db,'a',options(a,[visit],rows,false));
 assert.equal(final(old).payable,false);
 const result=await recalculateAttendanceTravelLegs(db,'a',options(a,[visit],rows));
 const leg=final(result);
 assert.equal(leg.payable,true,JSON.stringify(leg));
 assert.equal(leg.checkout_penalty_separated,true);
 assert.ok(leg.payable_km>1.5, JSON.stringify(leg));
 assert.ok(Date.parse(leg.from_time)<Date.parse(visit.check_out_time));
 assert.ok(leg.review_flags.includes('WRONG_LOCATION_CHECKOUT_ATTENDANCE_ALERT'));
 assert.equal(visit.petrol_eligible_after_checkout,false);
 assert.equal(visit.checkout_location_status,'wrong_location');
 const evidence={attendance:a,snapshots:[],visits:[visit],recoveries:[],corrections:[],originalRows:rows};
 const plan=buildIncrementalKmPlan(evidence,result,[]);
 assert.ok(plan.additionalKm>0);
 const credits=plan.legs.filter(l=>l.new_eligible_km>0).map(l=>({leg_key:l.leg_key,started_at:l.from_time,ended_at:l.to_time,added_km:l.new_eligible_km,applied_to_attendance:true,evidence:l}));
 const replay=buildIncrementalKmPlan({...evidence,attendance:{...a,total_approved_km:plan.additionalKm,petrol_amount:plan.additionalAmount}},result,credits);
 assert.equal(replay.additionalKm,0);
});
test('no site is needed: completed round trip to same start and end still earns verified GPS movement',async()=>{
 const result=await recalculateAttendanceTravelLegs(db,'a',options(a,[],rows));
 assert.equal(result.travel_legs.length,1);
 assert.equal(result.travel_legs[0].type,'full_day_no_site');
 assert.equal(result.travel_legs[0].payable,true,JSON.stringify(result.travel_legs[0]));
 assert.ok(result.travel_legs[0].payable_km>4);
});
test('invalid transport mode remains nonpayable regardless of a valid trace',async()=>{
 const train={...a,travel_mode:'train',payable_km_allowed:false,rate_per_km:0};
 const result=await recalculateAttendanceTravelLegs(db,'a',options(train,[visit],rows));
 assert.equal(result.travel_legs.reduce((s,l)=>s+l.payable_km,0),0);
});
test('wrong checkout with too little GPS remains manual review; whole Google route cannot replace it',async()=>{
 let requests=0;const oldFetch=globalThis.fetch;
 try{globalThis.fetch=async()=>{requests++;throw Error('Road request should not be issued for weak GPS');};
 const sparse=[rows[49],rows[50],rows[51]];
 const r=await calculateTravelLegKm({client:db,attendance:a,fromTime:time(45),toTime:time(60),fromLat:12,fromLng:75.01,toLat:12,toLng:75,legType:'last_checkout_to_end_day',options:{verifiedDutyTravel:true,verifiedRoadEndpoints:false,evidenceRows:sparse,googleDirectionsContext:{enabled:true,maxCalls:1,callsAttempted:0}}});
 assert.equal(r.payable,false);
 assert.equal(r.fallbackReason,'gps_present_but_insufficient_verified_movement');
 assert.equal(requests,0);
 }finally{globalThis.fetch=oldFetch;}
});
test('zero GPS with verified endpoints alone allows labelled road fallback; unverified endpoints do not',async()=>{
 const oldFetch=globalThis.fetch;let calls=0;
 try{globalThis.fetch=async()=>{calls++;return{ok:true,status:200,json:async()=>({status:'OK',routes:[{legs:[{distance:{value:1500},duration:{value:240}}]}]})};};
 const run=verified=>calculateTravelLegKm({client:db,attendance:a,fromTime:time(45),toTime:time(60),fromLat:12,fromLng:75.01,toLat:12,toLng:75,legType:'last_checkout_to_end_day',options:{verifiedDutyTravel:true,verifiedRoadEndpoints:verified,evidenceRows:[],googleMapsApiKey:'synthetic-only',googleDirectionsContext:{enabled:true,maxCalls:1,callsAttempted:0}}});
 assert.equal((await run(false)).payable,false);assert.equal(calls,0);
 const r=await run(true);assert.equal(r.legSource,'GOOGLE_ROUTE_FALLBACK');assert.equal(r.payable,true);assert.equal(calls,1);
 }finally{globalThis.fetch=oldFetch;}
});

test('policy fails closed outside the authorized date and single-attendance canary',()=>{
 const env={KM_VERIFIED_DUTY_TRAVEL_ENABLED:'true',KM_VERIFIED_DUTY_TRAVEL_EFFECTIVE_FROM:'2026-12-01',KM_VERIFIED_DUTY_TRAVEL_SCOPE:'12345678-1234-4234-a234-123456789abc'};
 const opts={evidenceOnly:true,sharedRecovery:true,environment:env};
 assert.equal(verifiedTravelPolicyEnabled(a,opts),false);
 assert.equal(verifiedTravelPolicyEnabled({...a,id:env.KM_VERIFIED_DUTY_TRAVEL_SCOPE},opts),true);
 assert.equal(verifiedTravelPolicyEnabled({...a,id:env.KM_VERIFIED_DUTY_TRAVEL_SCOPE,attendance_date:'2026-11-30'},opts),false);
 assert.equal(verifiedTravelPolicyEnabled(a,{...opts,environment:{...env,KM_VERIFIED_DUTY_TRAVEL_SCOPE:'ALL'}}),true);
 assert.equal(verifiedTravelPolicyEnabled(a,{...opts,environment:{...env,KM_VERIFIED_DUTY_TRAVEL_SCOPE:''}}),false);
});

test('verified checkout GPS recorded just before the same saved departure recalculates within exact lifecycle boundaries', async () => {
 const departure=rows[32];
 const checkout='2026-12-21T03:32:01.043827+00:00';
 const end='2026-12-21T04:00:00.000827+00:00';
 const day={...a,logout_time:end};
 const v={...visit,check_out_time:checkout,check_out_latitude:departure.latitude,check_out_longitude:departure.longitude};
 const saved={id:'saved-return',attendance_id:'a',started_at:checkout,ended_at:end,status:'completed',
   travel_mode:'bike',payable_km_allowed:true,rate_per_km:4,payable_km:0,calculated_km:0,
   start_lat:departure.latitude,start_lng:departure.longitude,end_lat:12,end_lng:75};
 const opts=options(day,[v],rows);
 opts.evidenceSnapshot.snapshots=[saved];
 const result=await recalculateAttendanceTravelLegs(db,'a',opts);
 const leg=final(result);
 assert.equal(leg.from_time,checkout,JSON.stringify(leg));
 assert.equal(leg.to_time,end);
 assert.equal(leg.persisted_travel_leg_id,saved.id);
 assert.equal(leg.checkout_penalty_separated,true);
 assert.ok(leg.review_flags.includes('VERIFIED_GPS_DEPARTURE_ALIGNED_TO_RECORDED_WINDOW'));
 const evidence={attendance:day,snapshots:[saved],visits:[v],recoveries:[],corrections:[],originalRows:rows};
 const plan=buildIncrementalKmPlan(evidence,result,[]);
 const returned=plan.legs.find(l=>l.type==='last_checkout_to_end_day');
 assert.equal(returned.evidence_status,'supported',JSON.stringify(returned));
 assert.ok(returned.new_eligible_km>0);
 const credits=plan.legs.filter(l=>l.new_eligible_km>0).map(l=>({leg_key:l.leg_key,started_at:l.from_time,ended_at:l.to_time,added_km:l.new_eligible_km,applied_to_attendance:true,evidence:l}));
 assert.equal(buildIncrementalKmPlan({...evidence,attendance:{...day,total_approved_km:plan.additionalKm,petrol_amount:plan.additionalAmount}},result,credits).additionalKm,0);
});

test('alignment fails closed for differing anchors, time windows, ownership, mixed travel and unverified GPS',()=>{
 const d=new Date(time(32)), end=new Date(time(60));
 const checkout=new Date(+d+1043).toISOString();
 const v={...visit,check_out_time:checkout};
 const from={latitude:12,longitude:75.01},to={latitude:12,longitude:75};
 const leg={type:'last_checkout_to_end_day',fromTime:d,toTime:end,from,to,fromVisitId:v.id,
  fromSource:'corroborated_mobile_departure',reviewFlags:['VERIFIED_PHYSICAL_DEPARTURE']};
 const s={id:'saved',attendance_id:'a',started_at:checkout,ended_at:end.toISOString(),status:'completed',
  travel_mode:'bike',payable_km_allowed:true,start_lat:12,start_lng:75.01,end_lat:12,end_lng:75};
 const opts={verifiedDutyTravel:true,sharedRecovery:true};
 assert.equal(+alignVerifiedCheckoutDeparture(leg,a,[v],[s],opts).fromTime,+new Date(checkout));
 for(const [journey,day,visits,snapshots,options] of [
  [leg,a,[v],[{...s,attendance_id:'another'}],opts],
  [leg,a,[v],[{...s,travel_mode:'train'}],opts],
  [leg,a,[v],[{...s,payable_km_allowed:false}],opts],
  [leg,a,[v],[{...s,start_lng:75.02}],opts],
  [leg,a,[v],[{...s,end_lng:75.02}],opts],
  [leg,a,[v],[{...s,ended_at:time(59)}],opts],
  [leg,a,[v],[s,{...s,id:'overlap'}],opts],
  [leg,a,[v],[s,{...s,id:'active',ended_at:null}],opts],
  [leg,{...a,metadata:{previous_travel_mode:'train'}},[v],[s],opts],
  [leg,{...a,logout_time:null},[v],[s],opts],
  [leg,a,[v],[s],{...opts,verifiedDutyTravel:false}],
  [{...leg,fromTime:new Date(+d-30000)},a,[v],[s],opts],
  [{...leg,fromSource:'recorded_site_checkin'},a,[v],[s],opts],
  [{...leg,reviewFlags:[]},a,[v],[s],opts],
  [leg,a,[{...v,checkout_location_status:'valid'}],[s],opts]
 ]) assert.equal(alignVerifiedCheckoutDeparture(journey,day,visits,snapshots,options),journey);
});


test('active GPS-first policy uses the same bounded scope and never enables completed-day violations', () => {
 const active={...a,attendance_date:'2027-01-02',logout_time:null,status:'Active'};
 const opts=options(active,[],rows);
 assert.equal(verifiedTravelPolicyEnabled(active,opts),false);
 assert.equal(activeGpsFirstPolicyEnabled(active,opts),true);
 assert.equal(activeGpsFirstPolicyEnabled(active,{...opts,environment:{...opts.environment,KM_VERIFIED_DUTY_TRAVEL_SCOPE:''}}),false);
 assert.equal(activeGpsFirstPolicyEnabled({...active,attendance_date:'2026-11-30'},opts),false);
 assert.equal(activeGpsFirstPolicyEnabled(a,opts),false);
 assert.equal(sparseGpsChainPolicyEnabled(a,opts),false);
 assert.equal(sparseGpsChainPolicyEnabled({...a,attendance_date:'2027-01-02'},opts),true);
});

test('verified sparse GPS journey uses each plausible road gap instead of a single whole route', async () => {
 const start=time(0), end=time(35);
 const sparse=[{minute:10,lng:75.031},{minute:25,lng:75.076},{minute:35,lng:75.102}].map(({minute,lng},i)=>({
  ...rows[minute],id:'sparse'+i,longitude:lng,latitude:12,accuracy:8,captured_at:time(minute),logged_at:time(minute)
 }));
 const day={...a,logout_time:end,end_latitude:12,end_longitude:75.102};
 const oldFetch=globalThis.fetch;
 let requests=[];
 try {
  globalThis.fetch=async url=>{
   const u=new URL(url);
   const origin=Number(u.searchParams.get('origin').split(',')[1]);
   const destination=Number(u.searchParams.get('destination').split(',')[1]);
   const delta=Math.round((destination-origin)*1000);
   const km=delta===31?3.8:delta===45?5:delta===26?3.2:11.2;
   requests.push(delta);
   return {ok:true,status:200,json:async()=>({status:'OK',routes:[{legs:[{distance:{value:km*1000},duration:{value:delta===102?900:240}}]}]})};
  };
  const opts={verifiedDutyTravel:true,sparseGpsChain:true,verifiedRoadEndpoints:true,evidenceRows:sparse,googleMapsApiKey:'synthetic-only',googleDirectionsContext:{enabled:true,maxCalls:20,callsAttempted:0}};
  const result=await calculateTravelLegKm({client:db,attendance:day,fromTime:start,toTime:end,fromLat:12,fromLng:75,toLat:12,toLng:75.102,options:opts});
  assert.equal(result.legSource,'GPS_ROUTE_SUPPORTED',JSON.stringify(result));
  assert.equal(result.gpsCoverageClassification,'ROUTE_SUPPORTED');
  assert.equal(result.payable,true,JSON.stringify(result));
  assert.equal(result.legKm,12);
  assert.equal(result.reconstructedGapKm,12);
  assert.ok(result.reviewFlags.includes('SPARSE_GPS_SEGMENT_CHAIN'));
  assert.ok(requests.includes(31)&&requests.includes(45)&&requests.includes(26));
  // A missing or unreliable endpoint stays unresolved.
  const blocked=await calculateTravelLegKm({client:db,attendance:day,fromTime:start,toTime:end,fromLat:12,fromLng:75,toLat:12,toLng:75.102,options:{...opts,verifiedRoadEndpoints:false}});
  assert.equal(blocked.payable,false);
 }finally{globalThis.fetch=oldFetch;}
});

test('active insufficient GPS cannot substitute a whole road route; hold for verification',async()=>{
 const oldFetch=globalThis.fetch;let calls=0;
 try{
 globalThis.fetch=async()=>{calls++;throw Error('Whole road route must not be requested');};
 for(const gps of [[],[rows[1]]]) {
 const r=await calculateTravelLegKm({client:db,attendance:{...a,logout_time:null,status:'Active'},fromTime:time(0),toTime:time(20),fromLat:12,fromLng:75,toLat:12,toLng:75.02,options:{activeGpsFirst:true,verifiedRoadEndpoints:true,evidenceRows:gps,googleDirectionsContext:{enabled:true,maxCalls:1,callsAttempted:0}}});
 assert.equal(r.legSource,'UNRESOLVED');assert.equal(r.payable,false);
 }
 assert.equal(calls,0);
 }finally{globalThis.fetch=oldFetch;}
});
