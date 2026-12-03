import test from 'node:test';
import assert from 'node:assert/strict';
import {retailHkMisOperations} from '../services/retailHkMisOperationsService.js';
import {indiaToday} from '../shared/retailAttendance.js';
import {isWithinAndhraPradeshInterior} from '../shared/andhraPradeshGps.js';

const scope={role:'MIS_HK',active:true,states:['AP-1','AP-2','TN']};
const combine={mapScope:'ap-combined',presenceOnly:true};
const code=['AP1','AP2','STALE','FUTURE','CHENNAI','HYDERABAD','UNTRACKED','IMPRECISE','TN','OFFDUTY','INVALID','ZEROS','WRONGSESSION','PRELOGIN','NONRETAIL','NEGATIVE','NOTFINITE'];
const testData=()=>{
 const fresh=new Date(Date.now()-1000).toISOString(), date=indiaToday();
 const raw=Object.fromEntries(code.map((employee_code,i)=>[employee_code,{
   fo_user_id:employee_code,latitude:16.506,longitude:80.648,accuracy:20,is_tracking:true,is_online:true,last_seen_at:fresh,i
 }]));
 Object.assign(raw.AP2,{latitude:17.687,longitude:83.219});
 Object.assign(raw.STALE,{last_seen_at:new Date(Date.now()-660000).toISOString()});
 Object.assign(raw.FUTURE,{last_seen_at:new Date(Date.now()+600000).toISOString()});
 Object.assign(raw.CHENNAI,{latitude:13.083,longitude:80.271});
 Object.assign(raw.HYDERABAD,{latitude:17.385,longitude:78.487});
 Object.assign(raw.UNTRACKED,{is_tracking:false});
 Object.assign(raw.IMPRECISE,{accuracy:1001});
 Object.assign(raw.INVALID,{longitude:null});
 Object.assign(raw.ZEROS,{latitude:0,longitude:0});
 Object.assign(raw.WRONGSESSION,{attendance_id:'other-session'});
 Object.assign(raw.PRELOGIN,{last_seen_at:new Date(Date.now()-20000).toISOString()});
 return {
  profiles:code.map((employee_code,i)=>({id:i,employee_code,full_name:'Synthetic '+employee_code,role:'FO',business:'Reliance Retail',
    state:employee_code==='TN'?'TN':employee_code==='AP2'?'AP-2':'AP',...(employee_code==='NONRETAIL'?{business:'Standalone'}:{}),is_active:true,status:'Active'})),
  fo_attendance:code.filter(c=>c!=='OFFDUTY').map(employee_code=>({id:'day-'+employee_code,employee_code,attendance_date:date,login_time:fresh,status:'Started',
   actual_travel_km:({AP1:'3.46',AP2:0,NEGATIVE:-8,NOTFINITE:'Infinity'})[employee_code], eligible_km:employee_code==='AP2'?0:911, petrol_amount:employee_code==='NOTFINITE'?'Infinity':900,
   rate_per_km:employee_code==='AP2'?null:'4.00', travel_mode:employee_code==='NOTFINITE'?'unknown':' BIKE ',fare_amount:99999})),
  fo_live_status:Object.values(raw),fo_site_visits:[]
 };
};
function mock(rows,calls=[]){
 return {from(table){
  let accepted=rows[table]||[], call;
  const q={select(columns){call={table,columns};calls.push(call);return q;},eq(k,v){accepted=accepted.filter(x=>x[k]===v);return q;},
   in(k,v){if(call && k==='employee_code')call.codes=v;accepted=accepted.filter(x=>v.includes(x[k]));return q;},gte(){return q;},lt(){return q;},gt(k,v){accepted=accepted.filter(x=>x[k]>v);return q;},lte(k,v){accepted=accepted.filter(x=>x[k]<=v);return q;},not(k,_op,v){accepted=accepted.filter(x=>x[k]!=v);return q;},limit(n){accepted=accepted.slice(0,n);return q;},order(){return q;},
   then(yes,no){return Promise.resolve({data:accepted}).then(yes,no);}};
  return q;
 }};
}

test('inward geofence admits AP city centres, rejects neighbours, holes, nulls and coasts',()=>{
 for(const p of [[16.506,80.648],[17.687,83.219],[15.828,78.038],[13.628,79.419]])assert.equal(isWithinAndhraPradeshInterior(...p),true);
 for(const p of [[17.385,78.487],[13.083,80.271],[12.972,77.595],[16.734,82.217],[15.5,83.9],[null,80],[16.5,null]])assert.equal(isWithinAndhraPradeshInterior(...p),false);
});
test('AP Combined requires both grants, cannot override single-region selection and reads only scoped current data',async()=>{
 const calls=[];
 for(const [grant,args] of [[{...scope,states:['AP-1']},combine],[{...scope,states:['AP-2']},combine],[{...scope,role:'MIS_MEPC'},combine],
 [{...scope,active:false},combine],[scope,{mapScope:'ap-combined'}],[scope,{...combine,state:'AP-2'}],[scope,{...combine,mapScope:'anything'}]]){
  await assert.rejects(retailHkMisOperations(mock(testData(),calls),grant,args),{statusCode:403});
 }
 assert.equal(calls.length,0);
 const answer=await retailHkMisOperations(mock(testData(),calls),scope,combine);
 assert.deepEqual(answer.states,['AP-1','AP-2']);
 assert.equal(answer.map_scope,'ap-combined');
 assert.equal(answer.officers.some(x=>['TN','NONRETAIL'].includes(x.employee_code)),false);
 assert.deepEqual(answer.officers.filter(x=>x.latitude!==null).map(x=>x.employee_code).sort(),['AP1','AP2','CHENNAI','HYDERABAD','NEGATIVE','NOTFINITE']);
 assert.ok(answer.officers.filter(x=>x.latitude!==null).every(x=>x.current_site===null&&x.pin_kind==='live_gps'));
 assert.ok(answer.officers.every(x=>!('visits' in x)&&!('start_time' in x)));
 assert.ok(calls.every(x=>!/route_km|claim|fare_amount|total_approved_km|metadata/i.test(x.columns)));
 const by=Object.fromEntries(answer.officers.map(x=>[x.employee_code,x]));
 assert.equal(by.AP1.actual_travel_km,3.46);
 assert.equal(by.AP2.actual_travel_km,0);
 assert.equal(by.NEGATIVE.actual_travel_km,null);
 assert.equal(by.NOTFINITE.actual_travel_km,null);
 assert.equal(by.OFFDUTY.latitude,null);
 assert.ok(!Object.hasOwn(by.AP1,'eligible_km'));
 assert.equal(by.AP1.payable_km,911);
 assert.equal(by.AP2.payable_km,0);
 assert.equal(by.AP1.rate_per_km,4);
 assert.equal(by.AP2.rate_per_km,null);
 assert.equal(by.AP1.petrol_amount,900);
 assert.equal(by.AP1.travel_mode,'bike');
 assert.equal(by.NOTFINITE.petrol_amount,null);
 assert.equal(by.NOTFINITE.travel_mode,null);
 assert.equal(by.OFFDUTY.payable_km,null);
 assert.equal(by.OFFDUTY.petrol_amount,null);
 assert.ok(!Object.hasOwn(by.AP1,'fare_amount'));
});
test('existing single-state view still does not release GPS without a canonical site check-in',async()=>{
 const calls=[];
 const result=await retailHkMisOperations(mock(testData(),calls),scope,{state:'AP-1',presenceOnly:true});
 assert.ok(result.officers.length>0);
 assert.equal(result.officers.some(x=>x.latitude!==null||x.pin_kind!==null),false);
 assert.ok(result.officers.every(x=>!Object.hasOwn(x,'actual_travel_km')&&!Object.hasOwn(x,'verified_visits_today')&&!Object.hasOwn(x,'verified_sites_today')&&!Object.hasOwn(x,'payable_km')&&!Object.hasOwn(x,'travel_mode')));
 assert.ok(calls.every(x=>!/eligible_km|rate_per_km|petrol_amount|travel_mode/.test(x.columns)));
 const mixedCalls=[];
 const mixed=await retailHkMisOperations(mock(testData(),mixedCalls),scope,{state:'AP-2',presenceOnly:true});
 assert.equal(mixed.officers.find(x=>x.employee_code==='AP2').payable_km,0);
 assert.ok(mixed.officers.filter(x=>x.employee_code!=='AP2').every(x=>!Object.hasOwn(x,'payable_km')));
 assert.deepEqual(mixedCalls.filter(x=>/eligible_km/.test(x.columns)).map(x=>x.codes),[['AP2']]);
});

test('AP Combined verifies cross-state current sites and verified visit counts without guessing or returning history',async()=>{
 const rows=testData(),now=Date.now(),iso=age=>new Date(now-age).toISOString();
 Object.assign(rows.fo_attendance.find(x=>x.employee_code==='CHENNAI'),{login_time:iso(90000)});
 Object.assign(rows.fo_live_status.find(x=>x.fo_user_id==='CHENNAI'),{attendance_id:'day-CHENNAI',active_site_visit_id:'cross-state-open',last_seen_at:iso(1500)});
 rows.reliance_retail_store_master=[
  {id:'tn-store',store_code:'TN0001',store_name:'Canonical Chennai Site',state:'TN'},
  {id:'ka-store',store_code:'KA0001',store_name:'Canonical Karnataka Site',state:'KA'},
 ];
 const visit=(id,{state='TN',code='TN0001',store='tn-store',time=iso(30000),...x}={})=>({
  id,employee_code:'CHENNAI',attendance_id:'day-CHENNAI',state,business:'Reliance Retail',
  store_code:code,retail_store_id:store,check_in_time:time,status:'Checked In',site_name:'Ignore this visit label',...x
 });
 rows.fo_site_visits=[
  visit('cross-state-open'),
  visit('cross-state-past',{state:'KA',code:'KA0001',store:'ka-store',status:'Checked Out',checkout_time:iso(40000),time:iso(60000)}),
  visit('cross-state-past',{state:'KA',code:'KA0001',store:'ka-store',status:'Checked Out',checkout_time:iso(40000),time:iso(60000)}),
  visit('wrong-identity',{attendance_id:'day-TN'}),
  visit('wrong-store-id',{store:'ka-store'}),
  visit('wrong-region',{state:'KA'}),
  visit('wrong-business',{business:'Hospital'}),
  visit('unmapped-store',{code:'UNKNOWN'}),
  visit('cancelled',{status:'Cancelled'}),
  visit('future',{time:new Date(now+20000).toISOString()}),
  visit('prior-date',{time:new Date(now-86400000).toISOString()}),
 ];
 const chosen=result=>result.officers.find(row=>row.employee_code==='CHENNAI');
 const r=chosen(await retailHkMisOperations(mock(rows),scope,combine));
 assert.equal(r.current_site,'Canonical Chennai Site');
 assert.equal(r.current_site_code,'TN0001');
 assert.equal(r.pin_kind,'verified_site');
 assert.equal(r.verified_visits_today,2);
 assert.deepEqual(r.verified_sites_today,[
  {site_name:'Canonical Karnataka Site',site_code:'KA0001',status:'Checked Out'},
  {site_name:'Canonical Chennai Site',site_code:'TN0001',status:'Checked In'},
 ]);
 assert.ok(!JSON.stringify(r).includes('Ignore this visit label'));
 assert.ok(!Object.hasOwn(r,'visits'));
 const limited=chosen(await retailHkMisOperations(mock(rows),scope,{state:'AP-1',presenceOnly:true}));
 assert.equal(limited.current_site,null);
 assert.equal(limited.latitude,null);
 assert.ok(!Object.hasOwn(limited,'verified_visits_today'));
 rows.fo_live_status.find(x=>x.fo_user_id==='CHENNAI').active_site_visit_id='unmapped-store';
 const unresolved=chosen(await retailHkMisOperations(mock(rows),scope,combine));
 assert.equal(unresolved.current_site,null);
 assert.equal(unresolved.pin_kind,'live_gps');
});

test('AP Combined site list is capped at the latest twenty, chronologically ordered with uncapped visit count',async()=>{
 const rows=testData(),now=Date.now(),iso=age=>new Date(now-age).toISOString();
 const date=indiaToday(),start=Date.parse(date+'T00:00:00+05:30');
 // Keep all fixture events in today's attendance window, even just after midnight.
 const period=now-start, stamp=index=>new Date(start+Math.floor(period*(index+1)/25)).toISOString();
 Object.assign(rows.fo_attendance.find(x=>x.employee_code==='AP1'),{login_time:stamp(0)});
 rows.reliance_retail_store_master=Array.from({length:22},(_,i)=>({
  id:'master-'+i,store_code:'APSTORE'+i,store_name:'Canonical '+i,state:'AP-1',
 }));
 rows.fo_site_visits=rows.reliance_retail_store_master.map((store,i)=>({
  id:'visit-'+i,attendance_id:'day-AP1',employee_code:'AP1',business:'Retail',state:'AP',
  retail_store_id:store.id,store_code:store.store_code,check_in_time:stamp(i+1),
  checkout_time:iso(10),status:'Checked Out', latitude:16, longitude:80, petrol_amount:333,
 })).reverse();
 const row=(await retailHkMisOperations(mock(rows),scope,combine)).officers.find(x=>x.employee_code==='AP1');
 assert.equal(row.verified_visits_today,22);
 assert.equal(row.verified_sites_today.length,20);
 assert.deepEqual(row.verified_sites_today.map(x=>x.site_code),Array.from({length:20},(_,i)=>'APSTORE'+(i+2)));
 assert.ok(row.verified_sites_today.every(x=>Object.keys(x).sort().join(',')==='site_code,site_name,status'));
});

test('single non-AP state viewer follows only its exact assigned retail FO roster across states',async()=>{
 const rows=testData();
 const today=indiaToday();
 const now=Date.now();
 const l=rows.fo_live_status.find(row=>row.fo_user_id==='TN');
 const a=rows.fo_attendance.find(row=>row.employee_code==='TN');
 Object.assign(a,{id:'tn-attendance',login_time:new Date(now-120000).toISOString(),actual_travel_km:9.5});
 Object.assign(l,{attendance_id:a.id,last_seen_at:new Date(now-1000).toISOString(),latitude:16.506,longitude:80.648,active_site_visit_id:'tn-cross'});
 rows.fo_site_visits=[{id:'tn-cross',attendance_id:a.id,employee_code:'TN',date:today,state:'AP-1',business:'Retail',store_code:'AP-100',status:'Checked In',check_in_time:new Date(now-60000).toISOString()}];
 rows.reliance_retail_store_master=[{id:'ap-store',store_code:'AP-100',store_name:'Verified cross-state visit',state:'AP-1'}];
 const r=await retailHkMisOperations(mock(rows),{...scope,states:['TN']},{state:'TN',presenceOnly:true});
 assert.deepEqual(r.officers.map(x=>x.employee_code),['TN']);
 assert.equal(r.officers[0].latitude,16.506);
 assert.equal(r.officers[0].actual_travel_km,9.5);
 assert.equal(r.officers[0].viewer_details_allowed,true);
 assert.deepEqual(r.officers[0].verified_sites_today,[{site_name:'Verified cross-state visit',site_code:'AP-100',status:'Checked In'}]);
 await assert.rejects(retailHkMisOperations(mock(rows),{...scope,states:['TN']},{state:'AP-1',presenceOnly:true}),{statusCode:403});
});

test('last recorded work point persists after End Day or before the next Start Day',async()=>{
 const rows=testData(),calls=[],now=Date.now(),ago=ms=>new Date(now-ms).toISOString();
 const prior=new Date(now-2*86400000).toISOString().slice(0,10);
 for(const code of ['OFFDUTY','STALE']){
  rows.fo_attendance.push({id:'old-'+code,employee_code:code,fo_user_id:code,
   attendance_date:prior,login_time:ago(172800000),logout_time:ago(170000000),status:'Ended'});
 }
 rows.fo_attendance.find(x=>x.employee_code==='STALE'&&x.attendance_date!==prior).logout_time=ago(500);
 const log=(employee_code,time,overrides={})=>({id:employee_code+time,employee_code,fo_user_id:employee_code,
  attendance_id:'old-'+employee_code,source:'mobile',is_mocked:false,latitude:13.1,longitude:80.3,
  accuracy:12,captured_at:ago(time),...overrides});
 rows.fo_location_logs=[
  log('OFFDUTY',169000000),
  log('OFFDUTY',170500000,{fo_user_id:'SOMEONE_ELSE'}),
  log('OFFDUTY',170600000,{is_mocked:true}),
  log('OFFDUTY',171000000),
  log('STALE',171500000),
  log('TN',171500000),
 ];
 const result=await retailHkMisOperations(mock(rows,calls),scope,combine);
 const by=Object.fromEntries(result.officers.map(o=>[o.employee_code,o]));
 assert.equal(by.OFFDUTY.day_status,'Not Started');
 assert.equal(by.STALE.day_status,'Ended Day');
 for(const code of ['OFFDUTY','STALE']){
  assert.equal(by[code].pin_kind,'last_known_gps');
  assert.equal(by[code].online,false);
  assert.equal(by[code].current_site,null);
  assert.equal(by[code].latitude,13.1);
 }
 assert.equal(by.OFFDUTY.pin_observed_at,ago(171000000));
 assert.equal(by.AP1.pin_kind,'live_gps');
 assert.equal(by.INVALID.pin_kind,null);
 assert.equal(by.TN,undefined);
 const single=await retailHkMisOperations(mock(rows),scope,{state:'AP-1',presenceOnly:true});
 assert.equal(single.officers.find(o=>o.employee_code==='OFFDUTY').pin_kind,null);
});
