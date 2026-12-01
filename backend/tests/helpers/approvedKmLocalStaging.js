// Synthetic loopback staging only. No environment files, production sessions or URLs.
import express from 'express';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { nativeThermographyPostgres } from './nativeThermographyPostgres.js';
import { createApprovedKmAdjustmentRouter } from '../../routes/approvedKmAdjustmentRoutes.js';
import { buildOperationsSummary } from '../../services/operationsSummaryService.js';
import { buildConsolidatedTravelClaimExcel } from '../../services/consolidatedTravelClaimExcelService.js';
import { buildConsolidatedTravelClaimPdf } from '../../services/consolidatedTravelClaimPdfService.js';
import { buildEmployeeRangeDataset } from '../../services/employeeRangeReportService.js';
import { attachManualKmRange, loadManualKmReportRows } from '../../services/approvedKmAdjustmentReporting.js';
export const stagingId=n=>n===1?'79cd196c-c6f3-404a-b22a-d4683afefa3f':`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const identifier=value=>{if(!/^[a-z_][a-z0-9_]*$/.test(value))throw Error('Unsafe isolated fixture identifier');return '"'+value+'"';};
const normalizeRows=result=>result.rows.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,value instanceof Date?(result.fields.find(field=>field.name===key)?.dataTypeID===1082?value.toISOString().slice(0,10):value.toISOString()):value])));
export const fixtureSql=`
create role anon;create role authenticated;create role service_role bypassrls;
create table profiles(id uuid primary key,auth_user_id uuid unique,employee_code text,full_name text,role text,state text,business text,is_active boolean,status text,web_access_enabled boolean);
insert into profiles values
('d40c2b3f-87f1-4c34-8798-cf9b0d9ca784','${stagingId(1)}','QPMSADMIN','Synthetic Administrator','Admin','TN','Operations',true,'Active',true),
('${stagingId(2)}','${stagingId(2)}','TEST-AUTHORITY','Synthetic Reference Authority','QPMS Admin','TN','Operations',true,'Active',true),
('${stagingId(3)}','${stagingId(3)}','TEST-FO','Synthetic Unauthorized FO','FO','TN','Operations',true,'Active',true),
('${stagingId(10)}','${stagingId(10)}','TEST-POS','Synthetic Positive Employee','FO','TN','Operations',true,'Active',true),
('${stagingId(20)}','${stagingId(20)}','TEST-NEG','Synthetic Negative Employee','FO','KL','Operations',true,'Active',true);
create table fo_attendance(id uuid primary key,employee_code text,fo_user_id text,display_name text,username text,attendance_date date,login_time timestamptz,logout_time timestamptz,status text,rate_per_km numeric,travel_mode text,payable_km_allowed boolean,total_approved_km numeric,eligible_km numeric,total_route_km numeric,actual_km numeric,petrol_amount numeric,route_sync_status text,metadata jsonb);
insert into fo_attendance values
('${stagingId(11)}','TEST-POS','${stagingId(10)}','Synthetic Positive Employee','test-pos','2026-11-20','2026-11-20 04:00Z','2026-11-20 12:00Z','Completed',4,'bike',true,1,1,1,1,4,'saved','{"synthetic_gps":"immutable"}'),
('${stagingId(12)}','TEST-POS','${stagingId(10)}','Synthetic Positive Employee','test-pos','2026-12-01','2026-12-01 04:00Z','2026-12-01 12:00Z','Completed',4,'bike',true,940,940,940,1000,3760,'saved','{"synthetic_gps":"immutable"}'),
('${stagingId(21)}','TEST-NEG','${stagingId(20)}','Synthetic Negative Employee','test-neg','2026-11-20','2026-11-20 04:00Z','2026-11-20 12:00Z','Completed',8,'car',true,1,1,1,1,8,'saved','{"synthetic_gps":"immutable"}'),
('${stagingId(22)}','TEST-NEG','${stagingId(20)}','Synthetic Negative Employee','test-neg','2026-12-01','2026-12-01 04:00Z','2026-12-01 12:00Z','Completed',8,'car',true,940,940,940,1000,7520,'saved','{"synthetic_gps":"immutable"}');
create table fo_monthly_travel_settlements(id uuid default gen_random_uuid(),profile_id uuid,employee_code text,state text,period_start date,period_end date,calculated_claim_amount numeric,finance_reviewed_amount numeric,approved_payable_amount numeric,adjustment_amount numeric,adjustment_type text,adjustment_reason text,remarks text,source_reference text,approved_by uuid,approved_at timestamptz,updated_at timestamptz);
insert into fo_monthly_travel_settlements(employee_code,period_start,period_end,approved_payable_amount) values('TEST-POS','2026-11-01','2026-11-30',4),('TEST-NEG','2026-11-01','2026-11-30',8);
create table fo_october_km_recoveries(id uuid default gen_random_uuid(),employee_code text,status text,attendance_date date,approved_additional_km numeric,additional_amount numeric);
create table fo_km_incremental_credits(id uuid default gen_random_uuid(),employee_code text,attendance_date date,applied_to_attendance boolean,added_km numeric,amount numeric,rate numeric,evidence jsonb,created_at timestamptz,actor uuid,trigger_source text,started_at timestamptz,ended_at timestamptz);
-- The saved 940 KM already includes this 20 KM credit. It must not be added again.
insert into fo_km_incremental_credits(employee_code,attendance_date,applied_to_attendance,added_km,amount,rate,evidence) values('TEST-POS','2026-12-01',true,20,80,4,'{}');
create table employee_hierarchy(employee_code text,manager_employee_code text,is_active boolean);
create table fo_live_status(fo_user_id text,current_status text,is_tracking boolean,active_site_visit_id uuid);
create table fo_travel_expense_claims(id uuid,attendance_id uuid,employee_code text,fare_amount numeric,travel_mode text,status text,claim_type text,remarks text,created_at timestamptz,reviewed_at timestamptz,metadata jsonb);
grant select on all tables in schema public to service_role;
-- Match the production postgres default table privileges observed read-only.
alter default privileges in schema public grant truncate,references,trigger,maintain on tables to anon,authenticated,service_role;
`;

export async function createLocalKmStaging() {
  const pg=await nativeThermographyPostgres();
  pg.admin.setTypeParser(1082,value=>value);
  const connect=pg.connect;
  pg.connect=async(...args)=>{const c=await connect(...args);c.setTypeParser(1082,value=>value);return c;};
  try{await pg.admin.query(fixtureSql);}catch(error){await pg.close();throw error;}
  const query=async(sql,args)=>{const c=await pg.connect(true);try{return await c.query(sql,args);}finally{await c.end();}};
  class Query {
    constructor(table){this.table=identifier(table);this.filters=[];this.args=[];this.sort=[];this.columns='*';}
    select(columns='*'){this.columns=columns==='*'?'*':columns.split(',').map(value=>identifier(value.trim())).join(',');return this;}
    condition(column,operator,value){this.args.push(value);this.filters.push(`${identifier(column)} ${operator} $${this.args.length}`);return this;}
    eq(c,v){return this.condition(c,'=',v);}gt(c,v){return this.condition(c,'>',v);}gte(c,v){return this.condition(c,'>=',v);}lt(c,v){return this.condition(c,'<',v);}lte(c,v){return this.condition(c,'<=',v);}
    in(c,v){this.args.push(v);this.filters.push(`${identifier(c)}=any($${this.args.length})`);return this;}
    not(c,op,v){if(op!=='is'||v!==null)throw Error('Unsupported fixture predicate');this.filters.push(identifier(c)+' is not null');return this;}
    order(c,o={}){this.sort.push(identifier(c)+(o.ascending===false?' desc':' asc'));return this;}
    limit(n){this.take=n;return this;}range(a,b){this.offset=a;this.take=b-a+1;return this;}
    async then(resolve){try{const result=await query(`select ${this.columns} from public.${this.table} where ${this.filters.join(' and ')||'true'}${this.sort.length?' order by '+this.sort.join(','):''}${this.take!=null?' limit '+Number(this.take):''}${this.offset?' offset '+Number(this.offset):''}`,this.args);return resolve({data:normalizeRows(result),error:null});}catch(error){return resolve({data:null,error});}}
  }
  const client={from:table=>new Query(table),async rpc(name,parameters){
    const c=await pg.connect(true);
    try{await c.query("set request.jwt.claim.role='service_role'");const entries=Object.entries(parameters);
      const result=await c.query(`select public.${identifier(name)}(${entries.map(([key],i)=>identifier(key)+' => $'+(i+1)).join(',')}) result`,entries.map(([,value])=>value));
      return {data:result.rows[0].result,error:null};
    }catch(error){return {data:null,error};}finally{await c.end();}
  }};
  const signingKey=randomBytes(32),issuer='urn:qpms:isolated-pr138';
  const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const token=(subject=stagingId(1))=>{const data=encode({alg:'HS256',typ:'JWT'})+'.'+encode({sub:subject,iss:issuer,aud:'local-pr138',exp:Math.floor(Date.now()/1000)+3600});return data+'.'+createHmac('sha256',signingKey).update(data).digest('base64url');};
  const requireAuth=async(req,res,next)=>{
    try{const parts=String(req.headers.authorization||'').replace(/^Bearer /,'').split('.');
      if(parts.length!==3)throw Error();const expected=createHmac('sha256',signingKey).update(parts[0]+'.'+parts[1]).digest();
      const provided=Buffer.from(parts[2],'base64url');if(provided.length!==expected.length||!timingSafeEqual(provided,expected))throw Error();
      const header=JSON.parse(Buffer.from(parts[0],'base64url')),claims=JSON.parse(Buffer.from(parts[1],'base64url'));
      if(header.alg!=='HS256'||claims.iss!==issuer||claims.aud!=='local-pr138'||claims.exp<=Date.now()/1000)throw Error();
      const profile=(await pg.admin.query('select * from profiles where auth_user_id=$1',[claims.sub])).rows[0];if(!profile)throw Error();
      req.authUser={id:claims.sub};req.profile=profile;next();
    }catch{res.status(401).json({ok:false,message:'Invalid isolated test JWT'});}
  };
  const app=express();app.use(express.json());
  app.use('/api/approved-km-adjustments',createApprovedKmAdjustmentRouter({requireAuth,getClient:()=>client,environment:{KM_MANUAL_ADJUSTMENTS_ENABLED:'true',KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED:'true',KM_FINANCIAL_WRITES_EMERGENCY_PAUSE:'false'}}));
  const handle=fn=>async(req,res)=>{try{await fn(req,res);}catch(error){res.status(error.statusCode||503).json({ok:false,message:error.message});}};
  app.get('/api/fo/operations/dashboard',requireAuth,handle(async(req,res)=>{
    const profiles=normalizeRows(await pg.admin.query("select * from profiles where employee_code in ('TEST-POS','TEST-NEG')"));
    const attendances=normalizeRows(await pg.admin.query("select * from fo_attendance where attendance_date between '2026-12-01' and '2026-12-31'"));
    res.json({ok:true,profiles,attendances,site_visits:[],live_status:[]});
  }));
  app.get('/api/fo/operations/summary',requireAuth,handle(async(req,res)=>res.json(await buildOperationsSummary(client,req.profile,req.query,'2026-12-01'))));
  app.get('/api/fo/operations/employee-range',requireAuth,handle(async(req,res)=>{
    const code=req.query.employee;
    const employee=(await pg.admin.query('select * from profiles where employee_code=$1',[code])).rows[0];
    const attendances=normalizeRows(await pg.admin.query('select * from fo_attendance where employee_code=$1 and attendance_date between $2 and $3',[code,req.query.date_from,req.query.date_to]));
    const dataset=buildEmployeeRangeDataset({employee,period:{from_date:req.query.date_from,to_date:req.query.date_to},attendances});
    res.json(attachManualKmRange(dataset,await loadManualKmReportRows(client,[code],req.query.date_from,req.query.date_to)));
  }));
  app.get('/api/fo/reports/consolidated-travel-claims/:format',requireAuth,handle(async(req,res)=>{
    const excel=req.params.format==='excel';const report=await (excel?buildConsolidatedTravelClaimExcel:buildConsolidatedTravelClaimPdf)(client,req.profile,req.query,'2026-12-01');
    res.setHeader('Content-Type',excel?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'application/pdf');res.setHeader('Content-Disposition',`attachment; filename="${report.filename}"`);res.send(report.buffer);
  }));
  app.get('/api/fo/operations/employee-drilldown',requireAuth,(req,res)=>res.json({ok:true,attendance_rows:[],site_visits:[],activity_submissions:[],activity_uploads:[]}));
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  return {pg,client,app,server,token,origin:'http://127.0.0.1:'+server.address().port,
    async close(){await new Promise(resolve=>server.close(resolve));await pg.close();}};
}
