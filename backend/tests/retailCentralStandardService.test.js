import test from 'node:test';
import assert from 'node:assert/strict';
import {centralStandardProfile,centralManpowerHistory} from '../services/retailCentralStandardService.js';
const states=['AP-1','AP-2','KA','KL','TG','TN','PY'];
const profile={id:'synthetic-profile',auth_user_id:'synthetic-auth',role:'CENTRAL_MIS',is_active:true};
const verified={active:true,role:'CENTRAL_MIS',states};
test('Central standard services retain original identity and reject incomplete, inactive or wrong-role contexts',()=>{
 const result=centralStandardProfile(profile,verified,'imports');
 assert.equal(result.id,profile.id);assert.equal(result.role,'CENTRAL_MIS');assert.equal(result._retailMisModule,'imports');
 for(const access of [{...verified,active:false},{...verified,states:['TN']},{...verified,role:'MIS_MEPC'},{...verified,states:[...states,'OTHER']}])
 assert.throws(()=>centralStandardProfile(profile,access),{statusCode:403});
 assert.throws(()=>centralStandardProfile({...profile,role:'MIS_HK'},verified),{statusCode:403});
 assert.throws(()=>centralStandardProfile({...profile,is_active:false},verified),{statusCode:403});
});
test('Central manpower standard adapter limits source columns and denies other workload history',async()=>{
 const rows=[{id:'a',module:'shortage',reporting_state:'TN',store_code:'STORE1',record_date:'2026-10-28',status:'reported',data:{total_shortage:2,internal:'never exposed'}},{id:'b',module:'manpower_vacancy',reporting_state:'KA',store_code:'STORE2',data:{vacant_count:3}}];
 const client={from(table){assert.equal(table,'retail_ifms_source_rows');const q={select(){return q},in(){return q},eq(){return q},order(){return q},range(){return Promise.resolve({data:rows,error:null});}};return q;}};
 const result=await centralManpowerHistory(client,profile,verified,{module:'shortage',month:'2026-10'});
 assert.equal(result.total,1);assert.equal(result.rows[0].data.total_shortage,2);assert.equal(result.rows[0].data.internal,undefined);
 await assert.rejects(()=>centralManpowerHistory(client,profile,verified,{module:'cmpm'}),{statusCode:403});
});
