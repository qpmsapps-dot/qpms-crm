import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHkDashboard, loadHkDashboardTrend } from '../src/utils/retailHkDashboard.js';
import { executiveReport } from '../src/utils/retailExecutiveReport.js';
import { readRetailNavigation, retailNavigationState } from '../src/utils/retailNavigation.js';

const range = { from: '2026-12-01', to: '2026-12-04' };
const store = (id,state) => ({id,state,store_code:id,store_name:id});
const stores = [store('s1','AP-1'),store('s2','AP-2'),store('s3','PY')];
const access = { active:true,role:'MIS_HK',states:['AP-1','AP-2','PY'],modules:['dashboard','attendance-hk','cleaning','training-hk'] };
const credits = { complete:true,hk_actual:8,hk_target:10,mepc_actual:999 };
const attendance = { scope:'hk-mis', requested_cutoff:range.to, attendance_cutoff:range.to,
  states:['AP-1','AP-2','TN'].map(state=>({state,...credits})),
  stores:stores.map(s=>({...s,source_state:s.state,state:s.state==='PY'?'TN':s.state,...credits})), trend:[] };
const cleaning = {complete:true,...range,stores,summary:{rows:[{state:'AP-1',scheduled:3,completed:1,pending:2,not_completed:0}],stores:[],schedule_available:true}};
const training = {read_only:true,category:'hk',...range,stores,evidence:[],counts:{completed_sessions:1},
  rows:[{ id:'tr1',store_code:'s3',retail_store_id:'s3',state:'PY',source_kind:'existing_fo_training',training_class:'HK',status:'submitted',training_date:range.to }]};
function fixture(overrides = {}) {
  const requests = [];
  const request = async args => {
    requests.push(args);
    const key = args.url.replace('/api/reliance-retail/mis/','');
    const result = { access, 'hk-standard/attendance':attendance,'cleaning/report':cleaning,'report/training-hk':training,...overrides }[key];
    assert.ok(result,'Only authorized HK MIS routes should be called.');
    return { data: { [key==='cleaning/report'?'report':'result']:result } };
  };
  return { request, requests };
}

test('Dashboard uses only scoped reads and correctly shows HK KPIs by region and store',async()=>{
  const {request,requests} = fixture();
  const data = await loadHkDashboard(request,range);
  assert.equal(requests.length,4);
  assert.ok(requests.every(x=>!x.method || x.method==='GET'));
  assert.deepEqual(data.assignedStates,['AP-1','AP-2','PY']);
  assert.deepEqual(Object.keys(data.modules),['attendance','cleaning','soft']);
  assert.equal(executiveReport(data,{hkMis:true}).modules.attendance.value,80);
  assert.equal(executiveReport(data,{hkMis:true,state:'AP-1'}).modules.cleaning.value,1);
  assert.equal(executiveReport(data,{hkMis:true,state:'AP-2'}).modules.cleaning.value,0);
  const model = executiveReport(data,{hkMis:true,state:'TN',store:'s3'});
  assert.equal(model.modules.attendance.value,80);
  assert.equal(model.modules.training.value,1);
  assert.deepEqual(model.modules.training.counts,{'HK sessions':1});
  assert.equal(model.stores[0].state,'PY');
});

test('Unknown access, out-of-scope store inventory and a mismatched cutoff fail closed',async()=>{
  const denied = fixture({access:{...access,active:false}});
  await assert.rejects(loadHkDashboard(denied.request,range),/authorized HK MIS/);
  assert.equal(denied.requests.length,1);
  await assert.rejects(loadHkDashboard(fixture({'cleaning/report':{...cleaning,stores:[...stores,store('x','KL')]}}).request,range),/authorized HK MIS/);
  await assert.rejects(loadHkDashboard(fixture({'hk-standard/attendance':{...attendance,requested_cutoff:'2026-12-03'}}).request,range),/authorized HK MIS/);
});

test('No attendance uploads are N/A and unavailable cleaning schedule is not a zero',async()=>{
  const data = await loadHkDashboard(fixture({'hk-standard/attendance':{...attendance,attendance_cutoff:null},
    'cleaning/report':{...cleaning,summary:{...cleaning.summary,schedule_available:false}}}).request,range);
  const model = executiveReport(data,{hkMis:true,state:'AP-1'});
  assert.equal(model.modules.attendance.hk,null);
  assert.equal(model.modules.cleaning.counts.Scheduled,null);
});

test('Combined TN/PY trend uses weighted credits and retains gaps',async()=>{
  const request = async({url,params})=>{
    assert.equal(url,'/api/reliance-retail/mis/hk-standard/attendance');
    assert.ok(['TN','PY'].includes(params.state));
    const tn=params.state==='TN';
    return {data:{result:{scope:'hk-mis',requested_cutoff:range.to,trend_latest_imported_date:range.to,
      trend:[{date:range.from,complete:true,hk_actual:tn?90:0,hk_target:tn?100:10},
        {date:range.to,complete:tn,hk_actual:tn?90:null,hk_target:100}]}}};
  };
  const report=await loadHkDashboardTrend(request,{cutoff:range.to,states:['TN','PY']});
  assert.deepEqual(report.trend.map(x=>x.hk_pct),[81.8,null]);
});

test('Dashboard drill-down retains verified filter hints including a standalone PY grant',()=>{
  const note=retailNavigationState({id:'cleaning'},{...range,month:'2026-12',state:'PY',hkGeographicState:'PY',store:'s3'});
  assert.deepEqual(readRetailNavigation(note,'cleaning',range.to),{
    month:'2026-12',...range,state:'TN',hkGeographicState:'PY',store:'s3',zone:'',kind:undefined,
  });
});
