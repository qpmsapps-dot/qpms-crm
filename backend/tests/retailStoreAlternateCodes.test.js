import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {retailStoreCodeIndex} from '../shared/retailStoreCodes.js';
import {validateAttendanceRows} from '../services/retailAttendanceService.js';
import {validateStoreReview} from '../services/retailStoreImportValidation.js';
import {scopeFaultTickets,filterScopedFaultTickets,composeFaultSnapshotRows} from '../services/faultTrackerStoreScope.js';
import {mepcFaultDashboardRows} from '../../src/utils/mepcFaultDashboard.js';
import {isolatedKmPostgres} from './helpers/isolatedKmPostgres.js';

const canonical={id:'store1',store_code:'CAN01',store_name:'Synthetic DC',state:'TN',status:'Active',metadata:{alternate_store_codes:['OLD01']}};
const raw={source_row:2,employee_code:'E1',employee_name:'Synthetic employee',store_code:'OLD01',attendance_date:'2026-12-15',original_status:'P',class:'House Keeping'};
const stateCode=s=>s;
test('old store code resolves to the same physical identity and cannot duplicate employee attendance',()=>{
 const master=[canonical];
 const result=validateAttendanceRows([raw],master);
 assert.equal(result.valid.length,1);
 assert.equal(result.valid[0].retail_store_id,canonical.id);
 assert.equal(result.valid[0].store_code,'CAN01');
 assert.equal(raw.store_code,'OLD01');
 const duplicate=validateAttendanceRows([raw,{...raw,source_row:3,store_code:'CAN01'}],master);
 assert.equal(duplicate.valid.length,0);
 assert.equal(duplicate.rejected.length,2);
 assert.ok(duplicate.rejected.every(r=>r.reasons.includes('Duplicate Employee / Site / Attendance Date')));
 assert.equal(retailStoreCodeIndex(master).get('OLD01'),canonical);
 assert.equal(retailStoreCodeIndex([canonical,{...canonical,id:'store2',store_code:'OLD01',metadata:{}}]).get('OLD01'),null);
 assert.throws(()=>validateAttendanceRows([raw],[canonical,{...canonical,id:'store2',store_code:'OLD01',metadata:{}}]),/Duplicate/);
});
test('old code is an existing identity and cannot be approved as a second Store Master or AOP',()=>{
 const row={store_code:'OLD01',store_name:'Synthetic DC',state:'TN',reporting_state:'TN',effective_from:'2026-12-01',effective_to:'2027-01-01',components:{hk_staff:2},approval:'YES',approval_ref:'SYNTHETIC',source_row:2,row_digest:'synthetic'};
 const result=validateStoreReview({checksum:'fixture',rows:[row,{...row,store_code:'CAN01',source_row:3}]},[canonical],{today:'2026-12-15',evidence:[]});
 assert.equal(result.canonical_count,1);
 assert.equal(result.rows[0].canonical_id,canonical.id);
 assert.equal(result.rows[0].canonical_store_code,'CAN01');
 assert.equal(result.rows[0].identity_action,'PRESERVE_EXISTING');assert.equal(result.rows[0].aop_action,'PENDING');
 assert.ok(result.rows[0].issues.includes('ALTERNATE_CODE_USE_CANONICAL'));
 assert.equal(result.states.find(s=>s.state==='TN').existing_matches,1);
});
test('fault tracker keeps original source code, maps canonical store and does not bypass state grants',()=>{
 const ticket={id:'t1',ticket_no:'SYN1',store_code:'OLD01',is_active:true,state_code:'TN'};
 const options={readAll:false,profileState:'TN',stateCode};
 const result=scopeFaultTickets([ticket],[canonical],options).tickets;
 assert.equal(result.length,1);assert.equal(result[0].canonical_store_id,canonical.id);
 assert.equal(result[0].canonical_store_code,'CAN01');assert.equal(result[0].store_code,'OLD01');
 for(const code of ['OLD01','CAN01'])assert.equal(filterScopedFaultTickets(result,{store_code:code},stateCode).length,1);
 assert.equal(scopeFaultTickets([ticket],[canonical],{...options,profileState:'KA'}).tickets.length,0);
 assert.equal(scopeFaultTickets([ticket],[{...canonical,status:'Inactive'}],options).tickets.length,0);
 assert.equal(scopeFaultTickets([ticket],[canonical,{...canonical,id:'store2',store_code:'OLD01',metadata:{}}],options).tickets.length,0);
 const scoped=mepcFaultDashboardRows({complete:true,stores:[{...canonical,alternate_store_codes:['OLD01']}],rows:[{...ticket,updated_at:'version',can_update:true}]},{active:true,role:'MIS_MEPC',states:['TN']});
 assert.equal(scoped.rows[0].canonical_store_code,'CAN01');assert.equal(scoped.rows[0].store_code,'OLD01');
 const plan={base:'base',byState:new Map([['TN','new']])};
 assert.deepEqual(composeFaultSnapshotRows(plan,[canonical],new Map([['base',[ticket]],['new',[{...ticket,id:'t2'}]]])).map(t=>t.id),['t2']);
});
test('isolated PostgreSQL enforces one physical store identity even if a future import uses an old code',{skip:process.env.RUN_HK_STORE_POSTGRES!=='true',timeout:120000},async()=>{
 const db=isolatedKmPostgres();
 try{
  await db.ready();
  db.sql("create role anon;create role authenticated;create role service_role;create table public.reliance_retail_store_master(id uuid primary key default gen_random_uuid(),store_code text not null,metadata jsonb default '{}');create table public.retail_attendance_aop_versions(retail_store_id uuid references public.reliance_retail_store_master(id),hk_count numeric,mepc_count numeric);");
  const migration=fs.readFileSync(new URL('../../supabase/proposals/retail_store_alternate_codes.sql',import.meta.url),'utf8').split('-- Preserve deployed security')[0]+'commit;';
  db.sql(migration);
  db.sql("insert into reliance_retail_store_master(store_code,metadata) values('CAN01','{\"alternate_store_codes\":[\"OLD01\"]}');insert into retail_attendance_aop_versions select id,2,4.06 from reliance_retail_store_master;");
  assert.equal(db.json("select to_jsonb(count(*)) from reliance_retail_store_master where retail_store_code_matches(store_code,metadata,'old01')"),1);
  assert.equal(db.json("select to_jsonb(sum(hk_count+mepc_count)) from retail_attendance_aop_versions"),6.06);
  assert.throws(()=>db.sql("insert into reliance_retail_store_master(store_code) values('old01')"),/23505/);
  assert.throws(()=>db.sql("insert into reliance_retail_store_master(store_code,metadata) values('NEW01','{\"alternate_store_codes\":[\"CAN01\"]}')"),/23505/);
  assert.throws(()=>db.sql("insert into reliance_retail_store_master(store_code,metadata) values('NEW01','{\"alternate_store_codes\":[\"X\",\"X\"]}')"),/22023/);
  assert.equal(db.json("select to_jsonb(count(*)) from reliance_retail_store_master"),1);
  assert.equal(db.json("select to_jsonb(sum(hk_count+mepc_count)) from retail_attendance_aop_versions"),6.06);
 }finally{db.close();}
});
