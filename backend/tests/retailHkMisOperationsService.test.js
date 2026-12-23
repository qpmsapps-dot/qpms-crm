import test from 'node:test';
import assert from 'node:assert/strict';
import { retailHkMisOperations } from '../services/retailHkMisOperationsService.js';
import { indiaToday } from '../shared/retailAttendance.js';

function mockClient(rows, queries) {
  return {from(table) {
    const q = {
      select(columns) { queries.push({table,columns}); return this; },
      eq() { return this; }, in() { return this; }, gte() { return this; },
      lt() { return this; }, not() { return this; }, lte() { return this; }, gt() { return this; }, limit() { return this; }, order() { return this; },
      then(resolve,reject) { return Promise.resolve({data:rows[table]||[],error:null}).then(resolve,reject); },
    };
    return q;
  }};
}
test('HK MIS FO overview fails closed for unauthorized roles and empty state grants',async()=>{
  const calls=[], client=mockClient({},calls);
  await assert.rejects(()=>retailHkMisOperations(client,{role:'MIS_MEPC',states:['TN'],active:true}),/HK MIS/);
  await assert.rejects(()=>retailHkMisOperations(client,{role:'MIS_HK',states:[],active:true}),/No authorized state/);
  assert.equal(calls.length,0);
});
test('HK MIS returns only state-matched Reliance Retail FO attendance, site visits and live coordinates without finances',async()=>{
  const date=indiaToday(),calls=[];
  const profiles=[
    {employee_code:'RR-TN-01',role:'FO',business:'Reliance Retail',state:'TN',status:'Active',is_active:true,full_name:'Test FO'},
    {employee_code:'HOSP-01',role:'FO',business:'Hospitals',state:'TN',status:'Active',is_active:true,full_name:'Not Retail'},
    {employee_code:'RR-TG-01',role:'FO',business:'Reliance Retail',state:'TG',status:'Active',is_active:true,full_name:'Another State'},
  ];
  const client=mockClient({
    profiles,
    fo_attendance:[{employee_code:'RR-TN-01',attendance_date:date,login_time:date+'T09:30:00+05:30',logout_time:null,status:'started',petrol_amount:9999,eligible_km:400}],
    fo_live_status:[{fo_user_id:'RR-TN-01',latitude:13.01,longitude:80.12,last_seen_at:new Date().toISOString(),is_online:true,route_km_today:987,rate_per_km:8}],
    fo_site_visits:[
      {employee_code:'RR-TN-01',state:'TN',business:'Retail',site_name:'Reliance Store A',check_in_time:date+'T10:00:00+05:30',check_out_time:null,route_km:500},
      {employee_code:'RR-TN-01',state:'TG',business:'Retail',site_name:'Other State Store',check_in_time:date+'T11:00:00+05:30',check_out_time:null},
    ],
  },calls);
  const result=await retailHkMisOperations(client,{role:'MIS_HK',states:['TN'],active:true});
  assert.equal(result.officers.length,1);
  assert.equal(result.officers[0].name,'Test FO');
  assert.equal(result.officers[0].active_today,true);
  assert.equal(result.officers[0].visited_count,1);
  assert.equal(result.officers[0].visits[0].site_name,'Reliance Store A');
  assert.equal(result.officers[0].latitude,13.01);
  assert.ok(!/route_km|petrol|eligible_km|rate_per_km|amount|travel_mode/i.test(JSON.stringify(result)));
  assert.ok(calls.every(({columns})=>!/route_km|petrol|eligible_km|rate_per_km|amount|travel_mode/i.test(columns)));
  const presence=await retailHkMisOperations(client,{role:'MIS_HK',states:['TN'],active:true},{state:'TN',presenceOnly:true});
  assert.equal(presence.presence_only,true);
  assert.equal(presence.officers[0].latitude,null,'A presence map point requires a verified active site');
  assert.ok(!('visits' in presence.officers[0]));
  assert.ok(!('start_time' in presence.officers[0]));
});

test('non-AP HK MIS presence shows only the canonical in-state current store name and code',async()=>{
 const date=indiaToday(),t=new Date(Date.now()-30000).toISOString();
 const rows={
  profiles:[{employee_code:'FO-TN',role:'FO',business:'Reliance Retail',state:'TN',status:'Active',is_active:true}],
  fo_attendance:[{id:'attendance',employee_code:'FO-TN',attendance_date:date,login_time:t,status:'Started'}],
  fo_live_status:[{fo_user_id:'FO-TN',attendance_id:'attendance',active_site_visit_id:'visit',last_seen_at:new Date().toISOString(),is_online:true,latitude:13.01,longitude:80.12}],
  fo_site_visits:[{id:'visit',attendance_id:'attendance',employee_code:'FO-TN',state:'TN',business:'Retail',site_name:'Noncanonical',store_code:'TN001',check_in_time:t,status:'Checked In'}],
  reliance_retail_store_master:[{id:'store',store_code:'TN001',store_name:'Verified Chennai Store',state:'TN'}],
 };
 const access={role:'MIS_HK',states:['TN'],active:true},args={state:'TN',presenceOnly:true};
 const good=(await retailHkMisOperations(mockClient(rows,[]),access,args)).officers[0];
 assert.equal(good.current_site,'Verified Chennai Store');
 assert.equal(good.current_site_code,'TN001');
 rows.reliance_retail_store_master[0].state='KA';
 const rejected=(await retailHkMisOperations(mockClient(rows,[]),access,args)).officers[0];
 assert.equal(rejected.current_site,null);
 assert.equal(rejected.latitude,null);
});

test('Central MIS all-state view includes only active Retail FO, OM and Branch Head profiles',async()=>{
 const states=['AP-1','AP-2','KA','KL','TG','TN','PY'], access={role:'CENTRAL_MIS',active:true,states};
 const row=(employee_code,role,state,business='Reliance Retail',is_active=true)=>({employee_code,role,state,business,is_active,status:'Active'});
 const profiles=[row('FO-TEST','FO','TN'),row('OM-TEST','Operations Manager','AP & TG'),row('BH-TEST','Branch Head','KA'),row('EXCLUDED','FO','TN','Standalone'),row('INACTIVE','FO','TN','Reliance Retail',false),row('MIS-TEST','MIS_HK','TN')];
 const client=mockClient({profiles},[]);
 const report=await retailHkMisOperations(client,access,{mapScope:'all',presenceOnly:true});
 assert.equal(report.map_scope,'all'); assert.deepEqual(new Set(report.officers.map(r=>r.employee_code)),new Set(['FO-TEST','OM-TEST','BH-TEST']));
 assert.equal(report.officers.find(r=>r.employee_code==='OM-TEST').role,'Operations Manager');
 assert.equal(report.officers.find(r=>r.employee_code==='OM-TEST').state,'AP-1 / AP-2 / TG');
 const state=await retailHkMisOperations(client,access,{state:'TG',presenceOnly:true});
 assert.deepEqual(state.officers.map(r=>r.employee_code),['OM-TEST']);
 await assert.rejects(()=>retailHkMisOperations(client,{...access,states:['TN']},{mapScope:'all',presenceOnly:true}),{statusCode:403});
 await assert.rejects(()=>retailHkMisOperations(client,{role:'MIS_HK',states,active:true},{mapScope:'all',presenceOnly:true}),{statusCode:403});
});
