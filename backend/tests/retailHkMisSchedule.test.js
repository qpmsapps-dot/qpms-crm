import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import express from 'express';
import {createRetailMisRouter} from '../routes/retailMisRoutes.js';
import {
  hkMisScheduleImportCapability, hkMisScheduleImportCommand, isHkMisScheduleImportRequest,
} from '../services/retailHkMisSchedule.js';

const env = { RETAIL_HK_MIS_SCHEDULE_IMPORT_ENABLED: 'true' };
const input = {
  month: '2026-12', request_id: '00000000-0000-4000-8000-000000000001',
  rows: [{ STATE:'AP-1', STORE_CODE:'0012', SCHEDULE_DATE:'2026-12-07', REMARKS:'' }],
};
const request = overrides => ({
  method:'POST', path:'/cleaning/plans/import',
  authUser:{id:'signed-in'},
  profile:{id:'profile',auth_user_id:'signed-in',role:'MIS_HK',is_active:true,status:'Active',web_access_enabled:true},
  retailMis:{role:'MIS_HK',active:true,states:['AP-1','AP-2']}, ...overrides,
});
const client = (response = {data:true}) => {
  const calls = [];
  return { calls, async rpc(name,args) { calls.push({name,args});return response; } };
};
test('precise method and paths distinguish workbook commands from all other HK MIS writes', () => {
  for (const [method,path,allowed] of [
    ['POST','/cleaning/plans/import',true], ['POST','/cleaning/plans/preview',true],
    ['POST','/cleaning/plans/0001/correct',false], ['DELETE','/cleaning/plans/import',false],
    ['GET','/cleaning/plans/import',false], ['POST','/cleaning/plans/import/extra',false],
    ['POST','/cleaning/schedule',false], ['POST','/command/cleaning',false],
    ['POST','/attendance/commit',false],
  ]) assert.equal(isHkMisScheduleImportRequest({method,path}),allowed);
});

test('flag, role, identity and exact geographic grants are verified before any SQL call', async () => {
  const source = request();
  const invalid = [
    [source,{}], [request({authUser:{id:'forged'}}),env],
    [request({profile:{...source.profile,is_active:false}}),env],
    [request({profile:{...source.profile,web_access_enabled:false}}),env],
    [request({profile:{...source.profile,metadata:{read_only:true}}}),env],
    [request({retailMis:{...source.retailMis,active:false}}),env],
    [request({retailMis:{...source.retailMis,states:['AP']}}),env],
    [request({retailMis:{...source.retailMis,role:'MIS_MEPC'}}),env],
    [request({retailMis:{...source.retailMis,read_only:true}}),env],
  ];
  for (const [req,setting] of invalid) {
    const c = client();
    assert.equal(await hkMisScheduleImportCapability(c, req, setting),false);
    await assert.rejects(hkMisScheduleImportCommand(c,req,setting,'import',input),{statusCode:403});
    assert.deepEqual(c.calls,[]);
  }
});

test('missing DB capability is hidden and scoped RPC takes identity only from verified context', async () => {
  const missing = client({error:{code:'PGRST202'}});
  assert.equal(await hkMisScheduleImportCapability(missing,request(),env),false);
  const c = client();
  assert.equal(await hkMisScheduleImportCapability(c,request(),env),true);
  await hkMisScheduleImportCommand(c,request(),env,'import',{...input,p_actor:'spoofed',p_auth:'spoofed'});
  assert.deepEqual(c.calls,[
    {name:'rpc_retail_hk_mis_schedule_access_v1',args:{p_actor:'profile',p_auth:'signed-in'}},
    {name:'rpc_retail_hk_mis_cleaning_plan_v1',args:{p_actor:'profile',p_auth:'signed-in',p_action:'import',p_data:input}},
  ]);
  await hkMisScheduleImportCommand(c,request({path:'/cleaning/plans/preview'}),env,'preview',input);
  assert.equal(Object.hasOwn(c.calls[2].args.p_data,'request_id'),false);
});

test('invalid rows or route/action confusion do not reach SQL', async () => {
  const c = client();
  for (const value of [
    {...input, month:'2026-13'}, {...input, rows:[]}, {...input, request_id:'bad-id'},
    {...input, rows:[{...input.rows[0],p_actor:'forged'}]},
    {...input, rows:[{...input.rows[0],STORE_CODE:12}]},
  ]) await assert.rejects(hkMisScheduleImportCommand(c,request(),env,'import',value),{statusCode:400});
  await assert.rejects(hkMisScheduleImportCommand(c,request(),env,'preview',input),{statusCode:403});
  assert.deepEqual(c.calls,[]);
});

test('mounted monthly schedule import is the only new HK write lane', async () => {
  for (const environment of [{}, env]) {
    const fixture = request();
    const calls = [];
    const db = {async rpc(name,args) {
      calls.push({name,args});
      if(name==='rpc_retail_mis_access')return {data:fixture.retailMis};
      if(name==='rpc_retail_hk_mis_schedule_access_v1')return {data:true};
      if(name==='rpc_retail_hk_mis_cleaning_plan_v1')return {data:{receipts:[]}};
      throw new Error('Unexpected RPC: '+name);
    }};
    const app=express();
    app.use((req,res,next)=>{req.profile=fixture.profile;req.authUser=fixture.authUser;next();});
    app.use('/api/reliance-retail/mis',createRetailMisRouter({getClient:()=>db,environment}));
    const server=app.listen(0,'127.0.0.1');
    await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port+'/api/reliance-retail/mis';
    const post=path=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...input,p_actor:'forged'})});
    try{
      const enabled=environment===env;
      const access=await fetch(base+'/access').then(res=>res.json());
      assert.equal(access.result.hk_monthly_cleaning_import,enabled);
      assert.equal((await post('/cleaning/plans/import')).status,enabled?200:403);
      for(const path of ['/cleaning/plans/id/correct','/cleaning/schedule','/command/cleaning','/command/training-hk','/attendance/commit'])
        assert.equal((await post(path)).status,403,path);
      assert.deepEqual(calls.filter(x=>x.name==='rpc_retail_hk_mis_cleaning_plan_v1'),enabled?[{
        name:'rpc_retail_hk_mis_cleaning_plan_v1',
        args:{p_actor:fixture.profile.id,p_auth:fixture.authUser.id,p_action:'import',p_data:input}
      }]:[]);
    }finally{await new Promise(resolve=>server.close(resolve));}
  }
});
