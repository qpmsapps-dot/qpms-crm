import test from 'node:test';
import assert from 'node:assert/strict';
import { retailHkMisOperationsRoute as route } from '../services/retailHkMisOperationsRouteService.js';

const date = '2026-12-03';
const now = new Date(date + 'T08:00:00Z');
const time = hhmm => date + 'T' + hhmm + ':00Z';
const profile = { id:'p1', auth_user_id:'auth1', employee_code:'FO1', state:'KN', business:'Reliance Retail', role:'FO', is_active:true, status:'Active' };
const attendance = { id:'day1', fo_user_id:'FO1', employee_code:'FO1', attendance_date:date, login_time:time('03:00'), logout_time:time('07:00'), status:'Completed' };
function point(hhmm, lon, extra={}) {
  return { id:hhmm, attendance_id:'day1', fo_user_id:'FO1', employee_code:'FO1', source:'mobile', latitude:21.1111234, longitude:lon, accuracy:13, is_mocked:false, captured_at:time(hhmm), logged_at:time(hhmm), ...extra };
}
const access = (states=['KA']) => ({role:'MIS_HK', active:true, states});
const input = {state:'KA', employee_code:'FO1'};
function fixture({profiles=[profile], sessions=[attendance], gps=[], visits=[], stores=[], bypassFilters=false}={}) {
  const touched = [];
  const tables = {profiles, fo_attendance:sessions, fo_location_logs:gps,fo_site_visits:visits,reliance_retail_store_master:stores};
  return { touched, from(table) {
    touched.push(table);
    let data = tables[table];
    const query = {
      select(){return this;},
      order(){return this;},
      limit(n){data=data.slice(0,n);return this;},
      in(key,values){if (!bypassFilters) data=data.filter(r=>values.includes(r[key]));return this;},
      eq(key,value){if (!bypassFilters) data=data.filter(r=>r[key]===value);return this;},
      gte(key,value){if (!bypassFilters) data=data.filter(r=>r[key]>=value);return this;},
      lte(key,value){if (!bypassFilters) data=data.filter(r=>r[key]<=value);return this;},
      range(start,end){data=data.slice(start,end+1);return this;},
      then(resolve){resolve({data});},
    };
    return query;
  }};
}

test('denies inactive, non-HK and unassigned viewers before reading anything', async () => {
  const client = fixture();
  for (const ctx of [{...access(),active:false},{...access(),role:'CENTRAL_MIS'},access(['KL'])]) {
    await assert.rejects(route(client,ctx,input,now),{statusCode:403});
  }
  await assert.rejects(route(client,access(['AP-1']),{map_scope:'ap-combined',employee_code:'FO1'},now),{statusCode:403});
  assert.deepEqual(client.touched,[]);
});

test('only exact active Reliance Retail FO roster accepted before reading attendance', async () => {
  for (const profiles of [[{...profile,state:'KL'}], [{...profile,status:'Inactive'}], [{...profile,role:'Operations Manager'}], [{...profile,business:'Standalone'}], [profile,profile]]) {
    const client = fixture({profiles,bypassFilters:true});
    await assert.rejects(route(client,access(),input,now),{statusCode:404});
    assert.deepEqual(client.touched,['profiles']);
  }
  const client = fixture({profiles:[{...profile,state:'AP'}]});
  await assert.rejects(route(client,access(['AP-1','AP-2']),{state:'AP-1',employee_code:'FO1'},now),{statusCode:404});
  const combined = await route(client,access(['AP-1','AP-2']),{map_scope:'ap-combined',employee_code:'FO1'},now);
  assert.equal(combined.map_scope,'ap-combined');
});

test('validates a bounded single IST day', async () => {
  const client = fixture({sessions:[]});
  for (const date of ['2026-12-04','2026-11-02','2026-11-31',['2026-12-03']]) {
    await assert.rejects(route(client,access(),{...input,date},now),{statusCode:400});
  }
  assert.deepEqual(client.touched,[]);
  assert.equal((await route(client,access(),input,new Date('2026-12-02T20:00:00Z'))).date,date);
  assert.equal((await route(client,access(),{...input,date:'2026-11-03'},now)).date,'2026-11-03');
});

test('returns only scoped coordinates, without long gap, unbound, off-duty or suspect data', async () => {
  const gps = [
    point('02:59',80),point('03:00',81.0000123),point('03:01',81.0010123),
    point('03:01',78,{attendance_id:null}),point('03:01',77,{fo_user_id:'FO2'}),
    point('03:01',77,{employee_code:'FO2'}),point('03:01',77,{accuracy:500}),
    point('03:01',77,{is_mocked:true}),point('03:01',77,{source:'web'}),
    point('03:01',77,{captured_at:null}),point('03:08',77,{metadata:{provider_timestamp_quality:'missing_provider_timestamp_compat'}}),
    point('03:22',81.03),point('03:23',81.031),point('07:01',80.039),point('07:02',80.05),
  ];
  const result = await route(fixture({gps,bypassFilters:true}),access(),input,now);
  assert.deepEqual(result,{employee_code:'FO1',state:'KA',map_scope:null,date,site_pins:[],
    route_segments:[[[21.1111,81],[21.1111,81.001]],[[21.1111,81.03],[21.1111,81.031]]]});
});

test('never queries GPS for historical unclosed, invalid-window or another officer’s attendance', async () => {
  const client = fixture({sessions:[
    {...attendance,logout_time:null,status:'Active'},
    {...attendance,fo_user_id:'FO2'},
    {...attendance,status:'Void'},
    {...attendance,login_time:'2026-12-02T18:29:00Z'},
  ]});
  const result = await route(client,access(),{...input,date},new Date('2026-12-04T08:00:00Z'));
  assert.deepEqual(result.route_segments,[]);
  assert.deepEqual(client.touched,['profiles','fo_attendance']);
});

test('reopened attendance separates duty windows; ambiguous earlier windows are omitted', async () => {
  const gps = [point('03:01',81.01),point('03:02',81.011),point('03:04',81.02),point('03:05',81.021),point('03:07',81.03),point('03:08',81.031)];
  const metadata = {reopened_after_end_day:true,reopen_count:1,previous_logout_time:time('03:03'),last_reopened_at:time('03:06')};
  const segments = [
    [[21.1111,81.01],[21.1111,81.011]],
    [[21.1111,81.03],[21.1111,81.031]],
  ];
  for (const [count, expected] of [[1,segments],[2,segments.slice(1)]]) {
    const client = fixture({sessions:[{...attendance,metadata:{...metadata,reopen_count:count}}],gps});
    assert.deepEqual((await route(client,access(),input,now)).route_segments,expected);
  }
});

test('projects only owned, verified store check-ins in chronological order without requiring route points or live GPS',async()=>{
  const at=(id,t,store,extra={})=>({id,attendance_id:'day1',employee_code:'FO1',fo_user_id:'FO1',
    state:'KN',business:'Retail',store_code:store,status:'Checked In',visit_status:'Checked In',
    check_in_time:time(t),check_in_latitude:21.1111234,check_in_longitude:81.123456,
    checkin_accuracy:null,...extra});
  const visits=[
    at('second','06:00','KA02',{check_in_longitude:81.143456}),
    at('first','03:15','KA01',{status:'Checked Out',check_out_time:time('03:25')}),
    at('invalid','04:05','KA02',{check_in_latitude:null}),
    at('other-owner','04:06','KA02',{fo_user_id:'FO2'}),
    at('other-session','04:07','KA02',{attendance_id:'wrong'}),
    at('unverified','04:08','KA02',{retail_store_id:'wrong'}),
    at('outside-hours','07:01','KA02'),
    at('wrong-region','04:09','KA02',{state:'KL'}),
    at('cancelled','04:10','KA02',{status:'Cancelled'}),
    at('ambiguous','04:12','DUP'),
  ];
  const stores=[
    {id:'a',store_code:'KA01',store_name:'First store',state:'KA'},
    {id:'b',store_code:'KA02',store_name:'Second store',state:'KA'},
    {id:'c',store_code:'DUP',store_name:'Duplicate',state:'KA'},
    {id:'d',store_code:'DUP',store_name:'Duplicate',state:'KA'},
  ];
  const result=await route(fixture({visits,stores,bypassFilters:true}),access(),input,now);
  const expected=(stop,name,store,t,lon,status,out=null)=>({stop,site_name:name,site_code:store,coordinates:[21.1111,lon],
    check_in_time:new Date(time(t)).toISOString(),check_out_time:out?new Date(time(out)).toISOString():null,status});
  assert.deepEqual(result.route_segments,[]);
  assert.deepEqual(result.site_pins,[
    expected(1,'First store','KA01','03:15',81.1235,'Checked Out','03:25'),
    expected(2,'Second store','KA02','06:00',81.1435,'Checked In'),
  ]);
});

test('verified Central MIS can view owned Retail OM and Branch Head routes only',async()=>{
 const central={role:'CENTRAL_MIS',active:true,states:['AP-1','AP-2','KA','KL','TG','TN','PY']};
 const scope={map_scope:'all',employee_code:'FO1'};
 for(const role of ['FO','Operations Manager','Branch Head']){
  const result=await route(fixture({profiles:[{...profile,role}],sessions:[]}),central,scope,now);
  assert.equal(result.map_scope,'all');
 }
 const nonRetail=fixture({profiles:[{...profile,role:'Operations Manager',business:'Standalone'}]});
 await assert.rejects(route(nonRetail,central,scope,now),{statusCode:404});
 assert.deepEqual(nonRetail.touched,['profiles']);
 await assert.rejects(route(fixture(),access(['KA']),scope,now),{statusCode:400});
});
