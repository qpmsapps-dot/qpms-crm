import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { createClientDeepCleaningRouter } from '../routes/clientDeepCleaningRoutes.js';
import {
  CLIENT_DEEP_CLEANING_BUSINESS,
  completeClientDeepCleaningUpload,
  createClientDeepCleaningSubmission as createSubmission,
  createClientDeepCleaningUploadUrl as issueUploadUrl,
  createClientDeepCleaningUploadViewUrl,
  deleteClientDeepCleaningUpload,
  listClientDeepCleaningSubmissions,
  loadRelianceRetailStore,
  loadOwnedSubmission,
  searchRelianceRetailStores,
  submitClientDeepCleaningSubmission,
  updateClientDeepCleaningDraft,
  validateUploadInput,
  verifyClientDeepCleaningStorageObject,
} from '../services/clientDeepCleaningService.js';
import {CLEANING_CONTRACT,CLEANING_RPC} from '../services/deepCleaningIndependentContract.js';

const fixtureUuid = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
// Supply mandatory client inputs once per logical fixture operation. Explicit
// retry payloads retain their request_id; raw imports test missing/invalid IDs.
function createClientDeepCleaningSubmission(db,profile,payload={}) {
  return createSubmission(db,profile,{request_id:db.nextUuid(),deep_cleaning_date:'2026-09-01',...payload});
}
function createClientDeepCleaningUploadUrl(db,profile,submissionId,payload={}) {
  const paired=['before','after'].includes(payload.upload_type);
  return issueUploadUrl(db,profile,submissionId,{request_id:db.nextUuid(),...(paired?{pair_id:db.pairFor(submissionId),pair_order:1}:{}),...payload});
}

const FO_PROFILE = {
  id: 'profile-1',
  auth_user_id: '11111111-1111-4111-8111-111111111111',
  employee_code: 'RRFO001',
  role: 'FO',
  business: 'Reliance Retail',
  state: 'TG',
};

const OTHER_FO_PROFILE = {
  id: 'profile-2',
  auth_user_id: '22222222-2222-4222-8222-222222222222',
  employee_code: 'RRFO002',
  role: 'FO',
  business: 'Reliance',
  state: 'TN',
};

const NON_RELIANCE_PROFILE = {
  id: 'profile-3',
  auth_user_id: '33333333-3333-4333-8333-333333333333',
  employee_code: 'FO003',
  role: 'FO',
  business: 'Standalone',
};

const TABLES = [
  'store_master',
  'reliance_retail_store_master',
  'reliance_retail_zones',
  'reliance_retail_zone_fo_assignments',
  'client_deep_cleaning_submissions',
  'client_deep_cleaning_uploads',
  'fo_activity_submissions',
  'fo_activity_uploads',
];

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function matchesFilter(row, filter) {
  const actual = row[filter.column];
  if (filter.type === 'eq') return String(actual ?? '') === String(filter.value ?? '');
  if (filter.type === 'ilike') {
    const pattern = String(filter.value ?? '').replace(/%/g, '').toLowerCase();
    return String(actual ?? '').toLowerCase().includes(pattern);
  }
  if (filter.type === 'gte') return String(actual ?? '') >= String(filter.value ?? '');
  if (filter.type === 'lte') return String(actual ?? '') <= String(filter.value ?? '');
  if (filter.type === 'gt') return String(actual ?? '') > String(filter.value ?? '');
  if (filter.type === 'is') return actual === filter.value || (actual == null && filter.value == null);
  if (filter.type === 'in') return filter.values.includes(actual);
  if (filter.type === 'or') return filter.conditions.some((condition) => matchesFilter(row, condition));
  return true;
}

class Query {
  constructor(db, table) {
    this.db = db;
    this.table = table;
    this.filters = [];
    this._operation = 'select';
    this._payload = null;
    this._limit = null;
    this._range = null;
    this._single = false;
    this._maybeSingle = false;
    this._count = null;
    this._head = false;
  }

  select(_columns, options = {}) {
    this._count = options.count || null;
    this._head = options.head === true;
    return this;
  }

  insert(payload) {
    this._operation = 'insert';
    this._payload = payload;
    return this;
  }

  update(payload) {
    this._operation = 'update';
    this._payload = payload;
    return this;
  }

  delete() {
    this._operation = 'delete';
    return this;
  }

  eq(column, value) {
    this.filters.push({ type: 'eq', column, value });
    return this;
  }

  ilike(column, value) {
    this.filters.push({ type: 'ilike', column, value });
    return this;
  }

  gte(column, value) {
    this.filters.push({ type: 'gte', column, value });
    return this;
  }

  lte(column, value) {
    this.filters.push({ type: 'lte', column, value });
    return this;
  }

  is(column, value) {
    this.filters.push({ type: 'is', column, value });
    return this;
  }

  in(column, values) {
    this.filters.push({ type: 'in', column, values });
    return this;
  }

  or(expression) {
    const conditions = String(expression)
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const match = part.match(/^([^.]*)\.ilike\.(.*)$/i);
        if (match) return { type: 'ilike', column: match[1], value: match[2] };
        const end = part.match(/^([^.]*)\.(is|gt)\.(.*)$/i);
        if (end) return {type:end[2].toLowerCase(),column:end[1],value:end[3]==='null'?null:end[3]};
        return null;
      })
      .filter(Boolean);
    if (conditions.length) this.filters.push({ type: 'or', conditions });
    return this;
  }

  order() {
    return this;
  }

  limit(value) {
    this._limit = value;
    return this;
  }

  range(from, to) {
    this._range = [from, to];
    return this;
  }

  maybeSingle() {
    this._maybeSingle = true;
    return this.execute();
  }

  single() {
    this._single = true;
    return this.execute();
  }

  then(resolve, reject) {
    return this.execute().then(resolve, reject);
  }

  async execute() {
    // Existing submission tests use a fixed current zone projection. Temporal
    // Store/Zone/FO behavior is exercised against actual PostgreSQL separately.
    const rows = this.db.tables[this.table === 'reliance_retail_store_operational_ownership' ? 'reliance_retail_store_master' : this.table];
    if (!rows) return { data: null, error: new Error(`Unknown table ${this.table}`), count: null };
    const matches = () => rows.filter((row) => this.filters.every((filter) => matchesFilter(row, filter)));
    if (this._operation === 'insert') {
      const payloads = Array.isArray(this._payload) ? this._payload : [this._payload];
      const inserted = payloads.map((payload) => {
        const row = {
          id: payload.id || this.db.nextId(this.table),
          created_at: payload.created_at || new Date().toISOString(),
          updated_at: payload.updated_at || new Date().toISOString(),
          ...clone(payload),
        };
        rows.push(row);
        return clone(row);
      });
      return this._single || this._maybeSingle
        ? { data: inserted[0] || null, error: null, count: null }
        : { data: inserted, error: null, count: null };
    }
    if (this._operation === 'update') {
      const changed = [];
      for (const row of matches()) {
        Object.assign(row, clone(this._payload), { updated_at: new Date().toISOString() });
        changed.push(clone(row));
      }
      return this._single || this._maybeSingle
        ? { data: changed[0] || null, error: null, count: null }
        : { data: changed, error: null, count: null };
    }
    if (this._operation === 'delete') {
      const deletedRows = matches().map(clone);
      const toDelete = new Set(deletedRows.map((row) => row.id));
      if (this.table === 'client_deep_cleaning_uploads') {
        this.db.tables.evidence_storage_retirements ||= [];
        for (const row of deletedRows) this.db.tables.evidence_storage_retirements.push({bucket:row.storage_bucket,path:row.storage_path,evidence_id:row.id,parent_id:row.submission_id,owner_id:row.uploaded_by_user_id});
      }
      this.db.tables[this.table] = rows.filter((row) => !toDelete.has(row.id));
      return { data: this._single || this._maybeSingle ? deletedRows[0] || null : deletedRows, error: null, count: toDelete.size };
    }
    let selected = matches().map(clone);
    const count = selected.length;
    if (this._range) selected = selected.slice(this._range[0], this._range[1] + 1);
    if (this._limit != null) selected = selected.slice(0, this._limit);
    if (this._head) return { data: null, error: null, count };
    if (this._single) return { data: selected[0] || null, error: null, count: null };
    if (this._maybeSingle) return { data: selected[0] || null, error: null, count: null };
    return { data: selected, error: null, count: this._count ? count : null };
  }
}

class FakeSupabase {
  // In-memory receipts for the current service/RPC boundary, not a substitute
  // for PostgreSQL authorization, locking, RLS or concurrency acceptance tests.
  async rpc(name,params={}) {
    if(name==='rpc_combined_release_begin'||name==='rpc_combined_release_end')return {data:null};
    assert.equal(name,CLEANING_RPC);
    this.rpcCalls.push(clone(params));
    const {p_action:action,p_data:input,p_auth:owner}=params;
    const submissions=this.tables.client_deep_cleaning_submissions,uploads=this.tables.client_deep_cleaning_uploads;
    const reply=record=>({data:{contract_version:CLEANING_CONTRACT,record:clone(record)},error:null});
    const reject=code=>({data:null,error:{code}});
    if(action==='begin') {
      const previous=submissions.find(row=>row.request_id===input.request_id&&row.submitted_by_user_id===owner);
      if(previous)return previous.retail_store_id===input.retail_store_id&&previous.deep_cleaning_date===input.deep_cleaning_date?reply(previous):reject('23505');
      const store=this.tables.reliance_retail_store_master.find(row=>row.id===input.retail_store_id);
      const actor=[FO_PROFILE,OTHER_FO_PROFILE].find(row=>row.id===params.p_actor&&row.auth_user_id===owner);
      assert.ok(store&&actor);
      const record={id:this.nextUuid(),...input,business:CLIENT_DEEP_CLEANING_BUSINESS,store_id:null,
        store_name:store.store_name,client_name:CLIENT_DEEP_CLEANING_BUSINESS,state:store.state,city:store.city,store_format:store.store_format,
        performed_by_type:'vendor',submitted_by_user_id:owner,submitted_by_employee_code:actor.employee_code,status:'draft',submitted_at:null,
        created_at:'2026-09-01T00:00:00Z',metadata:{contract_version:CLEANING_CONTRACT,evidence_format:'paired_v1'}};
      submissions.push(record);return reply(record);
    }
    const parent=submissions.find(row=>row.id===input.submission_id&&row.submitted_by_user_id===owner);
    if(!parent)return reject('42501');
    if(action==='finalize') {
      if(parent.status!=='submitted')Object.assign(parent,{status:'submitted',submitted_at:'2026-09-01T12:00:00Z',final_outcome:'Completed'});
      return reply(parent);
    }
    if(parent.status==='submitted')return reject('23514');
    if(action==='update') {const {submission_id,...patch}=input;assert.equal(submission_id,parent.id);Object.assign(parent,patch);return reply(parent);}
    if(action==='intent') {
      const previous=uploads.find(row=>row.submission_id===parent.id&&row.metadata?.request_id===input.request_id);
      if(previous)return reply(previous);
      const record={id:input.upload_id||this.nextUuid(),submission_id:parent.id,upload_type:input.upload_type,
        storage_bucket:'client-deep-cleaning-uploads',storage_path:input.storage_path,original_filename:input.original_filename,
        mime_type:input.mime_type,file_size:input.file_size,uploaded_by_user_id:owner,upload_status:'pending',
        metadata:{contract_version:CLEANING_CONTRACT,request_id:input.request_id,...(input.pair_id?{pair_id:input.pair_id,pair_order:input.pair_order}:{})}};
      uploads.push(record);parent.status='uploading';return reply(record);
    }
    const upload=uploads.find(row=>row.id===input.upload_id&&row.submission_id===parent.id&&row.uploaded_by_user_id===owner);
    if(!upload)return reject('42501');
    if(action==='complete') {
      if(upload.storage_path!==input.storage_path||upload.storage_bucket!==input.storage_bucket)return reject('42501');
      if(upload.upload_type!==input.upload_type||upload.mime_type!==input.mime_type||upload.file_size!==input.file_size)return reject('22023');
      await verifyClientDeepCleaningStorageObject(this,upload.storage_bucket,upload.storage_path,upload.file_size,upload.mime_type);
      if(upload.upload_status!=='uploaded')Object.assign(upload,{upload_status:'uploaded',uploaded_at:'2026-09-01T01:00:00Z'});
      return reply(upload);
    }
    if(action==='retire') {
      const deleted=await this.from('client_deep_cleaning_uploads').delete().eq('id',upload.id).select('*').maybeSingle();
      return reply(deleted.data);
    }
    throw Error('Unexpected Cleaning action '+action);
  }
  constructor(seed = {}) {
    this.tables = Object.fromEntries(TABLES.map((table) => [table, clone(seed[table] || [])]));
    this.idCounters = {};
    this.uuidCounter=0;this.pairs=new Map();this.rpcCalls=[];
    this.storageObjects = new Map();
    this.storage = {
      from: (bucket) => ({
        createSignedUploadUrl: async (path) => ({
          data: { signedUrl: `https://upload.example/${bucket}/${path}`, token: `token-${path}` },
          error: null,
        }),
        createSignedUrl: async (path, expiresIn) => ({
          data: { signedUrl: `https://download.example/${bucket}/${path}?expiresIn=${expiresIn}` },
          error: null,
        }),
        list: async (directory, options = {}) => {
          const prefix = directory ? `${directory}/` : '';
          const search = String(options.search || '');
          const objects = [...(this.storageObjects.get(bucket) || [])]
            .filter((object) => object.path.startsWith(prefix))
            .map((object) => ({
              ...object,
              name: object.path.slice(prefix.length),
            }))
            .filter((object) => !search || object.name === search);
          return { data: objects, error: null };
        },
        remove: async (paths) => {
          const objects = this.storageObjects.get(bucket) || [];
          this.storageObjects.set(bucket, objects.filter((object) => !paths.includes(object.path)));
          return { data: paths.map((path) => ({ name: path })), error: null };
        },
      }),
    };
  }

  nextId(table) {
    this.idCounters[table] = (this.idCounters[table] || 0) + 1;
    return `${table}-${this.idCounters[table]}`;
  }

  nextUuid() {return fixtureUuid(++this.uuidCounter);}
  pairFor(submissionId) {if(!this.pairs.has(submissionId))this.pairs.set(submissionId,this.nextUuid());return this.pairs.get(submissionId);}

  from(table) {
    return new Query(this, table);
  }

  addStorageObject(bucket, path, size = 1000) {
    const objects = this.storageObjects.get(bucket) || [];
    objects.push({ path, size, metadata: { size } });
    this.storageObjects.set(bucket, objects);
  }
}

function client() {
  return new FakeSupabase({
    reliance_retail_zones: [
      { id: 'zone-tg', zone_code: 'ZONE-TG', zone_name: 'Telangana', state: 'TG', status: 'Active' },
      { id: 'zone-tn', zone_code: 'ZONE-TN', zone_name: 'Tamil Nadu', state: 'TN', status: 'Active' },
    ],
    reliance_retail_zone_fo_assignments: [
      { zone_id: 'zone-tg', fo_profile_id: FO_PROFILE.id, status: 'Active', effective_from: '2026-01-01T00:00:00Z', effective_to: null },
      { zone_id: 'zone-tn', fo_profile_id: OTHER_FO_PROFILE.id, status: 'Active', effective_from: '2026-01-01T00:00:00Z', effective_to: null },
    ],
    reliance_retail_store_master: [
      { id: 'store-rr-1', store_code: 'RR001', store_name: 'Reliance Smart Hyderabad', state: 'TG', status: 'Active', zone_id: 'zone-tg', city: 'Hyderabad', store_format: 'Smart' },
      { id: 'store-rr-2', store_code: 'TH72', store_name: 'Reliance Fresh Chennai', state: 'TN', status: 'Active', zone_id: 'zone-tn', city: 'Chennai', store_format: 'Fresh' },
    ],
    store_master: [
      {
        id: 'store-rr-1',
        store_code: 'RR001',
        store_name: 'Reliance Smart Hyderabad',
        client_name: 'Reliance Retail',
        business: 'Reliance',
        state: 'TG',
        status: 'Active',
        metadata: { city: 'Hyderabad', store_format: 'Smart' },
      },
      {
        id: 'store-other-1',
        store_code: 'ST001',
        store_name: 'Standalone Store',
        client_name: 'Other',
        business: 'Standalone',
        state: 'TG',
        status: 'Active',
        metadata: {},
      },
      {
        id: 'store-rr-2',
        store_code: 'TH72',
        store_name: 'Reliance Fresh Chennai',
        client_name: 'Reliance',
        business: 'Reliance Retail',
        state: 'TN',
        status: 'Active',
        metadata: { city: 'Chennai', format: 'Fresh' },
      },
      {
        id: 'store-other-2',
        store_code: 'TH72-OTHER',
        store_name: 'Other TH72 Store',
        client_name: 'Other',
        business: 'Standalone',
        state: 'TN',
        status: 'Active',
        metadata: {},
      },
    ],
  });
}

async function issueAndCompleteUpload(db, submission, uploadType, profile = FO_PROFILE) {
  const issued = await createClientDeepCleaningUploadUrl(db, profile, submission.id, {
    upload_type: uploadType,
    filename: `${uploadType}.jpg`,
    mime_type: 'image/jpeg',
    file_size: 1000,
  });
  db.addStorageObject(issued.storage_bucket, issued.storage_path, 1000);
  return completeClientDeepCleaningUpload(db, profile, submission.id, {
    upload_id: issued.upload_id,
    upload_type: uploadType,
    storage_bucket: issued.storage_bucket,
    storage_path: issued.storage_path,
    filename: `${uploadType}.jpg`,
    mime_type: 'image/jpeg',
    file_size: 1000,
  });
}

async function createReadySubmission(db, profile = FO_PROFILE, storeCode = 'RR001') {
  const draft = await createClientDeepCleaningSubmission(db, profile, {
    store_code: storeCode,
    deep_cleaning_date: '2026-09-01',
    vendor_name: '',
    remarks: 'Monthly cleaning',
    business: 'Forged Business',
    submitted_by_user_id: 'forged-user',
    submitted_by_employee_code: 'forged-code',
    performed_by_type: 'fo',
  });
  await issueAndCompleteUpload(db, draft, 'before', profile);
  await issueAndCompleteUpload(db, draft, 'after', profile);
  await issueAndCompleteUpload(db, draft, 'document', profile);
  return draft;
}

test('Reliance Retail FO can create draft and forged trusted fields are ignored', async () => {
  const db = client();
  const row = await createClientDeepCleaningSubmission(db, FO_PROFILE, {
    store_code: 'RR001',
    deep_cleaning_date: '2026-09-01',
    vendor_name: 'Vendor One',
    remarks: 'Monthly cleaning',
    business: 'Standalone',
    submitted_by_user_id: 'attacker',
    submitted_by_employee_code: 'ATTACK',
    performed_by_type: 'fo',
  });
  assert.equal(row.business, CLIENT_DEEP_CLEANING_BUSINESS);
  assert.equal(row.submitted_by_user_id, FO_PROFILE.auth_user_id);
  assert.equal(row.submitted_by_employee_code, FO_PROFILE.employee_code);
  assert.equal(row.performed_by_type, 'vendor');
  assert.equal(row.status, 'draft');
  assert.equal(row.store_id, null);
  assert.equal(row.retail_store_id, 'store-rr-1');
  assert.equal(row.store_format, 'Smart');
  assert.equal(row.attendance_id, undefined);
  assert.equal(row.site_visit_id, undefined);
  assert.equal(db.rpcCalls[0].p_actor,FO_PROFILE.id);
  assert.equal(db.rpcCalls[0].p_data.business,undefined);
  assert.equal(db.rpcCalls[0].p_data.submitted_by_user_id,undefined);
});

test('Independent draft requests require UUIDs and replay the same logical draft',async()=>{
  const db=client(),input={store_code:'RR001',deep_cleaning_date:'2026-09-01'};
  for(const request_id of [undefined,'not-a-uuid'])await assert.rejects(()=>createSubmission(db,FO_PROFILE,{...input,request_id}),e=>e.code==='request_id_required');
  assert.equal(db.rpcCalls.length,0);
  const request_id=fixtureUuid(100),first=await createSubmission(db,FO_PROFILE,{...input,request_id});
  const retry=await createSubmission(db,FO_PROFILE,{...input,request_id});
  assert.equal(retry.id,first.id);assert.equal(retry.request_id,request_id);assert.equal(db.tables.client_deep_cleaning_submissions.length,1);
  await assert.rejects(()=>createSubmission(db,FO_PROFILE,{...input,request_id,deep_cleaning_date:'2026-09-02'}),e=>e.code==='cleaning_request_conflict');
});

test('Independent upload requests require stable UUIDs and paired image metadata',async()=>{
  const db=client(),draft=await createClientDeepCleaningSubmission(db,FO_PROFILE,{store_code:'RR001'});
  const input={upload_type:'before',filename:'before.jpg',mime_type:'image/jpeg',file_size:1000};
  const calls=db.rpcCalls.length;
  for(const request_id of [undefined,'not-a-uuid'])await assert.rejects(()=>issueUploadUrl(db,FO_PROFILE,draft.id,{...input,request_id}),e=>e.code==='request_id_required');
  await assert.rejects(()=>issueUploadUrl(db,FO_PROFILE,draft.id,{...input,request_id:fixtureUuid(101)}),e=>e.code==='invalid_comparison_pair');
  assert.equal(db.rpcCalls.length,calls);
  const request={...input,request_id:fixtureUuid(102),pair_id:fixtureUuid(103),pair_order:1};
  const first=await issueUploadUrl(db,FO_PROFILE,draft.id,request),retry=await issueUploadUrl(db,FO_PROFILE,draft.id,request);
  assert.equal(retry.upload_id,first.upload_id);assert.equal(retry.storage_path,first.storage_path);assert.equal(db.tables.client_deep_cleaning_uploads.length,1);
});

test('Non-Reliance FO receives 403 and unauthenticated route receives 401', async () => {
  const db = client();
  await assert.rejects(
    () => createClientDeepCleaningSubmission(db, NON_RELIANCE_PROFILE, { store_code: 'RR001' }),
    /Reliance Retail authorization is required/,
  );

  const app = express();
  app.use(express.json());
  app.use('/api/client-deep-cleaning', createClientDeepCleaningRouter({
    requireAuth: (_request, response) => response.status(401).json({ ok: false, message: 'Supabase Bearer token required.' }),
    getClient: () => db,
  }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/api/client-deep-cleaning/submissions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ store_code: 'RR001' }),
    });
    assert.equal(response.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Unlisted store is rejected and Retail store saves canonical business', async () => {
  const db = client();
  await assert.rejects(
    () => createClientDeepCleaningSubmission(db, FO_PROFILE, { store_code: 'MISSING001' }),
    /not found or is inactive/,
  );
  await assert.rejects(
    () => createClientDeepCleaningSubmission(db, FO_PROFILE, { store_code: 'ST001' }),
    /not found or is inactive/,
  );
  const row = await createClientDeepCleaningSubmission(db, FO_PROFILE, { store_code: 'RR001' });
  assert.equal(row.business, 'Reliance Retail');
});

for(const [state,storeStates] of [['TN',['Tamil Nadu']],['PY',['Puducherry']],['AP',['AP-1','AP-2']],['KA',['KN']],['KL',['Kerala']],['TG',['TS']]]){
 test(`${state} searches and creates canonical stores without Zone assignments`,async()=>{
  const db=client(),profile={...FO_PROFILE,state};
  db.tables.reliance_retail_zone_fo_assignments=[];
  db.tables.reliance_retail_store_master=storeStates.map((value,i)=>({id:`regional-${i}`,store_code:`REG${i}`,store_name:'Regional store',state:value,status:'Active',zone_id:null}));
  db.tables.reliance_retail_store_master.push({id:'foreign',store_code:'FOREIGN',state:'XX',status:'Active',zone_id:null});
  const result=await searchRelianceRetailStores(db,profile);
  assert.equal(result.zone_required,false);assert.equal(result.rows.length,storeStates.length);
  assert.equal((await createClientDeepCleaningSubmission(db,profile,{store_code:'REG0'})).retail_store_id,'regional-0');
  await assert.rejects(()=>loadRelianceRetailStore(db,profile,'FOREIGN'),{code:'invalid_store'});
 });
}

test('AP state returns all 251 active AP-1/AP-2 stores across pages',async()=>{
 const db=client(),profile={...FO_PROFILE,state:'AP'};
 db.tables.reliance_retail_zone_fo_assignments=[];
 db.tables.reliance_retail_store_master=Array.from({length:251},(_,i)=>({id:`ap-${i}`,store_code:`AP${i}`,store_name:'AP store',state:i<95?'AP-1':'AP-2',status:'Active',zone_id:null}));
 const found=new Set();
 for(let page=1;page<=6;page++){
  const result=await searchRelianceRetailStores(db,profile,{page,limit:50});
  assert.equal(result.pagination.total,251);result.rows.forEach(store=>found.add(store.id));
 }
 assert.equal(found.size,251);
 assert.equal((await searchRelianceRetailStores(db,profile,{q:'AP250'})).rows[0].store_code,'AP250');
});

test('Retail FO search is state-wide; only TN/PY keep optional Zone metadata', async () => {
  const db = client();
  const retail = await searchRelianceRetailStores(db, FO_PROFILE, { limit: 10 });
  assert.equal(retail.rows.length, 1);
  assert.deepEqual(retail.rows.map((row) => row.business), ['Reliance Retail']);
  assert.equal(retail.zone_required,false,'Zone metadata does not restrict state-wide access');
  assert.deepEqual(retail.zones, []);
  assert.ok(retail.rows.every((row) => row.store_code !== 'ST001' && row.store_code !== 'TH72-OTHER'));

  db.tables.reliance_retail_store_master.push({id:'tg-unzoned',store_code:'TGNEW',store_name:'New TG Retail',state:'TG',status:'Active',zone_id:null});
  const tg=await searchRelianceRetailStores(db,FO_PROFILE,{q:'TGNEW'});
  assert.deepEqual(tg.rows.map(row=>row.store_code),['TGNEW'], 'No zone assignment is needed for another-state store');
  assert.equal((await loadRelianceRetailStore(db,FO_PROFILE,'TGNEW')).store_code,'TGNEW');
  const alias = await searchRelianceRetailStores(db, OTHER_FO_PROFILE, { q: 'TH72', page: 1, limit: 1 });
  assert.equal(alias.rows.length, 1);
  assert.equal(alias.rows[0].store_code, 'TH72');
  assert.equal(alias.pagination.page, 1);
  assert.equal(alias.pagination.limit, 1);

  await assert.rejects(
    () => searchRelianceRetailStores(db, NON_RELIANCE_PROFILE, {}),
    /Reliance Retail authorization is required/,
  );
  await assert.rejects(
    () => searchRelianceRetailStores(db, { ...FO_PROFILE, role: 'KAM' }, {}),
    /Only FO users/,
  );
});

test('TG store picker finds an unzoned U192 without reading zones or honoring a stale zone', async () => {
  const db = client();
  db.tables.reliance_retail_zone_fo_assignments = [];
  db.tables.reliance_retail_store_master.push(
    { id: 'u192', store_code: 'U192', store_name: 'Dulapally', state: 'TG', status: 'Active', zone_id: null },
    { id: 'u192-inactive', store_code: 'U192-OLD', state: 'TG', status: 'Inactive', zone_id: null },
    { id: 'u192-external', store_code: 'U192-EX', state: 'TN', status: 'Active', zone_id: null },
  );
  const from = db.from.bind(db);
  db.from = (table) => {
    assert.notEqual(table, 'reliance_retail_zones', 'TG picker must not depend on zones');
    assert.notEqual(table, 'reliance_retail_zone_fo_assignments', 'TG picker must not depend on FO-zone assignments');
    return from(table);
  };
  const result = await searchRelianceRetailStores(db, FO_PROFILE, { q: 'U192', zone_id: 'stale-zone' });
  assert.equal(result.zone_required, false);
  assert.deepEqual(result.zones, []);
  assert.deepEqual(result.rows.map(({store_code})=>store_code), ['U192']);
  assert.equal(result.pagination.total, 1);
});

test('TN state stores paginate across Zones while PY remains a separate access scope', async () => {
  const db = client();
  const dharani = { ...FO_PROFILE, id: 'dharani-profile', employee_code: 'QPMSTN10465', state: 'TN' };
  db.tables.reliance_retail_zones.push({ id: 'zone-1', zone_code: 'ZONE-1', zone_name: 'Zone 1', state: 'TN', status: 'Active' });
  db.tables.reliance_retail_zone_fo_assignments.push({
    zone_id: 'zone-1', fo_profile_id: dharani.id, status: 'Active',
    effective_from: '2026-10-14T03:40:25Z', effective_to: null,
  });
  for (let index = 1; index <= 32; index += 1) {
    db.tables.reliance_retail_store_master.push({
      id: `zone-1-store-${index}`, store_code: `Z1-${String(index).padStart(2, '0')}`,
      store_name: `Zone 1 Store ${index}`, state: 'TN', status: 'Active', zone_id: 'zone-1',
    });
  }
  db.tables.reliance_retail_store_master.push(
    { id: 'inactive', store_code: 'INACTIVE', store_name: 'Inactive', state: 'TN', status: 'Inactive', zone_id: 'zone-1' },
    { id: 'wrong-state', store_code: 'WRONGSTATE', store_name: 'Wrong State', state: 'PY', status: 'Active', zone_id: 'zone-1' },
  );
  const first = await searchRelianceRetailStores(db, dharani);
  const second = await searchRelianceRetailStores(db, dharani, { page: 2 });
  assert.ok(first.zones.some(zone=>zone.zone_code==='ZONE-1'));
  assert.equal(first.pagination.limit, 20);
  assert.equal(first.pagination.total, 33);
  assert.equal(first.rows.length, 20);
  assert.equal(second.rows.length, 13);
  assert.equal(second.pagination.total, 33);
  assert.equal(new Set([...first.rows, ...second.rows].map(row=>row.id)).size,33);
  assert.ok([...first.rows,...second.rows].every(row=>row.state==='TN'));
  assert.ok([...first.rows,...second.rows].some(row=>row.zone_id!=='zone-1'),'All TN stores are selectable');
  const searched = await searchRelianceRetailStores(db, dharani, { q: 'Z1-32', zone_id: 'zone-1' });
  assert.deepEqual(searched.rows.map((row) => row.store_code), ['Z1-32']);
  assert.equal(searched.pagination.total, 1);
});

test('TN state authorization is independent of missing, inactive or out-of-state Zone metadata', async()=>{
  const db=client();
  const missing=await searchRelianceRetailStores(db,{...OTHER_FO_PROFILE,id:'unassigned'});
  assert.equal(missing.zone_required,false);
  assert.equal(missing.rows.length,1);
  assert.equal(missing.pagination.total,1);

  db.tables.reliance_retail_zones.find(z=>z.id==='zone-tn').status='Inactive';
  const inactive=await searchRelianceRetailStores(db,OTHER_FO_PROFILE);
  assert.deepEqual(inactive.zones,[]);
  assert.equal(inactive.rows.length,1);
  db.tables.reliance_retail_zones.find(z=>z.id==='zone-tn').status='Active';
  db.tables.reliance_retail_zones.find(z=>z.id==='zone-tn').state='TG';
  const wrongState=await searchRelianceRetailStores(db,OTHER_FO_PROFILE);
  assert.deepEqual(wrongState.zones,[]);
  assert.equal(wrongState.rows.length,1);
});

test('TN assigned zone with no active stores remains visible',async()=>{
  const db=client();
  db.tables.reliance_retail_store_master.find(s=>s.store_code==='TH72').status='Inactive';
  const found=await searchRelianceRetailStores(db,OTHER_FO_PROFILE);
  assert.deepEqual(found.zones.map(z=>z.id),['zone-tn']);
  assert.deepEqual(found.rows,[]);
  assert.equal(found.pagination.total,0);
});

test('TN future and ended Zone assignments do not restrict the assigned state',async()=>{
  const db=client();
  const assignment=db.tables.reliance_retail_zone_fo_assignments.find(row=>row.fo_profile_id===OTHER_FO_PROFILE.id);
  assignment.effective_from='2099-01-01T00:00:00Z';
  assert.equal((await searchRelianceRetailStores(db,OTHER_FO_PROFILE)).rows.length,1);
  assignment.effective_from='2026-01-01T00:00:00Z';
  assignment.effective_to='2026-10-01T00:00:00Z';
  assert.equal((await searchRelianceRetailStores(db,OTHER_FO_PROFILE)).rows.length,1);
  assert.equal((await loadRelianceRetailStore(db,OTHER_FO_PROFILE,'TH72')).store_code,'TH72');
});

test('Unauthorized zone and store requests are rejected without widening access', async () => {
  const db = client();
  await assert.rejects(
    () => searchRelianceRetailStores(db, OTHER_FO_PROFILE, { zone_id: 'zone-tg' }),
    (error) => error.code === 'unauthorized_zone',
  );
  await assert.rejects(
    () => createClientDeepCleaningSubmission(db, FO_PROFILE, { store_code: 'TH72' }),
    (error) => error.code === 'invalid_store',
  );
  await assert.rejects(
    () => searchRelianceRetailStores(db, { ...FO_PROFILE, is_active: false }),
    (error) => error.code === 'inactive_profile',
  );
});

test('TN draft submission retains state authorization when its Zone assignment ends', async () => {
  const db = client();
  const draft = await createReadySubmission(db,OTHER_FO_PROFILE,'TH72');
  const assignment = db.tables.reliance_retail_zone_fo_assignments.find((row) => row.fo_profile_id === OTHER_FO_PROFILE.id);
  assignment.effective_to = '2026-10-01T00:00:00Z';
  assert.equal((await submitClientDeepCleaningSubmission(db, OTHER_FO_PROFILE, draft.id)).status,'submitted');
});

test('Deep Cleaning store route enforces auth profile and paginated response shape', async () => {
  const db = client();
  db.tables.reliance_retail_store_master.push({
    id: 'store-u192', store_code: 'U192', store_name: 'Dulapally',
    state: 'TG', status: 'Active', zone_id: null,
  });
  const app = express();
  app.use(express.json());
  app.use('/api/client-deep-cleaning', createClientDeepCleaningRouter({
    requireAuth: (request, _response, next) => {
      request.profile = ({
        retail: FO_PROFILE,
        alias: { ...FO_PROFILE, state: 'Telangana' },
        tn: OTHER_FO_PROFILE,
        ka: { ...FO_PROFILE, state: 'KA' },
        missing: { ...FO_PROFILE, state: '' },
        other: NON_RELIANCE_PROFILE,
      })[request.headers.authorization?.slice(7)];
      next();
    },
    getClient: () => db,
  }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const { port } = server.address();
    const allowed = await fetch(`http://127.0.0.1:${port}/api/client-deep-cleaning/stores?q=RR001&page=1&limit=1`, {
      headers: { authorization: 'Bearer retail' },
    });
    assert.equal(allowed.status, 200);
    const body = await allowed.json();
    assert.equal(body.ok, true);
    assert.equal(body.rows.length, 1);
    assert.equal(body.rows[0].store_code, 'RR001');
    assert.equal(body.rows[0].business, 'Reliance Retail');
    assert.equal(body.zone_required,false, 'TG has state-wide store search without zonal restriction');
    assert.equal(body.pagination.limit, 1);

    assert.deepEqual(body.zones, [
      { id: 'STATE_WIDE', zone_code: 'ALL_STORES', zone_name: 'All Telangana stores', state: 'TG' },
    ]);
    const stores = (query, token) => fetch(`http://127.0.0.1:${port}/api/client-deep-cleaning/stores${query}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const aliased = await stores('?q=U192&zone_id=STATE_WIDE', 'alias');
    assert.equal(aliased.status, 200);
    const tgResult = await aliased.json();
    assert.equal(tgResult.zone_required, false);
    assert.deepEqual(tgResult.zones, body.zones);
    assert.deepEqual(tgResult.rows.map(row => [row.store_code, row.zone_id]), [['U192', null]]);
    const foreign = await (await stores('?q=TH72&zone_id=STATE_WIDE', 'retail')).json();
    assert.deepEqual(foreign.rows, []);
    const tnResult = await (await stores('', 'tn')).json();
    assert.deepEqual(tnResult.zones.map(zone => zone.id), ['zone-tn']);
    assert.equal((await stores('?zone_id=STATE_WIDE', 'tn')).status, 403);
    const kaResult = await (await stores('', 'ka')).json();
    assert.deepEqual(kaResult.zones, []);
    const missingResult = await (await stores('', 'missing')).json();
    assert.equal(missingResult.zone_required, true);
    assert.deepEqual(missingResult.zones, []);
    assert.deepEqual(missingResult.rows, []);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/client-deep-cleaning/stores`)).status, 401);

    const denied = await fetch(`http://127.0.0.1:${port}/api/client-deep-cleaning/stores`, {
      headers: { authorization: 'Bearer other' },
    });
    assert.equal(denied.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('FO can list and read own submissions but not another FO record', async () => {
  const db = client();
  const own = await createClientDeepCleaningSubmission(db, FO_PROFILE, { store_code: 'RR001' });
  const other = await createClientDeepCleaningSubmission(db, OTHER_FO_PROFILE, { store_code: 'TH72' });
  const list = await listClientDeepCleaningSubmissions(db, FO_PROFILE, {});
  assert.deepEqual(list.rows.map((row) => row.id), [own.id]);
  assert.equal((await loadOwnedSubmission(db, FO_PROFILE, own.id)).id, own.id);
  await assert.rejects(() => loadOwnedSubmission(db, FO_PROFILE, other.id), /not found/);
});

test('FO cannot modify another FO draft, draft can be edited, and submitted record is locked', async () => {
  const db = client();
  const own = await createReadySubmission(db);
  const other = await createClientDeepCleaningSubmission(db, OTHER_FO_PROFILE, { store_code: 'TH72' });
  await assert.rejects(() => updateClientDeepCleaningDraft(db, FO_PROFILE, other.id, { remarks: 'Nope' }), /not found/);
  assert.equal((await loadOwnedSubmission(db, FO_PROFILE, own.id)).store_code, 'RR001');
  const edited = await updateClientDeepCleaningDraft(db, FO_PROFILE, own.id, { remarks: 'Updated', vendor_name: 'Vendor Two' });
  assert.equal(edited.remarks, 'Updated');
  await assert.rejects(() => updateClientDeepCleaningDraft(db,FO_PROFILE,own.id,{store_code:'TH72'}),e=>e.code==='draft_store_locked');
  assert.equal(db.tables.client_deep_cleaning_submissions.find(row=>row.id===own.id).retail_store_id,'store-rr-1');
  const submitted = await submitClientDeepCleaningSubmission(db, FO_PROFILE, own.id);
  assert.equal(submitted.status, 'submitted');
  await assert.rejects(() => updateClientDeepCleaningDraft(db, FO_PROFILE, own.id, { remarks: 'After submit' }), /cannot be edited/);
});

test('Unsupported historical records stay readable and cannot be silently reassigned',async()=>{
  const db=client(),draft=await createClientDeepCleaningSubmission(db,FO_PROFILE,{store_code:'RR001'});
  const legacy=db.tables.client_deep_cleaning_submissions.find(row=>row.id===draft.id);
  Object.assign(legacy,{store_id:'legacy-store',retail_store_id:null,store_code:'LEGACY',metadata:{}});
  assert.equal((await loadOwnedSubmission(db,FO_PROFILE,draft.id)).store_code,'LEGACY');
  await assert.rejects(()=>updateClientDeepCleaningDraft(db,FO_PROFILE,draft.id,{store_code:'RR001'}),e=>e.code==='cleaning_upgrade_required');
  assert.equal(legacy.store_code,'LEGACY');assert.equal(legacy.retail_store_id,null);
});

test('Upload validation rejects invalid type, oversize, and unsafe MIME', () => {
  assert.throws(() => validateUploadInput({ upload_type: 'avatar', mime_type: 'image/jpeg', file_size: 1 }), /Upload type/);
  assert.throws(() => validateUploadInput({ upload_type: 'before', mime_type: 'image/jpeg', file_size: 6 * 1024 * 1024 }), /5 MB/);
  assert.throws(() => validateUploadInput({ upload_type: 'before', mime_type: 'application/x-msdownload', file_size: 1 }), /Unsupported/);
});

test('Upload URL path is independent from attendance and site visits', async () => {
  const db = client();
  const draft = await createClientDeepCleaningSubmission(db, FO_PROFILE, { store_code: 'RR001' });
  const result = await createClientDeepCleaningUploadUrl(db, FO_PROFILE, draft.id, {
    upload_type: 'before',
    filename: '../bad name.jpg',
    mime_type: 'image/jpeg',
    file_size: 1000,
  });
  assert.match(result.storage_path, /^deep-cleaning\/reliance-retail\/RR001\//);
  assert.doesNotMatch(result.storage_path, /attendance|site-visit|site_visit|fo_attendance|fo_site_visits/i);
  assert.equal(result.storage_bucket, 'client-deep-cleaning-uploads');
  assert.ok(result.upload_id);
  assert.ok(result.signed_url);
  assert.equal(db.tables.client_deep_cleaning_uploads[0].upload_status, 'pending');
});

test('Upload complete verifies issued intent and physical storage object', async () => {
  const db = client();
  const draft = await createClientDeepCleaningSubmission(db, FO_PROFILE, { store_code: 'RR001' });
  const issued = await createClientDeepCleaningUploadUrl(db, FO_PROFILE, draft.id, {
    upload_type: 'before',
    filename: 'before.jpg',
    mime_type: 'image/jpeg',
    file_size: 1000,
  });
  await assert.rejects(
    () => completeClientDeepCleaningUpload(db, FO_PROFILE, draft.id, {
      upload_id: issued.upload_id,
      upload_type: 'before',
      storage_bucket: issued.storage_bucket,
      storage_path: issued.storage_path,
      filename: 'before.jpg',
      mime_type: 'image/jpeg',
      file_size: 1000,
    }),
    /not found in storage/,
  );
  assert.equal(db.tables.client_deep_cleaning_uploads[0].upload_status, 'pending');
  db.addStorageObject(issued.storage_bucket, issued.storage_path, 1000);
  const before = await completeClientDeepCleaningUpload(db, FO_PROFILE, draft.id, {
    upload_id: issued.upload_id,
    upload_type: 'before',
    storage_bucket: issued.storage_bucket,
    storage_path: issued.storage_path,
    filename: 'before.jpg',
    mime_type: 'image/jpeg',
    file_size: 1000,
  });
  assert.equal(before.upload_status, 'uploaded');
  assert.ok(before.uploaded_at);
});

test('Before, after, and duplicate upload completion are handled safely', async () => {
  const db = client();
  const draft = await createClientDeepCleaningSubmission(db, FO_PROFILE, { store_code: 'RR001' });
  const issued = await createClientDeepCleaningUploadUrl(db, FO_PROFILE, draft.id, {
    upload_type: 'before',
    filename: 'before.jpg',
    mime_type: 'image/jpeg',
    file_size: 1000,
  });
  db.addStorageObject(issued.storage_bucket, issued.storage_path, 1000);
  const body = {
    upload_id: issued.upload_id,
    upload_type: 'before',
    storage_bucket: issued.storage_bucket,
    storage_path: issued.storage_path,
    filename: 'before.jpg',
    mime_type: 'image/jpeg',
    file_size: 1000,
  };
  const before = await completeClientDeepCleaningUpload(db, FO_PROFILE, draft.id, body);
  const duplicate = await completeClientDeepCleaningUpload(db, FO_PROFILE, draft.id, body);
  assert.equal(duplicate.id, before.id);
  assert.equal(db.tables.client_deep_cleaning_uploads.length, 1);

  const after = await issueAndCompleteUpload(db, draft, 'after');
  assert.equal(after.upload_type, 'after');
});

test('Submit requires before, after and one separate document, succeeds with minimum uploads, and repeat submit is idempotent', async () => {
  const db = client();
  const draft = await createClientDeepCleaningSubmission(db, FO_PROFILE, {
    store_code: 'RR001',
    deep_cleaning_date: '2026-09-01',
    vendor_name: 'Vendor One',
  });
  await assert.rejects(() => submitClientDeepCleaningSubmission(db, FO_PROFILE, draft.id), e=>e.code==='incomplete_comparison_pair');
  await issueAndCompleteUpload(db, draft, 'before');
  await assert.rejects(() => submitClientDeepCleaningSubmission(db, FO_PROFILE, draft.id), e=>e.code==='incomplete_comparison_pair');
  await issueAndCompleteUpload(db, draft, 'after');
  await assert.rejects(() => submitClientDeepCleaningSubmission(db, FO_PROFILE, draft.id), e => e.code === 'single_supporting_document_required');
  await issueAndCompleteUpload(db, draft, 'document');
  const submitted = await submitClientDeepCleaningSubmission(db, FO_PROFILE, draft.id);
  assert.equal(submitted.status, 'submitted');
  assert.ok(submitted.submitted_at);
  const repeated = await submitClientDeepCleaningSubmission(db, FO_PROFILE, draft.id);
  assert.equal(repeated.status, 'submitted');
  assert.equal(repeated.submitted_at,submitted.submitted_at);
  assert.equal(db.tables.client_deep_cleaning_submissions.length, 1);
});

test('Vendor name is optional and submit still succeeds with all required evidence', async () => {
  const db = client();
  const draft = await createReadySubmission(db);
  const submitted = await submitClientDeepCleaningSubmission(db, FO_PROFILE, draft.id);
  assert.equal(submitted.status, 'submitted');
  assert.equal(submitted.vendor_name, null);
});

test('Submit re-verifies storage object existence for registered uploads', async () => {
  const db = client();
  const draft = await createReadySubmission(db);
  db.storageObjects.set('client-deep-cleaning-uploads', []);
  await assert.rejects(() => submitClientDeepCleaningSubmission(db, FO_PROFILE, draft.id), /not found in storage/);
});

test('Deleting own draft upload removes storage and metadata, but another FO or submitted record cannot delete', async () => {
  const db = client();
  const draft = await createClientDeepCleaningSubmission(db, FO_PROFILE, { store_code: 'RR001' });
  const upload = await issueAndCompleteUpload(db, draft, 'before');
  await assert.rejects(
    () => deleteClientDeepCleaningUpload(db, OTHER_FO_PROFILE, draft.id, upload.id),
    /not found/,
  );
  const deleted = await deleteClientDeepCleaningUpload(db, FO_PROFILE, draft.id, upload.id);
  assert.equal(deleted.id, upload.id);
  assert.equal(db.tables.client_deep_cleaning_uploads.length, 0);
  assert.equal(db.storageObjects.get('client-deep-cleaning-uploads').length, 0);

  const ready = await createReadySubmission(db);
  await submitClientDeepCleaningSubmission(db, FO_PROFILE, ready.id);
  const submittedUpload = db.tables.client_deep_cleaning_uploads.find((row) => row.submission_id === ready.id);
  await assert.rejects(
    () => deleteClientDeepCleaningUpload(db, FO_PROFILE, ready.id, submittedUpload.id),
    e=>e.code==='cleaning_evidence_protected',
  );
});

test('Signed view URL is issued only for own uploaded private evidence', async () => {
  const db = client();
  const draft = await createClientDeepCleaningSubmission(db, FO_PROFILE, { store_code: 'RR001' });
  const before = await issueAndCompleteUpload(db, draft, 'before');

  const view = await createClientDeepCleaningUploadViewUrl(db, FO_PROFILE, draft.id, before.id);
  assert.equal(view.upload_id, before.id);
  assert.match(view.signed_url, /^https:\/\/download\.example\/client-deep-cleaning-uploads\//);
  assert.equal(view.expires_in, 600);
  assert.ok(view.expires_at);

  await assert.rejects(
    () => createClientDeepCleaningUploadViewUrl(db, OTHER_FO_PROFILE, draft.id, before.id),
    /not found/,
  );
  await assert.rejects(
    () => createClientDeepCleaningUploadViewUrl(db, FO_PROFILE, draft.id, 'missing-upload'),
    /Upload was not found/,
  );
});

test('Signed view URL rejects pending uploads and invalid bucket/path rows', async () => {
  const db = client();
  const draft = await createClientDeepCleaningSubmission(db, FO_PROFILE, { store_code: 'RR001' });
  const pending = await createClientDeepCleaningUploadUrl(db, FO_PROFILE, draft.id, {
    upload_type: 'before',
    filename: 'pending.jpg',
    mime_type: 'image/jpeg',
    file_size: 1000,
  });
  await assert.rejects(
    () => createClientDeepCleaningUploadViewUrl(db, FO_PROFILE, draft.id, pending.upload_id),
    /not ready to view/,
  );

  const uploaded = await issueAndCompleteUpload(db, draft, 'after');
  db.tables.client_deep_cleaning_uploads.find((row) => row.id === uploaded.id).storage_bucket = 'public-bucket';
  await assert.rejects(
    () => createClientDeepCleaningUploadViewUrl(db, FO_PROFILE, draft.id, uploaded.id),
    /storage path is invalid/i,
  );
  db.tables.client_deep_cleaning_uploads.find((row) => row.id === uploaded.id).storage_bucket = 'client-deep-cleaning-uploads';
  db.tables.client_deep_cleaning_uploads.find((row) => row.id === uploaded.id).storage_path = 'deep-cleaning/reliance-retail/OTHER/submission/after/file.jpg';
  await assert.rejects(
    () => createClientDeepCleaningUploadViewUrl(db, FO_PROFILE, draft.id, uploaded.id),
    /outside this submission/,
  );
});

test('Historical FO activity tables are untouched by the new service', async () => {
  const db = client();
  db.tables.fo_activity_submissions.push({ id: 'legacy-submission', activity_type: 'deep_cleaning' });
  db.tables.fo_activity_uploads.push({ id: 'legacy-upload', activity_type: 'deep_cleaning' });
  const before = clone({
    submissions: db.tables.fo_activity_submissions,
    uploads: db.tables.fo_activity_uploads,
  });
  await createReadySubmission(db);
  assert.deepEqual(db.tables.fo_activity_submissions, before.submissions);
  assert.deepEqual(db.tables.fo_activity_uploads, before.uploads);
});

test('Migration defines independent tables, bucket, RLS, and no attendance/site visit columns', () => {
  const sql = readFileSync(new URL('../../supabase/migrations_2_0/065_client_deep_cleaning_foundation.sql', import.meta.url), 'utf8');
  assert.match(sql, /create table if not exists public\.client_deep_cleaning_submissions/i);
  assert.match(sql, /create table if not exists public\.client_deep_cleaning_uploads/i);
  assert.match(sql, /client-deep-cleaning-uploads/i);
  assert.match(sql, /enable row level security/i);
  assert.match(sql, /create or replace function public\.is_reliance_retail_fo/i);
  assert.match(sql, /public\.is_reliance_retail_fo\(auth\.uid\(\)\)/i);
  assert.match(sql, /performed_by_type text not null default 'vendor'/i);
  assert.match(sql, /upload_status text not null default 'pending'/i);
  assert.match(sql, /uploaded_at timestamptz/i);
  assert.doesNotMatch(sql, /\battendance_id\b/i);
  assert.doesNotMatch(sql, /\bsite_visit_id\b/i);
  assert.doesNotMatch(sql, /fo_attendance/i);
  assert.doesNotMatch(sql, /fo_site_visits/i);
  assert.doesNotMatch(sql, /fo_location_logs/i);
  assert.doesNotMatch(sql, /fo_live_status/i);
});

test('API-only access migration revokes direct anon and authenticated table grants only', () => {
  const sql = readFileSync(new URL('../../supabase/migrations_2_0/066_client_deep_cleaning_api_only_access.sql', import.meta.url), 'utf8');
  assert.match(sql, /revoke all privileges\s+on table public\.client_deep_cleaning_submissions\s+from anon,\s*authenticated/i);
  assert.match(sql, /revoke all privileges\s+on table public\.client_deep_cleaning_uploads\s+from anon,\s*authenticated/i);
  assert.doesNotMatch(sql, /disable row level security/i);
  assert.doesNotMatch(sql, /drop policy/i);
  assert.doesNotMatch(sql, /storage\.objects/i);
  assert.doesNotMatch(sql, /\bfo_activity_submissions\b/i);
  assert.doesNotMatch(sql, /\bfo_activity_uploads\b/i);
  assert.doesNotMatch(sql, /\bfo_attendance\b/i);
  assert.doesNotMatch(sql, /\bfo_site_visits\b/i);
});

test('Service-role access migration grants CRUD only to the trusted backend role', () => {
  const sql = readFileSync(new URL('../../supabase/migrations_2_0/067_client_deep_cleaning_service_role_access.sql', import.meta.url), 'utf8');
  const grantStatements = sql
    .split(';')
    .map((statement) => statement.replace(/--.*$/gm, '').trim())
    .filter((statement) => /^grant\b/i.test(statement))
    .join(';\n');
  assert.match(sql, /grant select,\s*insert,\s*update,\s*delete\s+on table public\.client_deep_cleaning_submissions\s+to service_role/i);
  assert.match(sql, /grant select,\s*insert,\s*update,\s*delete\s+on table public\.client_deep_cleaning_uploads\s+to service_role/i);
  assert.doesNotMatch(grantStatements, /\bto\s+anon\b/i);
  assert.doesNotMatch(grantStatements, /\bto\s+authenticated\b/i);
  assert.doesNotMatch(grantStatements, /\btruncate\b/i);
  assert.doesNotMatch(grantStatements, /\btrigger\b/i);
  assert.doesNotMatch(grantStatements, /\breferences\b/i);
  assert.doesNotMatch(sql, /disable row level security/i);
  assert.doesNotMatch(sql, /drop policy/i);
  assert.doesNotMatch(sql, /storage\.objects/i);
  assert.doesNotMatch(sql, /\bfo_activity_submissions\b/i);
  assert.doesNotMatch(sql, /\bfo_activity_uploads\b/i);
  assert.doesNotMatch(sql, /\bfo_attendance\b/i);
  assert.doesNotMatch(sql, /\bfo_site_visits\b/i);
});
