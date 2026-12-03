import test from 'node:test';
import assert from 'node:assert/strict';
import {retailHkMisOperations} from '../services/retailHkMisOperationsService.js';
import {indiaToday} from '../shared/retailAttendance.js';
import {isWithinAndhraPradeshInterior} from '../shared/andhraPradeshGps.js';

const scope={role:'MIS_HK',active:true,states:['AP-1','AP-2','TN']};
const combine={mapScope:'ap-combined',presenceOnly:true};
const code=['AP1','AP2','STALE','FUTURE','CHENNAI','HYDERABAD','UNTRACKED','IMPRECISE','TN','OFFDUTY','INVALID'];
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
 return {
  profiles:code.map((employee_code,i)=>({id:i,employee_code,full_name:'Synthetic '+employee_code,role:'FO',business:'Reliance Retail',
    state:employee_code==='TN'?'TN':employee_code==='AP2'?'AP-2':'AP',is_active:true,status:'Active'})),
  fo_attendance:code.filter(c=>c!=='OFFDUTY').map(employee_code=>({employee_code,attendance_date:date,login_time:fresh,status:'Started'})),
  fo_live_status:Object.values(raw),fo_site_visits:[]
 };
};
function mock(rows,calls=[]){
 return {from(table){
  let accepted=rows[table]||[];
  const q={select(columns){calls.push({table,columns});return q;},eq(k,v){accepted=accepted.filter(x=>x[k]===v);return q;},
   in(k,v){accepted=accepted.filter(x=>v.includes(x[k]));return q;},gte(){return q;},lt(){return q;},order(){return q;},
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
 assert.equal(answer.officers.some(x=>x.employee_code==='TN'),false);
 assert.deepEqual(answer.officers.filter(x=>x.latitude!==null).map(x=>x.employee_code).sort(),['AP1','AP2']);
 assert.ok(answer.officers.filter(x=>x.latitude!==null).every(x=>x.current_site===null&&x.pin_kind==='live_gps'));
 assert.ok(answer.officers.every(x=>!('visits' in x)&&!('start_time' in x)));
 assert.ok(calls.every(x=>!/route_km|claim|petrol|amount/i.test(x.columns)));
});
test('existing single-state view still does not release GPS without a canonical site check-in',async()=>{
 const result=await retailHkMisOperations(mock(testData()),scope,{state:'AP-1',presenceOnly:true});
 assert.ok(result.officers.length>0);
 assert.equal(result.officers.some(x=>x.latitude!==null||x.pin_kind!==null),false);
});
