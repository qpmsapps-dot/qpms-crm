import {assertRetailMis,retailMisState} from '../shared/retailMisAccess.js';
import {indiaToday,validDate} from '../shared/retailAttendance.js';
import {retailMisReport} from './retailMisService.js';

const fail=(statusCode,message)=>Object.assign(Error(message),{statusCode});
function requireHk(profile,access,module){
 if(profile?.role!=='MIS_HK'||access?.role!=='MIS_HK')throw fail(403,'HK MIS access required.');
 assertRetailMis(access,module);
}
function period(to,from){
 try{to=validDate(to||indiaToday());}catch{throw fail(400,'Select a valid reporting date.');}
 if(to>indiaToday()||(from&&from!==to.slice(0,7)+'-01'))throw fail(400,'Select a reporting period within one month.');
 return {from:to.slice(0,7)+'-01',to};
}
function verifyInventory(access,stores){
 const allowed=new Set(access.states.map(retailMisState));
 if(!Array.isArray(stores)||stores.some(row=>!row?.id||!allowed.has(retailMisState(row.state))))throw fail(503,'Authorized HK store inventory is unavailable.');
}
// The shared page receives the authorized HK summary, not raw MIS rows or admin capabilities.
export async function retailHkStandardAttendance(client,profile,access,input={}){
 requireHk(profile,access,'attendance-hk');
 const {from,to}=period(input.cutoff);
 const result=await retailMisReport(client,profile,access,'attendance-hk',{
  from:input.view==='daily'?to:from,to,view:input.view,state:input.state,store_id:input.store
 });
 verifyInventory(access,result.stores);
 return {...result.summary,scope:'hk-mis',trend:result.trend,available_states:access.states,can_upload:false,
  trend_latest_imported_date:result.attendance_cutoff,latest_imported_date:result.attendance_cutoff};
}

export async function retailMepcStandardAttendance(client,profile,access,input={}){
 if(profile?.role!=='MIS_MEPC'||access?.role!=='MIS_MEPC')throw fail(403,'MEPC MIS access required.');
 assertRetailMis(access,'attendance-mepc');
 const {from,to}=period(input.cutoff);
 const result=await retailMisReport(client,profile,access,'attendance-mepc',{
  from:input.view==='daily'?to:from,to,view:input.view,state:input.state,store_id:input.store
 });
 verifyInventory(access,result.stores);
 const trendReport=input.view==='daily'?await retailMisReport(client,profile,access,'attendance-mepc',{from,to,view:'mtd',state:input.state,store_id:input.store}):result;
 verifyInventory(access,trendReport.stores);
 return {...result.summary,scope:'mepc-mis',trend:trendReport.trend,available_states:access.states,can_upload:access.read_only!==true,
  trend_latest_imported_date:trendReport.attendance_cutoff,latest_imported_date:trendReport.attendance_cutoff};
}
