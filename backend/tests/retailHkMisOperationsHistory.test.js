import test from 'node:test';
import assert from 'node:assert/strict';
import {retailHkMisOperationsHistory as history} from '../services/retailHkMisOperationsHistoryService.js';

const now = new Date('2026-12-03T07:00:00Z');
const access = (...states) => ({active:true, role:'MIS_HK', states});
const combined = {map_scope:'ap-combined', employee_code:'FO1'};
const profile = {employee_code:'FO1', role:'FO', business:'Reliance Retail', state:'AP', is_active:true, status:'Active'};
const session = {id:'a1', employee_code:'FO1', attendance_date:'2026-12-03', login_time:'2026-12-02T18:35:00Z',
  actual_travel_km:'12.3', eligible_km:'8.5', rate_per_km:4, petrol_amount:'36.23', travel_mode:'own_vehicle',
  payable_km:999, updated_at:'2026-12-03T06:00:00Z'};
const visit = {id:'v1', employee_code:'FO1', attendance_id:'a1', business:'Retail', state:'KL',
  site_code:'STORE-A', site_name:'untrusted name', retail_store_id:'s1', check_in_time:'2026-12-02T18:45:00Z',
  check_out_time:'2026-12-02T18:50:00Z', status:'Checked Out', latitude:22, money:99};
const store = {id:'s1', store_code:'STORE-A', store_name:'Canonical Store', state:'KL'};

function db(override = {}) {
  const tables = {profiles:[profile], fo_attendance:[session], fo_site_visits:[visit], reliance_retail_store_master:[store], ...override};
  const trace = [];
  return {trace, from(table) {
    trace.push(table);
    let batch = [...tables[table]];
    const ordering = [];
    const query = {
      select(cols){const fields = cols.split(',');batch=batch.map(r=>Object.fromEntries(fields.map(k=>[k,r[k]])));return query;},
      eq(k,v){batch=batch.filter(r=>r[k]===v);return query;},
      in(k,v){batch=batch.filter(r=>v.includes(r[k]));return query;},
      gte(k,v){batch=batch.filter(r=>r[k]>=v);return query;},
      lte(k,v){batch=batch.filter(r=>r[k]<=v);return query;},
      lt(k,v){batch=batch.filter(r=>r[k]<v);return query;},
      order(k,{ascending=true}={}){ordering.push([k,ascending]);return query;},
      limit(n){batch=batch.slice(0,n);return query;},
      range(a,b){batch.sort((l,r)=>{for(const [k,asc] of ordering){if(l[k]===r[k])continue;return (l[k]<r[k]?-1:1)*(asc?1:-1);}return 0;});batch=batch.slice(a,b+1);return query;},
      then(resolve){return Promise.resolve({data:batch}).then(resolve);},
    };
    return query;
  }};
}
const invoke = (client, actor=access('AP-1','AP-2'), input=combined) => history(client,actor,input,now);

test('dual AP grants default to current IST date and expose only canonical site, recorded KM and times', async()=>{
  const result = await invoke(db());
  assert.deepEqual(result, {employee_code:'FO1', state:null, map_scope:'ap-combined', from:'2026-12-03', to:'2026-12-03', days:[
    {date:'2026-12-03',actual_travel_km:12.3,payable_km:8.5,rate_per_km:4,petrol_amount:36.23,travel_mode:'own_vehicle',visits:[{site_code:'STORE-A',site_name:'Canonical Store',status:'Checked Out',
      check_in_time:'2026-12-02T18:45:00.000Z',check_out_time:'2026-12-02T18:50:00.000Z'}]},
  ]});
});
test('wrong role, inactive assignment, single AP grant and unassigned state fail before database reads', async()=>{
  const client=db();
  await assert.rejects(invoke(client,{role:'CENTRAL_MIS',active:true,states:[]}),{statusCode:403});
  await assert.rejects(invoke(client,{...access('AP-1','AP-2'),active:false}),{statusCode:403});
  await assert.rejects(invoke(client,access('AP-1')),{statusCode:403});
  await assert.rejects(invoke(client,access('TN'),{employee_code:'FO1',state:'KL'}),{statusCode:403});
  assert.deepEqual(client.trace,[]);
});
test('single-region history requires exact home state, including AP; other-state Retail visits are permitted', async()=>{
  const ap1={employee_code:'FO1',state:'AP-1'};
  await assert.rejects(invoke(db(),access('AP-1'),ap1),{statusCode:404});
  const allowed = await invoke(db({profiles:[{...profile,state:'AP-1'}]}),access('AP-1'),ap1);
  assert.equal(allowed.state,'AP-1');
  assert.equal(allowed.days[0].visits[0].site_name,'Canonical Store');
  const tn=await invoke(db({profiles:[{...profile,state:'TN'}]}),access('TN'),{employee_code:'FO1',state:'TN'});
  assert.equal(tn.days[0].visits.length,1);
});
test('foreign officer, other business, inactive or duplicate identity never reaches attendance', async()=>{
  for(const profiles of [[{...profile,employee_code:'FO2'}],[{...profile,business:'Standalone'}],[{...profile,is_active:false}],
    [profile,profile],[{...profile,role:'Admin'}],[{...profile,state:'TN'}]]) {
    const client=db({profiles});
    await assert.rejects(invoke(client),{statusCode:404});
    assert.deepEqual(client.trace,['profiles']);
  }
});
test('strict inclusive date validation and no future', async()=>{
  const client=db();
  for(const query of [{from:'2026-11-02'},{from:'2026-11-31'}, {to:'2026-12-04'}, {from:['2026-12-03']},
    {from:null},{from:'2026-12-03',to:'2026-12-02'}, {state:'AP-1'}, {map_scope:'all'}, {employee_code:'FO%' }]) {
    await assert.rejects(invoke(client,undefined,{...combined,...query}),{statusCode:400});
  }
  assert.deepEqual(client.trace,[]);
  assert.equal((await invoke(db(),undefined,{...combined,from:'2026-11-03'})).days.length,31);
});
test('history includes own prior IST session and excludes bad provenance, unavailable KM and data outside range', async()=>{
  const previous={...session,id:'p1',attendance_date:'2026-12-02',login_time:'2026-12-02T01:00:00Z',
    logout_time:'2026-12-02T13:00:00Z',actual_travel_km:0};
  const previousVisit={...visit,id:'pv',attendance_id:'p1',check_in_time:'2026-12-02T10:00:00Z',
    check_out_time:'2026-12-02T10:20:00Z'};
  const client=db({fo_attendance:[{...session,actual_travel_km:Infinity},previous],
    fo_site_visits:[visit,previousVisit,{...visit,id:'nonretail',business:'Standalone'},
      {...visit,id:'wrong-session',attendance_id:'p1'},{...visit,id:'cancel',visit_status:'Canceled'},
      {...visit,id:'wrong-site',retail_store_id:'s2'},{...visit,id:'wrong-state',state:'TN'},
      {...visit,id:'future',check_in_time:'2026-12-03T09:00:00Z'},
      {...visit,id:'before',check_in_time:'2026-12-02T00:00:00Z'}]});
  const result = await invoke(client,undefined,{...combined,from:'2026-12-01'});
  assert.deepEqual(result.days.map(d=>[d.date,d.actual_travel_km,d.visits.length]),
    [['2026-12-01',null,0],['2026-12-02',0,1],['2026-12-03',null,1]]);
});
test('duplicate canonical store codes and ambiguous unlinked attendance cannot verify a visit', async()=>{
  assert.equal((await invoke(db({reliance_retail_store_master:[store,{...store,id:'s2'}]}))).days[0].visits.length,0);
  assert.equal((await invoke(db({fo_attendance:[session,{...session,id:'a2'}],
    fo_site_visits:[{...visit,attendance_id:null}]}))).days[0].visits.length,0);
});
test('reads subsequent deterministic pages without silent truncation or exposing raw record IDs',async()=>{
  const visits=Array.from({length:251},(_,i)=>({...visit,id:String(i).padStart(3,'0')}));
  assert.equal((await invoke(db({fo_site_visits:visits}))).days[0].visits.length,251);
});

test('History preserves explicit zero and never imputes a missing stored allowance or mode',async()=>{
  const client=db({fo_attendance:[{...session,eligible_km:0,rate_per_km:'  ',petrol_amount:null,travel_mode:'fake mode'}]});
  const result=await invoke(client,undefined,{...combined,from:'2026-12-02'});
  assert.deepEqual(result.days.map(d=>[d.payable_km,d.rate_per_km,d.petrol_amount,d.travel_mode]),
    [[null,null,null,null],[0,null,null,null]]);
});

test('Central history requires all-state access plus exact Retail field role',async()=>{
 const central={role:'CENTRAL_MIS',active:true,states:['AP-1','AP-2','KA','KL','TG','TN','PY']};
 for(const role of ['FO','Operations Manager','Branch Head']){
  const result=await invoke(db({profiles:[{...profile,role}]}),central,{map_scope:'all',employee_code:'FO1'});
  assert.equal(result.map_scope,'all');
 }
 const denied=db({profiles:[{...profile,role:'Operations Manager',business:'Standalone'}]});
 await assert.rejects(invoke(denied,central,{map_scope:'all',employee_code:'FO1'}),{statusCode:404});
});
